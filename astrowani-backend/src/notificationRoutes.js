// ─────────────────────────────────────────────────────────────────────────────
// Notification management — admin broadcast/personal send + history.
//
// Writes go through the service-role client (bypasses RLS), same as adminRoutes.js.
// A send does three things: (1) fans out one row per recipient into `notifications`
// (in-app source of truth), (2) emits a socket event to each recipient's personal
// room for instant in-app delivery while foregrounded (reuses the join_room(userId)
// pattern already used everywhere else in index.js), (3) fires a real FCM push via
// sendPush() so it also lands when the app is backgrounded/killed.
// ─────────────────────────────────────────────────────────────────────────────
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const { sendPush, isPushReady, getPushDebugInfo } = require('./push');

const JWT_SECRET = process.env.JWT_SECRET;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const db = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY || 'sb_publishable_iLfw8Co1PiXDyYJZvzCRKw_5hQBKn_O'
);

// Delegates to the single admin check (security audit 2026-11-13): a token is an
// admin token only if its id is a row in `admins` — see src/adminAuth.js.
const requireAdmin = require('./adminAuth').requireAdmin;

const h = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error(`[notifications] ${req.method} ${req.path} error:`, err.message);
  res.status(500).json({ success: false, message: err.message || 'Server error' });
});

const { buildRecipients } = require('./recipients');

const CHUNK_SIZE = 500; // FCM multicast limit per call
const INSERT_CHUNK = 1000; // rows per `notifications` insert; 12k in one body is asking for a timeout

const { pagedSelect } = require('./pagedSelect');

/**
 * Every push token a customer currently has, keyed by customer id.
 *
 * THE FIX FOR "QUICK PUSH ONLY USES ONE PHONE" (2026-12-14). This page used to read
 * `customers.fcm_token` alone, one token per person: the phone they last logged in
 * on. Since 2026-11-07 the app also reports each device to `customer_devices`, so a
 * customer with two phones, or whose legacy column was cleared by an old phone dying
 * while the new one kept working, was reachable there and not here.
 *
 * One paged read of the whole live-token set (a few thousand rows) rather than an
 * .in() per 150 ids: a broadcast covers everyone anyway, and 80 sequential round trips
 * for 12k customers is what made the preview slow on the Notification Center.
 * Only devices that are not marked removed and whose permission is 'granted' count:
 * an Android 13+ phone that never allowed notifications accepts the push and shows
 * nothing, so counting it as "can receive" would be the number this page used to lie
 * with. Fails soft to the legacy column alone.
 */
async function liveDeviceTokens() {
  const out = new Map();
  try {
    const { rows } = await pagedSelect(() => db.from('customer_devices')
      .select('id, customer_id, fcm_token')
      .not('fcm_token', 'is', null)
      .is('app_removed_at', null)
      .eq('permission_status', 'granted')
      .order('id'));
    for (const r of rows) {
      const k = String(r.customer_id);
      if (!out.has(k)) out.set(k, new Set());
      out.get(k).add(r.fcm_token);
    }
  } catch (err) {
    console.warn('[notifications] customer_devices read failed, legacy tokens only:', err.message);
  }
  return out;
}

/** Tokens for one recipient: the legacy column plus every live device, de-duplicated. */
function tokensFor(r, isCustomer, deviceMap) {
  const set = new Set();
  if (r.fcm_token) set.add(r.fcm_token);
  if (isCustomer) for (const t of deviceMap.get(String(r.id)) || []) set.add(t);
  return [...set];
}

/**
 * Why each person in the audience can or cannot get a pop-up, so the admin sees the
 * real reason instead of one small "can receive a push" number.
 */
function reachBreakdown(recipients, isCustomer, deviceMap) {
  let canPush = 0; let uninstalled = 0; let noToken = 0; let tokens = 0;
  for (const r of recipients) {
    const t = tokensFor(r, isCustomer, deviceMap);
    if (t.length) { canPush += 1; tokens += t.length; }
    else if (r.app_removed_at) uninstalled += 1;
    else noToken += 1;
  }
  return { canPush, uninstalled, noToken, tokens };
}

module.exports = function registerNotificationRoutes(app) {
  // ── Preview — how many people a broadcast would actually reach ────────────────
  // Backed by the SAME buildRecipients() the send uses, so the number an admin sees
  // is the number that gets hit. (The free-call invite preview works this way for the
  // same reason; a preview computed differently from the send is worse than none.)
  app.post('/api/admin/notifications/preview', requireAdmin, h(async (req, res) => {
    const { audience, segments } = req.body || {};
    const recipientType = audience === 'astrologer' || audience === 'all_astrologers' ? 'astrologer' : 'customer';
    const table = recipientType === 'astrologer' ? 'astrologers' : 'customers';
    const built = await buildRecipients(db, table, { segments });
    const isCustomer = recipientType === 'customer';
    const deviceMap = isCustomer ? await liveDeviceTokens() : new Map();
    const b = reachBreakdown(built.recipients, isCustomer, deviceMap);
    return res.json({
      success: true,
      recipientCount: built.recipients.length,
      withPushToken: b.canPush,
      uninstalled: b.uninstalled,
      noToken: b.noToken,
      phones: b.tokens,
      skippedDeleted: built.skippedDeleted,
      skippedSegment: built.skippedSegment,
      truncated: built.truncated,
    });
  }));


  // ── Send — broadcast to all customers/astrologers, or a personal notification ──
  app.post('/api/admin/notifications/send', requireAdmin, h(async (req, res) => {
    const { audience, targetIds, title, body, segments } = req.body || {};
    const validAudiences = ['all_customers', 'all_astrologers', 'customer', 'astrologer'];
    if (!validAudiences.includes(audience)) {
      return res.status(400).json({ success: false, message: 'Invalid audience' });
    }
    if (!title || !body) {
      return res.status(400).json({ success: false, message: 'title and body are required' });
    }
    const isPersonal = audience === 'customer' || audience === 'astrologer';
    if (isPersonal && (!Array.isArray(targetIds) || !targetIds.length)) {
      return res.status(400).json({ success: false, message: 'targetIds is required for a personal notification' });
    }

    const recipientType = audience === 'astrologer' || audience === 'all_astrologers' ? 'astrologer' : 'customer';
    const table = recipientType === 'astrologer' ? 'astrologers' : 'customers';
    const type = isPersonal ? 'admin_personal' : 'admin_broadcast';

    // Resolve recipients: [{ id, fcm_token }], and display names for the history log.
    let recipients = [];
    let targetNames = [];
    // buildRecipients pages the read (a plain .select() silently stops at 1000 rows —
    // this table is about to cross that), skips soft-removed accounts, and applies the
    // segment filter for an untargeted customer broadcast.
    const extraCols = recipientType === 'astrologer' ? 'first_name, last_name' : 'name';
    const built = await buildRecipients(db, table, {
      targetIds: isPersonal ? targetIds : null,
      extraCols,
      segments: isPersonal ? null : segments,
    });
    recipients = built.recipients;
    if (isPersonal) {
      if (!recipients.length) return res.status(404).json({ success: false, message: 'No matching recipients found' });
      targetNames = recipients.map((d) => recipientType === 'astrologer'
        ? (`${d.first_name || ''} ${d.last_name || ''}`.trim() || 'Astrologer')
        : (d.name || 'Customer'));
    }

    if (!recipients.length) {
      return res.status(404).json({ success: false, message: 'No matching recipients found' });
    }

    // 1. Fan out one notifications row per recipient. The `notifications` table pre-dates
    // this feature — it identifies the recipient via astrologer_id OR customer_id (exactly
    // one set), not a recipient_type/recipient_id pair.
    const rows = recipients.map((r) => ({
      astrologer_id: recipientType === 'astrologer' ? r.id : null,
      customer_id: recipientType === 'customer' ? r.id : null,
      title,
      body,
      type,
    }));
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      const { error: insertErr } = await db.from('notifications').insert(rows.slice(i, i + INSERT_CHUNK));
      if (insertErr) throw insertErr;
    }

    // 2. Instant in-app push to anyone currently foregrounded (personal room per id).
    const io = app.locals.io;
    if (io) {
      recipients.forEach((r) => {
        io.to(r.id).emit('new_notification', { title, body, type, recipient_type: recipientType });
      });
    }

    // 3. Real FCM push (no-op until FIREBASE_SERVICE_ACCOUNT_JSON is configured).
    // title/body travel in `data`, NOT the top-level `notification` field — a notification-
    // block FCM message is auto-displayed by the OS using the manifest's default small icon
    // and skips our JS entirely (Android doesn't invoke setBackgroundMessageHandler at all for
    // notification+data messages while backgrounded). Sending data-only means every state
    // (foreground/background/killed) goes through our own handler, which sets the logo as the
    // notification's large icon — see PushNotification.js / Firebase.js on each app.
    const isCustomer = recipientType === 'customer';
    const deviceMap = isCustomer ? await liveDeviceTokens() : new Map();
    const reach = reachBreakdown(recipients, isCustomer, deviceMap);
    const tokens = [...new Set(recipients.flatMap((r) => tokensFor(r, isCustomer, deviceMap)))];
    const failureCodes = {};
    let successCount = 0;
    let failureCount = 0;
    const debugErrors = []; // TEMP diagnostic — remove once push delivery is confirmed working
    for (let i = 0; i < tokens.length; i += CHUNK_SIZE) {
      const chunk = tokens.slice(i, i + CHUNK_SIZE);
      const result = await sendPush(chunk, { data: { type, title, body }, confirmDeadNow: true });
      successCount += result.successCount || 0;
      failureCount += result.failureCount || 0;
      if (result.error) debugErrors.push(result.error);
      if (Array.isArray(result.responses)) {
        result.responses.forEach((r, idx) => {
          if (!r.success) {
            const code = String(r.error?.code || 'unknown').replace(/^messaging\//, '');
            failureCodes[code] = (failureCodes[code] || 0) + 1;
            if (debugErrors.length < 50) debugErrors.push(`token ${idx}: ${r.error?.code || r.error?.message || 'unknown error'}`);
          }
        });
      }
    }

    // Compact admin history log. target_id only makes sense for a single-person send;
    // for a multi-person personal send, target_name lists everyone instead.
    // Segment-filtered sends are recorded as `all_customers:qr,ads` so the history
    // says WHO was reached, not just "all customers". Same subsystem:audience
    // convention freeCallRoutes already writes (free_call_invite:all_not_booked).
    const loggedAudience = (!isPersonal && Array.isArray(segments) && segments.length)
      ? `${audience}:${segments.join(',')}`
      : audience;
    await db.from('notification_broadcasts').insert([{
      audience: loggedAudience,
      target_id: isPersonal && targetIds.length === 1 ? targetIds[0] : null,
      target_name: isPersonal ? targetNames.join(', ') : null,
      title,
      body,
      recipient_count: recipients.length,
      push_success: successCount,
      push_failure: failureCount,
    }]);

    return res.json({
      success: true,
      audience: loggedAudience,
      targetNames,
      skippedDeleted: built.skippedDeleted,
      skippedSegment: built.skippedSegment,
      truncated: built.truncated,
      recipientCount: recipients.length,
      pushSuccess: successCount,
      pushFailure: failureCount,
      phones: tokens.length,
      canPush: reach.canPush,
      uninstalled: reach.uninstalled,
      noToken: reach.noToken,
      failureCodes,
      pushReady: isPushReady(), // TEMP diagnostic
      pushDebug: getPushDebugInfo(), // TEMP diagnostic
      debugErrors, // TEMP diagnostic
    });
  }));

  // ── History — admin-facing log of past sends ────────────────────────────────
  app.get('/api/admin/notifications/history', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('notification_broadcasts')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  console.log('[notifications] routes registered under /api/admin/notifications');
};
