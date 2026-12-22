require('dotenv').config();
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { cleanAstrologerProfile } = require('./src/profileText');
const { createOtpGuard, lockedMessage: otpLockedMessage, clientIp: otpClientIp } = require('./src/otpGuard');
const { rateLimit: otpRateLimit } = require('express-rate-limit');
const { sendPush, clearAppRemovedMark } = require('./src/push');
// Records failures that endpoints deliberately swallow, so a silent mass
// outage still reaches Sentry and /health. See src/degradation.js.
const { noteReadFailure, getDegradation } = require('./src/degradation');
// Rides out transient network blips to Supabase's gateway (observed Cloudflare
// 522/525 against gateway.supabase.co, 2026-10-06/07 — see the module for why
// this isn't a Supabase-side or connection-pool issue). Used where handing out
// a broken response is worse than a 400ms wait — see mobile-otp-verify.
const { withSupabaseRetry } = require('./src/supabaseRetry');
// Tolerant phone->account resolution. A JWT minted before the Aug-2026 phone
// normalization carries a raw claim that no longer exact-matches the migrated
// customers.mobile column; see src/customerLookup.js for the full failure mode.
const { findCustomerByPhone, findAstrologerByPhone, isDeletedCustomer } = require('./src/customerLookup');
const { isUuid } = require('./src/pgrstFilter');
const imageUrl = require('./src/imageUrl');
const originalPrice = require('./src/originalPrice');
// iOS PushKit/CallKit ring for the vendor app. Degrades to a logged no-op when APNs
// credentials are absent, so this require is safe on an unconfigured deployment.
const { sendVoipPush, isVoipReady } = require('./src/voipPush');
const { computeAstrologerMetrics } = require('./src/astrologerMetrics');
const { logError, installStreamErrorGuards } = require('./src/errorLogger');
const { checkAstrologerBusy, buildBusyMap, checkCustomerBusy } = require('./src/busyStatus');
const livePause = require('./src/livePause');
const liveExtras = require('./src/liveExtras');
const { notifyWaitlistIfFree } = require('./src/waitlist');
const { initSentry } = require('./src/sentry');
const razorpay = require('./src/razorpay');
const rechargeOffer = require('./src/rechargeOffer');
// Every rupee moves through this module — see src/wallet.js for why.
const wallet = require('./src/wallet');
const walletRecharge = require('./src/walletRecharge');
// Per-device astrologer sign-in state. Signing out on one device must not sign
// the astrologer out on another — see sql/vendor_devices.sql.
const vendorDevices = require('./src/vendorDevices');
// Where a signup came from (offline QR poster / Google Ads / organic). See
// src/acquisition.js for the `qr_` naming rule that keeps those channels apart.
const acquisition = require('./src/acquisition');
// Which platform a request came from, whitelisted. Shared with vendorDevices so the
// customer and astrologer sides cannot drift — see src/devicePlatform.js for why an
// ABSENT platform must never be recorded as 'unknown'.
const { normalizePlatform } = require('./src/devicePlatform');
const audienceRules = require('./src/audience');
const customerModeration = require('./src/customerModeration');
const liveModeration = require('./src/liveModeration');
const contactLeak = require('./src/contactLeakRoutes');
const contactLeakDetector = require('./src/contactLeakDetector');
// Replays a chat photo's crop / rotation / drawing / captions with sharp. Committed
// in the SAME change as the route below — a require at module scope that resolves to
// a file not in the repository throws MODULE_NOT_FOUND before Express ever listens,
// which took production down in full on 2026-10-12 (see b8adb29).
const chatImageComposer = require('./src/chatImageComposer');
const offerGuard = require('./src/offerGuard');
const welcomePromise = require('./src/welcomePromise');
const debtGuard = require('./src/debtGuard');
// iOS-only currency for the App Store's In-App Purchase requirement. Used by the
// gift path below; never by consultations or remedy orders, which are exempt.
const coins = require('./src/coins');

// What the app ADVERTISES for a referral ("Get ₹50 per friend"). This is display
// only — the amount actually credited comes from referrals.reward_amount on the
// row itself, set by that column's DEFAULT when the referral is created.
// MUST match the default in sql/referral_reward_50.sql, or the app promises one
// figure and pays another.
const REFERRAL_REWARD_AMOUNT = 50;
const smsProviders = require('./src/smsProviders');
const { TtlCache } = require('./src/ttlCache');
const { rankAstrologers } = require('./src/astrologerRanking');
const { contentCache } = require('./src/contentCache');
const { chunkIds, pagedSelect } = require('./src/pagedSelect');
const sessionFolding = require('./src/sessionFolding');
const { createLiveAartiPoller } = require('./src/liveAarti');
const { startAstrologerFanout } = require('./src/astrologerFanout');
const { startTableFanout } = require('./src/tableFanout');
const { applyHttpHardening } = require('./src/httpHardening');

// No-op until SENTRY_DSN is set in the environment — see MD files/deployment-and-releases.md.
initSentry();

// Last-resort capture so unexpected errors are visible to the bug-scanning
// agent instead of only scrolling past in console output. Neither handler
// changes existing crash/restart behavior — errors are logged, not swallowed
// into a process.exit() that wasn't there before.
// Must run before anything can log: without it, an EPIPE on stdout/stderr
// becomes an uncaughtException, whose handler logs, which writes to stdout,
// which throws EPIPE again — the loop that produced a 26 GB errors.log.
installStreamErrorGuards();

process.on('uncaughtException', (err) => logError('uncaughtException', err));
process.on('unhandledRejection', (reason) => logError('unhandledRejection', reason instanceof Error ? reason : new Error(String(reason))));

// Falls back to the real project URL if unset — matches src/wallet.js's
// pattern. This ALSO means a local dev override (SUPABASE_URL set before
// `node index.js` starts) now actually takes effect here, not just in
// wallet.js — previously this was hardcoded, so every supabase/supabaseService
// call silently kept hitting production regardless of any local override.
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_iLfw8Co1PiXDyYJZvzCRKw_5hQBKn_O';

// This process runs on our own trusted VPS, so every query it makes should go out
// as the service role — the anon key exists for the two apps, not for us. Using it
// here was the thing blocking anon privileges from being tightened at all: any
// REVOKE aimed at a malicious client also hit our own backend. See
// sql/hardening_02_access_control.sql STEP 1. The anon client is kept only as a
// boot-time fallback so a missing env var degrades to today's behaviour rather
// than taking the API down.
const supabaseAnon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.warn(
    '[startup] SUPABASE_SERVICE_ROLE_KEY is not set — falling back to the anon key. ' +
    'Anon privileges cannot be locked down while this is the case.',
  );
}
const supabase = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  : supabaseAnon;

// Kept as a distinct name because ~40 call sites already reference it for
// server-trusted writes; it is now the same client as `supabase` above.
const supabaseService = supabase;

// ─────────────────────────────────────────────────────────────────────────────
// Astrologer formatting — single source of truth for what the customer app sees.
// Reconciles the column names the vendor app actually writes:
//   - profile picture: EditProfile writes `profile_image` (base64); legacy `profile_pic_url`
//   - languages: Registration writes `languages`, EditProfile writes `language`
//   - category/specialties: Registration writes `specialties` as an ARRAY OF category UUIDs
//     (from the `categories` table) — we resolve those to names + expose categoryIds.
// ─────────────────────────────────────────────────────────────────────────────
// Exactly the columns formatAstrologer + astrologerVisibleToCustomers read.
// SELECT * was pulling every column including bank details and admin_notes,
// which the customer app has no business receiving and which bloat the row.
const ASTROLOGER_LIST_COLUMNS = [
  'id', 'first_name', 'last_name', 'email', 'gender', 'experience',
  // NOTE: `languages` and `profile_pic_url` only. formatAstrologer also reads
  // `astro.language` and astrologerProfileComplete reads `row.profile_image`,
  // but neither column exists on this table — they are legacy fallbacks that
  // always evaluate undefined. Naming them here would make PostgREST 400.
  'languages', 'specialties', 'bio', 'profile_pic_url',
  'call_charge_per_minute', 'chat_charge_per_minute', 'video_charge_per_minute',
  'audio_price', 'chat_price', 'video_price',
  'is_call_enabled', 'is_chat_enabled', 'is_video_call_enabled',
  'is_available', 'is_online', 'is_live',
  'average_rating', 'total_reviews',
  'approval_status', 'is_suspended', 'badge',
  // Test / App Review accounts (sql/astrologer_hidden_from_customers.sql). Must be
  // selected: astrologerVisibleToCustomers treats a missing value as visible.
  'hidden_from_customers',
].join(', ');

// `logged_out_at` is kept OUT of the list above and probed for instead.
//
// Naming a column that does not exist makes PostgREST answer 400 — see the note
// in the array. So hardcoding it would mean that deploying this backend before
// running sql/astrologer_logout_tracking.sql 400s BOTH /api/astrologers and
// /liveAstrologers, i.e. every astrologer list in the customer app goes blank.
// Probing once and latching the answer makes deploy order irrelevant, which is
// the standing rule for this codebase (same posture as src/wallet.js and
// orderRoutes' dedupeAvailable).
//
// Latches per process: once the migration is applied, restart the backend to pick
// the column up. Until then astrologers simply never read as signed out, which is
// the pre-existing behaviour.
let loggedOutColumnAvailable = null;
// Same probe-and-latch for the display-only original prices
// (sql/astrologer_original_prices.sql), so deploying before that migration leaves
// the lists working with no strike rather than 400ing every one of them.
let originalPriceColumnsAvailable = null;

async function astrologerListColumns() {
  if (originalPriceColumnsAvailable === null) {
    const { error } = await supabase.from('astrologers').select(originalPrice.COLUMNS.join(', ')).limit(1);
    originalPriceColumnsAvailable = !error;
    if (error) {
      console.warn('[astrologers] original price columns missing, no strike prices until '
        + `sql/astrologer_original_prices.sql is applied and the backend restarts. (${error.message})`);
    }
  }
  const extra = originalPriceColumnsAvailable ? `, ${originalPrice.COLUMNS.join(', ')}` : '';
  if (loggedOutColumnAvailable === null) {
    const { error } = await supabase.from('astrologers').select('logged_out_at').limit(1);
    loggedOutColumnAvailable = !error;
    if (error) {
      console.warn(
        '[astrologers] logged_out_at column missing — signed-out astrologers will keep '
        + 'showing as reachable. Run sql/astrologer_logout_tracking.sql, then restart. '
        + `(${error.message})`,
      );
    }
  }
  return (loggedOutColumnAvailable
    ? `${ASTROLOGER_LIST_COLUMNS}, logged_out_at`
    : ASTROLOGER_LIST_COLUMNS) + extra;
}

// 10s is a deliberate trade: availability can lag by up to that, but a stale
// list cannot cause an incorrect call because /api/call/initiate re-checks busy
// state and 409s. See src/ttlCache.js.
const astrologerListCache = new TtlCache({ ttlMs: 10_000, maxEntries: 50 });

async function buildCategoryMap() {
  try {
    const { data } = await supabase.from('categories').select('id, name');
    const map = {};
    (data || []).forEach((c) => { map[c.id] = c.name; });
    return map;
  } catch (_) {
    return {};
  }
}

/**
 * Rewrite a Supabase Storage image URL to its resized/re-encoded variant.
 *
 * Kept as a named local for the call sites that already use it; the rewrite and
 * the reasoning behind every parameter now live in src/imageUrl.js, which is
 * shared with the other surfaces that were serving full-resolution originals and
 * blew the egress quota on 2026-10-19.
 */
function thumbnailUrl(url, width = imageUrl.WIDTH.AVATAR) {
  return imageUrl.transformedUrl(url, width);
}

function formatAstrologer(astro, index, categoryMap = {}, busyMap = {}, deviceSet = null) {
  const rawCats = Array.isArray(astro.specialties)
    ? astro.specialties
    : (astro.specialties ? [astro.specialties] : []);
  const catNames = rawCats.map((s) => categoryMap[s] || s).filter(Boolean);
  const languages = astro.languages || astro.language || ['Hindi', 'English'];

  return {
    _id: astro.id,
    userId: astro.id, // real Supabase UUID — must match vendor's astroId
    name: `${astro.first_name || ''} ${astro.last_name || ''}`.trim() || 'Astrologer',
    email: astro.email || '',
    gender: astro.gender || '',
    // profile_pic_url is normally a Supabase Storage URL, but some legacy rows (written
    // before EditProfile.js switched to uploading via /api/upload-image) have a raw
    // base64 data-URI sitting directly in this column. Serving that in list responses
    // (potentially dozens of astrologers per request) bloats the payload to several MB
    // and causes "Network Error" on slower connections/devices — so a data: value is
    // never trusted here, even if the one-time backfill (scripts/backfillAstrologerImages.js)
    // hasn't reached this row yet.
    profileImage: (astro.profile_pic_url && !astro.profile_pic_url.startsWith('data:'))
      ? thumbnailUrl(astro.profile_pic_url)
      : `https://backend.astrowani.com/public/images/astro${(index % 4) + 1}.png`,
    chargePerMinute: astro.call_charge_per_minute || 15,
    pricing: astro.call_charge_per_minute || 15,
    chatPrice: astro.chat_charge_per_minute || 0,
    videoPrice: astro.video_charge_per_minute || 0,
    // DISPLAY ONLY: admin-set "was" prices, struck through beside the three prices
    // above. null unless HIGHER than the live rate, decided here at read time
    // (src/originalPrice.js). Nothing that charges money reads these.
    ...originalPrice.originalPriceFields(astro),
    isFree: false,
    // Service-toggle flags — drive per-card button visibility
    isChatEnabled: astro.is_chat_enabled === true,
    isCallEnabled: astro.is_call_enabled === true,
    isVideoEnabled: astro.is_video_call_enabled === true,
    isAvailable: astro.is_available === true,
    // Master online/offline switch — independent of is_available (GO LIVE) and the
    // per-service toggles above. null/undefined (pre-migration rows) treated as online.
    isOnline: astro.is_online !== false,
    // Signed out of the vendor app entirely: nothing can reach them, and unlike
    // is_online this is not something they chose to advertise. Shown as
    // "Unavailable" rather than "Offline" — see sql/astrologer_logout_tracking.sql.
    // A pre-migration row has no such column, so undefined reads as logged in.
    // A device row PROVES signed in. The ABSENCE of one proves nothing — installed
    // vendor builds send no deviceId and never will — so it falls back to the legacy
    // flag rather than hiding someone. Reading "no rows" as signed-out would make
    // every astrologer on an old build vanish the moment this deploys.
    isLoggedOut: deviceSet && deviceSet.has(astro.id) ? false : !!astro.logged_out_at,
    // The single "can this person be reached at all" answer, derived HERE so the
    // five card surfaces in the customer app do not each re-implement the rule and
    // drift apart. True when they switched themselves offline, OR when all three
    // services are off — an astrologer with nothing enabled is offline in every
    // sense that matters to a customer, and one unified pill reads better than
    // three separate red "Unavailable" buttons saying the same thing.
    isOffline: astro.is_online === false
      || (astro.is_chat_enabled !== true
        && astro.is_call_enabled !== true
        && astro.is_video_call_enabled !== true),
    // Busy = already in an active session or an unanswered pending request with someone
    // else. Independent of the toggles above (a fully-enabled astrologer can still be busy).
    isBusy: busyMap[astro.id]?.isBusy === true,
    busySince: busyMap[astro.id]?.busySince || null,
    // 'session' = an active/pending chat or call, 'hold' = reserved after a free call,
    // 'live' = broadcasting, only while app_settings.live_consultations_enabled is off.
    busyReason: busyMap[astro.id]?.reason || null,
    // Broadcasting right now. With live consultations on, a live astrologer is not busy:
    // they can be chatted with or called, and accepting pauses the stream (busyStatus.js).
    // liveSessionId opens LiveViewerScreen.
    isLive: busyMap[astro.id]?.isLive === true,
    liveSessionId: busyMap[astro.id]?.liveSessionId || null,
    // Category/specialty — resolved names for display + ids for filtering
    specialties: catNames.length ? catNames.map((n) => ({ name: n })) : [{ name: 'Vedic Astrology' }],
    categoryIds: rawCats,
    categoryNames: catNames,
    experience: astro.experience || 5,
    language: Array.isArray(languages) ? languages : [languages],
    // Real, computed values (see recomputeAstrologerRating). 0 / 0 for a new astrologer
    // with no reviews — the app shows an empty 5-star outline + "New".
    rating: Number(astro.average_rating) || 0,
    totalReviews: astro.total_reviews || 0,
    bio: astro.bio || '',
    // Admin-assigned recognition badge — 'verified' | 'celebrity' | 'top_rated' | null.
    // Set only from astrowani-admin's Astrologers page; astrologers cannot self-assign it.
    badgeType: astro.badge || null,
  };
}

// Recomputes an astrologer's cached average_rating + total_reviews from their
// non-hidden reviews. Called after any review insert/update/delete/hide so the
// list/profile endpoints can read the aggregate without a per-row join.
async function recomputeAstrologerRating(astrologerId) {
  try {
    // Aggregate in SQL instead of pulling every review row into Node — a
    // popular astrologer's full review history no longer has to cross the
    // wire just to compute an average. Falls back to the old full-fetch
    // behavior if the RPC isn't installed yet (see sql/hardening_05_identity_and_review_indexes.sql).
    const { data: rpcRows, error: rpcError } = await supabaseService
      .rpc('astrologer_review_stats', { p_astrologer_id: astrologerId });
    let avg;
    let total;
    if (!rpcError && rpcRows && rpcRows.length) {
      avg = Math.round((Number(rpcRows[0].avg_rating) || 0) * 10) / 10;
      total = Number(rpcRows[0].review_count) || 0;
    } else {
      const { data: rows } = await supabaseService
        .from('reviews')
        .select('rating')
        .eq('astrologer_id', astrologerId)
        .eq('is_hidden', false);
      const list = rows || [];
      total = list.length;
      avg = total
        ? Math.round((list.reduce((s, r) => s + (Number(r.rating) || 0), 0) / total) * 10) / 10
        : 0;
    }
    await supabaseService
      .from('astrologers')
      .update({ average_rating: avg, total_reviews: total })
      .eq('id', astrologerId);
    return { averageRating: avg, totalReviews: total };
  } catch (e) {
    console.error('[reviews] recompute error:', e.message);
    return null;
  }
}

const axios = require('axios');

const app = express();
const http = require('http');
const { Server } = require('socket.io');

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 5000,
});
// Exposed so route modules (e.g. src/notificationRoutes.js) can emit to a user's
// personal room without needing io threaded through as a constructor argument —
// same app.locals convention already used for endLiveSession below.
app.locals.io = io;
liveExtras.init(io);
liveExtras.startScheduleWorker();

const sessionManager = require('./src/sessionManager'); // Import the SessionManager
// The free-call routes end a session when a customer declines an incoming free
// call, and terminateSession is the only thing that also notifies both parties
// and clears the astrologer's busy state. Same app.locals convention as io above.
// Must sit AFTER the require: this is a const, so assigning it earlier is a TDZ
// ReferenceError that would take the whole server down at boot.
app.locals.sessionManager = sessionManager;

// SECURITY (2026-08-08 — see MD files/security-audit-2026-08-08.md): join_room(userId) used
// to trust the client-supplied id with zero verification — anyone who obtained/guessed a
// customer or astrologer UUID could join that user's personal room and silently eavesdrop on
// their incoming_call/call_accepted/session_ended/new_notification/new_chat_message events.
// Every join now requires the same JWT used for HTTP auth; the claimed id is only used for
// logging a mismatch, never trusted for the actual socket.join().
async function resolveSocketIdentity(token) {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.astroId || decoded.vendorId || decoded.role === 'astrologer') {
      return decoded.astroId || decoded.vendorId || decoded.id || null;
    }
    // Customer token — reconcile by phone the same way resolveCustomerFromReq does, since
    // older tokens can carry a stale user_<timestamp> id instead of the real UUID.
    let id = decoded.userId || decoded.id || null;
    if (decoded.phone) {
      // Tolerant of legacy JWT phone formats — see src/customerLookup.js.
      const row = await findCustomerByPhone(supabaseService, decoded.phone, 'id');
      if (row) id = row.id;
    }
    return id;
  } catch (_) {
    return null;
  }
}

// MONEY-LEAK GUARD (2026-08-14): if a participant's app is fully killed (not just
// backgrounded) mid-session, their socket disconnects and — previously — nothing at all
// happened server-side. sessionManager's 30s billing poll doesn't check connectivity, so
// billing kept running indefinitely against a customer's wallet with no app left alive to
// even show them the "still connected" notification, and the other party's screen never
// got a session_ended signal either. Grace period tolerates a real reconnect (brief
// network drop, quick background-then-resume — the client re-emits join_session on every
// socket reconnect, see VoiceCallScreen.tsx/VideoCallScreen.tsx/ChatSessionScreen.js);
// only a participant that never comes back within it gets the session force-ended, on
// both sides, via the same terminateSession() used by every other end-of-call path.
// 30s (owner's decision 2026-10-02, was 2 min, and 25s before that). THE TRADE-OFF IS REAL
// AND WAS HIT BEFORE: a phone lock or app switch drops the socket for ~40-60s, so a customer
// who takes an incoming call mid-reading now returns to a closed session and must start — and
// pay for — a new one. That is precisely why this was raised to 2 min. Recorded here so the
// next person does not "fix" it blind.
//
// It is NOT the anti-abuse control. SERVICE_PRESENCE_GRACE_MS below is: it refuses to carry a
// disconnected participant's messages after 20s, so the free-consultation loop (drop the
// websocket, keep chatting over HTTP, let the session die, open a new one) yields nothing at
// all. Nothing is served or billed during this window either way.
const SESSION_ABANDON_GRACE_MS = 30 * 1000;

// THE ANTI-ABUSE CONTROL. How long after a participant leaves the session room the server will
// still carry their messages.
//
// Chat send is HTTP (POST /api/chat/message) while BILLING presence is a websocket room — two
// different signals for "is this person here". That mismatch is both the exploit (keep HTTP,
// kill the websocket, consult for free in 30-second slices) and the reason the 2026-10-01
// regression cost a whole evening silently: service kept working perfectly while billing had
// already stopped. Gating both on the same signal means a presence bug now breaks the chat
// loudly within 20s instead of quietly draining money.
//
// The rule: if you cannot be billed, you cannot be served. The decision itself lives in
// src/servicePresence.js so it can be tested without booting this file (which would start
// sessionManager's billing worker against the production database).
const { mayBeServed } = require('./src/servicePresence');

// `${sessionId}:${participantId}` -> ms when they were last seen in the session room.
const lastPresentInSession = new Map();
function markPresentInSession(sessionId, participantId) {
  if (sessionId && participantId) lastPresentInSession.set(`${sessionId}:${participantId}`, Date.now());
}
// Bounded: entries are only read inside the grace, so anything far older is dead weight.
setInterval(() => {
  const cutoff = Date.now() - (30 * 60 * 1000);
  for (const [k, v] of lastPresentInSession) if (v < cutoff) lastPresentInSession.delete(k);
}, 10 * 60 * 1000).unref();

/**
 * May this sender's message still be carried? True while they are in the session room, and for
 * SERVICE_PRESENCE_GRACE_MS after they left it, so an ordinary blip never bounces a message.
 *
 * Fails OPEN on our own error: a chat that is genuinely connected must not break because a
 * presence lookup threw. Billing stays independently gated by bothParticipantsPresent(), so
 * failing open here can never cause an unbilled session to be charged for.
 */
async function senderMayBeServed(sessionId, senderId, startedAt) {
  try {
    const live = await io.in(sessionId).fetchSockets();
    if (live.some((sk) => String(sk.data?.participantId || '') === String(senderId))) {
      markPresentInSession(sessionId, senderId);
      return true;
    }
  } catch (e) {
    console.error(`[chat] presence lookup failed for ${sessionId}: ${e.message} — carrying the message.`);
    return true;
  }
  return mayBeServed({
    inRoom: false,
    lastSeenMs: lastPresentInSession.get(`${sessionId}:${senderId}`) || 0,
    startedAt,
  });
}
const pendingSessionTerminations = new Map(); // "sessionId:participantId" -> Timeout

function cancelPendingSessionTermination(sessionId, participantId) {
  const key = `${sessionId}:${participantId}`;
  const timer = pendingSessionTerminations.get(key);
  if (timer) {
    clearTimeout(timer);
    pendingSessionTerminations.delete(key);
    console.log(`[socket] ${participantId} rejoined session ${sessionId} within grace period — termination cancelled`);
  }
}

function scheduleSessionAbandonCheck(sessionId, participantId, isVendor) {
  const key = `${sessionId}:${participantId}`;
  if (pendingSessionTerminations.has(key)) return; // already scheduled — e.g. duplicate disconnect events
  // An astrologer whose app was sent to the background (not closed) gets the longer
  // background window (sessionManager keeps billing during it). An astrologer whose
  // socket just dropped (network blip) gets the 5-minute allowance too — product rule:
  // a consultation must not die because the astrologer's connection hiccuped. Only the
  // CUSTOMER's disappearance gets the shorter 2-minute guard.
  const graceMs = sessionManager.isVendorBackground(sessionId, participantId)
    ? sessionManager.constructor.VENDOR_BACKGROUND_GRACE_MS
    : isVendor
      ? sessionManager.constructor.VENDOR_ABSENT_GRACE_MS
      : SESSION_ABANDON_GRACE_MS;
  const timer = setTimeout(async () => {
    pendingSessionTerminations.delete(key);
    try {
      const { data: session } = await supabaseService
        .from('chat_sessions')
        .select('id, is_active')
        .eq('id', sessionId)
        .maybeSingle();
      if (!session || !session.is_active) return; // already ended some other way — nothing to do

      // LAST LOOK BEFORE KILLING A LIVE CONSULTATION (2026-10-01).
      //
      // Until now this timer fired on nothing but "the session is still active", trusting
      // cancelPendingSessionTermination() to have been called if the participant came back.
      // That trust is misplaced twice over: (1) a dead socket's disconnect can be processed
      // AFTER the replacement socket has already joined, so the cancel runs before there is
      // anything to cancel and the doomed timer is then unstoppable; and (2) any client bug
      // that stops re-emitting join_session - exactly the sessionRoom.js regression that cost
      // 12 consecutive unbilled consultations on 2026-10-01 - reaches this line with the app
      // alive and both people mid-conversation.
      //
      // So ask the room directly instead of inferring. This does NOT weaken the money-leak
      // guard: billing is gated separately and continuously by bothParticipantsPresent(), so
      // a participant who is genuinely gone still gets no minute charged. It only stops this
      // timer ending a session for someone who is demonstrably still here. If the check
      // itself fails we skip the kill rather than guess - the presence grace in
      // sessionManager ends a truly abandoned session anyway.
      try {
        const live = await io.in(sessionId).fetchSockets();
        if (live.some((s) => String(s.data?.participantId || '') === String(participantId))) {
          console.log(`[socket] ${participantId} is back in session ${sessionId} - abandon check cancelled.`);
          return;
        }
      } catch (e) {
        console.error(`[socket] abandon presence re-check failed for ${sessionId}: ${e.message} - not ending the session.`);
        return;
      }

      console.warn(`[socket] Participant ${participantId} did not reconnect to session ${sessionId} within ${graceMs}ms — force-ending session (money-leak guard).`);
      await sessionManager.terminateSession(sessionId, 'Participant disconnected (app closed or lost connection)');
    } catch (e) {
      console.error('[socket] abandon-check error:', e.message);
    }
  }, graceMs);
  pendingSessionTerminations.set(key, timer);
}

io.on('connection', (socket) => {
  console.log('A user connected via Socket.io:', socket.id);
  // Live reactions, pins, mutes, slow mode (src/liveExtras.js).
  liveExtras.registerLiveSocket(io, socket);

  // deviceId is OPTIONAL and second so every existing caller — and every installed
  // build that emits join_room with one argument — keeps working unchanged.
  socket.on('join_room', async (userId, deviceId) => {
    const realId = await resolveSocketIdentity(socket.handshake.auth && socket.handshake.auth.token);
    if (!realId) {
      console.warn(`[socket] join_room rejected for claimed id ${userId} — missing/invalid auth token`);
      return;
    }
    if (String(realId) !== String(userId)) {
      console.warn(`[socket] join_room: claimed id ${userId} did not match verified id ${realId} — joining the verified room only`);
    }
    socket.join(realId);

    // A SECOND, device-scoped room. The account room above still exists and still
    // receives everything every device should see (notifications, badges, prompts);
    // this one carries what must reach exactly ONE handset — the ring, and the
    // forced sign-out when another device takes the account over.
    //
    // Without this the per-device model was database-only: pushTargetFor targeted
    // one device for FCM while io.to(astroId) rang all of them, so a foregrounded
    // second device rang for calls it could never be handed. Measured 2026-09-10.
    if (deviceId) {
      socket.data.deviceId = String(deviceId);
      socket.join(vendorDevices.deviceRoom(realId, deviceId));
    }
    console.log(`User ${realId} joined their personal room (verified)${deviceId ? ` + device ${String(deviceId).slice(0, 8)}…` : ''}.`);
  });

  // SECURITY (2026-08-08 — see MD files/security-audit-2026-08-08.md, "chat room-membership
  // injection"): previously any authenticated (or unauthenticated) socket could join ANY
  // session's room by guessing/enumerating its sessionId, and — combined with
  // /api/chat/message's lack of a matching check — could inject a message into a session
  // they are not part of, or silently eavesdrop on its live message/signaling events. Both
  // sides of this are now closed: joining requires a verified identity that is actually
  // caller_id or vendor_id on the session row.
  // `ack` is an OPTIONAL Socket.io acknowledgement callback, and it is what makes a failed
  // join recoverable. Until 2026-09-30 every failure below was a silent `return`: the client
  // believed it was in the session room, the room contained nobody, and the vendor's
  // `webrtc_ready` (emitted every 2s to `socket.to(sessionId)`) reached no one — so the
  // customer sat on "Ringing…" for the full countdown and the call never connected, with
  // nothing anywhere saying why. Two DB round trips happen below (identity, then the session
  // row), either of which can lose a race with the caller's own navigation or just be slow,
  // and NOTHING retried. Clients now retry until this acks (see joinSessionWithRetry in both
  // apps). Old builds that pass no callback keep working exactly as before.
  socket.on('join_session', async (sessionId, ack) => {
    const reply = (payload) => {
      if (typeof ack === 'function') { try { ack(payload); } catch (_) {} }
      // Also emitted as an event, so a client that cannot use acks (or whose ack was lost
      // with the socket) still learns the outcome.
      socket.emit(payload.ok ? 'session_joined' : 'session_join_failed', { sessionId, ...payload });
    };
    if (!sessionId) { reply({ ok: false, reason: 'no_session_id', retry: false }); return; }
    const realId = await resolveSocketIdentity(socket.handshake.auth && socket.handshake.auth.token);
    if (!realId) {
      console.warn(`[socket] join_session rejected for ${sessionId} — missing/invalid auth token`);
      reply({ ok: false, reason: 'unauthenticated', retry: false });
      return;
    }
    const { data: sessionRow } = await supabaseService
      .from('chat_sessions').select('id, caller_id, vendor_id, ended_at').eq('id', sessionId).maybeSingle();
    if (!sessionRow) {
      // The session row may genuinely not exist YET — the customer can reach its call screen
      // from the Realtime backup path a moment before the insert is visible to this read.
      // Worth retrying, unlike a real authorization failure.
      console.warn(`[socket] join_session deferred — session ${sessionId} not found yet`);
      reply({ ok: false, reason: 'session_not_found', retry: true });
      return;
    }
    if (String(sessionRow.caller_id) !== String(realId) && String(sessionRow.vendor_id) !== String(realId)) {
      console.warn(`[socket] join_session rejected — ${realId} is not a participant of session ${sessionId}`);
      reply({ ok: false, reason: 'not_a_participant', retry: false });
      return;
    }
    // The other side may have ended this session while THIS device was offline (network cut,
    // phone locked): the session_ended broadcast reached nobody, and on reconnect the client
    // just re-joins the room — so its screen sat on a dead call with the timer still running
    // (seen 2026-09-24: astrologer stuck on a video call for a minute after the customer
    // ended it). Tell a late joiner the session is already over.
    if (sessionRow.ended_at) {
      socket.emit('session_ended', { sessionId, reason: 'Session already ended' });
      reply({ ok: false, reason: 'session_ended', retry: false });
      return;
    }
    socket.join(sessionId);
    reply({ ok: true });
    console.log(`Socket ${socket.id} joined session room: ${sessionId} (verified participant ${realId})`);

    // Track for the disconnect handler below, and cancel any abandon-check already
    // running for this exact participant+session (a reconnect within the grace period).
    socket.data.sessionId = sessionId;
    socket.data.participantId = realId;
    socket.data.isVendorParticipant = String(sessionRow.vendor_id) === String(realId);
    markPresentInSession(sessionId, realId);
    // Clear the other side's warning straight away — same reasoning as the disconnect emit.
    try {
      socket.to(sessionId).emit('participant_back', {
        sessionId,
        role: String(sessionRow.vendor_id) === String(realId) ? 'vendor' : 'caller',
      });
    } catch (_) {}
    cancelPendingSessionTermination(sessionId, realId);
  });

  // The ASTROLOGER app reports going to the background (pressed Home / switched apps)
  // and coming back mid-session. While in the background the session stays open (and
  // keeps billing) for SessionManager.VENDOR_BACKGROUND_GRACE_MS, instead of being ended
  // 45s after the phone drops the app's connection. Only the session's own astrologer
  // is accepted.
  socket.on('session_app_state', async (data) => {
    const sessionId = data && data.sessionId;
    const state = data && data.state;
    if (!sessionId || (state !== 'background' && state !== 'active')) return;
    try {
      // Identity from the verified token, not socket.data: this event can arrive before
      // an async join_session on the same socket has finished (e.g. right after a
      // reconnect), and a dropped 'active' would leave billing paused and end the chat.
      const realId = await resolveSocketIdentity(socket.handshake.auth && socket.handshake.auth.token);
      if (!realId) return;
      const { data: row } = await supabaseService
        .from('chat_sessions').select('vendor_id, is_active').eq('id', sessionId).maybeSingle();
      if (!row || !row.is_active) return;
      if (String(row.vendor_id) !== String(realId)) return;
      sessionManager.setVendorBackground(sessionId, row.vendor_id, state === 'background');
    } catch (e) {
      console.error('[socket] session_app_state error:', e.message);
    }
  });

  const getSocketActor = async () => {
    if (socket.data?.userId) return socket.data.userId;
    const authId = await resolveSocketIdentity(socket.handshake.auth && socket.handshake.auth.token);
    if (authId) socket.data.userId = authId;
    return authId;
  };

  // ── Relay authorisation (security audit 2026-11-13) ─────────────────────────
  // The relays below used to forward whatever a socket sent into whichever room it
  // named. Socket.io lets a socket emit TO a room it is not in, so a connection with no
  // login at all could push webrtc_offer / ICE into any call, and any logged-in user
  // could tell any customer "your call was accepted" or ring any astrologer. Proven
  // live with the store-reviewer accounts before this change.

  // Is this socket a verified participant of `sessionId`? The fast path is membership
  // of the room, which only the verified join_session grants. The slow path covers the
  // normal race at call start (a relay arriving before join_session has acked): the
  // same participant check against chat_sessions, then the socket is joined so the
  // next event takes the fast path. Results are cached per socket, so a flood of
  // relays costs one query, not one each.
  const sessionAccess = new Map(); // sessionId -> Promise<boolean>
  const isSessionMember = (sessionId) => {
    const sid = String(sessionId || '');
    if (!sid) return Promise.resolve(false);
    if (socket.rooms.has(sid) && sid !== String(socket.data?.userId || '')) return Promise.resolve(true);
    if (!isUuid(sid)) return Promise.resolve(false);
    if (!sessionAccess.has(sid)) {
      sessionAccess.set(sid, (async () => {
        try {
          const actor = await getSocketActor();
          if (!actor) return false;
          const { data: row } = await supabaseService.from('chat_sessions')
            .select('caller_id, vendor_id, ended_at').eq('id', sid).maybeSingle();
          const ok = !!row && !row.ended_at
            && (String(row.caller_id) === String(actor) || String(row.vendor_id) === String(actor));
          if (ok) socket.join(sid);
          else sessionAccess.delete(sid); // a row not visible yet may be visible next time
          return ok;
        } catch (_) {
          sessionAccess.delete(sid);
          return false;
        }
      })());
    }
    return sessionAccess.get(sid);
  };

  // Does the customer have a real, recent request to this astrologer? A call/chat
  // request row is what links the two; without one there is nothing for either side to
  // accept, reject, cancel or ring. 30 minutes covers a 5-minute ring plus a slow accept.
  const REQUEST_LINK_WINDOW_MS = 30 * 60 * 1000;
  const hasRecentRequest = async (customerId, astrologerId) => {
    if (!isUuid(String(customerId || '')) || !isUuid(String(astrologerId || ''))) return false;
    const since = new Date(Date.now() - REQUEST_LINK_WINDOW_MS).toISOString();
    try {
      const [calls, chats] = await Promise.all([
        supabaseService.from('call_requests').select('id').eq('customer_id', customerId)
          .eq('astrologer_id', astrologerId).gte('created_at', since).limit(1),
        supabaseService.from('chat_requests').select('id').eq('caller_id', customerId)
          .eq('receiver_id', astrologerId).gte('created_at', since).limit(1),
      ]);
      return !!((calls.data && calls.data.length) || (chats.data && chats.data.length));
    } catch (_) {
      return false;
    }
  };

  socket.on('initiate_call', async (data) => {
    if (!data || !data.astrologer_id) return;
    const actorId = await getSocketActor();
    if (!actorId) {
      console.warn(`[socket] unauthenticated initiate_call from socket ${socket.id} dropped`);
      return;
    }
    // /api/call/initiate already rings the astrologer; this relay is a duplicate kept for
    // old builds. Only the customer who actually made the request may use it.
    if (!(await hasRecentRequest(actorId, data.astrologer_id))) {
      console.warn(`[socket] initiate_call from ${actorId} to ${data.astrologer_id} dropped — no request between them`);
      return;
    }
    const ringRoom = await vendorDevices.ringRoomFor(data.astrologer_id);
    console.log(`Incoming call to: ${data.astrologer_id} (ringing ${ringRoom})`);
    io.to(ringRoom).emit('incoming_call', data);
  });

  socket.on('accept_call', async (data) => {
    if (!data || !data.customer_id) return;
    const actorId = await getSocketActor();
    if (!actorId) {
      console.warn(`[socket] unauthenticated accept_call from socket ${socket.id} dropped`);
      return;
    }
    // /api/session/accept already notifies the customer; only the astrologer that
    // customer actually asked may relay it too.
    if (!(await hasRecentRequest(data.customer_id, actorId))) {
      console.warn(`[socket] accept_call from ${actorId} to ${data.customer_id} dropped — no request between them`);
      return;
    }
    console.log('Call accepted by vendor, notifying customer:', data.customer_id);
    io.to(data.customer_id).emit('call_accepted', data);
  });

  socket.on('reject_call', async (data) => {
    if (!data || !data.customer_id) return;
    const actorId = await getSocketActor();
    if (!actorId) {
      console.warn(`[socket] unauthenticated reject_call from socket ${socket.id} dropped`);
      return;
    }
    if (!(await hasRecentRequest(data.customer_id, actorId))) {
      console.warn(`[socket] reject_call from ${actorId} to ${data.customer_id} dropped — no request between them`);
      return;
    }
    console.log('Call rejected by vendor, notifying customer:', data.customer_id);
    io.to(data.customer_id).emit('call_rejected', data);
  });

  // Customer cancelled/backed out (manually, or the client-side ring timeout) before the
  // vendor answered — dismiss the vendor's in-app popup AND its heads-up OS notification.
  socket.on('cancel_call', async (data) => {
    if (!data || !data.astrologer_id) return;
    const actorId = await getSocketActor();
    if (!actorId) {
      console.warn(`[socket] unauthenticated cancel_call from socket ${socket.id} dropped`);
      return;
    }
    // Without this any logged-in user could dismiss a real customer's incoming call on
    // any astrologer's phone — the astrologer silently misses a paying customer.
    if (!(await hasRecentRequest(actorId, data.astrologer_id))) {
      console.warn(`[socket] cancel_call from ${actorId} to ${data.astrologer_id} dropped — no request between them`);
      return;
    }
    console.log('Call cancelled by customer, notifying vendor:', data.astrologer_id);
    io.to(data.astrologer_id).emit('call_cancelled', data);

    // Push fallback — the socket above only reaches a vendor whose HomeScreen is currently
    // mounted; without this, a backgrounded/killed vendor keeps showing a live "Incoming
    // Call" notification with working Accept/Reject long after the customer has given up.
    //
    // DO NOT add a VoIP push here. iOS requires that EVERY PushKit push results in the app
    // reporting a call to CallKit — a push that does not gets the app terminated, and
    // repeat offences get its VoIP privilege revoked outright. A "cancel" push has no call
    // to report, so it is exactly the shape iOS punishes.
    // It is also unnecessary: a VoIP push has, by definition, already woken the app, so by
    // the time a cancel happens the vendor app is running with a live socket and receives
    // the `call_cancelled` emit above. Its handler calls RNCallKeep.endCall() to dismiss the
    // CallKit screen (see src/utils/callKeep.js in the vendor app).
    // Newest signed-in device, falling back to the legacy column.
    vendorDevices.pushTargetFor(data.astrologer_id)
      .then((astro) => {
        if (astro?.fcm_token) {
          sendPush(astro.fcm_token, {
            data: { type: 'cancel_incoming_request', roomId: data.roomId || '' },
          }).catch((e) => console.error('[cancel_call] push send error:', e.message));
        }
      })
      .catch((e) => console.error('[cancel_call] push lookup error:', e.message));
  });

  // SECURITY (2026-08-14 — money/billing audit): previously accepted any sessionId from any
  // connected socket with no identity check at all, unlike join_session's verified-participant
  // guard above. Combined with activateSession() being replayable, this let a non-participant
  // (or a participant replaying the event) push a session's billing clock forward indefinitely
  // — see sessionManager.js activateSession() for the other half of the fix. Now requires the
  // same verified-participant check as join_session before touching billing state.
  socket.on('signal_connection', async (data) => {
    if (!data || !data.sessionId) return;
    const realId = await resolveSocketIdentity(socket.handshake.auth && socket.handshake.auth.token);
    if (!realId) {
      console.warn(`[socket] signal_connection rejected for ${data.sessionId} — missing/invalid auth token`);
      return;
    }
    const { data: sessionRow } = await supabaseService
      .from('chat_sessions').select('id, caller_id, vendor_id').eq('id', data.sessionId).maybeSingle();
    if (!sessionRow
      || (String(sessionRow.caller_id) !== String(realId) && String(sessionRow.vendor_id) !== String(realId))) {
      console.warn(`[socket] signal_connection rejected — ${realId} is not a participant of session ${data.sessionId}`);
      return;
    }
    console.log('Connection signal received for session:', data.sessionId);
    const success = await sessionManager.activateSession(data.sessionId);
    if (success) {
      io.to(data.sessionId).emit('session_activated', { sessionId: data.sessionId });
    }
  });

  // SECURITY: Require verified participant identity before terminating a session
  socket.on('end_session', async (data) => {
    if (!data || !data.sessionId) return;
    const realId = await resolveSocketIdentity(socket.handshake.auth && socket.handshake.auth.token);
    if (!realId) {
      console.warn(`[socket] end_session rejected for ${data.sessionId} — missing/invalid auth token`);
      return;
    }
    const { data: sessionRow } = await supabaseService
      .from('chat_sessions').select('id, caller_id, vendor_id').eq('id', data.sessionId).maybeSingle();
    if (!sessionRow
      || (String(sessionRow.caller_id) !== String(realId) && String(sessionRow.vendor_id) !== String(realId))) {
      console.warn(`[socket] end_session rejected — ${realId} is not a participant of session ${data.sessionId}`);
      return;
    }
    console.log('Manual end session requested by verified participant:', realId, 'for session:', data.sessionId);
    await sessionManager.terminateSession(data.sessionId, 'User ended session');
    io.to(data.sessionId).emit('session_ended', { sessionId: data.sessionId, reason: 'User ended session' });
  });

  // Typing indicator relay for the active chat screens (ChatSessionScreen.js,
  // VendorChatSession.js) — replaces a Supabase Realtime broadcast channel with a plain
  // passthrough over the session room both sides already join for signal_connection/
  // session_ended. No DB write, no persistence — purely ephemeral, same as the broadcast
  // channel it replaces.
  socket.on('chat_typing', async (data) => {
    if (!data || !data.sessionId) return;
    if (!(await isSessionMember(data.sessionId))) return;
    socket.to(data.sessionId).emit('chat_typing', { isTyping: !!data.isTyping });
  });

  // ── LIVE STREAMING (WebRTC mesh: one broadcaster → many viewers) ────────────
  // Viewer joins a stream: subscribe to the live room (comments/gifts) + tell the
  // broadcaster (in their personal room) so it can open a peer connection for them.
  socket.on('live_join', async (data) => {
    if (!data?.sessionId || !data?.astrologerId || !data?.viewerId) return;
    // The client's viewerId comes from a locally-cached AsyncStorage id, which can be
    // stale (same "user_<timestamp>" issue documented for the call flow above). join_room
    // already ignores that value and joins the socket to the JWT-verified room instead —
    // but live_offer/live_answer/live_ice below route by the viewerId field itself, so a
    // mismatch here means the offer is emitted to a room nobody actually joined: the
    // broadcaster's viewer count still increments (astrologerId is always correct) while
    // the viewer's PeerConnection never receives a remote description and sits on
    // "Connecting" forever. Resolve and use the verified id everywhere from this point on,
    // and tell the client what id to use so its own live_offer/live_ice filters still match.
    const realId = await resolveSocketIdentity(socket.handshake.auth && socket.handshake.auth.token);
    const viewerId = realId || data.viewerId; // fall back for unauthenticated/guest viewers
    socket.join('live_' + data.sessionId);
    // The only viewer id this socket may speak for in live_answer / live_ice.
    socket.data.liveViewerId = String(viewerId);
    // The broadcaster joins its own room as a "viewer" with its own id. Mark that socket
    // so sweepLiveSessions() can tell "the host is still here" from "only viewers are
    // left watching a stream whose host has gone".
    if (realId && String(realId) === String(data.astrologerId)) {
      socket.data.liveHostOf = data.sessionId;
    }
    socket.emit('live_join_ack', { viewerId });
    io.to(data.astrologerId).emit('live_viewer_joined', { ...data, viewerId });
    // Joining while the astrologer is away on a consultation: show the overlay at once
    // rather than an endless "connecting" until the stream resumes.
    const paused = await livePause.isPaused(supabaseService, data.sessionId);
    if (paused) socket.emit('live_paused', { sessionId: data.sessionId, kind: paused.kind });
    // Pinned message, slow mode, open paid questions, question price.
    liveExtras.sendLiveState(socket, data.sessionId, realId || null);
  });
  // Broadcaster → specific viewer (offer); viewer → broadcaster (answer); both ways (ICE).
  // Host of THIS stream? `liveHostOf` is set at live_join only when the verified token
  // is the stream's astrologer; isSessionHost covers a host socket that has not joined.
  const isLiveHost = async (sessionId) => {
    if (!sessionId) return false;
    if (String(socket.data?.liveHostOf || '') === String(sessionId)) return true;
    return liveModeration.isSessionHost(socket.handshake.auth && socket.handshake.auth.token, sessionId);
  };
  // A viewer may only speak for itself, in a stream it actually joined.
  const isLiveViewerSelf = (data) => !!data?.sessionId
    && socket.rooms.has('live_' + data.sessionId)
    && String(data.viewerId || '') === String(socket.data?.liveViewerId || '');

  socket.on('live_offer', async (data) => {
    if (!data?.viewerId || !(await isLiveHost(data.sessionId))) return;
    io.to(data.viewerId).emit('live_offer', data);
  });
  socket.on('live_answer', (data) => {
    if (!data?.astrologerId || !isLiveViewerSelf(data)) return;
    io.to(data.astrologerId).emit('live_answer', data);
  });
  socket.on('live_ice', async (data) => {
    if (!data?.to) return;
    const allowed = data.role === 'broadcaster' ? await isLiveHost(data.sessionId) : isLiveViewerSelf(data);
    if (!allowed) return;
    io.to(data.to).emit('live_ice', data);
  });
  socket.on('live_leave', (data) => {
    if (data?.sessionId) socket.leave('live_' + data.sessionId);
    if (data?.astrologerId) io.to(data.astrologerId).emit('live_viewer_left', data);
  });
  // Comments + gift toasts broadcast to everyone watching the stream.
  // Live comments are user-generated content (App Store 1.2 / Play UGC policy): the
  // sender is verified, the name comes from their account, the text is filtered, and
  // banned or astrologer-blocked customers are dropped. See src/liveModeration.js.
  socket.on('live_comment', async (data) => {
    const comment = await liveModeration.prepareLiveComment({
      token: socket.handshake.auth && socket.handshake.auth.token,
      socketKey: socket.id,
      data,
      // Muted for this live, or slow mode: tell the sender rather than drop silently.
      onRefused: (r) => socket.emit('live_comment_refused', r),
    });
    if (comment) io.to('live_' + comment.sessionId).emit('live_comment', comment);
  });
  // The host removes everything a commenter has said from every viewer's screen
  // (after blocking or reporting them). Only the session's own astrologer may.
  socket.on('live_hide_sender', async (data) => {
    if (!data?.sessionId || !data?.senderId) return;
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (!(await liveModeration.isSessionHost(token, data.sessionId))) return;
    io.to('live_' + data.sessionId).emit('live_comment_hidden', {
      sessionId: String(data.sessionId), senderId: String(data.senderId),
    });
  });
  // NO client 'live_gift' relay any more (removed 2026-11-13). A real gift is announced
  // by the server itself after the payment (POST /api/gift/send); no app ever emitted
  // this event, so the relay only ever served fake "X gifted ₹5000" toasts.
  // Broadcaster ended the stream — drop all viewers. Only that stream's host may.
  socket.on('end_live', async (data) => {
    if (!data?.sessionId || !(await isLiveHost(data.sessionId))) return;
    io.to('live_' + data.sessionId).emit('live_ended', data);
  });
  // The host is back on camera after a consultation. terminateSession normally resumes
  // the stream, but skips it while anything else keeps them busy (a fresh request), and
  // nothing would resume it after that. The host's own screen is the truth here.
  socket.on('live_resume', async (data) => {
    if (!data?.sessionId || !(await isLiveHost(data.sessionId))) return;
    const { data: row } = await supabaseService
      .from('live_sessions').select('astrologer_id').eq('id', data.sessionId).maybeSingle();
    if (row?.astrologer_id) await livePause.resumeIfPaused(supabaseService, io, row.astrologer_id);
  });

  // WebRTC signaling relay — both peers join the session room; relay to the other peer
  socket.on('webrtc_ready', async (data) => {
    if (!data?.sessionId || !(await isSessionMember(data.sessionId))) return;
    socket.to(data.sessionId).emit('webrtc_ready', data);
  });
  socket.on('webrtc_offer', async (data) => {
    if (!data?.sessionId || !(await isSessionMember(data.sessionId))) return;
    socket.to(data.sessionId).emit('webrtc_offer', data);
  });
  socket.on('webrtc_answer', async (data) => {
    if (!data?.sessionId || !(await isSessionMember(data.sessionId))) return;
    socket.to(data.sessionId).emit('webrtc_answer', data);
  });
  socket.on('webrtc_ice_candidate', async (data) => {
    if (!data?.sessionId || !(await isSessionMember(data.sessionId))) return;
    socket.to(data.sessionId).emit('webrtc_ice_candidate', data);
  });

  // Disabling a local video track stops sending frames but sends no signal, so the
  // far end just holds the last frame forever and reads as a frozen/broken call.
  // This relays the intent so the peer can say "X paused their video" instead.
  // Presentational only — it moves no media and touches no billing.
  socket.on('video_paused', async (data) => {
    if (!data?.sessionId || !(await isSessionMember(data.sessionId))) return;
    socket.to(data.sessionId).emit('video_paused', data);
  });

  // "I am leaving on purpose", as opposed to a socket that simply went quiet.
  //
  // The two are indistinguishable at the transport layer, and the server used to report
  // both as a connection problem — so an astrologer whose customer had deliberately
  // backed out was shown "Network problem - the customer's connection" and a countdown,
  // for someone who was never coming back. This only RECORDS the intent; the disconnect
  // handler below still does the work, so a client that never sends it behaves exactly as
  // it always did.
  socket.on('leave_session', (data) => {
    try {
      if (!socket.data) socket.data = {};
      if (!data?.sessionId || String(data.sessionId) === String(socket.data.sessionId)) {
        socket.data.leftDeliberately = true;
      }
    } catch (e) {
      console.error('[socket] leave_session failed:', e.message);
    }
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    const { sessionId, participantId, isVendorParticipant, leftDeliberately } = socket.data || {};
    if (sessionId && participantId) {
      scheduleSessionAbandonCheck(sessionId, participantId, isVendorParticipant);
      // Tell whoever is still in the room IMMEDIATELY. sessionManager also emits this, but
      // only from the 30s billing poll — so the person still online could sit for up to 45s
      // (15s for socket.io to declare the peer dead, then up to 30s for the next poll)
      // before being told, on a session that is killed 30s after the drop. By then the
      // countdown they are shown would already be meaningless.
      //
      // Only the OTHER side can receive this; the one who dropped is not in the room, which
      // is the whole problem. Their own app shows the same notice off its own 'disconnect'.
      try {
        const graceMs = sessionManager.isVendorBackground(sessionId, participantId)
          ? sessionManager.constructor.VENDOR_BACKGROUND_GRACE_MS
          : isVendorParticipant
            ? sessionManager.constructor.VENDOR_ABSENT_GRACE_MS
            : SESSION_ABANDON_GRACE_MS;
        io.to(sessionId).emit('participant_absent', {
          sessionId,
          role: isVendorParticipant ? 'vendor' : 'caller',
          who: isVendorParticipant ? 'astrologer' : 'customer',
          graceMs,
          // 'left' only when the client actually said so; everything else stays
          // 'connection', which is what every existing client already assumes.
          reason: leftDeliberately ? 'left' : 'connection',
        });
      } catch (e) {
        console.error('[socket] immediate participant_absent failed:', e.message);
      }
    }
  });
});

// helmet + compression + CORS allowlist + a general per-IP rate limit.
// Must run before any route is registered. See src/httpHardening.js.
applyHttpHardening(app);
app.use(express.json({
  limit: '10mb', // blog/banner images may be base64 data-URIs
  // WhatsApp signs each webhook over the EXACT bytes it sent, so the parsed
  // body is useless for verifying it. Captured only for that one path —
  // keeping a copy of every 10mb request would be pure waste.
  verify: (req, _res, buf) => {
    // Razorpay signs its webhook the same way, over the exact bytes it sent.
    if (req.originalUrl && (req.originalUrl.startsWith('/api/whatsapp/webhook')
        || req.originalUrl.startsWith('/api/razorpay/webhook')
        || req.originalUrl.startsWith('/api/sentry/webhook'))) {
      req.rawBody = buf;
    }
  },
}));
app.use('/public', express.static(path.join(__dirname, 'public')));

// Admin dashboard — built from astrowani-admin/ into admin-dist/
app.use('/admin', express.static(path.join(__dirname, 'admin-dist')));
app.get('/admin/*', (_req, res) => res.sendFile(path.join(__dirname, 'admin-dist', 'index.html')));

const PORT = process.env.PORT || 4500;

// Refuse to boot on a weak or publicly-known signing secret. The old fallback
// ('super_secret_astrowani_key_123') was hardcoded here AND written out in
// CLAUDE.md, so anyone with repo access could mint a valid token for any
// customer, any astrologer, or the admin dashboard — and production was in fact
// running on exactly that value. Rotating it signs everyone out once (tokens are
// 30d); that is the intended effect, not a regression.
const JWT_SECRET = process.env.JWT_SECRET;
const WEAK_SECRETS = new Set(['super_secret_astrowani_key_123', 'secret', 'changeme']);
if (!JWT_SECRET || JWT_SECRET.length < 32 || WEAK_SECRETS.has(JWT_SECRET)) {
  console.error(
    '[startup] FATAL: JWT_SECRET must be set to a random value of at least 32 characters ' +
    'and must not be the old hardcoded default. Generate one with:\n' +
    "  node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"\n" +
    'then set it in the backend process environment and restart.',
  );
  process.exit(1);
}

// Admin dashboard routes (auth + content/management CRUD under /api/admin)
require('./src/adminRoutes')(app);
// Read-only "Live right now" card on the admin dashboard. Guarded so a load failure
// can only cost that card, never the backend's boot.
try { require('./src/adminLiveStatusRoutes')(app); } catch (err) {
  console.error('[startup] admin live-status route not registered:', err.message);
}
// Admin "Make busy": show any astrologer as busy to customers (src/adminBusy.js).
try {
  require('./src/adminBusyRoutes')(app, { onChange: () => astrologerListCache.invalidate('astrologers:') });
} catch (err) {
  console.error('[startup] admin make-busy routes not registered:', err.message);
}
// Admin: online time per astrologer per day + per-astrologer notes. Guarded like the card above.
try { require('./src/adminAstrologerTimeNotesRoutes')(app); } catch (err) {
  console.error('[startup] astrologer online-time/notes routes not registered:', err.message);
}
// Daily "switch the free call on" schedule set from the admin. Guarded like the card above.
try { require('./src/freeCallSchedule')(app); } catch (err) {
  console.error('[startup] free-call schedule not registered:', err.message);
}
contactLeak(app); // off-platform contact flags: admin review queue
require('./src/offerGuardRoutes')(app); // offer abuse guard: admin view
require('./src/callRecordingRoutes')(app); // call audio: upload authorisation, transcription, flags
require('./src/voiceNoteTranscripts').register(app); // voice notes: admin list with transcripts
require('./src/consultationRoutes')(app); // consultation record: per-session earnings, transcripts, chat retention
require('./src/bugAgentRoutes')(app);
require('./src/postHogRoutes')(app);
// The free instant call offer's own analytics, read by its own admin page. Registered
// after postHogRoutes because it reuses that module's ENV_FILTER and runHogQL.
require('./src/freeCallAnalyticsRoutes')(app);
// The Metro campaign's own switch + funnel, shown as its own section under the free
// instant call analytics. Separate because the campaign's one-chosen-astrologer screen
// and the ordinary picker answer different questions — see the file header.
require('./src/metroCampaignRoutes')(app);
// "New Signup Flow 17th Oct" — the gift reveal → free-call panel → in-place sign-up
// card journey shipped 2026-10-17, on its own page. Deliberately NOT folded into the
// existing auth funnels: those measure the older Login → VerifyOtp → SignupName route,
// which is still live for sign-out and the 401 interceptor, and averaging two different
// products together would make neither number mean anything. Same ENV_FILTER reuse, so
// it registers after postHogRoutes.
require('./src/newSignupFlowRoutes')(app);
// "Bird Eye" — the single live operations screen (/api/admin/bird-eye/*). Four small
// endpoints polled at four different rates, deliberately NOT part of Analytics: this
// one answers "is the platform healthy right now" with no date control at all. Reuses
// postHogRoutes' ENV_FILTER/runHogQL for its signup line chart and newSignupFlowRoutes'
// LAUNCHED_ON, so it registers after both.
require('./src/birdEyeRoutes')(app);
// Bird Eye for the free intro call (/api/admin/bird-eye/free-call/*) — same three-rate
// polling shape, database only. Reads freeCallRoutes.loadOffer lazily per request.
require('./src/birdEyeFreeCallRoutes')(app);
// Bird Eye for the free 5-minute AI chat (/api/admin/bird-eye/free-chat/*).
require('./src/birdEyeFreeChatRoutes')(app);
// Payment failures report (/api/admin/payment-failures): Razorpay's payments tied to
// customers and what they did next. Needs adminRoutes' requireAdmin.
require('./src/paymentFailureRoutes')(app);
// The whole customer journey in one ordered list (journeyCatalogue.js), one query.
require('./src/journeyRoutes')(app);
require('./src/sentryRoutes')(app);
// Offline QR poster attribution (/api/admin/qr/*). Needs adminRoutes' requireAdmin,
// which is exported there, so it registers after it.
require('./src/qrRoutes')(app);
require('./src/qrTrackingRoutes')(app); // public: GET /q/:source (scan log + redirect), POST /api/acquisition/first-open
// Every acquisition channel, not just QR posters (/api/admin/acquisition/*): both Google
// Ads campaigns, organic Play, posters and unknown, with activation and revenue per
// signup. Separate from qrRoutes above, which is scoped to `qr_%` by design.
require('./src/acquisitionRoutes')(app);
// Website analytics (/api/admin/website-analytics): astrowani.com traffic, clicks,
// sources and app installs from the site. Reuses postHogRoutes' ENV_FILTER/runHogQL.
require('./src/websiteAnalyticsRoutes')(app);
require('./src/pujaAnalyticsRoutes')(app); // Admin -> Puja Analytics: Website / App, never mixed
require('./src/panditApplications')(app); // Join as a Pandit (website) + Admin -> Pandit Applications

// Notification management (admin broadcast/personal send + history)
require('./src/notificationRoutes')(app);

// The notification platform: campaigns, scheduling, automations, per-recipient
// tracking, device/permission registration and the preference centre.
// ADDITIVE — the three routes in notificationRoutes.js above are what the live
// admin page calls and they are deliberately left working. See
// sql/notification_platform.sql and src/notifications/.
require('./src/notifications/routes')(app);

// Admin-triggerable referral popup (broadcast/personal send + history)
require('./src/referralPopupRoutes')(app);

// App-update prompt + Play Store review prompt — public /api/app/update-check and
// /api/app/review-prompt (both fail closed), plus the admin "notify everyone" send.
require('./src/appPromptRoutes')(app);

// Self-service account deletion. Customers: /api/account/delete-preview + /api/account/delete.
// Astrologers: /api/vendor/account/delete-preview + /api/vendor/account/delete.
// The account id always comes from the JWT, never from the request, so these can
// only ever act on the caller's own account.
require('./src/accountRoutes')(app);
require('./src/accountRoutes').registerVendorAccountRoutes(app);
require('./src/moderationRoutes')(app);
liveModeration.registerLiveModerationRoutes(app);
liveExtras.registerLiveExtrasRoutes(app);

// Paid astrology reports (JyotishamAstroAPI) — /api/astro/* + public /api/astro-services
require('./src/astroRoutes')(app);

// Free astrology services (JyotishamAstroAPI) — /api/free-services/* (panchang, horoscope,
// janam-kundali, kundali-match). No auth, no wallet charge.
require('./src/freeServicesRoutes')(app);

// Image upload — base64 -> Supabase Storage URL (POST /api/upload-image)
require('./src/uploadRoutes')(app);

// GET /api/blogs/sitemap.xml — the blog's XML sitemap, generated from the table.
// It must be a route rather than a static file because the blog agent publishes
// three articles a day and cannot commit to the website's git-deployed directory.
// See src/blogSitemap.js for why a sitemap matters disproportionately here.
require('./src/blogSitemap')(app, supabase);
// Website session replay switch + rate (admin → Analytics). See src/webReplayConfig.js.
require('./src/webReplayConfig')(app, supabase);
require('./src/videoRoutes').register(app, supabase);

// Remedies commerce — saved addresses, multi-item cart checkout (Razorpay + wallet),
// order history and cancellation. Owns /api/addresses/* and all of /api/orders/*,
// including the GET /api/orders/mine that used to live in this file.
require('./src/orderRoutes')(app);
require('./src/pujaBookingRoutes')(app); // Book a Pandit: doorstep puja requests (sql/puja_bookings.sql)
// Razorpay -> us, for payments whose app died before verify-payment landed.
require('./src/razorpayWebhookRoutes')(app);
const paymentFailureAlerts = require('./src/paymentFailureAlerts');
require('./src/sentryWebhookRoutes')(app);
// WebRTC relay list. Lets a TURN server be added, replaced or repaired for every
// installed app in one backend deploy instead of a store release — see
// src/iceServers.js. The apps keep their bundled list as a fallback, so this
// endpoint can only improve a call's chances, never block one.
require('./src/iceServers').registerIceServerRoutes(app, { jwtSecret: JWT_SECRET });
// Astrologer referral commission on remedy orders. Registered after orderRoutes
// because it requires adminRoutes' requireAdmin, which is exported there.
require('./src/remedyReferralRoutes')(app);

// Coins — the iOS-only currency that satisfies App Store Guideline 3.1.1 for the
// three digital-content paths (astro reports, gifts, free services). Coins NEVER
// pay for a consultation or a remedy order: those are exempt from Apple's cut
// (1:1 real-time person-to-person, and physical goods) and must keep using the
// Razorpay-funded rupee wallet. See sql/coin_schema.sql.
require('./src/coinRoutes')(app);
// Apple -> us: refunds / revocations of coin purchases (App Store Server Notifications v2).
require('./src/appleNotificationRoutes')(app);

// Free 12-minute introductory call — customer booking + admin management.
// Also needs adminRoutes' requireAdmin, so it registers after it.
const freeCallRoutes = require('./src/freeCallRoutes');
const { pushRingCancelled } = require('./src/ringAstrologer');
freeCallRoutes(app);
// Lets it tell an astrologer why they have just been reserved for a "more minutes"
// offer. Unconditional, like sessionManager.attachIo — notifying people must not be
// tied to whether this process also runs billing.
freeCallRoutes.attachIo(io);
// Session/request reads the apps used to do on the public anon key. Additive: these
// exist so the app reads can be migrated off chat_sessions/chat_requests, after which
// anon SELECT on those two can finally be revoked (the last rls_disabled_in_public
// finding). Nothing is revoked by registering this.
require('./src/sessionReadRoutes')(app);
require('./src/whatsappRoutes')(app);
// Dakshina — the voluntary thank-you after a free intro call. Needs adminRoutes'
// requireAdmin, so it registers after it.
require('./src/dakshinaRoutes')(app);

// Gemini replies for the free 5-minute welcome chat, falling back to the app's
// scripted engine on any failure or when the daily limit is hit. Needs
// adminRoutes' requireAdmin for its settings/test endpoints. See src/freeChatAi.js.
require('./src/freeChatAi')(app);

// The Lal Kitab assistant: a conversational astrologer grounded on the customer's
// own Lal Kitab chart, which src/lalKitabChart.js fetches ONCE per set of birth
// details and caches, so a conversation costs no Jyotisham credits per turn.
// Every remedy it gives is quoted from what the API returned for that chart;
// inventing one is forbidden in the fixed rules and a reply that trips the output
// guard is replaced by a scripted one built from the same chart.
// OFF until app_settings.lal_kitab_assistant says { "enabled": true } - the
// routes answer 503 until then. Needs adminRoutes' requireAdmin for its settings
// endpoints, so it registers after it. See src/lalKitabAssistant.js.
require('./src/lalKitabAssistant')(app);

// In-app support: the AI agent, escalation to a real person with an SLA, and the
// admin console that replies into the same thread. Replaces the fire-and-forget
// POST /api/support/create-support form, which is kept below for older installed
// builds that still post to it. See src/supportAgent.js.
require('./src/supportRoutes')(app);

// OTPs are persisted in Supabase (table: otp_codes), not an in-memory Map —
// a plain Map is wiped on every process restart, and `pm2 restart` runs on
// every single deploy. A user mid-login when that happens would have their
// just-sent OTP silently vanish server-side (the SMS still arrives, but
// verify fails with "No OTP requested for this number"), and only a fresh
// Resend issued after the restart would actually work. See
// sql/otp_codes_schema.sql. Same failure class as the earnings-reset restart
// bug fixed earlier this project.
// --- OTP policy knobs -------------------------------------------------------
// Tuned to be invisible to a real person and restrictive to a script. A human
// signing up needs one OTP and types it once; these ceilings sit far above
// that and far below what makes abuse worthwhile.
const OTP_MAX_ATTEMPTS = 5;                       // wrong guesses before the code is burned
const OTP_RESEND_COOLDOWN_MS = 45 * 1000;         // min gap between sends to one number
const OTP_SEND_WINDOW_MS = 20 * 60 * 1000;        // rolling window for the send cap
const OTP_MAX_SENDS_PER_WINDOW = 25;              // max SMS to one number per window
const OTP_TTL_MS = 5 * 60 * 1000;

// WHY THESE TWO WERE LOOSENED (audit 2026-08-18): they were 8 sends per 60
// minutes, and the row carrying the counter is deleted only on a SUCCESSFUL
// verify. That combination aims squarely at the one user who most needs to get
// through — the person whose OTP never arrived. They tap Resend; the UI timer
// is 60s; eight sends is about eight minutes of ordinary retrying. Then they
// are locked out for the rest of the hour, and cannot clear it, because
// clearing it requires verifying a code they never received. That is the
// reported "after multiple attempts it stops working", exactly.
//
// 25 sends per 20 minutes makes a lockout drain in minutes rather than an hour.
// The protection that actually matters against brute force is OTP_MAX_ATTEMPTS,
// which is keyed to the code rather than to the sender, and is unchanged.
//
// BE AWARE OF WHAT THIS CAP NOW DOES, before "tidying" either number: at 25 it
// is close to non-binding. OTP_RESEND_COOLDOWN_MS already forces a 45s gap, so
// the most sends physically possible inside a 20-minute window is
// 1200 / 45 ~= 27. A cap of 25 therefore only ever trips for someone hammering
// Resend at almost exactly the cooldown boundary for the full 20 minutes — in
// practice the cooldown, not this cap, is what limits a single number.
//
// That is a deliberate choice: the cost of blocking a real user mid-login is
// judged higher than the cost of the extra SMS. The remaining protections are
// the 45s cooldown (one number), OTP_MAX_ATTEMPTS (brute force), and
// OTP_GLOBAL_HOURLY_CAP (a spray across many numbers). If SMS spend ever needs
// reining in, lower this number rather than raising the cooldown — the cooldown
// is what real users feel.
//
// The counter is also now REFUNDED when the carrier does not deliver (see
// verifyEnxDelivery) — a send the user never received should not spend their
// budget.

// Identifies WHICH terms a user accepted. Bump this whenever the published
// Terms & Conditions change materially — an acceptance record that doesn't say
// what was accepted is not much of a record. Stored on the account row alongside
// the timestamp (sql/terms_acceptance_schema.sql).
const TERMS_VERSION = '2026-08-16';

/**
 * Columns recording a Terms & Conditions acceptance, stamped when an account row
 * is created.
 *
 * Built on the SERVER, from the server's own clock, and never merged from the
 * request body. A client-supplied "termsAcceptedAt" would be worth nothing as
 * evidence — the whole point of this record is that the app cannot fabricate it.
 * The only thing the client contributes is `source`, which is a label for which
 * screen the account came from, not the acceptance itself.
 */
function termsAcceptanceFields(source) {
  return {
    terms_accepted_at: new Date().toISOString(),
    terms_version: TERMS_VERSION,
    terms_accepted_source: source,
  };
}

/**
 * True when a write failed only because a column does not exist.
 *
 * TWO codes, and the second is the one that actually fires: writes go through
 * PostgREST, which rejects an unknown column against its cached schema and
 * returns its own PGRST204 ("Could not find the 'x' column ... in the schema
 * cache") before Postgres is ever asked. Postgres's native 42703 is only seen
 * when a statement does reach the database. Checking 42703 alone looks correct
 * and catches nothing — verified against the live schema, where an insert of a
 * not-yet-migrated column returned PGRST204.
 */
function isMissingColumnError(error) {
  if (!error) return false;
  return error.code === 'PGRST204'
    || error.code === '42703'
    || /could not find the .* column|column .* does not exist/i.test(error.message || '');
}

/**
 * Insert an account row, stamping the terms acceptance, and survive the columns
 * not existing yet.
 *
 * The backend redeploys automatically on push, but sql/terms_acceptance_schema.sql
 * is applied by hand in the Supabase editor like every other migration in this
 * repo. Between those two moments a strict insert would fail with 42703
 * (undefined column) and take out signup on BOTH apps. Creating the account
 * matters more than recording the acceptance, so a missing column costs the
 * record and a loud warning, not the registration.
 *
 * Remove the fallback once the migration is applied everywhere.
 */
async function insertAccountRow(table, row, source) {
  const first = await supabaseService
    .from(table).insert([{ ...row, ...termsAcceptanceFields(source) }]).select('id').single();
  if (!first.error || !isMissingColumnError(first.error)) return first;

  console.warn(
    `[terms] ${table} has no terms_* columns — run sql/terms_acceptance_schema.sql. ` +
    'Creating the account WITHOUT an acceptance record.',
  );
  return supabaseService.from(table).insert([row]).select('id').single();
}

// OTPs are HMAC'd, not stored in the clear. A plain hash would be pointless —
// only 1,000,000 possible 6-digit codes, enumerable offline in milliseconds —
// so the secret is what actually protects them: reading the table is no longer
// enough to impersonate a user mid-login. Falls back to JWT_SECRET, which
// index.js already refuses to boot without.
const OTP_HMAC_SECRET = process.env.OTP_HMAC_SECRET || JWT_SECRET;
const hashOtp = (otp) =>
  crypto.createHmac('sha256', OTP_HMAC_SECRET).update(String(otp)).digest('hex');

// Compare digests without leaking how much of the value matched via timing.
const safeEqualHex = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch (_) {
    return false;
  }
};

const otpStore = {
  // `sendMeta` carries the rolling-window counters forward. Passing it keeps
  // the throttle state on the same row as the code, so it survives restarts
  // and is shared across processes — an in-memory counter would reset on every
  // deploy and would not be seen by a second PM2 worker.
  // Unconditional upsert. ONLY the Play Store reviewer path uses this now — a
  // single fixed number with no concurrency to worry about, which must always
  // succeed. Every real send goes through claimAndSet below, which is race-safe.
  // Do not reach for this one for normal sends.
  //
  // Returns the `last_sent_at` it wrote. That value identifies THIS specific
  // send, so the delivery check can later refund the send counter without
  // clobbering a newer send that has since replaced the row.
  async set(phoneNumber, { otp, sessionId, expiresAt, sendMeta }) {
    const now = new Date();
    const lastSentAt = now.toISOString();
    await supabaseService.from('otp_codes').upsert({
      phone_number: phoneNumber,
      otp: null,                  // never persist the code itself
      otp_hash: hashOtp(otp),
      session_id: sessionId,
      expires_at: new Date(expiresAt).toISOString(),
      attempts: 0,                // a new code gets a fresh guess budget
      last_sent_at: lastSentAt,
      sends_in_window: sendMeta?.sendsInWindow ?? 1,
      window_started_at: (sendMeta?.windowStartedAt ?? now).toISOString(),
    });
    return lastSentAt;
  },

  /**
   * Give back one send from the rolling window, for an SMS the carrier never
   * delivered. The user did not receive that code, so it must not spend their
   * budget — otherwise a run of carrier failures is exactly what locks out the
   * person already struggling to log in.
   *
   * Compare-and-set on `last_sent_at`: if a newer send has replaced the row
   * since, or the row is gone (verified, expired, purged), this does nothing
   * rather than corrupting a counter that no longer belongs to this send.
   */
  async refundSend(phoneNumber, expectedLastSentAt) {
    const { data } = await supabaseService
      .from('otp_codes')
      .select('sends_in_window, last_sent_at')
      .eq('phone_number', phoneNumber)
      .eq('last_sent_at', expectedLastSentAt)
      .maybeSingle();
    if (!data) return false;

    const next = Math.max(0, (data.sends_in_window ?? 1) - 1);
    const { error } = await supabaseService
      .from('otp_codes')
      .update({ sends_in_window: next })
      .eq('phone_number', phoneNumber)
      .eq('last_sent_at', expectedLastSentAt);
    return !error;
  },

  /**
   * Give a code more life, for the one case that needs it: the original SMS was
   * never delivered and we are re-sending the SAME code through the fallback
   * provider up to 150s later. Without this the rescued SMS lands with barely a
   * minute of validity left, which is not long enough to be worth sending.
   *
   * Compare-and-set on `last_sent_at` for the same reason refundSend does it —
   * if the user has since requested a NEW code, that row is not ours to touch.
   *
   * Safe: the guess budget (OTP_MAX_ATTEMPTS) is what makes a 6-digit code hard
   * to brute force, and this does not touch it. Five guesses out of a million
   * stays five guesses however long the window is.
   */
  async extendExpiry(phoneNumber, expectedLastSentAt, expiresAt) {
    const { error } = await supabaseService
      .from('otp_codes')
      .update({ expires_at: new Date(expiresAt).toISOString() })
      .eq('phone_number', phoneNumber)
      .eq('last_sent_at', expectedLastSentAt);
    return !error;
  },

  async get(phoneNumber) {
    const { data } = await supabaseService
      .from('otp_codes')
      .select('otp, otp_hash, session_id, expires_at, attempts, last_sent_at, sends_in_window, window_started_at')
      .eq('phone_number', phoneNumber)
      .maybeSingle();
    if (!data) return null;
    return {
      otp: data.otp,                        // legacy plaintext, only on pre-migration rows
      otpHash: data.otp_hash,
      sessionId: data.session_id,
      expiresAt: new Date(data.expires_at).getTime(),
      attempts: data.attempts ?? 0,
      lastSentAt: data.last_sent_at ? new Date(data.last_sent_at).getTime() : 0,
      // The DB's own representation, kept verbatim for the compare-and-set in
      // claimAndSet. Parsing to ms and back would risk not matching the stored
      // value exactly, which would silently turn every claim into a lost race.
      lastSentAtRaw: data.last_sent_at || null,
      sendsInWindow: data.sends_in_window ?? 0,
      windowStartedAt: data.window_started_at ? new Date(data.window_started_at) : new Date(),
    };
  },

  /**
   * Store a new code, but only if no concurrent request has already done so.
   *
   * WHY (audit 2026-08-18, double-tap race). The throttle was read-then-write:
   * two requests for the same number could both call get(), both see the same
   * state, both pass checkOtpSendThrottle, and both send an SMS. The upsert
   * then kept only the LAST hash — so the user received two codes and the one
   * that happened to arrive FIRST was already dead. They type it, get "Invalid
   * OTP", and burn an attempt for something they did nothing wrong to cause.
   *
   * The fix makes claiming the send atomic, using the row itself as the lock,
   * with no new table, migration or stored procedure:
   *
   *   - No row existed: plain INSERT (never upsert). The primary key on
   *     phone_number IS the mutex — the loser gets 23505.
   *   - A row existed: UPDATE guarded by the exact last_sent_at that was read.
   *     Only one writer can advance it; everyone else matches 0 rows.
   *
   * `expectedLastSentAt` is existing.lastSentAtRaw, or null when get() found
   * nothing. Returns {ok:true, lastSentAt} to the winner, {ok:false} to a loser.
   */
  async claimAndSet(phoneNumber, { otp, sessionId, expiresAt, sendMeta }, expectedLastSentAt) {
    const now = new Date();
    const lastSentAt = now.toISOString();
    const row = {
      phone_number: phoneNumber,
      otp: null,                  // never persist the code itself
      otp_hash: hashOtp(otp),
      session_id: sessionId,
      expires_at: new Date(expiresAt).toISOString(),
      attempts: 0,                // a new code gets a fresh guess budget
      last_sent_at: lastSentAt,
      sends_in_window: sendMeta?.sendsInWindow ?? 1,
      window_started_at: (sendMeta?.windowStartedAt ?? now).toISOString(),
    };

    if (expectedLastSentAt) {
      const { data, error } = await supabaseService
        .from('otp_codes')
        .update(row)
        .eq('phone_number', phoneNumber)
        .eq('last_sent_at', expectedLastSentAt)
        .select('phone_number');
      if (error) throw error;
      if (data && data.length > 0) return { ok: true, lastSentAt };
      // 0 rows can mean either "a concurrent request advanced it" (lost) or
      // "the row was deleted under us" (a successful verify, an expiry, or the
      // purge sweep). Those are different, and treating the second as a lost
      // race would tell a user to wait 45s when nothing is actually in flight.
      // Fall through to the insert, which distinguishes them: it succeeds if
      // the row really is gone, and 23505s if someone else holds it.
    }

    const { error } = await supabaseService.from('otp_codes').insert(row);
    if (!error) return { ok: true, lastSentAt };
    if (error.code === '23505') return { ok: false };  // unique_violation — lost the race
    throw error;
  },

  async recordFailedAttempt(phoneNumber, currentAttempts) {
    const next = (currentAttempts ?? 0) + 1;
    await supabaseService
      .from('otp_codes').update({ attempts: next }).eq('phone_number', phoneNumber);
    return next;
  },

  async delete(phoneNumber) {
    await supabaseService.from('otp_codes').delete().eq('phone_number', phoneNumber);
  },
};

/**
 * Server-side send throttle, keyed by phone number.
 *
 * Deliberately per-NUMBER rather than per-IP. Indian mobile carriers use
 * CGNAT, so thousands of unrelated subscribers share one public IP — a per-IP
 * OTP budget gets eaten by strangers and blocks legitimate first-time signups,
 * which is the most likely cause of the production 429s on 2026-08-15. Abuse
 * worth stopping is "this number is being flooded", and that is exactly what
 * this measures.
 *
 * Returns {allowed} or {allowed:false, retryAfterSeconds, message}.
 */
async function checkOtpSendThrottle(existing) {
  if (!existing) return { allowed: true, sendMeta: null };

  const now = Date.now();

  // Is the code we already sent still usable? A refusal to send ANOTHER one is
  // only a dead end if there is nothing live to type in; when there is, the
  // caller can be sent straight to the OTP screen instead of being stopped with
  // an error. Both conditions matter: an expired code is unusable, and so is one
  // whose guess budget is spent (the verify endpoint burns it).
  const codeStillValid =
    existing.expiresAt > now && (existing.attempts ?? 0) < OTP_MAX_ATTEMPTS;

  const sinceLast = now - existing.lastSentAt;
  if (existing.lastSentAt && sinceLast < OTP_RESEND_COOLDOWN_MS) {
    return {
      allowed: false,
      codeStillValid,
      retryAfterSeconds: Math.ceil((OTP_RESEND_COOLDOWN_MS - sinceLast) / 1000),
      message: codeStillValid
        ? 'We already sent a code to this number. Please enter it — it is still valid.'
        : 'An OTP was just sent. Please wait a few seconds before requesting another.',
    };
  }

  // Roll the window forward if it has elapsed, otherwise keep counting in it.
  const windowStartedMs = existing.windowStartedAt.getTime();
  const windowElapsed = now - windowStartedMs >= OTP_SEND_WINDOW_MS;
  if (windowElapsed) {
    return { allowed: true, sendMeta: { sendsInWindow: 1, windowStartedAt: new Date(now) } };
  }

  if (existing.sendsInWindow >= OTP_MAX_SENDS_PER_WINDOW) {
    const resetInSec = Math.ceil((windowStartedMs + OTP_SEND_WINDOW_MS - now) / 1000);
    return {
      allowed: false,
      codeStillValid,
      retryAfterSeconds: resetInSec,
      message: codeStillValid
        ? 'We already sent a code to this number. Please enter it — it is still valid.'
        : 'Too many OTP requests for this number. Please try again later.',
    };
  }

  return {
    allowed: true,
    sendMeta: {
      sendsInWindow: existing.sendsInWindow + 1,
      windowStartedAt: existing.windowStartedAt,
    },
  };
}

// Ceiling on OTPs sent across the WHOLE system per hour.
//
// Per-number throttling cannot see the attack that actually threatens the SMS
// bill: one OTP each to thousands of *different* numbers. Every one of those
// requests is under the per-number cap, so only a global view catches it.
// Counting otp_codes rows works because rows are deleted on successful verify
// — a spray targets numbers nobody will ever verify, so those rows sit there
// until they expire, which is exactly the signal we want.
//
// Set well above real peak signup traffic. If it ever trips in normal use the
// number is too low; raise it rather than leaving it tripping, because a
// tripped breaker blocks legitimate logins too.
//
// Raised 500 -> 20000 on 2026-08-15 to leave generous headroom for a
// marketing-driven signup surge, since a breaker that trips during a campaign
// locks out real customers too.
//
// At this height it is a last-resort sanity limit rather than a meaningful
// cost control: 20000/hour is ~333/min sustained, so the worst-case spend in
// an abused hour is 20000 x the EnableX per-message rate. The protection that
// actually does the work is the per-number cooldown and hourly cap, which stop
// any single number being flooded; this only catches a spray broad enough to
// evade those. Override per-environment via OTP_GLOBAL_HOURLY_CAP.
const OTP_GLOBAL_HOURLY_CAP = Number(process.env.OTP_GLOBAL_HOURLY_CAP || 20000);

async function isGlobalOtpCapExceeded() {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count, error } = await supabaseService
    .from('otp_codes')
    .select('phone_number', { count: 'exact', head: true })
    .gte('last_sent_at', since);
  // Fail OPEN: a counting failure must never block real logins. The whole
  // point of this breaker is cost control, not correctness of auth.
  if (error) return false;
  if ((count ?? 0) >= OTP_GLOBAL_HOURLY_CAP) {
    logError('otp-global-cap', new Error('Global hourly OTP cap reached'), {
      count,
      cap: OTP_GLOBAL_HOURLY_CAP,
    });
    return true;
  }
  return false;
}

// Expired codes are dead weight: one row per distinct phone number ever seen,
// growing forever and slowing every lookup. Purge on an interval rather than
// per-request so a user waiting on an OTP never pays for the cleanup.
async function purgeExpiredOtps() {
  try {
    const cutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await supabaseService.from('otp_codes').delete().lt('expires_at', cutoff);
  } catch (err) {
    console.log('[otp-purge] failed:', err.message);
  }
}
setInterval(purgeExpiredOtps, 30 * 60 * 1000).unref?.();

// EnableX Credentials for the SMS/OTP project specifically ("OTP Atrowani").
// Distinct from ENABLEX_APP_ID/ENABLEX_APP_KEY, which belong to a different EnableX project.
const ENABLEX_APP_ID = process.env.ENABLEX_APP_ID_otp_message;
const ENABLEX_APP_KEY = process.env.ENABLEX_APP_KEY_otp_message;

// EnableX SMS project "OTP Atrowani" — Campaign Cloud campaign "OTP astrowani"
const ENABLEX_SMS_CAMPAIGN_ID = '1245560';
const ENABLEX_SMS_TEMPLATE_ID = '463430427'; // "OTP for astrowani" (DLT 1207172007863021380)
const ENABLEX_SMS_SENDER_ID = 'ASTRWI';

// SMS delivery here is INTERMITTENT, not systematically broken. This payload is
// correct — `var1` is the template's variable and it substitutes and delivers.
// Do not "fix" the payload; that has been tried and measured, see below.
//
// 2026-08-18 investigation, and a WRONG conclusion recorded so nobody re-derives
// it. Two sends carrying a real code (09:12, 09:20 UTC) stuck at `sent` and
// never arrived. Three sends whose `data` key did NOT match the template — so
// the message went out still containing the literal `{$var1}` — delivered in
// 1-2s (09:31, 09:33). That looked like proof that the DLT template had been
// registered with `{$var1}` as literal approved TEXT, so only unsubstituted
// messages matched the operator's content check.
//
// It was not. The variable was confounded with TIME: all the failures fell in
// one 13-minute window and all the successes after it. A controlled re-test
// firing both variants CONCURRENTLY had every one delivered, including two
// carrying real codes:
//
//   data {var1:'771001'} -> delivered (SX_SUCCESSFULLY_DELIVERED)
//   data omitted         -> delivered
//   data {var1:'771002'} -> delivered
//
// Independent corroboration: `customers` and `astrologers` both hold rows for
// +917877724833 created on 2026-08-18, and a row cannot exist without a
// successful OTP verify — so real codes were being delivered and used the same
// day, both before and after that window.
//
// The real behaviour to design around is therefore a transient delivery failure
// (carrier/operator congestion), not a content mismatch. That is what the
// retry/backoff in verifyEnxDelivery is for: it polls to a terminal status
// instead of declaring failure at 20s, so an intermittent stall is visible in
// the logs as exactly that rather than being misread as a systematic fault —
// which is precisely the mistake made above.
//
// `role` (customer vs vendor) does NOT affect this payload at all; it only
// selects which table the account-existence check reads. Both apps send an
// identical SMS, so "works in one app but not the other" can never be explained
// by anything in this block.

// Referral codes — 7 chars, excludes visually-ambiguous characters (0/O, 1/I).
function generateReferralCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 7; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

/**
 * Validates and normalizes a phone number for actually SENDING an SMS.
 * Returns a `+91XXXXXXXXXX` E.164 string, or null if the input cannot
 * confidently be turned into one — the caller must refuse to send rather than
 * guess, because a wrong-but-plausible-looking number either bounces silently
 * at the carrier or (worse) reaches a real person who isn't the customer.
 *
 * Replaces a previous `toE164` whose fallback for anything that wasn't
 * exactly-10-plain-digits was `'+' + digits` — accepting literally any digit
 * string. Reported 2026-08-16 as "OTP works for my number, not my friend's":
 * both apps' phone fields only ever checked "at least 10 characters long", so
 * a pasted country code, a leading landline-style 0, or a stray character all
 * slipped through as a plausible-looking but wrong number, and EnableX/the
 * carrier then either rejected it or queued it and silently never delivered
 * — indistinguishable, from the app's side, from a real send.
 *
 * Handles the three common ways a legitimate 10-digit Indian mobile number
 * arrives mangled: pasted with the country code (12 digits, "91" prefix),
 * typed with a leading landline-style 0 (11 digits), or with stray
 * formatting characters (spaces, dashes, parens) that a plain \D strip
 * already removes. Anything else — too short, too long, doesn't start with
 * 6-9 after normalization — is rejected rather than sent anyway.
 */
function toE164Strict(phoneNumber) {
  const digits = normalizePhone(phoneNumber);
  return digits ? `+91${digits}` : null;
}

/**
 * THE canonical form of a phone number everywhere in this system: bare 10
 * digits, no country code, no punctuation. Returns null if the input cannot
 * confidently be turned into one.
 *
 * WHY THIS EXISTS (audit 2026-08-18). toE164Strict was previously the only
 * normalizer, and it was applied ONLY to the EnableX `to:` field. The raw
 * request-body string was still what keyed everything that establishes
 * *identity*:
 *
 *   - otp_codes.phone_number   (primary key, and therefore the throttle key)
 *   - customers.mobile         (both the lookup and the insert)
 *   - astrologers.phone_number (via the JWT `phone` claim -> /api/vendor/register)
 *   - the `phone` claim in every issued JWT
 *
 * Both apps accept 10, 11 or 12 digits, so "9876543210", "09876543210" and
 * "919876543210" all text the same handset but were three different *people*
 * as far as the database was concerned. Verified in production: a real
 * customer stored as "+919119395097" got 404 NO_ACCOUNT (and therefore no SMS
 * at all, ever) when they typed their number normally, and one astrologer had
 * two separate accounts under "8600638210" and "918600638210".
 *
 * Ten bare digits is the canonical form rather than E.164 because 44 of the 48
 * account rows already in production are in that shape, so it is the form that
 * requires the least migration. toE164Strict is now derived from this, which
 * keeps the two definitions from drifting apart again.
 *
 * Normalizing at the two OTP endpoints is sufficient to fix the whole chain:
 * every downstream identity write draws either from the verify lookup or from
 * the JWT claim minted there, so there is no second write path.
 */
function normalizePhone(phoneNumber) {
  let digits = String(phoneNumber || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return digits;
}

// EnableX accepting a send (result:0 + job_id) only means it was queued — the
// carrier can still fail it afterwards (DND, invalid number, operator drop).
// Poll the job until it reaches a terminal state and log the outcome, so a "the
// OTP never arrived" report can actually be traced to a cause instead of
// guessing. Deliberately fire-and-forget: never blocks or fails the OTP
// response, and never throws into the request path.
//
// STATUS SEMANTICS — from EnableX's published spec, re-read and confirmed
// against live API responses on 2026-08-18:
//
//   sent      Message accepted and queued for delivery. An ordinary IN-FLIGHT
//             state, NOT a failure. Indian carrier delivery receipts routinely
//             take longer than a few seconds to come back.
//   delivered Reached the handset. Terminal success.
//   failed    Terminal failure; error_code / error_des carry the reason.
//   unknown   The carrier never returned a final status.
//
// THE BUG THIS REPLACES (found 2026-08-18). This polled exactly ONCE, 20s after
// sending, and treated anything that was not yet `delivered` as a delivery
// failure — so a message merely still in flight at the 20s mark was logged as
// "SMS not delivered" and had its send refunded. Two consequences, both real:
//
//   1. It poisoned the ONLY signal we have for answering "did this user's OTP
//      actually arrive?". The log filled with failures that were not failures —
//      which is exactly how a genuine non-delivery was misread as a carrier
//      fault during this very audit, from our own log line.
//   2. The refund fired on sends that had not failed, so `sends_in_window`
//      under-counted and a number could quietly exceed OTP_MAX_SENDS_PER_WINDOW.
//
// Now: poll on a backoff until a terminal status, and only refund on an outcome
// the user demonstrably could not use — an explicit `failed`, or a code still
// undelivered by the time it is too stale to be worth typing.
const ENX_DELIVERY_POLLS_MS = [20000, 60000, 150000]; // last poll is still inside OTP_TTL_MS

function verifyEnxDelivery(jobId, e164, authHeader, refund, rescue, schedule = ENX_DELIVERY_POLLS_MS) {
  const settle = async (reason, detail, summary) => {
    logError('enablex-sms', new Error(`SMS not delivered: ${reason}`), {
      phone: e164,
      jobId,
      status: detail?.status,
      errorCode: detail?.error_code,
      errorDesc: detail?.error_des,
      summary,
    });
    // The user never got a usable code — don't spend their send budget on it.
    // Without this, a run of real delivery failures is precisely what pushes
    // someone into the lockout described at OTP_MAX_SENDS_PER_WINDOW.
    if (refund) {
      const refunded = await refund();
      console.log(`[enablex-sms] send-budget refund for ${e164}: ${refunded ? 'applied' : 'skipped (row changed or gone)'}`);
    }

    // Refunding a send the user never received was only ever half a fix: it made
    // sure the failure did not ALSO cost them their send budget, but it left them
    // with no code at all. Failover used to happen only inside the request, on a
    // provable non-dispatch within ~1.5s; a message that the provider accepted
    // and DISPATCHED and the carrier then dropped got no second route, ever. That
    // is the shape of the signup losses on 2026-09-14 and 2026-09-17 — people
    // sitting on the OTP screen re-requesting a code that was never coming.
    // So: now that we know it failed, actually try the other provider.
    if (rescue) {
      try {
        await rescue(reason);
      } catch (err) {
        // Diagnostics-and-recovery only. It must never escalate: we are already
        // in the failure path of a fire-and-forget timer with no request to fail.
        console.log(`[enablex-sms] rescue attempt threw for ${e164}: ${err.message}`);
      }
    }
  };

  const poll = (index) => {
    setTimeout(async () => {
      let detail;
      let summary;
      try {
        // Documented path is SINGULAR /message/{job_id}; the plural form is the
        // send collection and answers "Invalid job id" without one.
        const { data } = await axios.get(`https://api.enablex.io/sms/v1/message/${jobId}`, {
          headers: { Authorization: `Basic ${authHeader}` },
          timeout: 15000,
        });
        detail = data?.detailed?.[0] || {};
        summary = data?.summary;
      } catch (err) {
        // Status lookup is diagnostics only — its failure must stay silent-ish,
        // and must not be mistaken for the SMS itself failing. Retry on the
        // next tick if there is one.
        console.log(`[enablex-sms] status check failed for job ${jobId}: ${err.message}`);
        if (index + 1 < schedule.length) poll(index + 1);
        return;
      }

      if (detail.status === 'delivered') {
        console.log(`[enablex-sms] delivered ${e164} (job ${jobId})`);
        return;
      }

      if (detail.status === 'failed') {
        // Terminal, and the carrier told us why — no point waiting longer.
        await settle(detail.error_des || 'failed', detail, summary);
        return;
      }

      // 'sent' or 'unknown' — still inconclusive. Wait for a later poll rather
      // than declaring a failure that has not happened.
      if (index + 1 < schedule.length) {
        poll(index + 1);
        return;
      }

      // Out of polls. The code is now too old to be worth typing, so whatever
      // the carrier eventually decides, this one did not reach the user in time.
      // Logged as a distinct reason from `failed` so the two stay tellable apart.
      //
      // Distinguish "never dispatched" from "dispatched, no receipt". These read
      // identically in `detail` (both leave status empty), and conflating them
      // actively misled a live investigation on 2026-08-20: an exhausted SMS
      // credit balance was logged as "no delivery receipt after 150s", which
      // reads like a slow carrier and sent the diagnosis toward the network
      // instead of the account. The summary counters are what tell them apart —
      // a real in-flight message has sent >= 1 and credit_used >= 1.
      const neverDispatched = summary
        && Number(summary.total) === 0
        && Number(summary.sent) === 0
        && Number(summary.failed) === 0
        && Number(summary.credit_used) === 0;
      const reason = neverDispatched
        ? 'never dispatched by the provider (0 sent, 0 credits used) — SMS credit balance is likely exhausted'
        : `no delivery receipt after ${Math.round(schedule[schedule.length - 1] / 1000)}s (last status: ${detail.status || 'none'})`;
      await settle(reason, detail, summary);
    }, schedule[index]).unref?.();
  };

  poll(0);
}

// Google Play reviewer test account (both apps) — real phone+SMS OTP login is
// unreviewable as-is: a reviewer has no way to receive the SMS, and even if they did,
// the 5-minute OTP expiry routinely lapses before a reviewer actually gets to the login
// screen. This one fixed number always gets a fixed OTP with no real SMS sent and a long
// expiry.
//
// Customer app: skips the normal "must already have an account to log in" gate below —
// its customers row is auto-created on first successful verify, same as any brand-new
// signup, so no DB seeding is needed for that side.
//
// Vendor app: astrologer accounts are NEVER auto-created on verify (they require the
// full Registration flow) — so this fixed OTP alone is not enough on its own. A real
// astrologers row for this exact phone number must be pre-seeded via
// sql/play_store_reviewer_astrologer.sql (run once in the Supabase SQL editor) so
// verify's existing-astrologer lookup actually finds something and logs the reviewer
// straight into the dashboard.
const PLAY_STORE_REVIEWER_PHONE = '9999999999';
const PLAY_STORE_REVIEWER_OTP = '123456';

// Internal QA test numbers — same fixed-OTP, no-SMS bypass as the reviewer number
// above, for exercising the real signup flow (free intro call, etc.) on a brand-new
// customer account without spending a real SMS credit or needing a real phone.
// Keys must be obviously-fake numbers, never anything a real customer could hold.
// TEMPORARY for manual QA — remove this block (and QA_TEST_OTPS) once the
// free-call testing pass is done.
const QA_TEST_OTPS = {
  '9123450001': '222222', // customer app — "free intro call" signup-flow QA, 2026-10-01
};

/**
 * Endpoint to request an OTP
 */
// Security audit 2026-11-13 — see src/otpGuard.js. The guard caps wrong guesses per
// number across codes; the limiter caps SMS sends per client IP (SMS pumping).
const otpGuard = createOtpGuard(supabaseService);
const otpSendLimiter = otpRateLimit({
  windowMs: 10 * 60 * 1000,
  limit: Number(process.env.OTP_SENDS_PER_IP_PER_10MIN || 30),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => otpClientIp(req),
  validate: { keyGeneratorIpFallback: false, xForwardedForHeader: false },
  // 200 + success:false, the same shape the send failures below use: behind
  // Cloudflare a 5xx/4xx body can be swapped for an HTML page the apps cannot read.
  handler: (req, res) => res.status(200).json({
    success: false,
    code: 'OTP_RATE_LIMITED',
    message: 'Too many verification codes requested from this network. Please wait a few minutes and try again.',
  }),
});

// Pandit accounts + the pandit app (sql/pandits.sql). Registered here, after the
// OTP store and guard exist, because pandit sign-in verifies against the same codes.
require('./src/panditRoutes')(app, {
  otpStore, otpGuard, otpLockedMessage, normalizePhone, hashOtp, safeEqualHex,
  maxAttempts: OTP_MAX_ATTEMPTS, jwtSecret: JWT_SECRET,
});

app.post('/api/users/mobile-otp-request', otpSendLimiter, async (req, res) => {
  const { phoneNumber: rawPhoneNumber, role, intent } = req.body;

  if (!rawPhoneNumber) {
    return res.status(400).json({ success: false, message: 'Phone number is required' });
  }

  // Canonicalize ONCE, here, and use the result for everything below — the OTP
  // row key, the throttle key, the account lookup, and the JWT that verify will
  // later mint. Before this, the raw string was used for all of those while only
  // the SMS itself was normalized, so the same handset could be several
  // different accounts depending on how the number was typed. See normalizePhone.
  const phoneNumber = normalizePhone(rawPhoneNumber);

  // Fail fast and cheaply on a malformed number — before it can consume this
  // number's throttle budget or reach EnableX at all. Reported 2026-08-16:
  // "OTP works for my number but not for my friend's" — the most likely
  // explanation for a report shaped exactly like that (one specific number
  // fails, everything else about the flow works) is the number itself being
  // entered wrong: a pasted country code, a leading landline-style 0, or a
  // stray character. Both apps' phone fields only ever checked "is this at
  // least 10 characters", so any of those slipped straight through to
  // EnableX, which either rejects it (visible) or queues it and never
  // delivers (silent — indistinguishable from a working send). This does not
  // apply to the reviewer bypass just below: PLAY_STORE_REVIEWER_PHONE is
  // itself a well-formed 10-digit number, so it passes normalizePhone on its
  // own and no longer needs to be special-cased out of this check.
  if (!phoneNumber) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_PHONE_NUMBER',
      message: 'That does not look like a valid 10-digit Indian mobile number. Please check it and try again.',
    });
  }

  // Locked after too many wrong codes: send nothing (and spend nothing).
  {
    const lockedTill = await otpGuard.lockedUntil(phoneNumber);
    if (lockedTill) {
      return res.status(200).json({ success: false, code: 'OTP_LOCKED', message: otpLockedMessage(lockedTill) });
    }
  }

  // Login must not silently create an account, and signup must not silently log an
  // existing user in — both would send an OTP either way, hiding the actual problem.
  // Only enforced when the caller explicitly says which flow this is (`intent`); callers
  // that don't send it keep the old permissive (either-is-fine) behavior.
  if (intent === 'login' || intent === 'signup') {
    const table = role === 'astrologer' || role === 'vendor' ? 'astrologers' : 'customers';
    const idColumn = table === 'astrologers' ? 'phone_number' : 'mobile';
    const selectCols = table === 'astrologers' ? 'id, approval_status, is_suspended' : 'id';
    const { data: existingRows } = await supabase.from(table).select(selectCols).eq(idColumn, phoneNumber);
    // Admin "delete" soft-deletes astrologers with session/earnings history by setting
    // approval_status='rejected' + is_suspended=true together (see DELETE
    // /api/admin/astrologers/:id) — that specific combination means the account is meant
    // to be gone from the product's perspective, so it must not block the phone number
    // from signing up again. A plain suspension alone (is_suspended without the reject)
    // still counts as an existing account.
    const isSoftDeleted = (row) => table === 'astrologers' && row.approval_status === 'rejected' && row.is_suspended === true;
    const existing = (existingRows || []).filter((row) => !isSoftDeleted(row));
    const accountExists = existing.length > 0;

    if (intent === 'login' && !accountExists) {
      return res.status(404).json({
        success: false,
        code: 'NO_ACCOUNT',
        message: 'No account found for this number. Please sign up first.',
      });
    }
    if (intent === 'signup' && accountExists) {
      return res.status(409).json({
        success: false,
        code: 'ACCOUNT_EXISTS',
        message: 'An account already exists for this number. Please log in instead.',
      });
    }
  }

  // The store reviewer's fixed code. Deliberately placed AFTER the intent check and
  // BEFORE the send throttle: the bypass exists to skip the SMS, not to skip what a
  // login or a signup MEANS. Sitting above that check (until 2026-09-20) it answered
  // "OTP sent" to a login for a number with no account, so the app carried on as a
  // login, and a reviewer on a fresh install with no account row was dropped straight
  // onto Home -- never seeing the name step or the welcome screen. Now a login for a
  // missing account 404s as it does for everyone, the app turns that into a signup by
  // itself, and this block issues the same fixed code for it.
  if (phoneNumber === PLAY_STORE_REVIEWER_PHONE) {
    await otpStore.set(phoneNumber, {
      otp: PLAY_STORE_REVIEWER_OTP,
      sessionId: Date.now().toString(),
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000, // 30 days — reviewers can take a while
    });
    console.log(`[reviewer-otp] Fixed OTP issued for Play Store reviewer number ${phoneNumber}`);
    return res.status(200).json({
      success: true,
      message: 'OTP sent successfully',
      result: { Details: Date.now().toString() },
    });
  }

  if (QA_TEST_OTPS[phoneNumber]) {
    await otpStore.set(phoneNumber, {
      otp: QA_TEST_OTPS[phoneNumber],
      sessionId: Date.now().toString(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000, // 1 day — short-lived, manual QA only
    });
    console.log(`[qa-otp] Fixed OTP issued for internal QA test number ${phoneNumber}`);
    return res.status(200).json({
      success: true,
      message: 'OTP sent successfully',
      result: { Details: Date.now().toString() },
    });
  }

  // Server-side send throttle. The 60s cooldown in both apps is UI only and is
  // bypassed by calling this endpoint directly, so the real limit has to live
  // here. Runs after the reviewer short-circuit above (that path returns early
  // and is intentionally exempt) and before any SMS is billed.
  const existingOtpRow = await otpStore.get(phoneNumber);
  const throttle = await checkOtpSendThrottle(existingOtpRow);
  if (!throttle.allowed) {
    res.set('Retry-After', String(throttle.retryAfterSeconds));
    return res.status(429).json({
      success: false,
      code: 'OTP_THROTTLED',
      // Lets the caller tell "wait, then retry" from "stop typing in the number
      // field, the code is already in your inbox". Without it both apps treated
      // every throttle as a hard failure and left the user on the phone-number
      // screen with a live OTP they had nowhere to enter.
      codeStillValid: !!throttle.codeStillValid,
      retryAfterSeconds: throttle.retryAfterSeconds,
      message: throttle.message,
    });
  }

  // Cost circuit-breaker for the spray attack the per-number cap cannot see.
  if (await isGlobalOtpCapExceeded()) {
    return res.status(503).json({
      success: false,
      code: 'OTP_TEMPORARILY_UNAVAILABLE',
      message: 'We are unable to send OTPs right now. Please try again shortly.',
    });
  }

  // Generate a 6-digit OTP.
  // crypto.randomInt, not Math.random: Math.random is a non-cryptographic PRNG
  // whose internal state can be recovered from observed outputs, which for a
  // credential means OTPs become predictable without ever seeing the SMS.
  const otp = String(crypto.randomInt(100000, 1000000));
  const sessionId = Date.now().toString(); // Simple session ID

  // Store the OTP (hashed — see otpStore) with the rolling send counters.
  // Atomic claim — see otpStore.claimAndSet. checkOtpSendThrottle above is a
  // read-then-write and cannot, on its own, stop two simultaneous requests for
  // the same number from both passing it.
  // claimAndSet THROWS on an unexpected DB error (unlike the old fire-and-forget
  // upsert, which swallowed everything). This handler has no outer try/catch, so
  // an uncaught rejection here would leave the request hanging with no response
  // at all — the customer app has a 20s timeout and the vendor app 20s, but the
  // user still sits on a dead spinner until then, which is the exact failure
  // mode this audit exists to remove. Fail loudly and quickly instead.
  let claim;
  try {
    claim = await otpStore.claimAndSet(
      phoneNumber,
      { otp, sessionId, expiresAt: Date.now() + OTP_TTL_MS, sendMeta: throttle.sendMeta },
      existingOtpRow?.lastSentAtRaw || null,
    );
  } catch (err) {
    logError('otp-claim', err instanceof Error ? err : new Error(JSON.stringify(err)), { phone: phoneNumber });
    return res.status(503).json({
      success: false,
      message: 'Could not send the OTP right now. Please try again in a moment.',
    });
  }

  if (!claim.ok) {
    // Another request for this same number is already sending a code. Answering
    // with the normal throttle shape is the honest outcome: an OTP genuinely is
    // on its way, and both apps already adopt retryAfterSeconds into their
    // resend countdown. Critically, we do NOT send a second SMS — that is the
    // whole bug, since the upsert would leave the first-arriving code dead.
    const retryAfterSeconds = Math.ceil(OTP_RESEND_COOLDOWN_MS / 1000);
    res.set('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      success: false,
      code: 'OTP_THROTTLED',
      // A concurrent request is sending a code for this number as we speak, so
      // there is always something live to type in.
      codeStillValid: true,
      retryAfterSeconds,
      message: 'We already sent a code to this number. Please enter it — it is still valid.',
    });
  }

  const sentAt = claim.lastSentAt;

  // The code itself is deliberately NOT logged. It was previously printed in
  // full, which put live credentials into PM2 logs (and anywhere those get
  // shipped) for anyone with server or log access to read and use.
  console.log(`Generated OTP for ${phoneNumber} (role: ${role || 'unspecified'}, intent: ${intent || 'unspecified'}, session: ${sessionId})`);

  // Send the OTP, with automatic failover between providers (src/smsProviders.js).
  //
  // Was a single inline EnableX call. On 2026-08-20 OTP delivery stopped, and the
  // investigation showed the cause was NOT in this codebase — a message sent from
  // EnableX's own dashboard, with our backend entirely out of the loop, failed
  // identically. The real defect was that one provider going quiet took down
  // login and signup for both apps with no alternative route. sendOtpSms tries
  // the primary, confirms it actually DISPATCHED (acceptance is not dispatch —
  // that outage returned result:0 with a job id and every counter zero), and
  // falls through to a second provider when it can prove the first did nothing.
  //
  // The same `otp` goes to every provider on purpose: only one code is stored,
  // so issuing a fresh one per provider would risk the first SMS to arrive being
  // the dead one.
  if (smsProviders.enablexConfigured()) {
    const result = await smsProviders.sendOtpSms(toE164Strict(phoneNumber), otp, logError);

    if (!result.ok) {
      logError('otp-sms', new Error('Every SMS provider failed to send the OTP'), {
        phone: toE164Strict(phoneNumber),
        attempts: result.attempts,
      });
      // Roll the stored code back — telling the app it was sent when it was not
      // is what made the 2026-08-20 outage look random instead of like an outage.
      await otpStore.delete(phoneNumber);
      // HTTP 200 with success:false, NOT a 5xx — deliberate, and load-bearing.
      // backend.astrowani.com sits behind Cloudflare (confirmed: `Server:
      // cloudflare`), which REPLACES the body of any 5xx from the origin with
      // its own "error code: 502" page. The first version of this returned 502
      // and the apps showed a bare "something went wrong": axios threw, and
      // `error.response.data.message` did not exist because Cloudflare had
      // discarded our JSON. The explanation never reached the user.
      //
      // Both apps already branch on `res.data.success` and display
      // `res.data.message` when it is false (see Login.js in each app), so a
      // 200 carrying success:false is the one shape guaranteed to surface the
      // real reason through the CDN. Do not "fix" this back to a 5xx.
      return res.status(200).json({
        success: false,
        code: 'OTP_SEND_FAILED',
        message: 'We could not send the OTP right now. Our SMS provider is not delivering messages at the moment. Please try again shortly.',
      });
    }

    console.log(`OTP SMS sent via ${result.provider} for ${toE164Strict(phoneNumber)} (id: ${result.id})`);

    // Acceptance is still not DELIVERY. Confirm the carrier actually delivered it
    // and log the outcome, so a "no OTP arrived" report can be traced to a cause
    // instead of guessed at. Fire-and-forget: never delays the OTP response.
    // Only EnableX exposes a job-status API we poll; a fallback send is left to
    // its own provider's reporting.
    if (result.provider === 'enablex') {
      verifyEnxDelivery(
        result.id,
        toE164Strict(phoneNumber),
        Buffer.from(`${ENABLEX_APP_ID}:${ENABLEX_APP_KEY}`).toString('base64'),
        () => otpStore.refundSend(phoneNumber, sentAt),
        // RESCUE: the carrier did not deliver this code. Re-send the SAME code
        // through the fallback provider so the customer finally gets something,
        // instead of being left to re-request a code that keeps not arriving.
        //
        // The SAME code, never a fresh one: only one code is stored (as a hash),
        // so a new one would make whichever SMS arrives first the dead one —
        // exactly the bug otpStore.claimAndSet exists to prevent.
        async (reason) => {
          if (!smsProviders.msg91Configured()) {
            console.log(`[sms-rescue] no fallback provider configured; ${toE164Strict(phoneNumber)} gets no second route`);
            return;
          }

          // Only rescue if THIS send is still the one that matters. Re-read the
          // row rather than trusting the closure: up to 150s have passed, and in
          // that time the customer may have requested a new code (which replaced
          // this one), verified successfully (row deleted), or burned the guess
          // budget. Sending a superseded code would actively confuse them.
          const row = await otpStore.get(phoneNumber);
          if (!row) {
            console.log(`[sms-rescue] skipped for ${toE164Strict(phoneNumber)}: code already used or gone`);
            return;
          }
          // Compare by INSTANT, never by string. Postgres hands this back as
          // `...+00:00` while claimAndSet produced `...Z` from toISOString() —
          // the same moment in two spellings, so `!==` is true for every single
          // send and would silently disable this rescue entirely.
          const sameSend = row.lastSentAt === new Date(sentAt).getTime();
          if (!sameSend) {
            console.log(`[sms-rescue] skipped for ${toE164Strict(phoneNumber)}: a newer code has replaced this one`);
            return;
          }
          if ((row.attempts ?? 0) >= OTP_MAX_ATTEMPTS) {
            console.log(`[sms-rescue] skipped for ${toE164Strict(phoneNumber)}: guess budget already spent`);
            return;
          }

          // Give the rescued code a full TTL from now. It is ~150s old, so what
          // remains is too little to type by the time the SMS lands.
          await otpStore.extendExpiry(phoneNumber, sentAt, Date.now() + OTP_TTL_MS);

          const fb = await smsProviders.sendViaMsg91(toE164Strict(phoneNumber), otp);
          if (fb.ok) {
            // A log line only — NOT logError. logError reports to Sentry as an
            // error, and a successful rescue is the system working: routing it
            // there paged the owner with a "high priority" alert for the first
            // real rescue (2026-09-18). The failed-delivery that led here is
            // already recorded by settle() above.
            console.log(`[sms-rescue] re-sent via msg91 for ${toE164Strict(phoneNumber)} (id: ${fb.id}; enablex: ${reason})`);
          } else {
            logError('sms-rescue', new Error('Primary SMS was not delivered AND the fallback re-send also failed'), {
              phone: toE164Strict(phoneNumber), enablexReason: reason, msg91Reason: fb.reason,
            });
          }
        },
      );
    }
  } else {
    console.log('EnableX keys not configured. Skipping actual SMS sending. OTP is:', otp);
  }

  // Return success to the app
  return res.status(200).json({
    success: true,
    message: 'OTP sent successfully',
    result: {
      Details: sessionId, // This maps to response.data.result.Details in Login.js
    }
  });
});

/**
 * Endpoint to verify an OTP
 */
app.post('/api/users/mobile-otp-verify', async (req, res) => {
  // `termsAccepted` tells us the account came from the Register screen's explicit
  // checkbox rather than the Login screen's passive notice. It is a label only —
  // the timestamp itself is stamped server-side (see termsAcceptanceFields).
  // deviceId / appVersion are sent by updated vendor builds only. `devicePlatform` is
  // sent by updated builds of BOTH apps — the vendor app records it per-device in
  // vendor_devices, and the customer app since 2026-10-19 records it on the customer row
  // (customers.platform / signup_platform, sql/customer_platform.sql), which is what
  // lets the admin tell iPhone and Android apart once the App Store listing is live.
  // Their ABSENCE is normal and must keep working — see the compatibility rule in
  // src/vendorDevices.js, and note that an absent platform is recorded as NOTHING
  // rather than 'unknown' (src/devicePlatform.js).
  // acquisitionSource / acquisitionRaw are the Play Install Referrer the app read for
  // itself (Android only, and only on builds that ship the native reader). They are
  // recorded ONLY when this verify creates the account — see the insert below.
  const {
    phoneNumber: rawPhoneNumber, otp, fcmToken, role, referralCode, termsAccepted,
    deviceId, devicePlatform, appVersion, acquisitionSource, acquisitionRaw,
  } = req.body;

  if (!rawPhoneNumber || !otp) {
    return res.status(400).json({ success: false, message: 'Phone number and OTP are required' });
  }

  // Same canonicalization as the request endpoint — this is what makes the
  // account lookup below and the JWT `phone` claim consistent regardless of how
  // the number was typed. See normalizePhone.
  const phoneNumber = normalizePhone(rawPhoneNumber);
  if (!phoneNumber) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_PHONE_NUMBER',
      message: 'That does not look like a valid 10-digit Indian mobile number. Please check it and try again.',
    });
  }

  const otpKey = phoneNumber;
  {
    const lockedTill = await otpGuard.lockedUntil(phoneNumber);
    if (lockedTill) {
      return res.status(429).json({ success: false, code: 'OTP_LOCKED', message: otpLockedMessage(lockedTill) });
    }
  }
  const storedData = await otpStore.get(phoneNumber);

  if (!storedData) {
    return res.status(400).json({
      success: false,
      code: 'OTP_NOT_REQUESTED',
      message: 'No OTP requested for this number. Please request a new code.',
    });
  }

  if (Date.now() > storedData.expiresAt) {
    await otpStore.delete(otpKey);
    return res.status(400).json({
      success: false,
      code: 'OTP_EXPIRED',
      message: 'That code has expired. Please request a new one.',
    });
  }

  // Burn the code once the guess budget is spent. Without this the endpoint
  // counted nothing: a wrong OTP left the code live, so all 1,000,000 six-digit
  // combinations could be ground down with concurrent requests inside the
  // 5-minute window. The attempt cap — not the HTTP rate limiter — is what
  // actually makes a short numeric OTP safe, because it is keyed to the code
  // rather than to the caller's IP (which CGNAT makes meaningless anyway).
  if (storedData.attempts >= OTP_MAX_ATTEMPTS) {
    await otpStore.delete(otpKey);
    return res.status(429).json({
      success: false,
      code: 'OTP_ATTEMPTS_EXCEEDED',
      message: 'Too many incorrect attempts. Please request a new OTP.',
    });
  }

  // New rows store only the HMAC; `otp` is populated solely on rows written by
  // the previous code path, so keep that comparison alive for codes already in
  // flight across the deploy. Both sides use a constant-time compare.
  const submitted = String(otp).trim();
  const matches = storedData.otpHash
    ? safeEqualHex(storedData.otpHash, hashOtp(submitted))
    : storedData.otp === submitted;

  if (!matches) {
    const used = await otpStore.recordFailedAttempt(otpKey, storedData.attempts);
    // Counts across codes, so requesting a fresh code does not reset the attacker.
    const lockedTill = await otpGuard.recordFailure(phoneNumber);
    if (lockedTill) {
      await otpStore.delete(otpKey);
      return res.status(429).json({ success: false, code: 'OTP_LOCKED', message: otpLockedMessage(lockedTill) });
    }
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - used);
    if (remaining === 0) {
      await otpStore.delete(otpKey);
      return res.status(429).json({
        success: false,
        code: 'OTP_ATTEMPTS_EXCEEDED',
        message: 'Too many incorrect attempts. Please request a new OTP.',
      });
    }
    return res.status(400).json({
      success: false,
      code: 'OTP_INVALID',
      attemptsRemaining: remaining,
      message: `Invalid OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
    });
  }

  // OTP is valid!
  await otpStore.delete(otpKey); // Clear OTP after successful use
  otpGuard.clear(phoneNumber); // a successful login resets the wrong-guess counter

  const isVendor = role === 'astrologer' || role === 'vendor';
  let supabaseCustomerId = null;
  // True only when this verify created the customer row. The app uses it to send
  // an existing customer who came in through the signup screen (the first screen
  // since 2026-09-20) straight to Home instead of the name step.
  let isNewAccount = false;
  // True when a Supabase call in the CUSTOMER lookup/create path below failed
  // even after a retry — meaning we genuinely don't know whether this phone
  // now has an account, not just "it doesn't". Scoped to customers because
  // that's the path the 2026-10-07 signup-drop investigation traced this to
  // (see src/supabaseRetry.js for why a short retry is safe here and why this
  // isn't a Supabase-side outage or this project hitting its connection cap).
  // The vendor branch's existing behaviour on error is unchanged.
  let accountLookupFailed = false;
  try {
    if (isVendor) {
      // Vendors are never auto-created here — an astrologer account needs the full
      // Registration form (specialties, experience, etc.), which runs *after* this verify
      // succeeds for a brand-new number. Login-time verify just looks up the existing row.
      const { data: astroList, error } = await withSupabaseRetry(() => supabaseService
        .from('astrologers')
        .select('id')
        .eq('phone_number', phoneNumber)
        .limit(1));
      if (error) throw error;
      if (astroList && astroList.length > 0) {
        supabaseCustomerId = astroList[0].id;
        // Signing in clears the signed-out mark. Done here rather than in the app so
        // it cannot be skipped by an older build, and folded into the same write as
        // the fcm_token so a login costs one round trip either way.
        // NOTE: this deliberately does NOT switch is_online back on. That is the
        // astrologer's own switch and only they may assert they are sitting there
        // ready to answer — silently flipping it on at login is exactly the lie this
        // whole change exists to remove.
        // Per-device sign-in. The legacy columns below are STILL maintained: old
        // builds send no deviceId, and the reachability rule falls back to them for
        // any astrologer with no device rows. See src/vendorDevices.js.
        await vendorDevices.registerDevice(supabaseCustomerId, {
          deviceId,
          fcmToken,
          platform: devicePlatform,
          appVersion,
        });

        const loginPatch = { logged_out_at: null };
        if (fcmToken) loginPatch.fcm_token = fcmToken;
        const { error: updateError } = await supabaseService
          .from('astrologers').update(loginPatch).eq('id', supabaseCustomerId);
        if (updateError) {
          // A missing logged_out_at column (migration not yet applied) must not break
          // login. Retry with just the token, which is the pre-existing behaviour.
          console.error('Astrologer login patch failed:', updateError.message);
          if (fcmToken) {
            await supabaseService
              .from('astrologers').update({ fcm_token: fcmToken }).eq('id', supabaseCustomerId);
          }
        }
      }
      // else: no row yet (signup) — leave supabaseCustomerId null, app completes
      // registration next and gets a real token from that step instead.
    } else {
      // Look up or create the customer in Supabase to get the real UUID.
      // Uses the service-role client so this write can't be silently blocked by RLS.
      const { data: customersList, error } = await withSupabaseRetry(() => supabaseService
        .from('customers')
        .select('id, name')
        .eq('mobile', phoneNumber)
        .limit(1));

      if (error) {
        accountLookupFailed = true;
        throw error;
      }

      if (customersList && customersList.length > 0) {
        supabaseCustomerId = customersList[0].id;

        // Which platform they are on RIGHT NOW. Rewritten on every login, latest wins —
        // this is the operational half of the pair ("is iOS recharge broken?"), while
        // `signup_platform` on the create branch below records where the account came
        // from and is never touched again. See sql/customer_platform.sql.
        //
        // Built as a patch object, mirroring the vendor branch above, SPECIFICALLY
        // because the write below used to be gated on `if (fcmToken)` — a customer who
        // never granted notification permission, or whose token lookup failed, would
        // otherwise never have a platform recorded at all. That is a large and
        // completely invisible hole to leave in the one column this exists for.
        //
        // Only set when the request actually sent a platform: an installed build that
        // predates the app-side change sends nothing, and stamping 'unknown' over a
        // value a previous login established correctly would be strictly worse than
        // leaving it alone.
        const loginPlatform = normalizePlatform(devicePlatform);
        const customerLoginPatch = {};
        if (fcmToken) customerLoginPatch.fcm_token = fcmToken;
        if (loginPlatform) customerLoginPatch.platform = loginPlatform;

        if (Object.keys(customerLoginPatch).length > 0) {
          const { error: updateError } = await supabaseService
            .from('customers').update(customerLoginPatch).eq('id', supabaseCustomerId);
          if (updateError) {
            console.error('Failed to update customer login state:', updateError.message);
            // A missing `platform` column (migration not yet applied) must not cost the
            // fcm_token write, which is what keeps them reachable. Retry with just the
            // token — the pre-existing behaviour. Same shape as the astrologer branch.
            if (isMissingColumnError(updateError) && fcmToken) {
              const { error: retryError } = await supabaseService
                .from('customers').update({ fcm_token: fcmToken }).eq('id', supabaseCustomerId);
              if (retryError) {
                console.error('Failed to update customer fcm_token on retry:', retryError.message);
              } else {
                console.warn(
                  '[platform] customers has no platform column — run ' +
                  'sql/customer_platform.sql. Login succeeded; platform NOT recorded.',
                );
              }
            }
          }
        }

        if (fcmToken) {
          // They are reachable again, so drop any "app removed" mark a previous failed
          // push left behind — otherwise a customer who reinstalled would be shown as
          // gone forever while their notifications quietly worked. Not awaited: a login
          // must not wait on, or fail over, bookkeeping.
          clearAppRemovedMark(supabaseCustomerId).catch(() => {});
        }
      } else {
        // Create a new customer row — gets their own referral code to share, and (if they
        // signed up using someone else's code) a pending referral row. The referrer isn't
        // rewarded yet — that happens once this new customer completes their first session
        // (see sessionManager.js's maybeRewardReferral), not just for signing up.
        let referrerId = null;
        if (referralCode) {
          const { data: referrerRow } = await supabaseService
            .from('customers').select('id').eq('referral_code', String(referralCode).toUpperCase()).limit(1).maybeSingle();
          referrerId = referrerRow?.id || null;
        }

        // Account creation IS the acceptance point for a customer: both the
        // Register screen (explicit checkbox) and the Login screen (the "By
        // signing up, you agree…" notice above the button) lead here. The source
        // column keeps the two distinguishable, because they are not equally
        // strong evidence.
        const { data: newCustomer, error: insertError } = await withSupabaseRetry(() => insertAccountRow(
          'customers',
          {
            mobile: phoneNumber,
            wallet_balance: 0,
            fcm_token: fcmToken || null,
            referral_code: generateReferralCode(),
          },
          termsAccepted ? 'signup_form' : 'login_notice',
        ));
        if (insertError) {
          // A retry on a genuine network blip (the Cloudflare-522 case: Cloudflare
          // connected to Supabase but the response never finished) can mean the
          // FIRST attempt actually created the row and only its response was lost
          // — customers.mobile is uniquely constrained (uq_customers_mobile), so a
          // retry in that case comes back as a duplicate-key error, not a second
          // row. Re-checking by phone tells these two cases apart instead of
          // either creating a duplicate or discarding a real signup.
          const { data: recheck, error: recheckError } = await supabaseService
            .from('customers').select('id').eq('mobile', phoneNumber).limit(1);
          if (!recheckError && recheck && recheck.length > 0) {
            supabaseCustomerId = recheck[0].id;
            isNewAccount = true; // this request's attempt is what created it
          } else {
            accountLookupFailed = true;
            throw insertError;
          }
        } else {
          supabaseCustomerId = newCustomer?.id;
          isNewAccount = !!newCustomer?.id;
        }

        // A number that used the welcome chat (or was a real customer) before deleting its
        // account must not get it again. Best-effort; see src/offerGuard.js.
        if (supabaseCustomerId) await offerGuard.stampFreeChatForReturningNumber(supabaseCustomerId, phoneNumber);

        // A number that left the platform owing money cannot erase that by deleting and
        // re-registering — carries any unapplied negative balance onto this new row.
        // Best-effort; see src/debtGuard.js.
        if (supabaseCustomerId) await debtGuard.applyCarriedDebt(supabaseCustomerId, phoneNumber);

        // Where they came from — stamped ONLY here, on the branch that creates the
        // account, and never on the existing-customer branch above. A returning
        // customer who reinstalls after scanning a poster carries that poster's
        // referrer, and crediting it would re-attribute someone the QR did not win;
        // acquisition is a property of the account's origin, not of a login.
        //
        // A SEPARATE write rather than part of insertAccountRow, deliberately: that
        // helper drops its optional columns as one group on a missing-column error,
        // so folding these in would mean an unapplied migration silently costs the
        // terms-acceptance record too — which is legally meaningful, while this is
        // only a marketing attribution. Best-effort on purpose: the account already
        // exists by this point and a failure here must never fail the signup.
        let acquiredSource = null;
        if (supabaseCustomerId) {
          const { source: acqSource, raw: acqRaw } = acquisition.resolveFromRequest({
            acquisitionSource, acquisitionRaw,
          });
          acquiredSource = acqSource || null;
          if (acqSource || acqRaw) {
            const { error: acqError } = await supabaseService
              .from('customers')
              .update({ acquisition_source: acqSource, acquisition_raw: acqRaw })
              .eq('id', supabaseCustomerId);
            if (acqError) {
              if (isMissingColumnError(acqError)) {
                console.warn(
                  '[acquisition] customers has no acquisition_* columns — run ' +
                  'sql/acquisition_source.sql. Signup succeeded; attribution NOT recorded.',
                );
              } else {
                console.error('[acquisition] could not record source:', acqError.message);
              }
            }
          }
        }

        // Which platform this ACCOUNT was created on, plus the current-platform column
        // the login branch above maintains. `signup_platform` is written here and never
        // again — it is the reporting half of the pair ("how many of last month's
        // signups were iPhone?", "is the App Store listing converting?"), which a
        // latest-wins column cannot answer once anybody changes handset. See
        // sql/customer_platform.sql for the full split.
        //
        // A SEPARATE write rather than folded into the acquisition update just above,
        // and this is the important part: that update only runs `if (acqSource ||
        // acqRaw)`, and BOTH are always null on iOS — there is no Play Install Referrer
        // equivalent on an iPhone. Folding this in would therefore silently skip the
        // exact platform the column was added to measure. Not folded into
        // insertAccountRow either, for the same reason the acquisition write is not:
        // that helper drops its optional columns as one group on a missing-column
        // error, so an unapplied migration would also cost the terms-acceptance record,
        // which is legally meaningful where this is operational.
        //
        // Best-effort on purpose: the account already exists by this point and a
        // failure here must never fail a signup.
        if (supabaseCustomerId) {
          const signupPlatform = normalizePlatform(devicePlatform);
          if (signupPlatform) {
            const { error: platformError } = await supabaseService
              .from('customers')
              .update({ platform: signupPlatform, signup_platform: signupPlatform })
              .eq('id', supabaseCustomerId);
            if (platformError) {
              if (isMissingColumnError(platformError)) {
                console.warn(
                  '[platform] customers has no platform columns — run ' +
                  'sql/customer_platform.sql. Signup succeeded; platform NOT recorded.',
                );
              } else {
                console.error('[platform] could not record signup platform:', platformError.message);
              }
            }
          }
        }

        // The free call the app has ALREADY told this person they won. The gift-box
        // reveal says "aapne jeet li hai 11 minute ki free call" to every signed-out
        // first launch, before they have an account and with no eligibility check, so
        // the entitlement is granted here to make that true rather than the wording
        // softened (owner, 2026-10-19). See src/welcomePromise.js for what it grants
        // (the same free_call_invites row the admin card writes), who gets it (the
        // Audience Targeting `welcome_promise` feature — everyone today, narrowable to
        // particular ad sources later with no deploy), and the one refusal kept (a
        // number that already used its free call on an account it then deleted).
        //
        // ON THE CREATE BRANCH ONLY, like the attribution above and for the same
        // reason: a returning customer logging in has just been promised nothing.
        // Takes the source that was resolved a few lines up rather than re-reading
        // the row, so it cannot race that update. Best-effort and never throws.
        if (supabaseCustomerId && isNewAccount) {
          await welcomePromise.grantOnSignup(supabaseCustomerId, {
            mobile: phoneNumber,
            acquisitionSource: acquiredSource,
          });
        }

        if (referrerId && supabaseCustomerId && referrerId !== supabaseCustomerId) {
          await supabaseService.from('referrals').insert([{
            referrer_customer_id: referrerId,
            referred_customer_id: supabaseCustomerId,
            referral_code: String(referralCode).toUpperCase(),
            status: 'pending',
          }]);
        }
      }
    }
  } catch (e) {
    console.error('Could not look up/create Supabase account:', e.message);
    if (accountLookupFailed) noteReadFailure('otp-verify-account', e);
  }

  // Do NOT hand out a token when we can't tell whether this phone has an
  // account — the old behaviour fell through to a JWT with a fake id and
  // isNewAccount:false, which the app read as "welcome back" for someone who
  // was never actually signed up. The OTP is already burned at this point, same
  // as any other failure past that line, so the app has to ask for a fresh one.
  if (accountLookupFailed) {
    return res.status(503).json({
      success: false,
      code: 'ACCOUNT_LOOKUP_FAILED',
      message: 'Could not complete sign in right now. Please try again in a few seconds.',
    });
  }

  // Generate JWT token with the real Supabase UUID
  const token = jwt.sign(
    // `role` used to be copied from the request body, which let anyone mint a token
    // claiming role:'admin' (security audit 2026-11-13). Server-decided now.
    { id: supabaseCustomerId || `user_${Date.now()}`, userId: supabaseCustomerId, phone: phoneNumber, role: isVendor ? 'astrologer' : 'customer' },
    JWT_SECRET,
    { expiresIn: '30d' }
  );

  console.log(`User ${phoneNumber} logged in successfully. Supabase ID: ${supabaseCustomerId}`);

  // Already signed in somewhere else? Tell the app so it can warn before letting
  // them in. Sending it on the SUCCESS response, rather than refusing the login, is
  // deliberate: the OTP has already been consumed by this point, so a refusal would
  // force a fresh OTP just to answer a question. The app decides what to do —
  // confirm and take over via /api/vendor/devices/sign-out-others, or sign itself
  // out. Only ever populated for astrologers on a build that sends a deviceId.
  let otherDevices = [];
  if (isVendor && supabaseCustomerId && deviceId) {
    try {
      otherDevices = (await vendorDevices.listOtherDevices(supabaseCustomerId, deviceId))
        .map((d) => ({ platform: d.platform || 'unknown', lastSeenAt: d.last_seen_at }));
    } catch (e) {
      // A warning that cannot be built must never block a sign-in.
      console.error('[otp-verify] could not list other devices:', e.message);
    }
  }

  // Return token to the app
  return res.status(200).json({
    success: true,
    message: 'OTP verified successfully',
    token: token,
    user: { id: supabaseCustomerId || `user_${Date.now()}`, phoneNumber, role },
    isNewAccount,
    otherDevices,
  });
});

/**
 * Endpoint for Email OTP Request (Placeholder)
 */
app.post('/api/users/login-with-email', (req, res) => {
  return res.status(200).json({
    success: true,
    message: 'Email OTP flow not fully implemented in this backend yet',
  });
});

app.get('/', (req, res) => {
  res.send('Astrowani Backend API is running!');
});

// Two health endpoints, and the split is the point.
//
// This used to be ONE cheap endpoint that did no DB round-trip, with a comment
// explaining that was deliberate: "a slow/failing DB shouldn't look identical to
// the whole VPS being down." That reasoning is right, and it is preserved below
// as /health/live. But taken alone it made the monitor blind — see the note on
// /health for the 9-hour outage it slept through on 2026-08-26.
//
//   /health       deep    — checks the database too, 503 if it cannot reach it.
//                           This is what uptime-check.yml polls, because "the API
//                           answers but every query fails" is still an outage.
//   /health/live  shallow — process liveness only, never touches a dependency.
//                           Use this to tell a crash/restart loop apart from a
//                           dependency outage, which was the original concern.
// ─────────────────────────────────────────────────────────────────────────────
// Health check — DEEP, on purpose.
//
// WHY THIS IS NOT JUST "return 200":
// It used to be exactly that, and on 2026-08-26 that cost ~9 hours of downtime.
// The VPS rebooted (unattended-upgrades), the backend restarted, re-read .env,
// and picked up a SUPABASE_SERVICE_ROLE_KEY that Supabase rejects — PGRST303
// "JWT issued at future". Every real request failed: astrologer lists empty,
// banners empty, profiles blank, profile saves 404.
//
// And .github/workflows/uptime-check.yml stayed GREEN the entire time, because
// this endpoint only ever proved "Node is running and Express can route". It
// never touched the thing that was broken. The alarm existed; it watched the
// wrong wire.
//
// So it now actually queries the database, and answers 503 when it cannot. That
// makes the existing 15-minute uptime workflow catch this whole class of outage
// instead of sleeping through it.
//
// Kept cheap deliberately: the endpoint is public and polled, so the result is
// cached briefly, the query reads a single key from the smallest table, and it
// races a timeout so a hanging Supabase cannot hang the health check itself.
// ─────────────────────────────────────────────────────────────────────────────
const HEALTH_CACHE_MS = 20000;
const HEALTH_DB_TIMEOUT_MS = 5000;
let healthCache = { at: 0, ok: null, detail: null };

async function probeDatabase() {
  const timeout = new Promise((resolve) =>
    setTimeout(
      () => resolve({ ok: false, detail: 'timeout after ' + HEALTH_DB_TIMEOUT_MS + 'ms' }),
      HEALTH_DB_TIMEOUT_MS,
    ),
  );
  const query = (async () => {
    try {
      // Uses the SAME client every real request uses, which is the entire point:
      // a credential the rest of the app cannot use must fail here too.
      const { error } = await supabase.from('app_settings').select('key').limit(1);
      if (error) return { ok: false, detail: error.message || 'query failed' };
      return { ok: true, detail: null };
    } catch (err) {
      return { ok: false, detail: err.message || 'threw' };
    }
  })();
  return Promise.race([query, timeout]);
}

// Probe once at boot and say so loudly. The previous startup check only warned
// when SUPABASE_SERVICE_ROLE_KEY was MISSING — never when it was present but
// invalid, which is exactly the state that caused the outage. It booted silently.
(async () => {
  const r = await probeDatabase();
  if (r.ok) {
    console.log('[startup] database reachable — Supabase credential is valid.');
  } else {
    console.error('[startup] DATABASE UNREACHABLE: ' + r.detail);
    console.error(
      '[startup] The API is up but will fail almost every request. Check ' +
        'SUPABASE_SERVICE_ROLE_KEY. NOTE: sb_secret_* keys are rejected on this ' +
        'project (PGRST303 "JWT issued at future") — use the legacy service_role JWT.',
    );
  }
})();

app.get('/health', async (req, res) => {
  const now = Date.now();
  if (now - healthCache.at > HEALTH_CACHE_MS) {
    const r = await probeDatabase();
    healthCache = { at: now, ok: r.ok, detail: r.detail };
  }
  // Second signal, independent of the probe above: many endpoints swallow their
  // own read failures on purpose (see src/degradation.js). If a lot of DIFFERENT
  // ones are failing at once, the API is answering 200s full of nothing -- which
  // is exactly what the 2026-08-26 outage looked like from the outside. Treat
  // that as unhealthy even when the probe query itself happens to succeed.
  const deg = getDegradation();
  const healthy = healthCache.ok && !deg.degraded;

  const body = {
    status: healthy ? 'ok' : 'degraded',
    uptimeSeconds: Math.floor(process.uptime()),
    checks: {
      process: 'ok',
      database: healthCache.ok ? 'ok' : 'fail',
      reads: deg.degraded ? 'fail' : 'ok',
    },
  };
  if (!healthCache.ok) body.detail = healthCache.detail;
  if (deg.failures) {
    body.recentReadFailures = {
      count: deg.failures,
      scopes: deg.scopes,
      windowMinutes: deg.windowMinutes,
      lastMessage: deg.lastMessage,
    };
  }
  // 503 so a monitor that only reads the status code still fires.
  return res.status(healthy ? 200 : 503).json(body);
});

// Liveness only — "is the process up", no dependencies. Kept separate so a
// crash/restart loop stays distinguishable from a dependency outage.
app.get('/health/live', (req, res) => {
  res.status(200).json({ status: 'ok', uptimeSeconds: Math.floor(process.uptime()) });
});

// ==========================================
// MOCK ENDPOINTS TO PREVENT 404 CRASHES
// ==========================================

// Whether a customer row has the core profile fields filled (hand/palm photo excluded).
// Same rule as the customer app's utils/profileGate.js: name, gender, marital
// status, date and place of birth. Email, photo and time of birth are optional.
function customerProfileComplete(row) {
  if (!row) return false;
  const s = (v) => (v == null ? '' : String(v)).trim();
  return !!(s(row.name) && s(row.gender) && s(row.marital_status) && s(row.dob) && s(row.place_of_birth));
}

// astrologerProfileComplete + astrologerVisibleToCustomers live in
// src/astrologerVisibility.js (shared with the website profile pages).
const { astrologerProfileComplete, astrologerVisibleToCustomers } = require('./src/astrologerVisibility');

// Maps a customers row to the profile shape the app consumes.
//
// `decoded` is normalised rather than defaulted in the signature: a default
// parameter only applies to `undefined`, so an explicit null argument sailed
// straight past `decoded = {}` and `decoded.userId` threw. The callers resolve
// it from the request, and one of them legitimately produces null (no auth
// header at all), so this helper must tolerate it (ASTROWANI-BACKEND-M).
function toProfile(row, decoded) {
  const d = decoded || {};
  return {
    id: row?.id || d.userId || d.id || null,
    name: row?.name || 'User',
    email: row?.email || '',
    phone: row?.mobile || d.phone || '',
    gender: row?.gender || '',
    dob: row?.dob || '',
    timeOfBirth: row?.time_of_birth || '',
    placeOfBirth: row?.place_of_birth || '',
    state: row?.state || '',
    maritalStatus: row?.marital_status || '',
    // NOT routed through src/imageUrl.js, deliberately — and do not "finish
    // the job" by adding it. The app POSTs this value straight back on a
    // profile save (`if (b.profilePic != null ...) upd.profile_image = ...`
    // in PUT /api/users/profile), so returning a render URL here would
    // write that URL into the column; transformedUrl refuses a URL that
    // already carries a query string, so the photo would be pinned at
    // AVATAR width for good. This is also a customer fetching their OWN
    // photo once — 0.5 MB/day measured 2026-11-13. Only read-only display
    // surfaces get the helper; write-back paths must stay raw.
    profilePic: row?.profile_image || '',
    handPic: row?.hand_image || '',
    isProfileComplete: customerProfileComplete(row),
    freeBotChatCredited: !!row?.free_bot_chat_credited_at,
  };
}

// jwt.verify throws these for a token that is expired, tampered with, or signed with
// an old secret. That is the customer's session ending, not a server fault: answer
// 401 so the app's session interceptor sends them back to Login. These used to fall
// into the generic catch and come back as 500 -- which the app does not treat as
// "log in again", so the profile screen just broke -- and every one was reported to
// Sentry as a backend error (ASTROWANI-BACKEND-6 / -8).
function isAuthTokenError(err) {
  return !!err && (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError' || err.name === 'NotBeforeError');
}
function sendSessionExpired(res) {
  return res.status(401).json({ success: false, code: 'SESSION_EXPIRED', message: 'Your session has expired. Please log in again.' });
}

// Resolves the customer row for the request's JWT (by phone, then UUID).
async function getCustomerRowFromReq(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return { decoded: null, row: null };
  const token = authHeader.replace('Bearer ', '');
  const decoded = jwt.verify(token, JWT_SECRET);
  const userId = decoded.userId || decoded._id || decoded.id;
  let row = null;
  if (decoded.phone) {
    // Tolerant of legacy phone formats on either side. A JWT minted before the
    // Aug-2026 normalization carries a raw claim ("+919119395097") while the
    // migrated column holds bare digits ("9119395097"), and an exact .eq() then
    // finds nothing — which surfaced as GET /profile returning a BLANK form
    // (toProfile fills every field with '' for a null row, under success:true)
    // and PUT /profile answering 404 "Customer not found". Same person, same
    // handset, just a stale token. See src/customerLookup.js.
    row = await findCustomerByPhone(supabase, decoded.phone, '*');
  }
  if (!row && String(userId).includes('-')) {
    const { data } = await supabase.from('customers').select('*').eq('id', userId).single();
    if (data) row = data;
  }
  return { decoded, row };
}

// User Profile — read
app.get('/api/users/profile', async (req, res) => {
  try {
    const { decoded, row } = await getCustomerRowFromReq(req);

    // No Authorization header at all. getCustomerRowFromReq returns a null
    // `decoded` for that, which is NOT the same as a token it could not verify
    // (that throws and is handled in the catch below). It has to be answered
    // here: the guard underneath is deliberately "valid token, no row", so a
    // header-less request used to fall through to toProfile(null, null) and
    // 500, reporting a caller's missing credentials as a backend error. An
    // unauthenticated read of somebody's profile is a 401 like any other.
    if (!decoded) return sendSessionExpired(res);

    // A VALID token whose customer row cannot be resolved is a FAILURE, not an
    // empty profile, and that difference matters to the person holding the phone.
    // This used to answer 200 success:true with every field '' -- toProfile(null)
    // fills blanks -- so the app rendered an empty Edit Profile form. The customer
    // retyped their details, hit save, and PUT answered 404 'Customer not found'.
    // Their input was lost twice over: once because we showed them nothing, once
    // because we refused to keep what they typed. Reported from a real phone on
    // 2026-08-26 during the Supabase-credential outage.
    //
    // A genuinely new customer is NOT this case: signup creates the row, so they
    // resolve fine and legitimately see blank fields.
    if (decoded && !row) {
      noteReadFailure('profile-lookup', new Error('valid token but no customer row resolved'));
      return res.status(503).json({
        success: false,
        code: 'PROFILE_UNAVAILABLE',
        message: 'We could not load your profile just now. Please try again in a moment.',
      });
    }

    // Which welcome offers this customer is still in the audience for. Added here
    // rather than inside toProfile() so that helper stays synchronous and pure.
    //
    // This endpoint is where the APP learns its own segment: Home already calls it on
    // mount, and the row is already loaded with select('*'), so both the decision and
    // its delivery are free. Everything is `true` until an admin writes a rule, and a
    // customer with no acquisition_source (all 701 pre-tracking signups, every iOS
    // customer) stays `true` unless a rule names `unknown` explicitly.
    const profile = toProfile(row, decoded);
    try {
      const { segment, features } = await audienceRules.decide(row);
      profile.segment = segment;
      profile.freeCallAllowed = features.free_call !== false;
      profile.freeChatAllowed = features.free_chat !== false;
    } catch (_) {
      // decide() already swallows its own failures; this is belt and braces so a
      // profile read can never break over a marketing gate.
      profile.freeCallAllowed = true;
      profile.freeChatAllowed = true;
    }
    return res.status(200).json({ success: true, data: profile });
  } catch (err) {
    if (isAuthTokenError(err)) return sendSessionExpired(res);
    noteReadFailure('profile-get', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch profile' });
  }
});

// User Profile — update. Writes every customer-entered field to the customers row.
app.put('/api/users/profile', async (req, res) => {
  try {
    const { decoded, row } = await getCustomerRowFromReq(req);
    // As in the GET above. Without this, a request carrying no credentials was
    // told "we could not save your profile just now, please try again" -- which
    // invites a retry that can never work -- instead of being sent to Login.
    if (!decoded) return sendSessionExpired(res);
    if (!row || !row.id) {
      // Same root cause as the GET above. 404 'Customer not found' read as
      // "your account does not exist" -- alarming and wrong. The account was
      // fine; we just could not resolve it from the token.
      noteReadFailure('profile-save', new Error('valid token but no customer row resolved'));
      return res.status(503).json({
        success: false,
        code: 'PROFILE_UNAVAILABLE',
        message: 'We could not save your profile just now. Your details were not changed. Please try again in a moment.',
      });
    }

    const b = req.body || {};
    const upd = {};
    // Accept both flat + legacy shapes the app may send.
    if (b.name != null || b.firstName != null) upd.name = (b.name ?? b.firstName) || null;
    if (b.email != null) upd.email = b.email || null;
    if (b.gender != null) upd.gender = b.gender || null;
    if (b.dob != null || b.dateOfBirth != null) {
      const d = b.dob ?? b.dateOfBirth;
      upd.dob = d ? new Date(d).toISOString().split('T')[0] : null;
    }
    if (b.timeOfBirth != null || b.time_of_birth != null) upd.time_of_birth = (b.timeOfBirth ?? b.time_of_birth) || null;
    if (b.placeOfBirth != null || b.place_of_birth != null || b.city != null) {
      upd.place_of_birth = (b.placeOfBirth ?? b.place_of_birth ?? b.city) || null;
    }
    if (b.state != null) upd.state = b.state || null;
    if (b.maritalStatus != null || b.marital_status != null) upd.marital_status = (b.maritalStatus ?? b.marital_status) || null;
    if (b.profilePic != null || b.profile_image != null) upd.profile_image = (b.profilePic ?? b.profile_image) || null;
    if (b.handPic != null || b.hand_image != null) upd.hand_image = (b.handPic ?? b.hand_image) || null;

    const { data, error } = await supabase
      .from('customers').update(upd).eq('id', row.id).select('*').single();
    if (error) throw error;
    return res.status(200).json({ success: true, data: toProfile(data, decoded) });
  } catch (err) {
    if (isAuthTokenError(err)) return sendSessionExpired(res);
    console.error('PUT /api/users/profile error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update profile' });
  }
});

// Reads a single app_settings value, falling back to `fallback` if missing/error.
async function getSetting(key, fallback) {
  try {
    const { data } = await supabase
      .from('app_settings').select('value').eq('key', key).limit(1);
    if (data && data.length && data[0].value != null) return data[0].value;
  } catch (_) {}
  return fallback;
}

// Banners — admin-authored (table `banners`), shape preserved for both apps.
// `?app=customer|vendor` returns banners targeted at that app plus any 'both';
// no param returns all active (back-compat). `?placement=` selects which slot
// (home_primary, home_secondary, chat_top, video_top, call_top, ...) — defaults
// to 'home_primary' so existing callers that don't pass it keep working.
// `intervalSeconds` is the admin-set rotation interval (default 4s).
app.get('/api/banners/all', async (req, res) => {
  try {
    const app_ = req.query.app;
    const language = req.query.language;
    const placement = req.query.placement || 'home_primary';
    // Admin-edited, hit on nearly every Home load — cache per (app, language,
    // placement) combination. See src/contentCache.js.
    const cacheKey = `banners:${app_ || 'all'}:${language || 'all'}:${placement}`;
    const payload = await contentCache.get(cacheKey, async () => {
      let bannerQuery = supabase
        .from('banners')
        .select('*')
        .eq('is_active', true)
        .eq('placement', placement)
        .order('sort_order', { ascending: true });
      if (app_ === 'customer' || app_ === 'vendor') {
        bannerQuery = bannerQuery.or(`app.eq.${app_},app.eq.both`);
      }
      if (language === 'english' || language === 'hindi') {
        bannerQuery = bannerQuery.or(`language.eq.${language},language.eq.both`);
      }
      const [{ data, error }, intervalRaw] = await Promise.all([
        bannerQuery,
        getSetting('banner_interval_seconds', '4'),
      ]);
      if (error) throw error;
      const intervalSeconds = Math.max(1, Number(intervalRaw) || 4);
      // Banner artwork has its wording baked into the picture, so a Hindi
      // customer needs a different image, not just a translated title. Resolved
      // HERE rather than in the app because this response is already cached per
      // (app, language, placement) — see cacheKey above — so `imageUrl` can just
      // be the right image for the language that was asked for, and every app
      // already installed picks this up with no update.
      //
      // Falls back to `image` whenever there is no Hindi artwork (including on a
      // database that predates sql/banner_image_hi.sql, where image_hi is
      // undefined), which is the whole point: uploading one banner keeps showing
      // it to everybody. Deliberately NOT symmetric — an English customer is
      // never shown Hindi artwork, since that is the thing this exists to stop.
      const wantsHindi = language === 'hindi';
      return {
        intervalSeconds,
        data: (data || []).map((b) => ({
          id: b.id,
          title: b.title,
          description: b.description,
          // Served through the render endpoint: banner artwork is admin-uploaded at
          // whatever size the designer exported (the heaviest live PNGs are 2.1 MB)
          // and this response is hit on nearly every Home load, so the original was
          // being re-downloaded by every user. See src/imageUrl.js.
          imageUrl: imageUrl.bannerUrl((wantsHindi && b.image_hi) ? b.image_hi : b.image),
          link: b.link,
          placement: b.placement,
          actionType: b.action_type,
          actionValue: b.action_value,
          // all | new | returning. Returned as data, not filtered here: this
          // response is cached and shared across every customer, so the app does
          // the per-viewer filtering. Defaults to 'all' so a database without the
          // column yet behaves exactly as before.
          audience: b.audience || 'all',
          // Acquisition segments, same client-side-filter reasoning as `audience`
          // above. Empty array = show to everyone, which is what every banner that
          // predates the column resolves to.
          segments: String(b.segments || '').split(',').map((x) => x.trim()).filter(Boolean),
          hindi: {
            title: b.title_hi || b.title,
            description: b.description_hi || b.description,
            // Same resolution as imageUrl above, offered unconditionally so a
            // caller that did not pass ?language= can still pick per-viewer.
            imageUrl: imageUrl.bannerUrl(b.image_hi || b.image),
          },
        })),
      };
    });
    return res.status(200).json(payload);
  } catch (err) {
    noteReadFailure('banners', err);
    return res.status(200).json({ data: [], intervalSeconds: 4 });
  }
});

// Live Aarti / Pooja stream — admin-set YouTube URL (app_settings key
// live_aarti_youtube_url, see sql/live_aarti_schema.sql). Returns {url: null}
// when unset so the customer app hides the section entirely rather than
// showing an empty/placeholder player.
app.get('/api/live-aarti', async (req, res) => {
  try {
    const url = await contentCache.get('live-aarti:url', async () => {
      const raw = await getSetting('live_aarti_youtube_url', '');
      return raw && raw.trim() ? raw.trim() : null;
    });
    return res.status(200).json({ url });
  } catch (err) {
    noteReadFailure('live-aarti', err);
    return res.status(200).json({ url: null });
  }
});

// Every Aarti/Pooja channel that is live RIGHT NOW — the app shows all of them
// in a horizontal scroller, so this deliberately returns a list with no
// ranking. Served from the cached state the poller writes
// (src/liveAarti.js), never by calling YouTube inline: opening Home must not
// wait on, or spend API quota against, a third party.
//
// `fallbackUrl` is the old single admin-set URL. The app uses it only when
// nothing is live, which keeps the previous behaviour working for anyone who
// has set it.
app.get('/api/live-aarti/live', async (req, res) => {
  try {
    const payload = await contentCache.get('live-aarti:live', async () => {
      const { data, error } = await supabase
        .from('live_aarti_channels')
        .select('id, name, live_video_id, live_title, live_thumbnail, is_embeddable')
        .eq('is_enabled', true)
        .eq('is_live', true)
        .order('sort_order', { ascending: true });
      if (error) throw error;

      const channels = (data || [])
        .filter((c) => c.live_video_id)
        .map((c) => ({
          id: c.id,
          name: c.name,
          videoId: c.live_video_id,
          title: c.live_title || '',
          thumbnail: c.live_thumbnail || '',
          // false => the channel forbids embedding, so the app must offer
          // "Watch on YouTube" instead of a player that renders black.
          embeddable: c.is_embeddable !== false,
        }));

      const raw = await getSetting('live_aarti_youtube_url', '');
      return { channels, fallbackUrl: raw && raw.trim() ? raw.trim() : null };
    });
    return res.status(200).json(payload);
  } catch (err) {
    // The table may not exist yet (migration not run). Degrade to "nothing
    // live" rather than 500-ing the Home screen.
    console.error('GET /api/live-aarti/live error:', err.message);
    return res.status(200).json({ channels: [], fallbackUrl: null });
  }
});

// "We're not there yet" popup shown on Remedies' Place Order (fulfillment
// isn't live — see RemedyShop.js). Admin-editable text, app_settings keys
// remedy_unavailable_title / remedy_unavailable_message, see
// sql/remedy_unavailable_popup_schema.sql. Defaults here match that seed in
// case the migration hasn't been run yet.
app.get('/api/remedy-unavailable-popup', async (req, res) => {
  try {
    const payload = await contentCache.get('remedy-unavailable-popup:text', async () => {
      const [title, message] = await Promise.all([
        getSetting('remedy_unavailable_title', "We're not there yet"),
        getSetting(
          'remedy_unavailable_message',
          "We're not currently delivering {item} to your location. Your wallet has not been charged — nothing has been deducted.",
        ),
      ]);
      return { title, message };
    });
    return res.status(200).json(payload);
  } catch (err) {
    noteReadFailure('remedy-popup', err);
    return res.status(200).json({
      title: "We're not there yet",
      message: "We're not currently delivering {item} to your location. Your wallet has not been charged — nothing has been deducted.",
    });
  }
});

// Thought of the Day — latest active row (table `thoughts`).
app.get('/api/thoughts/latest', async (req, res) => {
  try {
    const payload = await contentCache.get('thoughts:latest', async () => {
      const { data } = await supabase
        .from('thoughts')
        .select('text, author, text_hi, author_hi')
        .eq('is_active', true)
        .order('created_at', { ascending: false })
        .limit(1);
      const latest = data && data[0];
      return {
        thoughtText: latest?.text || 'Welcome to Astrowani!',
        author: latest?.author || '',
        hindi: {
          thoughtText: latest?.text_hi || latest?.text || 'एस्ट्रोवाणी में आपका स्वागत है!',
          author: latest?.author_hi || latest?.author || '',
        },
      };
    });
    return res.status(200).json(payload);
  } catch (err) {
    noteReadFailure('thoughts', err);
    return res.status(200).json({ thoughtText: 'Welcome to Astrowani!' });
  }
});

// Home greeting lines — every ACTIVE row of `thoughts`, oldest first, so the
// customer app can show the next one each time it opens (admin: Home Greeting).
// /api/thoughts/latest above stays for installed builds that predate rotation.
app.get('/api/thoughts/active', async (req, res) => {
  try {
    const payload = await contentCache.get('thoughts:active', async () => {
      const { data, error } = await supabase
        .from('thoughts')
        .select('id, text, text_hi')
        .eq('is_active', true)
        .order('created_at', { ascending: true })
        .limit(100);
      if (error) throw error;
      return {
        thoughts: (data || [])
          .filter((r) => (r.text || '').trim())
          .map((r) => ({ id: r.id, text: r.text, textHi: r.text_hi || r.text })),
      };
    });
    return res.status(200).json(payload);
  } catch (err) {
    noteReadFailure('thoughts-active', err);
    return res.status(200).json({ thoughts: [] });
  }
});

// Categories — admin-authored (table `categories`), shape preserved.
app.get('/api/categories', async (req, res) => {
  try {
    const payload = await contentCache.get('categories:all', async () => {
      const { data, error } = await supabase
        .from('categories')
        .select('*')
        .order('sort_order', { ascending: true });
      if (error) throw error;
      return {
        categories: (data || []).map((c) => ({
          _id: c.id,
          name: c.name,
          image: imageUrl.iconUrl(c.image),
          hindi: { name: c.name_hi || c.name },
        })),
      };
    });
    return res.status(200).json(payload);
  } catch (err) {
    noteReadFailure('categories', err);
    return res.status(200).json({ categories: [] });
  }
});

require('./src/blogPublic').register(app, supabase);
// Web Stories of blog articles, /stories/<slug> (via nginx). CLAUDE.md EU.
require('./src/blogStories').register(app, supabase);
require('./src/blogArchive').register(app, supabase);
// Website astrologer profile pages, /astrologers/<slug> (via nginx).
require('./src/astrologerProfilePages').register(app, supabase);

// Blogs — admin-authored & published (table `blogs`), mapped to the shape that
// BlogList.js / BlogScreen.js / Home.js already consume.
app.get('/api/blogs', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(50, parseInt(req.query.limit, 10) || 10));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    const { data, error, count } = await supabase
      .from('blogs')
      .select('*, categories(name)', { count: 'exact' })
      .eq('is_published', true)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (error) throw error;

    const mapped = (data || []).map((b) => ({
      _id: b.id,
      // The SEO slug (sql/blog_agent.sql). Null on every row written before
      // 2026-10-13; aw/blog.js therefore accepts ?slug= OR ?id= and links by
      // whichever a row has, so the five original posts keep working.
      slug: b.slug || null,
      title: b.title,
      excerpt: b.excerpt,
      metaDescription: b.meta_description,
      thumbnail: imageUrl.cardUrl(b.thumbnail),
      category: { name: b.categories?.name || '' },
      createdAt: b.created_at,
      english: { title: b.title_en || b.title, content: b.content_en || '' },
      hindi: {
        title: b.title_hi || '', content: b.content_hi || '',
        metaDescription: b.meta_description_hi || '', excerpt: b.excerpt_hi || '',
      },
    }));

    // NOTE: Hindi translation is NOT triggered here. It used to be, and that was
    // the wrong place — see src/autoTranslate.js. A read path making third-party
    // calls meant volume scaled with app launches rather than with content, which
    // rate-limited the provider into refusing us outright. Translation now happens
    // when an admin SAVES a blog (adminRoutes.js crud('blogs') afterWrite).

    return res.status(200).json({
      data: mapped,
      totalPages: Math.max(1, Math.ceil((count || 0) / limit)),
    });
  } catch (err) {
    noteReadFailure('blogs', err);
    return res.status(200).json({ data: [], totalPages: 1 });
  }
});

// The columns /api/remedies actually serves. select('*') additionally pulled
// is_active, sort_order, created_at and updated_at — 35 KB per response that no
// caller has ever read — and measured 2.08 s against 0.84 s for this list.
// NO_CHANNEL is the same list for a database where sql/remedy_channel.sql has not
// been applied yet; naming a missing column in a select is a 42703, which would turn
// the graceful fallback below into the very failure it exists to absorb.
const REMEDY_ITEM_COLUMNS_NO_CHANNEL =
  'id, type, title, description, price, image, mrp, unit_label, subcategory, stock, title_hi, description_hi';
const REMEDY_ITEM_COLUMNS = `${REMEDY_ITEM_COLUMNS_NO_CHANNEL}, channel`;

// Remedies shop — list active items by type (puja | gemstone | specific_puja).
app.get('/api/remedies', async (req, res) => {
  try {
    // Two storefronts read this endpoint and they are not the same shop: the app's Home
    // remedies row (?channel=app) and Wani Shop on the web (?channel=shop). A row marked
    // 'both' belongs to either. Omitting the param returns everything, which is what any
    // caller written before the split gets — the behaviour it already had.
    const channel = ['app', 'shop'].includes(req.query.channel) ? req.query.channel : null;

    // Pagination is OPT-IN and the default is deliberately the whole catalogue.
    // All three callers today replace their entire catalogue from one response and
    // then filter, search and page CLIENT-side — Wani Shop's recomputeCatalog() most
    // of all — so quietly defaulting to a page would empty the storefront rather than
    // speed it up. A caller that sends ?limit gets a page and the `total` it needs to
    // ask for the next one; a caller that sends nothing gets exactly what it gets
    // today. Same backwards-compatible posture as `channel` and orders.source.
    // `?limit=` with no value is an absent limit, not a request for one row — an
    // empty string coerces to 0, which would otherwise clamp up to 1.
    const rawLimit = String(req.query.limit ?? '').trim();
    const parsedLimit = rawLimit === '' ? NaN : parseInt(rawLimit, 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 500) : null;
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    // The channel is part of the cache key, or the first caller to warm the cache would
    // serve its own storefront's catalogue to the other one. Paging is applied AFTER
    // the cache, so the full catalogue is fetched once and every page is served from
    // it — paging inside the key would give each page its own 10-second cold miss.
    const cacheKey = `remedies:${req.query.type || 'all'}:${channel || 'any'}`;
    const payload = await contentCache.get(cacheKey, async () => {
      let query = supabase
        .from('remedy_items')
        .select(REMEDY_ITEM_COLUMNS)
        .eq('is_active', true)
        .order('sort_order', { ascending: true });
      if (req.query.type) query = query.eq('type', req.query.type);
      if (channel) query = query.in('channel', [channel, 'both']);
      let { data, error } = await query;

      // remedy_items.channel only exists once sql/remedy_channel.sql has been applied.
      // Until then, filtering on it is a 42703 and BOTH storefronts would show an empty
      // catalogue — so fall back to the unfiltered query, which is exactly the pre-split
      // behaviour. Same posture as orders.source and orders.client_request_id.
      if (error && (error.code === '42703' || error.code === 'PGRST204' || /channel/.test(error.message || ''))) {
        console.warn('[remedies] remedy_items.channel is missing — run sql/remedy_channel.sql. Serving both storefronts the same catalogue.');
        let retry = supabase
          .from('remedy_items').select(REMEDY_ITEM_COLUMNS_NO_CHANNEL).eq('is_active', true)
          .order('sort_order', { ascending: true });
        if (req.query.type) retry = retry.eq('type', req.query.type);
        ({ data, error } = await retry);
      }
      if (error) throw error;

      // Per-weight pricing for gemstones (sql/whatsapp_shop_schema.sql). One query
      // for the whole page rather than one per item. An item with no variants is
      // priced by its own `price`, which is every puja and vastu row and every
      // gemstone until an admin fills the weights in - so a database without the
      // table behaves exactly as it does today.
      //
      // THE IDS MUST BE CHUNKED. A single .in('item_id', ids) builds every id into the
      // URL: 497 uuids is a 19.5 KB query string, which overflows PostgREST's ~16 KB
      // header limit. That does not fail fast — it fails as a socket-level
      // UND_ERR_HEADERS_OVERFLOW after ~10 SECONDS, and because the error was only
      // checked with `if (!vErr)` it was swallowed silently. Every cache miss on this
      // endpoint therefore paid 10 seconds to end up with no variants at all. Measured
      // 2026-09-05: 10.7 s cold, of which 9.6 s was this one query failing.
      // src/pagedSelect.js's chunkIds exists for exactly this and was written with this
      // 414/overflow class of bug in its own header comment.
      const variantsByItem = {};
      try {
        const ids = (data || []).map((r) => r.id);
        for (const batch of chunkIds(ids)) {
          const { data: vs, error: vErr } = await supabase
            .from('remedy_item_variants')
            .select('id, item_id, label, ratti, price, mrp, stock, sort_order')
            .in('item_id', batch)
            .eq('is_active', true)
            .order('sort_order', { ascending: true });
          // A real failure is now logged rather than silently costing every item its
          // weights. Pricing still degrades to the item's own `price`, as before.
          if (vErr) {
            console.warn('[remedies] variant lookup failed:', vErr.message || vErr);
            continue;
          }
          (vs || []).forEach((v) => {
            (variantsByItem[v.item_id] = variantsByItem[v.item_id] || []).push(v);
          });
        }
      } catch (_) {
        // Table not created yet. Every item falls back to its single price.
      }

      return {
        data: (data || []).map((r) => ({
          _id: r.id,
          type: r.type,
          title: r.title,
          description: r.description,
          price: r.price,
          image: imageUrl.cardUrl(r.image),
          // Retail presentation, added with the cart checkout (2026-08-21). mrp drives the
          // struck-through "was ₹X" and the discount badge; unitLabel is the "5.25 ratti"
          // line under the name. All three are null on rows an admin hasn't filled in yet,
          // and the product card simply omits whatever is missing.
          mrp: r.mrp,
          unitLabel: r.unit_label,
          // Available weights, cheapest first as the admin ordered them. Empty for
          // anything priced as a single item. `priceFrom` is what a "from Rs. X"
          // label should show - never quote it as THE price when weights exist.
          variants: (variantsByItem[r.id] || []).map((v) => ({
            id: v.id,
            label: v.label,
            ratti: v.ratti === null ? null : Number(v.ratti),
            price: Number(v.price),
            mrp: v.mrp === null ? null : Number(v.mrp),
            inStock: v.stock === null || v.stock > 0,
          })),
          priceFrom: (variantsByItem[r.id] || []).length
            ? Math.min(...variantsByItem[r.id].map((v) => Number(v.price)))
            : r.price,
          // The merchandising group (Crystals, Feng Shui, Pyramids...). Null on every row
          // that predates sql/vastu_subcategory.sql, and on types that do not use groups at
          // all, so the storefront treats it as optional and falls back to inference.
          subcategory: r.subcategory || null,
          channel: r.channel || 'both',
          // Exposed only as a boolean: the app needs to grey out a sold-out card, but has
          // no business knowing inventory counts. NULL stock means unlimited.
          inStock: r.stock === null || r.stock === undefined ? true : r.stock > 0,
          hindi: { title: r.title_hi || r.title, description: r.description_hi || r.description },
        })),
      };
    });
    if (limit === null) return res.status(200).json(payload);
    const all = payload.data || [];
    return res.status(200).json({
      data: all.slice(offset, offset + limit),
      total: all.length,
      limit,
      offset,
      hasMore: offset + limit < all.length,
    });
  } catch (err) {
    noteReadFailure('remedies', err);
    return res.status(200).json({ data: [] });
  }
});

// Remedies shop — the 4 top-level category cards (Puja/Gemstones/Specific Puja/
// Life Reports) shown on the Remedies landing screen. Admin-editable via
// astrowani-admin's Remedies page (table remedy_categories, see
// sql/remedy_categories_schema.sql). Falls back to the previously-hardcoded
// defaults (image: null → app uses its bundled image) if the table hasn't been
// migrated yet, so this never blocks the screen from rendering.
const REMEDY_CATEGORY_DEFAULTS = [
  { type: 'puja', title: 'Puja', description: 'Join shared rituals by renowned Purohits and Pandits for blessings and positivity.' },
  { type: 'gemstone', title: 'Gemstones', description: 'Buy certified gemstones to balance energies and support your astrological goals.' },
  { type: 'specific_puja', title: 'Specific Puja', description: 'Book a dedicated puja performed specifically for you.' },
  { type: 'life_report', title: 'Life Reports', description: 'One-time detailed reports on your career, marriage, health, or finances.' },
];

app.get('/api/remedy-categories', async (req, res) => {
  try {
    const payload = await contentCache.get('remedy-categories:all', async () => {
      const { data, error } = await supabase
        .from('remedy_categories')
        .select('*')
        .order('sort_order', { ascending: true });
      if (error) throw error;
      const rows = data && data.length ? data : REMEDY_CATEGORY_DEFAULTS;
      return {
        data: rows.map((r) => ({
          type: r.type,
          title: r.title,
          description: r.description,
          image: imageUrl.iconUrl(r.image || null),
          // NULL when the admin hasn't written Hindi — NOT the English text.
          // This used to read `r.title_hi || r.title`, so an unfilled Hindi
          // column came back holding the English string. The app cannot tell
          // that apart from a real admin-authored Hindi title, so it preferred
          // it over its own bundled Hindi translation, and the Remedies cards
          // stayed English under the Hindi toggle even though a perfectly good
          // translation was sitting in LanguageContext all along. Reporting the
          // absence honestly is what lets the client fall back to it.
          hindi: { title: r.title_hi || null, description: r.description_hi || null },
        })),
      };
    });
    return res.status(200).json(payload);
  } catch (err) {
    noteReadFailure('remedy-categories', err);
    return res.status(200).json({
      // Null Hindi here too — these hardcoded defaults are English-only, and
      // echoing them as "Hindi" would suppress the app's bundled translation on
      // exactly the failure path where the fallback matters most.
      data: REMEDY_CATEGORY_DEFAULTS.map((d) => ({ ...d, image: null, hindi: { title: null, description: null } })),
    });
  }
});

// Remedy orders moved to src/orderRoutes.js (2026-08-21).
//
// POST /api/orders was a single-item insert with no payment leg and no caller — the app's
// Place Order deliberately never called it. GET /api/orders/mine re-implemented the
// JWT-phone-to-UUID lookup inline and fed a legacy `user_<timestamp>` id straight into
// .eq() on a uuid column, which is an unconditional 500 for anyone holding an old token.
// Both are replaced by the cart-aware, payment-verified versions in that module, which
// also owns /api/addresses/*. Registered near the other route modules above.

const MOCK_ASTROLOGERS = [
  { _id: 1, userId: "astro_1", name: 'Aacharya Sharma', profileImage: 'https://astrowani.onrender.com/public/images/astro1.png', chargePerMinute: 15, isFree: false, specialties: [{name: 'Vedic Astrology'}], experience: 10, language: ['English', 'Hindi'], rating: 4.8 },
  { _id: 2, userId: "astro_2", name: 'Guruji Verma', profileImage: 'https://astrowani.onrender.com/public/images/astro2.png', chargePerMinute: 20, isFree: false, specialties: [{name: 'Tarot Card'}], experience: 8, language: ['Hindi'], rating: 4.9 },
  { _id: 3, userId: "astro_3", name: 'Pandit Shastri', profileImage: 'https://astrowani.onrender.com/public/images/astro3.png', chargePerMinute: 10, isFree: true, specialties: [{name: 'Numerology'}], experience: 5, language: ['English'], rating: 4.5 },
  { _id: 4, userId: "astro_4", name: 'Swami Raj', profileImage: 'https://astrowani.onrender.com/public/images/astro4.png', chargePerMinute: 25, isFree: false, specialties: [{name: 'Vastu Shastra'}], experience: 15, language: ['Hindi', 'Sanskrit'], rating: 5.0 },
  { _id: 5, userId: "astro_5", name: 'Yogi Patel', profileImage: 'https://astrowani.onrender.com/public/images/astro1.png', chargePerMinute: 12, isFree: false, specialties: [{name: 'Palmistry'}], experience: 6, language: ['English', 'Gujarati'], rating: 4.7 },
  { _id: 6, userId: "astro_6", name: 'Astrologer Gupta', profileImage: 'https://astrowani.onrender.com/public/images/astro2.png', chargePerMinute: 30, isFree: false, specialties: [{name: 'Prashna Kundali'}], experience: 12, language: ['Hindi'], rating: 4.6 },
  { _id: 7, userId: "astro_7", name: 'Rishi Kumar', profileImage: 'https://astrowani.onrender.com/public/images/astro3.png', chargePerMinute: 18, isFree: true, specialties: [{name: 'Nadi Astrology'}], experience: 9, language: ['English', 'Tamil'], rating: 4.9 },
  { _id: 8, userId: "astro_8", name: 'Devi Singh', profileImage: 'https://astrowani.onrender.com/public/images/astro4.png', chargePerMinute: 22, isFree: false, specialties: [{name: 'Face Reading'}], experience: 11, language: ['Hindi', 'Punjabi'], rating: 4.8 },
];

app.get('/api/astrologers', async (req, res) => {
  try {
    const { service } = req.query;
    const cacheKey = `astrologers:${service || 'all'}`;

    // Cached + single-flighted: the four customer list screens all refetch this
    // on any astrologers-table change, so under load hundreds of identical
    // requests arrive at once. See src/ttlCache.js for why that is safe here.
    let formattedData = await astrologerListCache.get(cacheKey, async () => {
      // Push the cheap, high-selectivity predicates into SQL instead of pulling
      // the whole table and filtering in Node. approval_status/is_suspended
      // eliminate most rows and are covered by idx_astrologers_visible.
      let query = supabase
        .from('astrologers')
        .select(await astrologerListColumns())
        .eq('approval_status', 'approved')
        .not('is_suspended', 'is', true)
        .not('hidden_from_customers', 'is', true)
        .gt('experience', 0);

      // Optional service filter — section screens pass ?service=chat|audio|video
      // to get only astrologers who have that toggle enabled.
      if (service === 'chat')  query = query.eq('is_chat_enabled', true);
      if (service === 'audio') query = query.eq('is_call_enabled', true);
      if (service === 'video') query = query.eq('is_video_call_enabled', true);

      const { data, error } = await query;
      if (error) throw error;

      // The rest of "visible" (email shape, photo, languages, has-a-charge) is
      // not expressible in PostgREST, but it now runs over a far smaller set.
      const visibleRows = (data || []).filter(astrologerVisibleToCustomers);

      // One extra query per request, not one per row — same reason buildBusyMap is
      // batched. See src/vendorDevices.js.
      const [categoryMap, busyMap, deviceSet] = await Promise.all([
        buildCategoryMap(),
        buildBusyMap(supabase),
        vendorDevices.buildDeviceMap(visibleRows.map((a) => a.id)),
      ]);
      // Reachable astrologers first — see src/astrologerRanking.js. Without
      // this the list is served in physical table order, which is why the
      // first cards on Home were the same three offline astrologers every
      // time. Ranked inside the cache producer so the sort is paid once per
      // 10s window rather than once per request.
      return rankAstrologers(
        visibleRows.map((astro, index) => formatAstrologer(astro, index, categoryMap, busyMap, deviceSet)),
      );
    });

    // Optional category filter — ?category=<categoryId|name>. Matches by category UUID
    // (what the vendor stores) or by resolved category name (case-insensitive).
    const { category } = req.query;
    if (category) {
      const wanted = String(category).toLowerCase();
      formattedData = formattedData.filter(
        (a) =>
          (a.categoryIds || []).map(String).includes(String(category)) ||
          (a.categoryNames || []).some((n) => String(n).toLowerCase() === wanted),
      );
    }

    return res.status(200).json({ data: formattedData });
  } catch (err) {
    // noteReadFailure, not a bare console.error: this is the list every customer
    // screen is built on, and it was the ONLY major read endpoint not reporting.
    // On 2026-10-18 a Supabase quota restriction took it to a 100% 500 rate while
    // banners/categories/blogs/gifts all paged and /health went degraded without
    // it -- the one outage you most need to see was the one nothing could see.
    // This endpoint still 500s rather than degrading to an empty list: an empty
    // list renders as "no astrologers" with no error for the app to retry on.
    noteReadFailure('astrologers', err);
    return res.status(500).json({ error: 'Failed to fetch astrologers' });
  }
});

app.get('/api/astrologers/specialty/:id', (req, res) => {
  return res.status(200).json({
    data: [
      { _id: 1, userId: "astro_1", name: 'Aacharya Sharma', profileImage: 'https://cdn-icons-png.flaticon.com/512/3135/3135715.png', chargePerMinute: 15, isFree: false, specialties: [{name: 'Vedic Astrology'}], experience: 10, language: ['English', 'Hindi'], rating: 4.8 },
      { _id: 2, userId: "astro_2", name: 'Guruji Verma', profileImage: 'https://cdn-icons-png.flaticon.com/512/3135/3135715.png', chargePerMinute: 20, isFree: false, specialties: [{name: 'Tarot Card'}], experience: 8, language: ['Hindi'], rating: 4.9 },
    ]
  });
});

// Live Astrologers — real data from Supabase where is_available = true.
// Cached + column-projected the same way GET /api/astrologers already is —
// this endpoint used to skip both (SELECT *, no TTL cache), paying the full
// buildCategoryMap()+buildBusyMap() cost on every single hit.
app.get('/api/astrologers/liveAstrologers', async (req, res) => {
  try {
    const formattedData = await astrologerListCache.get('astrologers:live', async () => {
      const { data, error } = await supabase
        .from('astrologers')
        .select(await astrologerListColumns())
        .eq('is_available', true);

      if (error) throw error;
      if (!data || data.length === 0) return [];

      // Live section also respects the approval + profile-complete gates.
      const visibleRows = data.filter(astrologerVisibleToCustomers);

      // One extra query per request, not one per row — same reason buildBusyMap is
      // batched. See src/vendorDevices.js.
      const [categoryMap, busyMap, deviceSet] = await Promise.all([
        buildCategoryMap(),
        buildBusyMap(supabase),
        vendorDevices.buildDeviceMap(visibleRows.map((a) => a.id)),
      ]);
      // Same reachability-first order as /api/astrologers. Everyone here is
      // already `is_available`, but they can still be busy or have their
      // services off, so the ranking is not a no-op.
      return rankAstrologers(
        visibleRows.map((astro, index) => formatAstrologer(astro, index, categoryMap, busyMap, deviceSet)),
      );
    });

    return res.status(200).json({ data: formattedData });
  } catch (err) {
    // Same blind spot as /api/astrologers above.
    noteReadFailure('astrologers-live', err);
    return res.status(500).json({ data: [] });
  }
});

// Resolve the real Supabase customer UUID from the request JWT. Stale tokens may
// carry a user_<timestamp> id, so we always reconcile by phone (same as /api/call/initiate).
async function resolveCustomerFromReq(req) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    let id = decoded.userId || decoded.id;
    let name = decoded.name || 'User';
    if (decoded.phone) {
      // Tolerant lookup — see src/customerLookup.js. Without it a stale JWT's
      // raw phone claim misses the migrated canonical column, and this silently
      // falls through to `decoded.userId`, which on older tokens is a legacy
      // "user_<timestamp>" string rather than a uuid. Every downstream .eq('id', ...)
      // then matches nothing.
      const row = await findCustomerByPhone(supabase, decoded.phone, 'id, name');
      if (row) { id = row.id; name = row.name || name; }
      else if (id && String(id).includes('-')) {
        // The phone claim missed. That is USUALLY a legacy token shape (see above),
        // but it is also exactly what a self-service deletion looks like: deletion
        // replaces `mobile` with a `deleted:` tag, so the phone lookup can no longer
        // find the row while `decoded.userId` still points straight at it. Without
        // this, a JWT saved before deletion kept working for the rest of its 30-day
        // life on an account its owner asked us to delete.
        //
        // Deliberately narrow: only a row that EXISTS and is deleted-tagged refuses.
        // A uuid with no row keeps the previous behaviour (returns the id as-is), so
        // this cannot regress any legacy-token path. Costs one query only when the
        // phone lookup already missed, which for a healthy account never happens.
        const { data: byId } = await supabase
          .from('customers').select('id, name, mobile').eq('id', id).limit(1);
        if (byId && byId.length) {
          if (isDeletedCustomer(byId[0])) return null;
          name = byId[0].name || name;
        }
      }
    }
    return { id, name };
  } catch (_) {
    return null;
  }
}

// Store/refresh the customer's FCM token so the backend can push notifications
// (incoming chat while backgrounded, missed sessions, admin broadcasts).
app.post('/api/users/fcm-token', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const { fcmToken } = req.body;
    if (!fcmToken) return res.status(400).json({ success: false, message: 'fcmToken is required' });
    await supabaseService.from('customers').update({ fcm_token: fcmToken }).eq('id', customer.id);
    // Reachable again — see the matching call in mobile-otp-verify.
    clearAppRemovedMark(customer.id).catch(() => {});

    // Also keep a per-device row, so reachability reporting improves for every
    // build ALREADY IN THE FIELD rather than only after the apps adopt
    // /api/notifications/device. `device_id: 'legacy'` marks it as inferred from a
    // token rather than reported by the app, and the real device_id overwrites it
    // on first launch of a build that sends one.
    //
    // permission_status 'granted' is a fact, not a guess: an FCM token cannot be
    // issued without the notification permission having been granted at the time.
    require('./src/notifications/devices').registerDevice({
      customerId: customer.id,
      deviceId: req.body?.deviceId || 'legacy',
      fcmToken,
      platform: req.body?.platform,
      appVersion: req.body?.appVersion,
      locale: req.body?.locale,
      permissionStatus: 'granted',
    }).catch(() => {});
    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('[push] fcm-token save error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not save token' });
  }
});

// Store/refresh the astrologer's iOS PushKit (VoIP) token, so an incoming consultation
// can ring a KILLED app via CallKit. This is a DIFFERENT token from fcm_token — it is
// issued by PKPushRegistry, not FCM — hence its own column (sql/astrologer_voip_token.sql).
//
// iOS only. The vendor app posts here right after PushKit hands it a token, and again on
// every token refresh. Android keeps using the existing FCM data push +
// CallForegroundService path, which already works and is untouched.
//
// Deliberately keyed off the JWT's astrologer id rather than anything in the body: a token
// is a routing target for incoming calls, so letting a caller name the astrologer it
// belongs to would let one astrologer hijack another's ring.
app.post('/api/vendor/voip-token', async (req, res) => {
  try {
    const astroId = await resolveVendorIdFromReq(req);
    if (!astroId) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const { voipToken, platform } = req.body || {};
    if (!voipToken) return res.status(400).json({ success: false, message: 'voipToken is required' });
    if (platform && platform !== 'ios') {
      return res.status(400).json({ success: false, message: 'VoIP tokens are iOS-only' });
    }
    const { error } = await supabaseService
      .from('astrologers')
      .update({ voip_token: voipToken, voip_platform: 'ios' })
      .eq('id', astroId);
    if (error) {
      // Most likely cause: sql/astrologer_voip_token.sql has not been applied yet. Answer
      // 503 rather than 500 so the app can tell "not deployed" from "broken", and keep the
      // message specific enough to be actionable in a log.
      console.error('[voip] token save error:', error.message);
      return res.status(503).json({
        success: false,
        message: 'VoIP token storage unavailable — has sql/astrologer_voip_token.sql been applied?',
      });
    }
    return res.status(200).json({ success: true, voipConfigured: isVoipReady() });
  } catch (e) {
    console.error('[voip] token save error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not save VoIP token' });
  }
});

// Store/refresh the astrologer's FCM token (2026-09-11).
//
// WHY: the vendor app used to write astrologers.fcm_token straight through the public
// Supabase key, which meant the anon role needed UPDATE on that column for EVERY row —
// so anyone holding the key from the APK could overwrite any astrologer's token and
// redirect their incoming-call pushes to a device of their choosing. The token is a
// routing target for calls, so, exactly like /api/vendor/voip-token above, the
// astrologer is taken from the verified JWT and never from the body.
//
// Writes the legacy account-level column (pushTargetFor still falls back to it) and,
// when the app sends its deviceId, that device's vendor_devices row — which is what
// actually targets the ring once more than one device has signed in.
app.post('/api/vendor/fcm-token', async (req, res) => {
  try {
    const astroId = await resolveVendorIdFromReq(req);
    if (!astroId) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const { fcmToken, deviceId, platform } = req.body || {};
    if (!fcmToken || typeof fcmToken !== 'string' || fcmToken.length > 4096) {
      return res.status(400).json({ success: false, message: 'fcmToken is required' });
    }
    const { error } = await supabaseService
      .from('astrologers').update({ fcm_token: fcmToken }).eq('id', astroId);
    if (error) throw error;
    // Best-effort: registerDevice never throws and returns false when the table or the
    // deviceId is missing, in which case the account-level column above still routes.
    const deviceUpdated = deviceId
      ? await vendorDevices.registerDevice(astroId, { deviceId, fcmToken, platform })
      : false;
    return res.status(200).json({ success: true, deviceUpdated });
  } catch (e) {
    console.error('[push] vendor fcm-token save error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not save token' });
  }
});

// What is the astrologer in the middle of RIGHT NOW? (2026-09-24)
//
// The app calls this when it opens or comes back to the foreground, so an astrologer who
// switched away from a chat / call / live stream (or whose phone killed the app while it
// sat in the background) lands straight back inside it instead of on Home. The astrologer
// comes from the verified JWT, never a parameter.
//
// A chat_sessions row is created is_active:false at accept time and only flips on once both
// sides have connected, so "active" here is: not ended, and either activated or accepted in
// the last 90s (still connecting). Anything older that never activated is a dead accept and
// must not drag the astrologer into an empty room. Fails to "nothing active" on any error.
/**
 * The customer's own still-open consultation.
 *
 * The mirror of /api/vendor/active-session below, and it exists for the web
 * client: a browser tab can be refreshed, duplicated or closed mid-consultation
 * in a way a native screen cannot, and without this the session would keep
 * running (and billing) with nothing on screen to end it. The web client calls
 * this on every page load and rejoins whatever it finds.
 *
 * Also covers the cross-platform case the owner asked for: a chat started in
 * the app is found here, so opening the website mid-consultation picks it up
 * rather than starting a second one.
 *
 * Same 3-hour / 90-second windowing as the vendor endpoint: `is_active` is only
 * set once the astrologer signals connection, so a just-created session has to
 * be matched on age instead, or a customer who refreshes during setup is told
 * they have nothing running.
 */
app.get('/api/customer/active-session', async (req, res) => {
  const none = { success: true, chat: null, call: null };
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const now = Date.now();
    const { data: sessions } = await supabaseService.from('chat_sessions')
      .select('id, request_id, vendor_id, per_minute_charge, started_at, call_type, is_active')
      .eq('caller_id', customer.id).is('ended_at', null)
      .gte('started_at', new Date(now - 3 * 60 * 60 * 1000).toISOString())
      .order('started_at', { ascending: false }).limit(5);

    const s = (sessions || []).find((row) =>
      row.is_active || (now - new Date(row.started_at).getTime()) < 90 * 1000);
    if (!s) return res.status(200).json(none);

    let astrologerName = '';
    let astrologerImage = '';
    try {
      const { data: astro } = await supabaseService
        .from('astrologers').select('first_name, last_name, profile_pic_url')
        .eq('id', s.vendor_id).maybeSingle();
      if (astro) {
        astrologerName = `${astro.first_name || ''} ${astro.last_name || ''}`.trim();
        // Same data:-URI guard as formatAstrologer — a legacy base64 column must
        // never be inlined into a response.
        astrologerImage = (astro.profile_pic_url && !astro.profile_pic_url.startsWith('data:'))
          ? astro.profile_pic_url : '';
      }
    } catch (_) { /* a missing name must not hide the session */ }

    const info = {
      sessionId: s.id,
      requestId: s.request_id || null,
      astrologerId: s.vendor_id,
      astrologerName,
      astrologerImage,
      perMinuteCharge: s.per_minute_charge,
      startedAt: s.started_at,
      callType: s.call_type || 'chat',
    };
    const isChat = info.callType === 'chat';
    return res.status(200).json({ success: true, chat: isChat ? info : null, call: isChat ? null : info });
  } catch (e) {
    console.error('[customer active-session] error:', e.message);
    return res.status(200).json(none);
  }
});

app.get('/api/vendor/active-session', async (req, res) => {
  const none = { success: true, chat: null, call: null, live: null };
  try {
    const astroId = await resolveVendorIdFromReq(req);
    if (!astroId) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const now = Date.now();
    const [{ data: sessions }, { data: lives }] = await Promise.all([
      supabaseService.from('chat_sessions')
        .select('id, request_id, caller_id, per_minute_charge, started_at, call_type, is_active')
        .eq('vendor_id', astroId).is('ended_at', null)
        .gte('started_at', new Date(now - 3 * 60 * 60 * 1000).toISOString())
        .order('started_at', { ascending: false }).limit(5),
      supabaseService.from('live_sessions')
        .select('id, title, started_at')
        .eq('astrologer_id', astroId).eq('is_active', true)
        .order('started_at', { ascending: false }).limit(1),
    ]);

    const live = (lives && lives[0])
      ? { sessionId: lives[0].id, title: lives[0].title || null, startedAt: lives[0].started_at }
      : null;

    const s = (sessions || []).find((row) =>
      row.is_active || (now - new Date(row.started_at).getTime()) < 90 * 1000);
    if (!s) return res.status(200).json({ ...none, live });

    let callerName = '';
    try {
      const { data: cust } = await supabaseService
        .from('customers').select('name').eq('id', s.caller_id).maybeSingle();
      callerName = (cust && cust.name) || '';
    } catch (_) { /* a missing name must not hide the session */ }

    const info = {
      sessionId: s.id,
      requestId: s.request_id || null,
      callerId: s.caller_id,
      callerName,
      perMinuteCharge: s.per_minute_charge,
      startedAt: s.started_at,
      callType: s.call_type || 'chat',
    };
    const isChat = info.callType === 'chat';
    return res.status(200).json({ success: true, chat: isChat ? info : null, call: isChat ? null : info, live });
  } catch (e) {
    console.error('[active-session] error:', e.message);
    return res.status(200).json(none);
  }
});

// Availability toggles: the master online switch, GO LIVE, and the three per-service
// switches (2026-09-11).
//
// WHY: the vendor app wrote these straight through the public Supabase key, so the anon
// role needed UPDATE on these columns for EVERY astrologer — anyone holding the key from
// the APK could take any astrologer offline, or switch a suspended one back on. The
// astrologer now comes from the verified JWT, and only these five boolean columns can be
// written here.
//
// Switching OFF is always allowed (an astrologer must never be stuck online). Switching
// ON is refused for a suspended or not-yet-approved account, which is the same line the
// admin draws when it suspends someone (it forces these off).
const VENDOR_TOGGLE_FIELDS = ['is_online', 'is_available', 'is_chat_enabled', 'is_call_enabled', 'is_video_call_enabled'];

app.post('/api/vendor/availability', async (req, res) => {
  try {
    const astroId = await resolveVendorIdFromReq(req);
    if (!astroId) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const { field, enabled } = req.body || {};
    if (!VENDOR_TOGGLE_FIELDS.includes(field) || typeof enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: 'field and a boolean enabled are required' });
    }
    if (enabled) {
      const { data: astro, error: readErr } = await supabaseService
        .from('astrologers').select('approval_status, is_suspended').eq('id', astroId).maybeSingle();
      if (readErr) throw readErr;
      if (!astro) return res.status(404).json({ success: false, message: 'Account not found' });
      if (astro.is_suspended || (astro.approval_status && astro.approval_status !== 'approved')) {
        return res.status(403).json({ success: false, code: 'NOT_ALLOWED', message: 'Your account cannot go online right now.' });
      }
    }
    const { error } = await supabaseService
      .from('astrologers').update({ [field]: enabled }).eq('id', astroId);
    if (error) throw error;
    return res.status(200).json({ success: true, field, enabled });
  } catch (e) {
    console.error('[vendor] availability toggle error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not update availability' });
  }
});

// A customer abandons their own pending call/chat request (2026-09-11).
//
// WHY: the customer app wrote call_requests.status / chat_requests.status straight
// through the public Supabase key, so the anon role needed UPDATE on those columns for
// EVERY row — anyone holding the key could cancel other customers' pending requests,
// or flip a pending request to 'accepted'/'rejected' and confuse both apps.
//
// Deliberately narrow, because this is the ONLY thing the customer ever did to these
// rows: the caller must own the request (call_requests.customer_id /
// chat_requests.caller_id), the target must be 'cancelled' or 'missed', and the row must
// still be 'pending' — an atomic claim, so a request the astrologer has just accepted is
// never overwritten. 0 rows matched is answered 200 {changed:false}: the request was
// already resolved elsewhere, which is not the customer's error.
const CUSTOMER_REQUEST_TABLES = {
  // `vendor` is the astrologer-side column, used to relay a cancellation to whoever is
  // being rung. The two tables disagree on every column name, which is exactly why this
  // map exists rather than an if.
  call: { table: 'call_requests', owner: 'customer_id', vendor: 'astrologer_id' },
  chat: { table: 'chat_requests', owner: 'caller_id', vendor: 'receiver_id' },
};
const CUSTOMER_SETTABLE_REQUEST_STATUSES = ['cancelled', 'missed'];

// Read back the customer's OWN pending request — the authoritative answer to "has the
// astrologer picked up yet?", independent of every live transport.
//
// WHY THIS EXISTS (2026-09-30): while waiting, the customer app learned the outcome from
// exactly one push-style message — a socket `call_accepted` or a single Supabase Realtime
// UPDATE — and if that one message was missed there was no recovery at all. It stayed on
// "Request sent" / "Ringing…" until the ring timer expired, while the astrologer was
// already sitting in the session. Ways to miss it, all real: the Realtime channel is still
// SUBSCRIBING when the astrologer accepts (a fast accept is ~4s, the channel takes ~1s and
// the socket's verified join does two DB round trips first); the phone is locked or the app
// backgrounded, which drops both sockets; a network blip; or — before the accept/reject
// emits added to /api/session/accept — the astrologer accepted from the notification or the
// draw-over-other-apps overlay, neither of which has a socket to emit from.
//
// So the client now POLLS this while it waits. A missed message costs one poll interval
// instead of the whole consultation. Scoped to the caller's own row via the verified JWT —
// there is deliberately no way to read somebody else's request.
app.get('/api/requests/:kind/:id/status', async (req, res) => {
  try {
    const target = CUSTOMER_REQUEST_TABLES[req.params.kind];
    if (!target) return res.status(404).json({ success: false, message: 'Unknown request type' });

    // This is the CUSTOMER's view of their own request, so refuse an astrologer token
    // outright rather than letting resolveCustomerFromReq find a customer row.
    //
    // One phone number can be both a customer and an astrologer — the store-reviewer
    // account 9999999999 is exactly that — and resolveCustomerFromReq works by phone, so an
    // astrologer token would otherwise resolve to the customer who shares the number and be
    // served that person's request. Same trap, and the same fix, as /api/notifications/read.
    const authToken = (req.headers.authorization || '').split(' ')[1];
    let decoded = null;
    try { decoded = authToken ? jwt.verify(authToken, process.env.JWT_SECRET) : null; } catch (_) { decoded = null; }
    if (!decoded) return res.status(401).json({ success: false, message: 'Not authenticated' });
    if (decoded.role === 'astrologer' || decoded.astroId || decoded.vendorId) {
      return res.status(403).json({ success: false, message: 'This is a customer endpoint' });
    }

    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    // `session_id` lives on call_requests only; chat_requests has no such column and asking
    // for it would 400 the whole select.
    const sessionColumn = target.table === 'call_requests' ? ', session_id' : '';
    const { data, error } = await supabaseService
      .from(target.table)
      .select(`id, status${sessionColumn}`)
      .eq('id', req.params.id)
      .eq(target.owner, customer.id)
      .maybeSingle();
    if (error) {
      if (error.code === '22P02') return res.status(400).json({ success: false, message: 'Invalid request id' });
      throw error;
    }
    // Not found is reported as a 200 with status null rather than a 404: the poller must be
    // able to tell "no answer yet" from "something is wrong", and a 404 on a row the caller
    // does not own would also confirm that the row exists for somebody else.
    if (!data) return res.status(200).json({ success: true, status: null, sessionId: null });

    let sessionId = data.session_id || null;
    // A chat request carries no session id, so resolve the session the astrologer's accept
    // created for it. Without this the chat screen would have to go find it itself.
    if (!sessionId && target.table === 'chat_requests' && data.status === 'accepted') {
      const { data: sess } = await supabaseService
        .from('chat_sessions')
        .select('id')
        .eq('request_id', data.id)
        .maybeSingle();
      sessionId = sess?.id || null;
    }
    return res.status(200).json({ success: true, status: data.status, sessionId });
  } catch (e) {
    console.error('[requests] customer status read error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not read the request' });
  }
});

app.post('/api/requests/:kind/:id/status', async (req, res) => {
  try {
    const target = CUSTOMER_REQUEST_TABLES[req.params.kind];
    if (!target) return res.status(404).json({ success: false, message: 'Unknown request type' });
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const { status } = req.body || {};
    if (!CUSTOMER_SETTABLE_REQUEST_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: "status must be 'cancelled' or 'missed'" });
    }
    const { data, error } = await supabaseService
      .from(target.table)
      // customer_resolved_at, NOT responded_at — see sql/request_customer_resolved_at.sql.
      // It only powers the admin's "how long did it ring?" display and is never read by
      // astrologerMetrics.js, so it can't be mistaken for the astrologer's response time.
      .update({ status, customer_resolved_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq(target.owner, customer.id)
      .eq('status', 'pending')
      // room_id for a call: the astrologer app keys its ringing notification on it,
      // and the cancel push below must name it to pull that notification down.
      .select(target.table === 'call_requests' ? `id, room_id, ${target.vendor}` : `id, ${target.vendor}`);
    if (error) {
      // A malformed id (not a uuid) is the client's mistake, not ours.
      if (error.code === '22P02') return res.status(400).json({ success: false, message: 'Invalid request id' });
      throw error;
    }

    // TELL THE ASTROLOGER, from here. Same reasoning as /api/session/accept (2026-09-30):
    // the notification belongs to the status change, not to whichever client happened to
    // make it. The vendor app used to learn this only from a Supabase Realtime UPDATE on
    // these tables, which cannot survive RLS being enabled on them, plus — for chat — a
    // separate fire-and-forget push the customer app had to remember to send. Wrapped so
    // a failed emit can never fail the cancellation itself.
    const changedRow = data && data[0];
    if (changedRow) {
      try {
        const vendorId = changedRow[target.vendor];
        if (vendorId) {
          const ringRoom = await vendorDevices.ringRoomFor(vendorId);
          const payload = {
            requestId: changedRow.id,
            callerId: customer.id,
            kind: req.params.kind,
            status,
          };
          io.to(ringRoom).emit('request_cancelled', payload);
          // The account room too: ringRoomFor targets the newest signed-in DEVICE, and a
          // popup showing on an older one must still come down.
          io.to(String(vendorId)).emit('request_cancelled', payload);
          // Push too: an astrologer with the app in the background has no socket and
          // their phone would ring on for a customer who already left.
          pushRingCancelled(supabaseService, vendorId, { roomId: changedRow.room_id, callerId: customer.id });
        }
      } catch (emitErr) {
        console.warn('[requests] cancel relay failed:', emitErr.message);
      }
    }

    return res.status(200).json({ success: true, changed: !!(data && data.length) });
  } catch (e) {
    console.error('[requests] customer status update error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not update the request' });
  }
});

// Mark the caller's own notifications read — customer OR astrologer (2026-09-11).
//
// WHY: both apps wrote notifications.is_read straight through the public key, so the
// anon role needed UPDATE on that column for EVERY row. Low harm on its own, but it was
// the last direct write keeping that grant alive.
//
// Which kind of account is calling is decided from the verified token's own claims
// (astrologer tokens carry role:'astrologer' and/or astroId), NOT by looking the phone
// up — a person can be both a customer and an astrologer on the same number, and a
// phone lookup would then mark the wrong account's notifications. Every update is
// additionally scoped to that account's own column, so ids belonging to someone else
// simply match nothing.
app.post('/api/notifications/read', async (req, res) => {
  try {
    const token = (req.headers.authorization || '').split(' ')[1];
    let decoded = null;
    try { decoded = token ? jwt.verify(token, process.env.JWT_SECRET) : null; } catch (_) { decoded = null; }
    if (!decoded) return res.status(401).json({ success: false, message: 'Not authenticated' });

    let ownerColumn;
    let ownerId;
    if (decoded.role === 'astrologer' || decoded.astroId) {
      ownerColumn = 'astrologer_id';
      ownerId = await resolveVendorIdFromReq(req);
    } else {
      ownerColumn = 'customer_id';
      ownerId = (await resolveCustomerFromReq(req))?.id;
    }
    if (!ownerId) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { ids } = req.body || {};
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((x) => typeof x === 'string')) {
      return res.status(400).json({ success: false, message: 'ids must be a non-empty array of up to 500 ids' });
    }
    const { data, error } = await supabaseService
      .from('notifications')
      // `read_at` added with the notification platform: `is_read` is a boolean, so
      // "when did they read it" has never been answerable. Both are written —
      // every installed build reads is_read.
      .update({ is_read: true, read_at: new Date().toISOString() })
      .in('id', ids)
      .eq(ownerColumn, ownerId)
      .select('id');
    if (error) {
      if (error.code === '22P02') return res.status(400).json({ success: false, message: 'Invalid notification id' });
      throw error;
    }
    return res.status(200).json({ success: true, updated: (data || []).length });
  } catch (e) {
    console.error('[notifications] mark-read error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not update notifications' });
  }
});

// The customer app's SupportScreen.js has always posted here for "Refund Request" /
// technical/account/feedback tickets — this route never existed, so every submission
// silently failed (generic Error alert, nothing reached anyone). Found during the
// pre-launch readiness pass, 2026-08-08. See sql/support_tickets_schema.sql.
app.post('/api/support/create-support', async (req, res) => {
  try {
    const { name, email, issueType, message, mobile } = req.body || {};
    if (!name || !email || !issueType || !message) {
      return res.status(400).json({ success: false, message: 'name, email, issueType and message are required' });
    }
    const customer = await resolveCustomerFromReq(req);
    const { data: ticket, error } = await supabaseService
      .from('support_tickets')
      .insert([{
        customer_id: customer?.id || null,
        name, email, mobile: mobile || null,
        issue_type: issueType, message,
      }])
      .select('id')
      .single();
    if (error) throw error;
    return res.status(200).json({ success: true, ticketId: ticket.id });
  } catch (e) {
    console.error('[support] create-support error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not submit support request' });
  }
});

// Called by the vendor app right after it inserts a chat_messages row, so the customer
// gets a push if their app is backgrounded/killed (chat itself runs over Supabase Realtime,
// which the Node backend has no visibility into).
//
// SECURITY (2026-08-08 — see MD files/security-audit-2026-08-08.md): this had NO auth at
// all — anyone could POST an arbitrary customerId + fabricated message text and trigger a
// real push notification (spam/phishing under an astrologer's name) to that customer's
// phone. Now requires a valid vendor JWT, and astrologerId comes from the token — the
// client-supplied astrologerId (used only for the push's display name lookup) can no
// longer be spoofed to impersonate a different astrologer.
app.post('/api/push/notify-chat-message', async (req, res) => {
  try {
    const astrologerId = await resolveVendorIdFromReq(req);
    if (!astrologerId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const { customerId, message } = req.body;
    if (!customerId || !message) return res.status(400).json({ success: false, message: 'customerId and message are required' });

    const [{ data: customerRow }, { data: astroRow }] = await Promise.all([
      supabaseService.from('customers').select('fcm_token').eq('id', customerId).limit(1).single(),
      supabaseService.from('astrologers').select('first_name, last_name').eq('id', astrologerId).limit(1).single(),
    ]);

    const astroName = `${astroRow?.first_name || ''} ${astroRow?.last_name || ''}`.trim() || 'Your Astrologer';
    if (customerRow?.fcm_token) {
      await sendPush(customerRow.fcm_token, {
        title: astroName,
        body: message.length > 100 ? message.slice(0, 97) + '...' : message,
        data: { type: 'chat_message', astrologerId: astrologerId || '' },
      });
    }
    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('[push] notify-chat-message error:', e.message);
    return res.status(200).json({ success: false });
  }
});

// Chat *request* (not an in-conversation message) — customer app inserts chat_requests
// directly into Supabase with no backend involvement, so it calls this right after as a
// fire-and-forget push fallback for a backgrounded/killed vendor app. Data-only payload,
// same accept/reject notification path as incoming_call.
// SECURITY (2026-08-08): had no auth — anyone could POST an arbitrary vendorId and trigger
// a fake "New Chat Request" push to that astrologer's phone (griefing / social engineering,
// e.g. luring them to open the app expecting a paying customer). Now requires a valid
// customer JWT; callerId/callerName come from the resolved customer, not the request body.
// Is the chat allowed to ring through CallKit? See the block comment at the call site.
//
// Cached for 60s so a chat request never waits on a settings read, and it FAILS OPEN: a
// missing row, bad JSON or an unreachable database all answer true. The whole reason this
// exists is that an ordinary notification could not be made to ring, so a transient blip
// must not silently drop the astrologer back to a notification they will not hear. Turning
// it off is a deliberate act — the literal `false` below — never an accident.
let chatCallKitCache = { value: true, at: 0 };
async function isChatCallKitEnabled() {
  const now = Date.now();
  if (now - chatCallKitCache.at < 60_000) return chatCallKitCache.value;
  let value = true;
  try {
    const { data } = await supabaseService
      .from('app_settings')
      .select('value')
      .eq('key', 'chat_callkit_enabled')
      .maybeSingle();
    if (data?.value) {
      const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
      if (parsed?.enabled === false) value = false;
    }
  } catch (e) {
    console.warn('[chat] chat_callkit_enabled read failed, defaulting ON:', e.message);
  }
  chatCallKitCache = { value, at: now };
  return value;
}

app.post('/api/push/notify-chat-request', async (req, res) => {
  try {
    const caller = await resolveCustomerFromReq(req);
    if (!caller?.id) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const { vendorId } = req.body;
    if (!vendorId) return res.status(400).json({ success: false, message: 'vendorId is required' });

    // Newest signed-in device, falling back to the legacy column. See src/vendorDevices.js.
    const vendorRow = await vendorDevices.pushTargetFor(vendorId);

    if (vendorRow?.fcm_token) {
      await sendPush(vendorRow.fcm_token, {
        data: {
          type: 'chat_request',
          callerName: caller.name || 'Customer',
          callerId: caller.id,
          // Carried explicitly because a SYSTEM-RENDERED iOS notification (killed app)
          // hands the vendor app this raw payload instead of the richer one our own
          // notifee path builds. The app can infer both from `type`, but sending them
          // means an Accept from the lock screen does not depend on that inference.
          callType: 'chat',
          table: 'chat_requests',
        },
        // iOS ONLY — Android must stay data-only here or it loses its ringtone and its
        // Accept/Reject buttons (see the block comment in src/push.js). Without this an
        // incoming chat was completely invisible on a killed iPhone, because a chat
        // request has no VoIP/CallKit path to fall back on the way a call does.
        iosAlert: {
          title: 'New Chat Request',
          body: `From ${caller.name || 'Customer'}`,
          category: 'astrowani-incoming-request',
        },
      });
    }

    // ── THE CHAT RINGS LIKE A CALL ON iOS ─────────────────────────────────────
    //
    // An ordinary iOS notification could not be made to ring. Three separate causes were
    // tried and each was wrong, while CallKit calls rang perfectly throughout — because
    // CallKit does not use the notification system at all. So a chat request now takes the
    // same road a call does: a VoIP push, the native full-screen incoming UI, Accept, and
    // straight into the chat room.
    //
    // ALMOST NOTHING NEW WAS NEEDED. callKeep's screenFor() already maps 'chat' to
    // VendorChatSession, reqFromPayload already sets table 'chat_requests', AppDelegate.mm
    // reports whatever callType it is handed (hasVideo false here), and pushTargetFor
    // already returns voip_token. This push was the only missing piece.
    //
    // NO sessionId OR roomId EXISTS YET — the session is created when the astrologer
    // accepts. `callerId` is what resolves the request: resolveOwnedRequestRow's
    // chat_requests branch looks up the newest pending row for that caller, which is the
    // same mechanism the notification's Accept button has always used. The CallKit uuid
    // must still be a real UUID, so one is minted for the call itself.
    //
    // KILL SWITCH, and it is deliberate. Apple intends VoIP pushes for calls, and a chat
    // shown this way appears in the iPhone's call history. If Apple ever objects, set
    // app_settings.chat_callkit_enabled to {"enabled": false} — a single row, no deploy,
    // no app update, no review. Defaults to ON.
    if (vendorRow?.voip_token && (await isChatCallKitEnabled())) {
      sendVoipPush(vendorRow.voip_token, {
        type: 'incoming_chat_request',
        uuid: crypto.randomUUID(),
        // WHAT CALLKIT PUTS ON THE SCREEN, and the only text we control there.
        //
        // iOS writes its own "<app name> Audio" line above this from the provider
        // configuration; it cannot be varied per call, so a chat arriving through CallKit
        // reads as an audio call unless the name itself says otherwise. AppDelegate.mm
        // uses `callerName` for both the handle and the localized caller name, and it is
        // NATIVE — it reads this field and no other — so the label has to be decorated
        // here rather than in the app, which also means it ships by OTA.
        callerName: `Chat from ${caller.name || 'Customer'}`,
        // ...and the UNDECORATED name, because /api/session/accept echoes reqBody.callerName
        // straight back in navigationParams, which becomes the chat screen's header. Without
        // this the astrologer would sit in a chat titled "Chat from Ansh". reqFromPayload
        // prefers this field and falls back to callerName for any older bundle.
        callerRealName: caller.name || 'Customer',
        callerId: caller.id,
        callType: 'chat',
      })
        .then((r) => {
          if (r && r.unregistered) {
            console.warn(`[chat] clearing dead VoIP token for astrologer ${vendorId} (${r.reason})`);
            supabaseService
              .from('astrologers')
              .update({ voip_token: null, voip_platform: null })
              .eq('id', vendorId)
              .then(() => {})
              .catch((e) => console.error('[chat] voip token clear error:', e.message));
          }
        })
        .catch((e) => console.error('[chat] voip send error:', e.message));
    }

    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('[push] notify-chat-request error:', e.message);
    return res.status(200).json({ success: false });
  }
});

// Customer cancelled/backed out of a pending chat request (manual cancel, or its own 60s
// ring timeout) — dismiss the vendor's heads-up "New Chat Request" notification, same
// reasoning as the call side's 'cancel_call' socket handler above. Chats have no backend
// touchpoint at request time (customer inserts chat_requests directly into Supabase), so
// this mirrors notify-chat-request as a fire-and-forget call from the customer app.
// SECURITY (2026-08-08): had no auth — anyone could POST an arbitrary vendorId and fire a
// fake "request cancelled" push, e.g. to dismiss a real astrologer's heads-up for a request
// that is actually still pending. Now requires a valid customer JWT; callerId comes from
// the resolved customer, not the request body.
app.post('/api/push/notify-chat-cancelled', async (req, res) => {
  try {
    const caller = await resolveCustomerFromReq(req);
    if (!caller?.id) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const { vendorId } = req.body;
    if (!vendorId) return res.status(400).json({ success: false, message: 'vendorId is required' });

    // Newest signed-in device, falling back to the legacy column. See src/vendorDevices.js.
    const vendorRow = await vendorDevices.pushTargetFor(vendorId);

    if (vendorRow?.fcm_token) {
      await sendPush(vendorRow.fcm_token, {
        data: { type: 'cancel_incoming_request', callerId: caller.id },
      });
    }
    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('[push] notify-chat-cancelled error:', e.message);
    return res.status(200).json({ success: false });
  }
});

// Reviews list for an astrologer — non-hidden, newest first, with reviewer first name.
app.get('/api/reviews/astrologer/:id', async (req, res) => {
  try {
    const { data, error } = await supabaseService
      .from('reviews')
      .select('id, rating, comment, admin_reply, created_at, customer_id, author_name')
      .eq('astrologer_id', req.params.id)
      .eq('is_hidden', false)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const rows = data || [];
    // Resolve reviewer names in one query.
    const ids = [...new Set(rows.map((r) => r.customer_id).filter(Boolean))];
    let names = {};
    if (ids.length) {
      const { data: custs } = await supabaseService
        .from('customers').select('id, name').in('id', ids);
      (custs || []).forEach((c) => { names[c.id] = (c.name || '').trim().split(' ')[0] || 'Customer'; });
    }
    return res.status(200).json(rows.map((r) => ({
      // Real customer -> their first name. Admin-added review (no customer_id) ->
      // the display name the admin gave it.
      user: { firstName: names[r.customer_id] || (r.author_name || '').trim().split(' ')[0] || 'Customer' },
      rating: r.rating,
      comment: r.comment || '',
      adminReply: r.admin_reply || '',
      createdAt: r.created_at,
    })));
  } catch (e) {
    noteReadFailure('reviews-list', e);
    return res.status(200).json([]);
  }
});

// Favorite Astrologers — real, per-customer (resolved from JWT).
app.get('/api/favoriteAstrologer', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) return res.status(200).json({ favoriteAstrologer: [] });

    const { data: favs } = await supabaseService
      .from('favorites')
      .select('astrologer_id, created_at')
      .eq('customer_id', customer.id)
      .order('created_at', { ascending: false });
    const ids = (favs || []).map((f) => f.astrologer_id);
    if (!ids.length) return res.status(200).json({ favoriteAstrologer: [] });

    const { data: astros } = await supabaseService
      .from('astrologers').select('*').in('id', ids);
    const categoryMap = await buildCategoryMap();
    // Preserve the favorites order (most-recently-added first).
    const byId = {};
    (astros || []).forEach((a) => { byId[a.id] = a; });
    const favDeviceSet = await vendorDevices.buildDeviceMap(Object.keys(byId));
    const formatted = ids
      .map((id, i) => (byId[id] ? formatAstrologer(byId[id], i, categoryMap, {}, favDeviceSet) : null))
      .filter(Boolean)
      .map((a) => ({ ...a, isFavorite: true }));
    return res.status(200).json({ favoriteAstrologer: formatted });
  } catch (e) {
    noteReadFailure('favorites', e);
    return res.status(200).json({ favoriteAstrologer: [] });
  }
});

app.post('/api/favoriteAstrologer/add', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) return res.status(401).json({ success: false, message: 'Please log in.' });
    const astrologerId = req.body?.astrologerId;
    if (!astrologerId) return res.status(400).json({ success: false, message: 'astrologerId required' });
    const { error } = await supabaseService
      .from('favorites')
      .upsert({ customer_id: customer.id, astrologer_id: astrologerId }, { onConflict: 'customer_id,astrologer_id' });
    if (error) throw error;
    return res.status(200).json({ success: true, message: 'Added to favorites' });
  } catch (e) {
    console.error('[favorites] add error:', e.message);
    return res.status(500).json({ success: false, message: 'Failed to add favorite' });
  }
});

app.post('/api/favoriteAstrologer/remove', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) return res.status(401).json({ success: false, message: 'Please log in.' });
    const astrologerId = req.body?.astrologerId;
    if (!astrologerId) return res.status(400).json({ success: false, message: 'astrologerId required' });
    const { error } = await supabaseService
      .from('favorites')
      .delete()
      .eq('customer_id', customer.id)
      .eq('astrologer_id', astrologerId);
    if (error) throw error;
    return res.status(200).json({ success: true, message: 'Removed from favorites' });
  } catch (e) {
    console.error('[favorites] remove error:', e.message);
    return res.status(500).json({ success: false, message: 'Failed to remove favorite' });
  }
});

// Customer reports an astrologer (moderation) — visible to admin under Reports.
app.post('/api/reports', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) return res.status(401).json({ success: false, message: 'Please log in.' });
    const { astrologerId, reason, note } = req.body || {};
    if (!astrologerId || !reason) {
      return res.status(400).json({ success: false, message: 'astrologerId and reason are required' });
    }
    const { error } = await supabaseService
      .from('astrologer_reports')
      .insert([{ customer_id: customer.id, astrologer_id: astrologerId, reason, note: note || null }]);
    if (error) throw error;
    return res.status(200).json({ success: true, message: 'Report submitted' });
  } catch (e) {
    console.error('[reports] submit error:', e.message);
    return res.status(500).json({ success: false, message: 'Failed to submit report' });
  }
});

// Average rating — read the cached aggregate off the astrologer row.
app.get('/api/reviews/astrologer/:id/average-rating', async (req, res) => {
  try {
    const { data } = await supabaseService
      .from('astrologers').select('average_rating, total_reviews').eq('id', req.params.id).single();
    return res.status(200).json({
      averageRating: Number(data?.average_rating) || 0,
      totalReviews: data?.total_reviews || 0,
    });
  } catch (e) {
    return res.status(200).json({ averageRating: 0, totalReviews: 0 });
  }
});

// Who may review an astrologer. Any ONE of:
//   1. the admin opened reviews for this astrologer (astrologers.allow_reviews_without_session);
//   2. a completed paid session (chat_sessions, ended);
//   3. a free 12-minute call that is completed, or still 'booked' with its time passed — the
//      free call is a real phone call with no chat_sessions row, so it needs its own check.
// Fails CLOSED (false) on a read error; the app treats "not eligible" as an info
// message, never an error, so a false here costs nothing but a missed review.
async function canCustomerReview(customerId, astrologerId) {
  try {
    const [astro, sessions, freeCalls] = await Promise.all([
      supabaseService.from('astrologers').select('allow_reviews_without_session')
        .eq('id', astrologerId).maybeSingle(),
      supabaseService.from('chat_sessions').select('id')
        .eq('caller_id', customerId).eq('vendor_id', astrologerId)
        .not('ended_at', 'is', null).limit(1),
      // 'booked' with the slot already over counts too: astrologers rarely tap
      // "done", and a customer whose call time has passed should be able to rate it.
      // 'missed' / 'cancelled' never count.
      supabaseService.from('free_call_bookings').select('id')
        .eq('customer_id', customerId).eq('astrologer_id', astrologerId)
        .or(`status.eq.completed,and(status.eq.booked,slot_end.lt.${new Date().toISOString()})`)
        .limit(1),
    ]);
    if (astro.data?.allow_reviews_without_session === true) return true;
    if (sessions.data && sessions.data.length) return true;
    if (freeCalls.data && freeCalls.data.length) return true;
    return false;
  } catch (e) {
    console.error('[reviews] eligibility error:', e.message);
    return false;
  }
}

// Whether the current customer is allowed to review this astrologer.
app.get('/api/reviews/eligibility/:id', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) return res.status(200).json({ eligible: false });
    return res.status(200).json({ eligible: await canCustomerReview(customer.id, req.params.id) });
  } catch (e) {
    return res.status(200).json({ eligible: false });
  }
});

// Post / update a review (one editable review per customer per astrologer).
// Gated to customers who completed a session with this astrologer.
app.post('/api/reviews/astrologer/:id/review', async (req, res) => {
  try {
    const astrologerId = req.params.id;
    const { rating, comment } = req.body || {};
    const numRating = Number(rating);
    if (!numRating || numRating < 1 || numRating > 5) {
      return res.status(400).json({ error: 'Please provide a rating between 1 and 5.' });
    }
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) {
      return res.status(401).json({ error: 'Please log in to submit a review.' });
    }
    if (!(await canCustomerReview(customer.id, astrologerId))) {
      // Not an error from the customer's point of view — the app shows this as a
      // friendly info note, keyed on `code`.
      return res.status(403).json({
        code: 'REVIEW_NOT_ELIGIBLE',
        error: 'You can review this astrologer after your first consultation with them.',
      });
    }
    // Upsert on (astrologer_id, customer_id) — re-submission updates the existing review.
    const { error } = await supabaseService
      .from('reviews')
      .upsert(
        {
          astrologer_id: astrologerId,
          customer_id: customer.id,
          rating: numRating,
          comment: (comment || '').trim(),
          // is_hidden deliberately NOT set: a new row gets the column default
          // (false), and a resubmission must not undo an admin's hide — hiding
          // is the admin's only moderation tool, reviews are never deleted.
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'astrologer_id,customer_id' }
      );
    if (error) throw error;
    await recomputeAstrologerRating(astrologerId);
    return res.status(200).json({ success: true, message: 'Review submitted successfully' });
  } catch (e) {
    console.error('[reviews] submit error:', e.message);
    return res.status(500).json({ error: 'Failed to submit review.' });
  }
});

// Names, photos and astrologer names for a set of review rows, in the shape the
// customer app's carousel card reads. Shared by both modes of the route below.
async function formatReviewRows(rows) {
    const custIds = [...new Set(rows.map((r) => r.customer_id).filter(Boolean))];
    const astroIds = [...new Set(rows.map((r) => r.astrologer_id).filter(Boolean))];
    // profile_image is the column name on customers — the app's Image source
    // key is `profilePic`, kept as-is below so the existing card (which already
    // falls back to a placeholder when it's absent) needs no change.
    let custNames = {}, custPics = {}, astroNames = {};
    if (custIds.length) {
      const { data: c } = await supabaseService.from('customers').select('id, name, profile_image').in('id', custIds);
      (c || []).forEach((x) => {
        custNames[x.id] = (x.name || '').trim().split(' ')[0] || 'Customer';
        // A reviewer's own upload, rendered as a ~40px head in the carousel on the
        // astrologer profile. One live row here was a 1.05 MB PNG fetched by 130
        // distinct IPs a day = 154 MB/day on its own. See src/imageUrl.js.
        custPics[x.id] = imageUrl.smallAvatarUrl(x.profile_image || null);
      });
    }
    if (astroIds.length) {
      const { data: a } = await supabaseService.from('astrologers').select('id, first_name, last_name').in('id', astroIds);
      (a || []).forEach((x) => { astroNames[x.id] = `${x.first_name || ''} ${x.last_name || ''}`.trim() || 'Astrologer'; });
    }
    const formatted = rows.map((r) => ({
      // Only present when the query selected it (the paged mode); the app uses
      // it to drop a review that appears on two pages.
      ...(r.id ? { reviewId: r.id } : {}),
      // Real customer -> their name/photo. Admin-added review (no customer_id) ->
      // the display name the admin gave it, no photo (admin didn't upload one here).
      user: {
        firstName: custNames[r.customer_id] || (r.author_name || '').trim().split(' ')[0] || 'Customer',
        profilePic: custPics[r.customer_id] || null,
      },
      astrologerName: astroNames[r.astrologer_id] || 'Astrologer',
      rating: r.rating,
      comment: r.comment || '',
      createdAt: r.created_at,
    }));
    return formatted;
}

// Photo-first, stable: see the comment at its use below.
function photoFirst(list) {
  return [...list.filter((r) => r.user.profilePic), ...list.filter((r) => !r.user.profilePic)];
}

const REVIEW_PAGE_MAX = 50;

// Reviews across all astrologers — for the customer Home "What Our Clients Say"
// carousel.
//
// TWO MODES, and the old one must not change:
//  - No `limit` param (every installed build before 2026-12-15): the 40 newest,
//    photo-first, at most 20 plus the admin platform reviews, as a bare array.
//  - `?limit=N&offset=M` (the app from 2026-12-15): one PAGE of reviews that have
//    written text, newest first, as {items, nextOffset, hasMore}. Home loads the
//    next page as the customer scrolls to the end of the row, so every review can
//    be reached without downloading all of them on every Home open. Star-only
//    reviews are left out of this mode: a card with no words in a "what our
//    clients say" row reads as broken. Platform reviews lead page 0 only and do
//    not count toward `offset`, which counts `reviews` rows.
app.get('/api/reviews/astrologers/reviews', async (req, res) => {
  const paged = req.query.limit !== undefined;
  try {
    if (paged) {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), REVIEW_PAGE_MAX);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const { data, error } = await supabaseService
        .from('reviews')
        .select('id, rating, comment, created_at, customer_id, astrologer_id, author_name')
        .eq('is_hidden', false)
        .not('comment', 'is', null)
        .neq('comment', '')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true }) // tie-break, so pages never overlap or skip
        .range(offset, offset + limit - 1);
      if (error) throw error;
      const rows = data || [];
      // hasMore is judged on the RAW page, before the whitespace filter below, so
      // a page that loses a row to it does not end the list early.
      const hasMore = rows.length === limit;
      const withText = rows.filter((r) => String(r.comment || '').trim());
      const items = photoFirst(await formatReviewRows(withText));
      const platform = offset === 0 ? await loadPlatformReviews(20) : [];
      return res.status(200).json({
        items: [...platform, ...items],
        nextOffset: offset + rows.length,
        hasMore,
      });
    }

    const { data, error } = await supabaseService
      .from('reviews')
      .select('rating, comment, created_at, customer_id, astrologer_id, author_name')
      .eq('is_hidden', false)
      .order('created_at', { ascending: false })
      .limit(40);
    if (error) throw error;
    const formatted = await formatReviewRows(data || []);
    // Reviews with a real photo lead the carousel — a wall of the same
    // placeholder head reads as fake, a real face reads as a real customer.
    // A stable sort (has-photo first) rather than a hard filter, so a quiet
    // week with mostly photo-less reviews still fills the row instead of
    // going empty. Within each group, original recency order is preserved.
    const withPhoto = formatted.filter((r) => r.user.profilePic);
    const withoutPhoto = formatted.filter((r) => !r.user.profilePic);
    // Admin-curated reviews about the app itself (admin -> Platform Reviews) lead
    // the carousel, in the admin's sort order. This is the only place installed
    // apps show reviews in general, so no app update is needed to surface them.
    // They carry no astrologerName, so the card simply omits that line.
    const platform = await loadPlatformReviews(20);
    return res.status(200).json([...platform, ...withPhoto, ...withoutPhoto].slice(0, 20 + platform.length));
  } catch (e) {
    noteReadFailure('reviews-all', e);
    // Each mode fails in its own shape, so the app never mistakes one for the other.
    return res.status(200).json(paged ? { items: [], nextOffset: 0, hasMore: false } : []);
  }
});

// Platform reviews — about the Astrowani app itself, not any one astrologer.
// Fully admin-authored (name, photo, rating, comment), managed from the admin
// Platform Reviews page. Public, no auth required — same posture as the
// astrologer reviews list above.
async function loadPlatformReviews(limit) {
  try {
    const { data, error } = await supabaseService
      .from('platform_reviews')
      .select('id, customer_name, customer_photo, rating, comment, created_at')
      .eq('is_hidden', false)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return (data || []).map((r) => ({
      platformReviewId: r.id,
      user: {
        firstName: (r.customer_name || '').trim().split(/\s+/)[0] || 'Customer',
        profilePic: imageUrl.smallAvatarUrl(r.customer_photo || null),
      },
      rating: r.rating,
      comment: r.comment || '',
      createdAt: r.created_at,
    }));
  } catch (e) {
    // A platform-review problem must never empty the astrologer-review carousel.
    noteReadFailure('platform-reviews', e);
    return [];
  }
}

app.get('/api/platform-reviews', async (req, res) => {
  return res.status(200).json(await loadPlatformReviews(40));
});

// In-flight mutex sets for customer call/chat requests to block simultaneous rapid multi-taps
const activeCallInitiations = new Set();
const activeChatInitiations = new Set();

// WebRTC Call Initiate — no third-party room server needed; signaling goes through socket.io
app.post('/api/call/initiate', async (req, res) => {
  try {
    const { receiverId, callType } = req.body;
    if (!receiverId) return res.status(400).json({ success: false, message: 'receiverId required' });

    // Reject up front if the astrologer is already in a session or has an unanswered
    // pending request — prevents a second customer from ringing/inserting a call_requests
    // row for someone who's already occupied. Client call sites already check this
    // response's status before inserting their own call_requests row (see ReusableList.js,
    // Home.js, Call.js, AstrologerInfo.js, ExpertsList.js), so this is a real gate, not
    // just informational.
    const busyStatus = await checkAstrologerBusy(supabase, receiverId);
    if (busyStatus.busy) {
      return res.status(409).json({ success: false, busy: true, busySince: busyStatus.busySince, reason: busyStatus.reason, message: busyStatus.reason === 'live' ? 'Astrologer is live right now and cannot take calls or chats' : 'Astrologer is busy right now' });
    }

    // Resolve caller identity from JWT (strictly required)
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) {
      return res.status(401).json({ success: false, message: 'Please log in to initiate a call.' });
    }
    const callerInfo = customer;

    // A block is ENFORCED here, not merely recorded. Refused with 403 and a NEUTRAL
    // message that does not say "you have been blocked": telling an abusive person
    // exactly who cut them off invites retaliation against that astrologer, which is
    // the opposite of what a block is for. isBlocked fails OPEN — see
    // src/customerModeration.js for why that direction was chosen on this path.
    const callBlock = await customerModeration.describeContactBlock(receiverId, callerInfo.id);
    if (callBlock.blocked) {
      return res.status(403).json({
        success: false,
        blocked: true,
        blockedByYou: callBlock.byYou,
        message: callBlock.byYou
          ? 'You blocked this astrologer. Unblock them to chat or call again.'
          : 'This astrologer is not accepting consultations from you at the moment.',
      });
    }

    // Mutex check: prevent concurrent in-flight initiate requests from the same customer
    if (activeCallInitiations.has(callerInfo.id) || activeChatInitiations.has(callerInfo.id)) {
      return res.status(409).json({
        success: false,
        busy: true,
        selfBusy: true,
        message: 'A call or chat request is already being processed for your account. Please wait.',
      });
    }
    activeCallInitiations.add(callerInfo.id);

    try {
      // Check astrologer eligibility and per-minute charge
      const { data: astroData } = await supabaseService
        .from('astrologers')
        .select('call_charge_per_minute, video_charge_per_minute, audio_price, video_price, approval_status, is_suspended')
        .eq('id', receiverId)
        .maybeSingle();

      if (!astroData || astroData.approval_status !== 'approved' || astroData.is_suspended) {
        return res.status(404).json({ success: false, message: 'Astrologer is currently unavailable' });
      }

      const perMinCharge = callType === 'video'
        ? Number(astroData.video_charge_per_minute ?? astroData.video_price ?? 0)
        : Number(astroData.call_charge_per_minute ?? astroData.audio_price ?? 0);

      if (perMinCharge > 0) {
        const { data: custBalRow } = await supabaseService
          .from('customers')
          .select('wallet_balance')
          .eq('id', callerInfo.id)
          .maybeSingle();
        const currentBal = Number(custBalRow?.wallet_balance ?? 0);
        if (currentBal < perMinCharge) {
          return res.status(400).json({
            success: false,
            code: 'INSUFFICIENT_FUNDS',
            message: `Insufficient wallet balance. At least ₹${perMinCharge} required to start this call.`,
            balance: currentBal,
            required: perMinCharge,
          });
        }
      }

      // FAIRNESS FIX (added 2026-08-14 — money/billing audit): checkAstrologerBusy above only
      // ever gated the astrologer side — nothing stopped this same customer from also being
      // mid-session/mid-request with someone else, double-booking one wallet across two
      // simultaneous sessions. See busyStatus.js checkCustomerBusy for the full reasoning.
      const customerBusyStatus = await checkCustomerBusy(supabase, callerInfo.id);
      if (customerBusyStatus.busy) {
        return res.status(409).json({ success: false, busy: true, selfBusy: true, busySince: customerBusyStatus.busySince, message: 'You already have an active or pending call/chat — finish that one first.' });
      }

      const sessionId = crypto.randomUUID();
      const roomId = crypto.randomUUID();

      // The row itself, not just the socket/push notifications — moved server-side so the
      // anon key no longer needs a direct INSERT grant on call_requests. See
      // DATABASE_HARDENING_HANDOFF.md STEP 3. room_token stays null: it was already
      // vestigial (this endpoint never returned a real vendorToken for clients to store).
      // session_id is stored here too (not just sent over the socket) so the Supabase
      // Realtime backup listener on the vendor side (HomeScreen.js — used when the socket
      // event is missed) has the same sessionId the customer already has. Without this, a
      // vendor accepting via the Realtime path got sessionId: null and /api/session/accept
      // let a fresh random id get generated for chat_sessions — different from the id the
      // customer's call screen was already listening on, so the call never connected.
      const { data: requestRow, error: requestErr } = await supabase
        .from('call_requests')
        .insert([{
          customer_id: callerInfo.id,
          astrologer_id: receiverId,
          customer_name: callerInfo.name,
          call_type: callType || 'audio',
          status: 'pending',
          room_id: roomId,
          room_token: null,
          session_id: sessionId,
        }])
        .select('id')
        .single();
      if (requestErr) {
        // 23505 = unique_violation on uq_one_pending_call_per_astrologer (hardening_04) —
        // another request for this astrologer landed between our busy-check read and this
        // insert (confirmed race under concurrency via scripts/testConcurrency.js). Treat it
        // exactly like the pre-check finding the astrologer busy, not a server error.
        // Also catches uq_one_pending_call_per_customer (hardening_10) if customer multi-clicks.
        if (requestErr.code === '23505') {
          const isCustomerConstraint = requestErr.message && requestErr.message.includes('uq_one_pending_call_per_customer');
          return res.status(409).json({
            success: false,
            busy: true,
            selfBusy: isCustomerConstraint,
            busySince: new Date().toISOString(),
            reason: isCustomerConstraint ? 'self_busy' : 'session',
            message: isCustomerConstraint
              ? 'You already have a call request in progress — please wait.'
              : 'Astrologer is busy right now',
          });
        }
        throw requestErr;
      }
      const requestId = requestRow.id;

      // Notify vendor via socket — no ENX tokens, WebRTC signaling happens via socket.io.
      // Ring the NEWEST signed-in device only (see vendorDevices.ringRoomFor); this
      // falls back to the account room when no device can be resolved.
      const ringRoom = await vendorDevices.ringRoomFor(receiverId);
      io.to(ringRoom).emit('incoming_call', {
        callType: callType || 'audio',
        callerName: callerInfo.name,
        callerId: callerInfo.id,
        sessionId: sessionId,
        roomId: roomId,
      });

      console.log(`[Call] Notified vendor ${receiverId} of incoming ${callType || 'audio'} call (WebRTC)`);

      // Push fallback — the socket above only reaches a vendor whose HomeScreen is currently
      // mounted; a backgrounded/killed app gets nothing without this. Data-only payload (no
      // `notification` key) so the vendor app's own code renders the accept/reject notification
      // instead of Android auto-displaying a plain one.
      // One lookup now serves both channels: the FCM data push (Android, and iOS while the
      // app is alive) and the iOS PushKit VoIP push (the only thing that can ring a KILLED
      // iOS app — see src/voipPush.js for why FCM cannot).
      // Ring the astrologer's NEWEST signed-in device, falling back to the legacy
      // account-level columns when there are no device rows (an old build, or the
      // migration not yet applied). Ringing EVERY device was considered and
      // deliberately not done: answering on one would leave the other ringing, and a
      // CallKit screen left ringing is something iOS penalises. See src/vendorDevices.js.
      Promise.all([
        supabase.from('astrologers').select('fcm_token, voip_token').eq('id', receiverId).single(),
        vendorDevices.activeDevice(receiverId),
      ])
        .then(([{ data: legacy }, device]) => {
          const data = device
            ? { fcm_token: device.fcm_token || legacy?.fcm_token, voip_token: device.voip_token || legacy?.voip_token }
            : legacy;
          if (data?.fcm_token) {
            sendPush(data.fcm_token, {
              data: {
                type: callType === 'video' ? 'incoming_video_call' : 'incoming_call',
                callerName: callerInfo.name,
                callerId: callerInfo.id || '',
                sessionId,
                roomId,
              },
            }).catch((e) => console.error('[Call] push send error:', e.message));
          }

          // iOS VoIP ring. The payload's keys are consumed in AppDelegate.mm's PushKit
          // handler, which must report the call to CallKit immediately (iOS kills the app
          // and eventually revokes the VoIP privilege otherwise), so keep it flat, small,
          // and stable. `uuid` is the CallKit call identifier and MUST be a real UUID —
          // sessionId already is one (crypto.randomUUID from this endpoint), so reusing it
          // means the app can end the right CallKit call later without extra bookkeeping.
          if (data?.voip_token) {
            sendVoipPush(data.voip_token, {
              type: callType === 'video' ? 'incoming_video_call' : 'incoming_call',
              uuid: sessionId,
              // Decorated for the CallKit screen; see the matching comment in
              // src/ringAstrologer.js. `callerRealName` carries the plain name so the call
              // screen's own header is not captioned "Audio call from Ansh".
              callerName: `${callType === 'video' ? 'Video call' : 'Audio call'} from ${callerInfo.name || 'Customer'}`,
              callerRealName: callerInfo.name || 'Customer',
              callerId: callerInfo.id || '',
              callType: callType || 'audio',
              sessionId,
              roomId,
            })
              .then((r) => {
                if (r && r.unregistered) {
                  // Dead token: app uninstalled, or (very common during the iOS rollout) a
                  // sandbox token being sent to the production APNs host. Clear it so we stop
                  // paying the latency of a doomed send on every call.
                  console.warn(`[Call] clearing dead VoIP token for astrologer ${receiverId} (${r.reason})`);
                  supabaseService
                    .from('astrologers')
                    .update({ voip_token: null, voip_platform: null })
                    .eq('id', receiverId)
                    .then(() => {})
                    .catch((e) => console.error('[Call] voip token clear error:', e.message));
                }
              })
              .catch((e) => console.error('[Call] voip send error:', e.message));
          }
        })
        .catch((e) => console.error('[Call] push lookup error:', e.message));

      return res.status(200).json({
        data: {
          sessionId: sessionId,
          roomId: roomId,
          requestId: requestId,
          receiver: { name: 'Astrologer', image: '' },
        }
      });
    } finally {
      activeCallInitiations.delete(callerInfo.id);
    }
  } catch (error) {
    console.error('[Call] initiate error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to initiate call' });
  }
});

// Chat has no backend request-creation route (the customer app inserts chat_requests
// directly into Supabase — see useChatRequest.js) — this is the pre-check it calls
// immediately before that insert, mirroring the gate built into /api/call/initiate above.
app.post('/api/chat/check-availability', async (req, res) => {
  try {
    const { astrologerId } = req.body;
    if (!astrologerId) return res.status(400).json({ success: false, message: 'astrologerId required' });
    // Pre-check only — /api/chat/initiate re-checks and is the real gate. This exists
    // so the customer is told before a request row is written, not after.
    const requester = await resolveCustomerFromReq(req);
    const availabilityBlock = requester && requester.id
      ? await customerModeration.describeContactBlock(astrologerId, requester.id)
      : { blocked: false, byYou: false };
    if (availabilityBlock.blocked) {
      return res.status(403).json({
        success: false,
        blocked: true,
        blockedByYou: availabilityBlock.byYou,
        message: availabilityBlock.byYou
          ? 'You blocked this astrologer. Unblock them to chat or call again.'
          : 'This astrologer is not accepting consultations from you at the moment.',
      });
    }

    const busyStatus = await checkAstrologerBusy(supabase, astrologerId);
    if (busyStatus.busy) {
      return res.status(409).json({ success: false, busy: true, busySince: busyStatus.busySince, reason: busyStatus.reason, message: busyStatus.reason === 'live' ? 'Astrologer is live right now and cannot take calls or chats' : 'Astrologer is busy right now' });
    }
    return res.status(200).json({ success: true, busy: false });
  } catch (error) {
    console.error('[Chat] check-availability error:', error.message);
    // Fail open — don't block a legitimate chat over a transient error here either.
    return res.status(200).json({ success: true, busy: false });
  }
});

// Creates the chat_requests row server-side — moved off the anon key's direct INSERT
// grant (see DATABASE_HARDENING_HANDOFF.md STEP 3). Re-checks busy status (the client
// already called /api/chat/check-availability, this closes the last-moment race) and
// resolves the caller's real customer UUID from the JWT instead of trusting the client.
app.post('/api/chat/initiate', async (req, res) => {
  try {
    const { astrologerId } = req.body;
    if (!astrologerId) return res.status(400).json({ success: false, message: 'astrologerId required' });

    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) return res.status(401).json({ success: false, message: 'Please log in.' });

    // Same enforced block as the call path — a block that stopped calls but let chat
    // through would not be a block at all.
    const chatBlock = await customerModeration.describeContactBlock(astrologerId, customer.id);
    if (chatBlock.blocked) {
      return res.status(403).json({
        success: false,
        blocked: true,
        blockedByYou: chatBlock.byYou,
        message: chatBlock.byYou
          ? 'You blocked this astrologer. Unblock them to chat or call again.'
          : 'This astrologer is not accepting consultations from you at the moment.',
      });
    }

    // Mutex check: prevent concurrent in-flight initiate requests from the same customer
    if (activeChatInitiations.has(customer.id) || activeCallInitiations.has(customer.id)) {
      return res.status(409).json({
        success: false,
        busy: true,
        selfBusy: true,
        message: 'A call or chat request is already being processed for your account. Please wait.',
      });
    }
    activeChatInitiations.add(customer.id);

    try {
      const busyStatus = await checkAstrologerBusy(supabase, astrologerId);
      if (busyStatus.busy) {
        return res.status(409).json({ success: false, busy: true, busySince: busyStatus.busySince, reason: busyStatus.reason, message: busyStatus.reason === 'live' ? 'Astrologer is live right now and cannot take calls or chats' : 'Astrologer is busy right now' });
      }

      // Check astrologer eligibility and per-minute charge
      const { data: astroData } = await supabaseService
        .from('astrologers')
        .select('chat_charge_per_minute, chat_price, approval_status, is_suspended')
        .eq('id', astrologerId)
        .maybeSingle();

      if (!astroData || astroData.approval_status !== 'approved' || astroData.is_suspended) {
        return res.status(404).json({ success: false, message: 'Astrologer is currently unavailable' });
      }

      const perMinCharge = Number(astroData.chat_charge_per_minute ?? astroData.chat_price ?? 0);
      if (perMinCharge > 0) {
        const { data: custBalRow } = await supabaseService
          .from('customers')
          .select('wallet_balance')
          .eq('id', customer.id)
          .maybeSingle();
        const currentBal = Number(custBalRow?.wallet_balance ?? 0);
        if (currentBal < perMinCharge) {
          return res.status(400).json({
            success: false,
            code: 'INSUFFICIENT_FUNDS',
            message: `Insufficient wallet balance. At least ₹${perMinCharge} required to start this chat.`,
            balance: currentBal,
            required: perMinCharge,
          });
        }
      }

      // FAIRNESS FIX (added 2026-08-14 — money/billing audit): mirrors the same check added to
      // /api/call/initiate — one customer shouldn't be able to double-book a second astrologer
      // while already active/pending with another. See busyStatus.js checkCustomerBusy.
      const customerBusyStatus = await checkCustomerBusy(supabase, customer.id);
      if (customerBusyStatus.busy) {
        return res.status(409).json({ success: false, busy: true, selfBusy: true, busySince: customerBusyStatus.busySince, message: 'You already have an active or pending call/chat — finish that one first.' });
      }

      const { data: row, error } = await supabase
        .from('chat_requests')
        .insert([{
          caller_id: customer.id,
          receiver_id: astrologerId,
          status: 'pending',
          request_type: 'chat',
          caller_name: customer.name || 'Customer',
        }])
        .select('id')
        .single();
      if (error) {
        // 23505 = unique_violation on uq_one_pending_chat_per_astrologer (hardening_04)
        // or uq_one_pending_chat_per_customer (hardening_10)
        if (error.code === '23505') {
          const isCustomerConstraint = error.message && error.message.includes('uq_one_pending_chat_per_customer');
          return res.status(409).json({
            success: false,
            busy: true,
            selfBusy: isCustomerConstraint,
            busySince: new Date().toISOString(),
            reason: isCustomerConstraint ? 'self_busy' : 'session',
            message: isCustomerConstraint
              ? 'You already have a chat request in progress — please wait.'
              : 'Astrologer is busy right now',
          });
        }
        throw error;
      }

      // NOTIFY THE ASTROLOGER OVER THE SOCKET. Until 2026-10-21 this route emitted
      // nothing at all: a chat request reached a foregrounded astrologer ONLY through the
      // vendor HomeScreen's own Supabase Realtime INSERT subscription on chat_requests,
      // with a separate fire-and-forget /api/push/notify-chat-request from the customer
      // app as the background fallback. That made the single most important delivery in
      // the product a property of a table grant that is being revoked, and of the client
      // remembering to make a second call. Mirrors /api/call/initiate's incoming_call:
      // ring the newest signed-in device, falling back to the account room.
      try {
        const ringRoom = await vendorDevices.ringRoomFor(astrologerId);
        io.to(ringRoom).emit('incoming_chat', {
          requestId: row.id,
          callType: 'chat',
          callerName: customer.name || 'Customer',
          callerId: customer.id,
        });
      } catch (emitErr) {
        // A failed emit must not fail the request: the row exists, and the push fallback
        // plus the astrologer's catch-up fetch still surface it.
        console.warn('[Chat] incoming_chat emit failed:', emitErr.message);
      }

      return res.status(200).json({ success: true, requestId: row.id, callerId: customer.id });
    } finally {
      activeChatInitiations.delete(customer.id);
    }
  } catch (error) {
    console.error('[Chat] initiate error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to send chat request' });
  }
});

// Creates a chat_messages row server-side — moved off the anon key's direct INSERT
// grant (see DATABASE_HARDENING_HANDOFF.md STEP 3).
//
// LOAD-SCALING FIX (2026-08-08 — see security-audit-2026-08-08.md): message delivery to
// the other party used to happen via each screen's own direct Supabase Realtime
// subscription on this table — one more per-screen Realtime connection alongside the
// notification badge fix in the same pass, and unlike that fix this one is often
// long-lived (a paid chat session can run many minutes). Since this endpoint is the
// ONLY writer of chat_messages for the two main chat screens (ChatSessionScreen.js,
// VendorChatSession.js — the legacy PersonToPersonChat.js path is untouched, see that
// file), the backend already knows the instant a message is created — no Realtime
// subscription was ever structurally necessary, same reasoning as notifications. Now
// relays over the session's socket room (already joined via 'join_session' for
// signal_connection/session_ended) instead.
app.post('/api/chat/message', async (req, res) => {
  try {
    const { roomId, sessionId, receiverId, message } = req.body;
    if (!roomId || !message) {
      return res.status(400).json({ success: false, message: 'roomId and message are required' });
    }

    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Works for both customer and vendor tokens. Vendor tokens carry astroId/vendorId
    // or role='astrologer' and their real UUID is already decoded.id/userId; customer
    // tokens need the usual phone -> real UUID resolution.
    let senderId = decoded.userId || decoded.id;
    const isVendor = decoded.role === 'astrologer' || decoded.role === 'vendor' || !!decoded.astroId || !!decoded.vendorId;
    if (!isVendor && decoded.phone) {
      // Tolerant of legacy JWT phone formats — see src/customerLookup.js.
      const row = await findCustomerByPhone(supabase, decoded.phone, 'id');
      if (row) senderId = row.id;
    }

    // SECURITY (2026-08-08): previously nothing checked that senderId is actually a
    // participant of sessionId — any authenticated user could inject a message into ANY
    // session by guessing/enumerating its id. The row is only trusted for real sessions;
    // messages sent without a sessionId (a stale/legacy caller) are still inserted as
    // before but obviously cannot be relayed into a session room they don't identify.
    let flagSession = null;
    if (sessionId) {
      const { data: sessionRow } = await supabaseService
        .from('chat_sessions').select('id, caller_id, vendor_id, started_at, is_active, ended_at')
        .eq('id', sessionId).maybeSingle();
      flagSession = sessionRow;
      if (!sessionRow
        || (String(sessionRow.caller_id) !== String(senderId) && String(sessionRow.vendor_id) !== String(senderId))) {
        return res.status(403).json({ success: false, message: 'Not a participant of this session' });
      }
      // An ended session is not a channel. Nothing checked this before, so messages could be
      // posted into a consultation that had already been closed and billed.
      if (sessionRow.ended_at || sessionRow.is_active === false) {
        return res.status(409).json({ success: false, code: 'SESSION_ENDED', message: 'This session has ended.' });
      }
      // BLOCKED MEANS BLOCKED IN BOTH DIRECTIONS, INSIDE A LIVE SESSION TOO.
      // Until 2026-10-26 the block was checked only where a consultation is STARTED
      // (/api/call/initiate, /api/chat/check-availability, /api/chat/initiate), so a
      // block set during an open chat changed nothing on the wire. The customer's own
      // app greyed its composer out, which made it look enforced -- while the
      // astrologer, whose app knew nothing about it, carried on sending. Reported from
      // TestFlight: "the customer is not able to send messages but the astrologer was
      // able to send the messages".
      //
      // Checked against the SESSION ROW, not the sender, so one test covers both
      // directions and it cannot be got round by whichever side sends first.
      if (await customerModeration.isContactBlocked(sessionRow.vendor_id, sessionRow.caller_id)) {
        return res.status(403).json({
          success: false,
          code: 'BLOCKED',
          message: 'This conversation is closed because one of you blocked the other.',
        });
      }
      // THE SERVICE GATE — see SERVICE_PRESENCE_GRACE_MS.
      if (!(await senderMayBeServed(sessionId, senderId, sessionRow.started_at))) {
        return res.status(409).json({
          success: false,
          code: 'NOT_CONNECTED',
          message: 'You are not connected to this session. Check your network and try again.',
        });
      }
    }

    // Contact details (phone, email, UPI, link, handle) are replaced with stars BEFORE
    // the row is saved, so neither the other party, the socket relay, nor the history
    // endpoint ever carries them. The audit flag below still sees the original text.
    const { text: safeMessage, masked } = contactLeakDetector.maskContacts(String(message));

    const { data, error } = await supabaseService.from('chat_messages').insert([{
      room_id: roomId,
      session_id: sessionId || null,
      sender_id: senderId,
      receiver_id: receiverId || null,
      message: safeMessage,
    }]).select().single();
    if (error) throw error;

    if (sessionId) io.to(sessionId).emit('new_chat_message', data);

    // Off-platform contact audit (phone / email / UPI / handle). Fire-and-forget: it only
    // records, never blocks or delays the message. See src/contactLeakRoutes.js.
    contactLeak.recordChatFlag({
      message,
      messageId: data?.id,
      sessionId,
      senderRole: isVendor ? 'astrologer' : 'customer',
      astrologerId: flagSession ? flagSession.vendor_id : (isVendor ? senderId : receiverId),
      customerId: flagSession ? flagSession.caller_id : (isVendor ? receiverId : senderId),
    });

    return res.status(200).json({ success: true, data, masked });
  } catch (error) {
    console.error('[Chat] message send error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to send message' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/chat/image — an IMAGE message in a consultation chat.
//
// WHY IT LIVES HERE, NEXT TO POST /api/chat/message, RATHER THAN IN ITS OWN MODULE
//
// The gate above it — "you must be one of the two people in this session, the
// session must not have ended, and you must actually be connected to it" — is the
// entire security of chat, and it was added only after that endpoint shipped
// WITHOUT it (2026-08-08: any authenticated user could inject a message into any
// session by guessing its id). A second writer into the same table in a separate
// file would be a standing invitation to drift away from those three checks one
// refactor at a time. So the identity resolution, the participant check, the
// ended-session check and the service-presence gate below are the same code path,
// in the same place, reading the same helpers. Only the IMAGE work — which is
// sharp, pixels and an edit spec, and has no business knowing about sessions — is
// factored out, into src/chatImageComposer.js where it is unit-tested
// (scripts/testChatImageComposer.js) without a database or a socket.
//
// The request carries the photo as picked plus a description of what the sender did
// to it (crop, 90° rotations, brush strokes, text). See the composer's header for
// why the compositing happens on this side: it keeps the feature OTA-shippable, and
// it keeps full resolution. The apps and the website all post the same shape here.
// ─────────────────────────────────────────────────────────────────────────────

// Per-sender throttle. This endpoint is the most expensive one in the process —
// base64 in, a sharp pipeline, a Storage upload — on a SINGLE-CORE Node box whose
// comfortable ceiling is a few hundred concurrent users (CLAUDE.md DN). A chat is a
// conversation between two people, so one photo every couple of seconds is far more
// than anyone needs and far less than a loop can hurt with. In memory on purpose:
// it only has to blunt a burst, and a pm2 restart losing the counters costs nothing.
const CHAT_IMAGE_MIN_GAP_MS = 2500;
const CHAT_IMAGE_MAX_PER_SESSION = 60;
// A picked photo is capped client-side at 2000px/quality 0.85, which lands well
// under a megabyte; this is the ceiling that stops a crafted request, and it sits
// under the 10mb express.json limit so the body parser is not the thing that fails.
const CHAT_IMAGE_MAX_BASE64_CHARS = 9 * 1024 * 1024;
const chatImageLastSend = new Map(); // senderId -> ms
const chatImageSessionCount = new Map(); // sessionId -> count

// Unbounded Maps in a long-lived process are a leak, and this one is keyed by
// session. Swept rather than deleted on session end: the end can arrive by any of
// several paths (hangup, balance, abandon sweep) and a missed one would pin a
// counter forever.
setInterval(() => {
  if (chatImageSessionCount.size > 5000) chatImageSessionCount.clear();
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [k, v] of chatImageLastSend) if (v < cutoff) chatImageLastSend.delete(k);
}, 30 * 60 * 1000).unref();

app.post('/api/chat/image', async (req, res) => {
  try {
    const { roomId, sessionId, receiverId, image, edits, caption } = req.body || {};
    if (!roomId || !image) {
      return res.status(400).json({ success: false, message: 'roomId and image are required' });
    }
    if (typeof image !== 'string' || image.length > CHAT_IMAGE_MAX_BASE64_CHARS) {
      return res.status(413).json({ success: false, code: 'IMAGE_TOO_LARGE', message: 'That photo is too large. Please try another one.' });
    }

    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'Unauthorized' });
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    // Same dual-shape identity resolution as POST /api/chat/message: a vendor token
    // already carries a real UUID, a customer token needs the phone -> UUID step.
    let senderId = decoded.userId || decoded.id;
    const isVendor = decoded.role === 'astrologer' || decoded.role === 'vendor' || !!decoded.astroId || !!decoded.vendorId;
    if (!isVendor && decoded.phone) {
      const row = await findCustomerByPhone(supabase, decoded.phone, 'id');
      if (row) senderId = row.id;
    }
    if (!senderId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    // THE SAME THREE CHECKS AS THE TEXT ENDPOINT. An image costs the server far
    // more than a line of text, so a sessionId is REQUIRED here — the text endpoint
    // still tolerates its absence for the benefit of a stale/legacy caller, but
    // there has never been a client that posts a photo without one, and allowing it
    // would mean an unauthenticated-by-session upload path.
    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'sessionId is required' });
    }
    const { data: sessionRow } = await supabaseService
      .from('chat_sessions').select('id, caller_id, vendor_id, started_at, is_active, ended_at')
      .eq('id', sessionId).maybeSingle();
    if (!sessionRow
      || (String(sessionRow.caller_id) !== String(senderId) && String(sessionRow.vendor_id) !== String(senderId))) {
      return res.status(403).json({ success: false, message: 'Not a participant of this session' });
    }
    if (sessionRow.ended_at || sessionRow.is_active === false) {
      return res.status(409).json({ success: false, code: 'SESSION_ENDED', message: 'This session has ended.' });
    }
    // Same both-directions block as POST /api/chat/message. A photo is a message.
    if (await customerModeration.isContactBlocked(sessionRow.vendor_id, sessionRow.caller_id)) {
      return res.status(403).json({
        success: false,
        code: 'BLOCKED',
        message: 'This conversation is closed because one of you blocked the other.',
      });
    }
    if (!(await senderMayBeServed(sessionId, senderId, sessionRow.started_at))) {
      return res.status(409).json({
        success: false,
        code: 'NOT_CONNECTED',
        message: 'You are not connected to this session. Check your network and try again.',
      });
    }

    // Throttles, AFTER the participant check so a stranger cannot even reach them.
    const now = Date.now();
    const last = chatImageLastSend.get(String(senderId)) || 0;
    if (now - last < CHAT_IMAGE_MIN_GAP_MS) {
      return res.status(429).json({ success: false, code: 'TOO_FAST', message: 'One photo at a time — please wait a moment.' });
    }
    const sent = chatImageSessionCount.get(String(sessionId)) || 0;
    if (sent >= CHAT_IMAGE_MAX_PER_SESSION) {
      return res.status(429).json({ success: false, code: 'TOO_MANY', message: 'Too many photos in this consultation.' });
    }
    // Claimed BEFORE the first await below, not after: every await yields the event
    // loop, so two taps landing together would otherwise both pass this check before
    // either recorded itself. Same rule as the async guards elsewhere in this project.
    chatImageLastSend.set(String(senderId), now);
    chatImageSessionCount.set(String(sessionId), sent + 1);

    let composed;
    try {
      composed = await chatImageComposer.composeChatImage({ dataUri: image, edits });
    } catch (e) {
      if (e && e.code === 'BAD_IMAGE') {
        // Let them pick again straight away rather than sitting out the gap.
        chatImageLastSend.delete(String(senderId));
        return res.status(400).json({ success: false, code: 'BAD_IMAGE', message: 'That photo could not be read. Please pick another one.' });
      }
      throw e;
    }

    // Stored in the same public app-images bucket as profile photos and voice
    // notes, under its OWN folder so chat photos can be found, purged or moved
    // behind signed URLs later without touching anything else. The name is
    // timestamp + 12 random hex characters, so a URL is not guessable — but it IS a
    // public bucket, which is the app's existing norm for user media and is noted as
    // a follow-up rather than quietly changed here.
    const objectName = `chat-images/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.jpg`;
    const { error: upErr } = await supabaseService.storage
      .from('app-images')
      .upload(objectName, composed.buffer, {
        contentType: composed.contentType,
        upsert: false,
        cacheControl: imageUrl.UPLOAD_CACHE_CONTROL,
      });
    if (upErr) throw upErr;
    const { data: pub } = supabaseService.storage.from('app-images').getPublicUrl(objectName);

    // A caption goes through the SAME contact masking as a typed message — a phone
    // number is a phone number whether it is typed in the box or under a photo.
    const rawCaption = String(caption || '').slice(0, 300);
    const { text: safeCaption, masked } = rawCaption
      ? contactLeakDetector.maskContacts(rawCaption)
      : { text: '', masked: false };

    // See sql/chat_image_messages.sql: `message` stays human-readable so the push
    // notification, the admin proof view and any installed build that predates this
    // feature all show something sensible instead of a blank or a raw URL.
    const { data, error } = await supabaseService.from('chat_messages').insert([{
      room_id: roomId,
      session_id: sessionId,
      sender_id: senderId,
      receiver_id: receiverId || null,
      message: safeCaption ? `📷 ${safeCaption}` : '📷 Photo',
      message_type: 'image',
      image_url: pub.publicUrl,
      image_width: composed.width,
      image_height: composed.height,
    }]).select().single();
    if (error) throw error;

    io.to(sessionId).emit('new_chat_message', data);

    // Only the caption is scanned. THE PIXELS ARE NOT: a phone number written on a
    // piece of paper and photographed sails straight past the off-platform contact
    // detector, which reads text. Noted in CLAUDE.md as a known gap — closing it
    // would need OCR on every chat image, which is a separate decision.
    if (rawCaption) {
      contactLeak.recordChatFlag({
        message: rawCaption,
        messageId: data && data.id,
        sessionId,
        senderRole: isVendor ? 'astrologer' : 'customer',
        astrologerId: sessionRow.vendor_id,
        customerId: sessionRow.caller_id,
      });
    }

    return res.status(200).json({
      success: true,
      data,
      masked,
      // True when this libvips could not rasterise text. The image still carries its
      // drawings; the app says the writing was dropped rather than letting the
      // sender believe a caption they typed went through.
      textDropped: !!composed.textDropped,
    });
  } catch (error) {
    console.error('[Chat] image send error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to send photo' });
  }
});

/**
 * Chat history for one session (or one room), for whoever is actually in it.
 *
 * WHY THIS EXISTS: both apps used to read `chat_messages` straight from Supabase with
 * the publishable key that ships inside the APK. That key could therefore SELECT the
 * `message` column of EVERY consultation on the platform — verified by probe against
 * production on 2026-09-05. sql/hardening_09_chat_messages_read.sql revokes that grant,
 * and this endpoint is what the apps use instead.
 *
 * The participant check is the whole point, and it mirrors POST /api/chat/message's:
 * being authenticated is not enough, you must be one of the two people in the session.
 * Without that this would just move the same leak behind a different door.
 */
app.get('/api/chat/messages', async (req, res) => {
  try {
    const { sessionId, roomId } = req.query;
    if (!sessionId && !roomId) {
      return res.status(400).json({ success: false, message: 'sessionId or roomId is required' });
    }

    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'Unauthorized' });

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    // Same dual-shape identity resolution as POST /api/chat/message: vendor tokens
    // already carry a real UUID, customer tokens need the phone -> UUID reconciliation.
    let viewerId = decoded.userId || decoded.id;
    const isVendor = decoded.role === 'astrologer' || decoded.role === 'vendor' || !!decoded.astroId || !!decoded.vendorId;
    if (!isVendor && decoded.phone) {
      const row = await findCustomerByPhone(supabase, decoded.phone, 'id');
      if (row) viewerId = row.id;
    }
    if (!viewerId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    let query = supabaseService.from('chat_messages').select('*');

    if (sessionId) {
      const { data: sessionRow } = await supabaseService
        .from('chat_sessions').select('id, caller_id, vendor_id').eq('id', sessionId).maybeSingle();
      if (!sessionRow
        || (String(sessionRow.caller_id) !== String(viewerId) && String(sessionRow.vendor_id) !== String(viewerId))) {
        return res.status(403).json({ success: false, message: 'Not a participant of this session' });
      }
      query = query.eq('session_id', sessionId);
    } else {
      // Room ids are built as `[idA, idB].sort().join('_')`, so membership is decidable
      // from the id itself. An exact segment match, not a substring test — `includes()`
      // would let a crafted room id containing someone else's id read their history.
      const parts = String(roomId).split('_');
      if (!parts.includes(String(viewerId))) {
        return res.status(403).json({ success: false, message: 'Not a participant of this room' });
      }
      query = query.eq('room_id', roomId);
    }

    const { data, error } = await query.order('created_at', { ascending: true }).limit(500);
    if (error) throw error;

    return res.status(200).json({ success: true, data: data || [] });
  } catch (error) {
    console.error('[Chat] history fetch error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load messages' });
  }
});

// "Notify me" waitlist — join/leave. Writes via service role since the table has no
// client-facing RLS policy (see sql/astrologer_waitlist_schema.sql).
app.post('/api/astrologer/:id/notify-me', async (req, res) => {
  try {
    const astrologerId = req.params.id;
    const { requestType } = req.body || {};
    const customer = await resolveCustomerFromReq(req);
    if (!customer || !customer.id) return res.status(401).json({ success: false, message: 'Please log in.' });

    const { error } = await supabaseService
      .from('astrologer_waitlist')
      .upsert(
        { astrologer_id: astrologerId, customer_id: customer.id, request_type: requestType || 'chat' },
        { onConflict: 'astrologer_id,customer_id' }
      );
    if (error) throw error;
    return res.status(200).json({ success: true, message: "We'll notify you when they're free." });
  } catch (error) {
    console.error('[waitlist] notify-me error:', error.message);
    return res.status(500).json({ success: false, message: 'Could not join waitlist' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Vendor accept/reject — moved server-side from astrowani_vendors-main's
// incomingRequestActions.js (see DATABASE_HARDENING_HANDOFF.md STEP 3, the
// deliberately-deferred "risky" migration). Ported function-for-function to
// preserve the exact race-condition handling that file's own comments describe:
// resolving a request id two different ways (live in-app popup vs a
// backgrounded/killed-app notification action, which only carries
// callerId/callerName), and disambiguating "not inserted yet — safe to proceed"
// from "already handled elsewhere — must not proceed" before creating a session.
// astroId is resolved from the vendor's JWT here rather than trusted from the
// client, unlike the original client-side version which read it from AsyncStorage.
// ─────────────────────────────────────────────────────────────────────────────

async function resolveVendorIdFromReq(req) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return decoded.astroId || decoded.vendorId || decoded.id || null;
  } catch (_) {
    return null;
  }
}

// SECURITY (fixed 2026-08-08 — see security-audit-2026-08-08.md): this used to trust
// req.requestId/req.roomId as sufficient proof of ownership on their own, and fell through
// to creating a session with ZERO matching request row when neither was supplied. Both were
// a direct wallet-theft path — any authenticated vendor could accept/create a session against
// an arbitrary customer id. Every lookup below now filters by the CALLING astrologer's own id
// (astrologer_id / receiver_id) as well, and the caller (below) refuses to proceed at all when
// no owned row is found — there is no longer a "no request, but safe to proceed anyway" branch.
// Confirmed safe against the legitimate flow: both /api/call/initiate and /api/chat/initiate
// insert the request row and return its id BEFORE the vendor is notified by any channel
// (socket, push, or Realtime), so a real pending row always exists by the time accept/reject
// can be called for a genuine request.
async function resolveOwnedRequestRow(astroId, targetTable, reqBody) {
  const ownerColumn = targetTable === 'call_requests' ? 'astrologer_id' : 'receiver_id';
  // call_requests' customer column is `customer_id`; chat_requests' is `caller_id` — the
  // real caller for billing MUST come from this column on the resolved row, never from
  // reqBody.callerId, or a vendor with one legitimate pending request could swap in an
  // arbitrary victim's id while still passing the ownership/row-exists check above.
  const callerColumn = targetTable === 'call_requests' ? 'customer_id' : 'caller_id';
  // is_free lives on call_requests only — the free intro call is a CALL feature, so
  // chat_requests has no such column and asking for it would 400 the whole select.
  // This flag MUST come from the row, never from the request body: it decides whether
  // the customer is billed, so a vendor (or a tampered client) must not get a say.
  const freeColumn = targetTable === 'call_requests' ? ', is_free' : '';
  // call_type is on call_requests only (a chat request is always a chat). Like
  // is_free above, it MUST come from the row: it picks which of the three
  // per-minute rates the session bills at, so a tampered vendor client must not
  // be able to turn a ₹5 audio call into a ₹8 video one by relabelling it.
  const typeColumn = targetTable === 'call_requests' ? ', call_type' : '';
  let query = supabaseService
    .from(targetTable)
    .select(`id, status, ${callerColumn}${freeColumn}${typeColumn}`)
    .eq(ownerColumn, astroId);

  if (reqBody.requestId) {
    query = query.eq('id', reqBody.requestId);
  } else if (targetTable === 'call_requests' && reqBody.roomId) {
    query = query.eq('room_id', reqBody.roomId).order('created_at', { ascending: false }).limit(1);
  } else if (targetTable === 'chat_requests' && reqBody.callerId) {
    query = query.eq('caller_id', reqBody.callerId).order('created_at', { ascending: false }).limit(1);
  } else {
    return null;
  }

  const { data } = await query.maybeSingle();
  if (!data) return null;
  return {
    id: data.id,
    status: data.status,
    callerId: data[callerColumn],
    isFree: data.is_free === true,
    // null for a chat request — the caller substitutes 'chat'.
    callType: data.call_type || null,
  };
}

app.post('/api/session/accept', async (req, res) => {
  try {
    const astroId = await resolveVendorIdFromReq(req);
    if (!astroId) return res.status(401).json({ ok: false, message: 'Unauthorized' });

    const reqBody = req.body || {};
    const targetTable = reqBody.table || 'chat_requests';
    const ownedRow = await resolveOwnedRequestRow(astroId, targetTable, reqBody);
    if (!ownedRow) {
      return res.status(200).json({ ok: false, reason: 'not_found' });
    }
    // NOTE: there is deliberately no `status !== 'pending'` rejection here any more. It was
    // a read-based decision that the atomic claim below now makes properly, and on its own
    // it was actively wrong for a repeat tap: an astrologer who tapped Accept twice was told
    // `reason: 'cancelled'`, i.e. that the caller had hung up, while they were in fact
    // already in the session. That reads as "leave", which is the opposite of what should
    // happen. One decision point, made by a conditional write, tells the two cases apart.
    const resolvedRequestId = ownedRow.id;
    // Real caller, taken from the owned request row itself — never from the client-supplied
    // reqBody.callerId (see resolveOwnedRequestRow's comment on why that field can't be trusted).
    const realCallerId = ownedRow.callerId;
    if (!realCallerId) {
      return res.status(200).json({ ok: false, reason: 'not_found' });
    }

    // ── CLAIM THE REQUEST BEFORE CREATING ANYTHING ────────────────────────────
    //
    // The `status !== 'pending'` check above is a fast reject, NOT the decision — it is a
    // read, and the customer's cancel can land in the gap between it and the write. That
    // gap used to be enormous: the session row was inserted first and the request was only
    // marked 'accepted' afterwards, by an UPDATE with no status condition at all, which
    // happily overwrote a row the customer had already cancelled.
    //
    // Observed 2026-09-30: customer taps chat, cancels immediately, astrologer's accept
    // lands inside the gap. The cancel succeeded (its own claim is atomic), the customer
    // tore down its listeners and left — and then this handler resurrected the row to
    // 'accepted' and created a live session. The astrologer sat in a chat with a running
    // meter and nobody on the other end.
    //
    // This UPDATE ... WHERE status = 'pending' is the decision. Exactly one of {accept,
    // cancel} can win it, and the loser is told so. Nothing is created unless we won.
    let claimedNow = true;
    if (resolvedRequestId) {
      const { data: claimedRows, error: claimErr } = await supabaseService
        .from(targetTable)
        .update({ status: 'accepted', responded_at: new Date().toISOString() })
        .eq('id', resolvedRequestId)
        .eq('status', 'pending')
        .select('id');
      if (claimErr) throw claimErr;
      claimedNow = !!(claimedRows && claimedRows.length);

      if (!claimedNow) {
        // We did not move it. Either the customer cancelled, or this astrologer already
        // accepted and tapped again — and those must not be reported the same way. Telling
        // an astrologer "the caller cancelled" when they are in fact already in the session
        // is how a live consultation gets abandoned.
        const { data: nowRow } = await supabaseService
          .from(targetTable)
          .select('status')
          .eq('id', resolvedRequestId)
          .maybeSingle();
        if (nowRow?.status !== 'accepted') {
          return res.status(200).json({ ok: false, reason: 'cancelled' });
        }
        // Already accepted: hand back the session that exists rather than making a second
        // one. Feeding it through reqBody.sessionId lets the insert below take its usual
        // idempotent path, so this returns the identical success shape as a first accept.
        const sessionCol = targetTable === 'chat_requests' ? 'request_id' : 'call_request_id';
        const { data: existingForRequest } = await supabaseService
          .from('chat_sessions')
          .select('id')
          .eq(sessionCol, resolvedRequestId)
          .maybeSingle();
        if (existingForRequest?.id) {
          reqBody.sessionId = existingForRequest.id;
        }
      }
    }

    const { data: astroData } = await supabaseService
      .from('astrologers')
      .select('chat_charge_per_minute, call_charge_per_minute, video_charge_per_minute')
      .eq('id', astroId)
      .single();

    // A free intro call is decided SERVER-SIDE, from the request row this astrologer
    // actually owns. Getting this wrong in either direction is a money bug: bill a call
    // we advertised as free, or hand away a paid consultation for nothing. The rate is
    // forced to 0 as well as setting the flag, so that even if something later ignores
    // is_free, there is no per-minute charge to apply.
    const isFreeCall = ownedRow.isFree === true;

    // THE ROW DECIDES THE CALL TYPE, NOT THE CLIENT.
    //
    // This used to read reqBody.callType, defaulting to 'chat' — so the rate the
    // customer is billed came from a field the vendor app supplies. A client that
    // sent the wrong value (or none, which is what a request from anything but the
    // current app looks like) got the wrong rate: a video consultation recorded as
    // a chat, billed at the chat price, and the astrologer paid the chat share.
    // Caught 2026-10-11 while testing the web client — an accept that omitted the
    // field silently created a ₹5 "chat" for an ₹8 video call.
    //
    // `call_requests.call_type` is written by /api/call/initiate from the
    // CUSTOMER's request, which is the side that chose what to buy. A chat request
    // has no such column and is always a chat.
    const resolvedCallType = targetTable === 'call_requests'
      ? (ownedRow.callType || reqBody.callType || 'audio')
      : 'chat';

    const perMinuteCharge = isFreeCall
      ? 0
      : resolvedCallType === 'chat'
        ? astroData?.chat_charge_per_minute ?? 0
        : resolvedCallType === 'video'
        ? astroData?.video_charge_per_minute ?? 0
        : astroData?.call_charge_per_minute ?? 0;

    const sessionInsertPayload = {
      request_id: targetTable === 'chat_requests' ? resolvedRequestId : null,
      per_minute_charge: perMinuteCharge,
      is_free: isFreeCall,
      vendor_id: astroId,
      caller_id: realCallerId,
      started_at: new Date().toISOString(),
      call_type: resolvedCallType,
      room_id: reqBody.roomId || null,
      call_request_id: targetTable === 'call_requests' ? resolvedRequestId : null,
      is_active: false,
      next_billing_at: null,
    };
    if (reqBody.sessionId) {
      sessionInsertPayload.id = reqBody.sessionId;
    }
    const { data: sessionData, error: sessionErr } = await supabaseService
      .from('chat_sessions')
      .insert([sessionInsertPayload])
      .select('id')
      .single();

    let sessionId;
    if (sessionErr) {
      if (sessionErr.code === '23505' && reqBody.sessionId) {
        // Idempotent retry: session already exists (e.g. rapid double-tap on Accept)
        const { data: existingSession } = await supabaseService
          .from('chat_sessions')
          .select('id, per_minute_charge')
          .eq('id', reqBody.sessionId)
          .maybeSingle();
        if (existingSession) {
          sessionId = existingSession.id;
        } else {
          return res.status(409).json({ ok: false, reason: 'duplicate_session', message: 'Session already created or customer in another session' });
        }
      } else {
        throw sessionErr;
      }
    } else {
      sessionId = sessionData?.id;
    }

    // `status` and `responded_at` were already written by the atomic claim above, and are
    // deliberately NOT written again here: an unconditional re-write is exactly what used
    // to resurrect a request the customer had cancelled in the meantime. All that is left
    // is to point a call_requests row at the session, which could not be known until now.
    if (resolvedRequestId && targetTable === 'call_requests' && sessionId) {
      const { error: linkErr } = await supabaseService
        .from('call_requests')
        .update({ session_id: sessionId })
        .eq('id', resolvedRequestId);
      if (linkErr) {
        // Not fatal, and normally not even load-bearing: /api/call/initiate already wrote
        // this column when it created the row, using the same pre-generated session id both
        // sides are listening on. This write only matters if that one was missing.
        console.warn('[session/accept] could not link call_request to session:', linkErr.message);
      }
    }

    // Point the instant free-call booking at the session that was just created. Nothing
    // else can do this: the booking is written when the customer rings, but the session
    // only exists here. Without the link, closeFreeCallBooking and endOverdueFreeCalls
    // have nothing to key on — the call runs, then silently pays the astrologer nothing,
    // places no hold and never offers the customer more minutes.
    // Deliberately not awaited-and-thrown: the call is already accepted by this point and
    // must connect even if the bookkeeping write fails (the helper swallows its own errors).
    if (isFreeCall && sessionId) {
      freeCallRoutes.linkInstantBookingToSession(realCallerId, sessionId);
    }

    // Accepting while live pauses the broadcast; terminateSession resumes it. Not awaited:
    // the consultation must start even if this bookkeeping fails (it never throws).
    if (sessionId) {
      livePause.pauseForConsultation(supabaseService, io, astroId, resolvedCallType);
    }

    // TELL THE CUSTOMER HERE, from the server — do not rely on the astrologer's app to do it.
    //
    // Until 2026-09-30 the ONLY socket notification of an acceptance was the vendor app's own
    // `accept_call` emit from HomeScreen.handleAccept. Every other accept path has no socket at
    // all: the Notifee Accept button and the draw-over-other-apps overlay both run in a
    // background/killed-app context and only ever called this endpoint. For those the customer
    // was left with a single Supabase Realtime UPDATE as its one and only signal, and if that
    // one message was missed — channel not SUBSCRIBED yet, phone locked, Realtime socket
    // dropped — the customer sat on "Request sent"/"Ringing…" until the timer ran out while the
    // astrologer was already in the room. Emitting from here makes the notification a property
    // of the acceptance itself rather than of which button the astrologer happened to press.
    //
    // The vendor's own emit is kept (it is a no-op duplicate: every customer-side handler is
    // idempotent, guarded by navigatedRef / channel teardown).
    try {
      const acceptedPayload = {
        customer_id: realCallerId,
        requestId: resolvedRequestId,
        sessionId,
        callType: reqBody.callType || 'chat',
        perMinuteCharge,
        isFree: isFreeCall,
      };
      // `call_accepted` is what the call screens already listen for; chat has never had a
      // socket path at all, so it gets its own event name rather than being squeezed into
      // one that means "a call was accepted".
      io.to(realCallerId).emit(
        targetTable === 'call_requests' ? 'call_accepted' : 'chat_accepted',
        acceptedPayload,
      );
    } catch (emitErr) {
      // Never fail an accepted call over a notification: the request row is already
      // 'accepted' and the customer's polling fallback will pick it up regardless.
      console.warn('[session/accept] could not emit acceptance to customer:', emitErr.message);
    }

    return res.status(200).json({
      ok: true,
      resolvedRequestId,
      sessionId,
      perMinuteCharge,
      isFree: isFreeCall,
      navigationParams: {
        requestId: resolvedRequestId,
        sessionId,
        callerName: reqBody.callerName,
        callerId: realCallerId,
        perMinuteCharge,
        token: reqBody.token,
        callType: reqBody.callType,
        isFree: isFreeCall,
        // The astrologer's call screen runs the same free-call mode the customer's does
        // (countdown + auto-end). Without these it showed a plain elapsed timer and the
        // astrologer could not see how long the free period had left.
        freeCall: isFreeCall,
        freeCallSeconds: isFreeCall ? await freeCallRoutes.freeCallDurationSeconds() : 0,
      },
    });
  } catch (error) {
    console.error('[session/accept] error:', error.message);
    return res.status(500).json({ ok: false, message: 'Failed to accept request' });
  }
});

app.post('/api/session/reject', async (req, res) => {
  try {
    const astroId = await resolveVendorIdFromReq(req);
    if (!astroId) return res.status(401).json({ ok: false, message: 'Unauthorized' });

    const reqBody = req.body || {};
    const targetTable = reqBody.table || 'chat_requests';
    const ownedRow = await resolveOwnedRequestRow(astroId, targetTable, reqBody);
    if (!ownedRow) return res.status(200).json({ ok: false, reason: 'not_found' });

    await supabaseService
      .from(targetTable)
      .update({ status: 'rejected', responded_at: new Date().toISOString() })
      .eq('id', ownedRow.id);

    // Same reasoning as the accept emit above: the vendor app never emitted anything on
    // reject, so a customer whose Realtime message was missed kept waiting out the full
    // ring timer on a request that had already been declined.
    try {
      if (ownedRow.callerId) {
        io.to(ownedRow.callerId).emit(
          targetTable === 'call_requests' ? 'call_rejected' : 'chat_rejected',
          { customer_id: ownedRow.callerId, requestId: ownedRow.id, callType: reqBody.callType || 'chat' },
        );
      }
    } catch (emitErr) {
      console.warn('[session/reject] could not emit rejection to customer:', emitErr.message);
    }

    return res.status(200).json({ ok: true, resolvedRequestId: ownedRow.id });
  } catch (error) {
    console.error('[session/reject] error:', error.message);
    return res.status(500).json({ ok: false, message: 'Failed to reject request' });
  }
});

// End a call/session — terminates billing and notifies both parties
//
// SECURITY (fixed 2026-08-14 — money/billing audit): had no authorization check at all — any
// unauthenticated request with a guessed/leaked sessionId could terminate someone else's
// active, still-being-billed session early. Not a fund-theft path on its own, but a griefing/
// availability gap sitting directly next to billing logic. Now requires the caller's JWT to
// resolve to either the session's caller_id or its vendor_id before anything is terminated.
// Is this session still alive? Asked by BOTH call screens while they are still trying to
// connect, and it is the only thing that can un-stick them.
//
// WHY (2026-09-30, reported from the field): between "the astrologer accepted" and "media is
// flowing" there is a window of a few seconds, and if either side hangs up inside it the
// other side used to sit on "Connecting…" indefinitely with no explanation. terminateSession
// does emit `session_ended` to both personal rooms and the session room — but a socket that
// has not finished joining yet is in none of them, and Socket.io does not replay to a room
// you join later. The astrologer's call screen is the worse case: it deliberately joins the
// session room only (HomeScreen owns the personal room) and HomeScreen has no session_ended
// listener, so a customer hanging up early reached nobody at all. On top of that the
// customer's 30s countdown only starts once it reaches the 'ringing' state, so a call stuck
// in 'connecting' had no deadline whatsoever — which is exactly the "connecting, connecting,
// connecting…" the user saw.
//
// So the screens poll this while unconnected. It is a plain read, scoped to the two
// participants — a session id alone must not reveal whether somebody else's call is live.
app.get('/api/session/:id/state', async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { data: sessionRow, error } = await supabaseService
      .from('chat_sessions')
      .select('id, caller_id, vendor_id, is_active, started_at, ended_at')
      .eq('id', sessionId)
      .maybeSingle();
    if (error && error.code === '22P02') {
      return res.status(400).json({ success: false, message: 'Invalid session id' });
    }
    // Reported as a 200 so the poller can act on it: a session row that has been removed is,
    // for the caller's purposes, a session that is over.
    if (!sessionRow) {
      return res.status(200).json({ success: true, exists: false, ended: true, active: false });
    }

    const customer = await resolveCustomerFromReq(req);
    const vendorId = await resolveVendorIdFromReq(req);
    const isCaller = customer?.id && String(customer.id) === String(sessionRow.caller_id);
    const isVendor = vendorId && String(vendorId) === String(sessionRow.vendor_id);
    if (!isCaller && !isVendor) {
      return res.status(403).json({ success: false, message: 'Not a participant of this session' });
    }

    return res.status(200).json({
      success: true,
      exists: true,
      ended: !!sessionRow.ended_at,
      endedAt: sessionRow.ended_at || null,
      active: sessionRow.is_active === true,
      startedAt: sessionRow.started_at || null,
      // Which side is asking, so the screen can name the OTHER one in its message rather
      // than showing a vague "call ended". Read from the token's own claims first, because
      // one phone number can be both a customer and an astrologer (the store-reviewer
      // account is) and then both checks above are true.
      viewer: (() => {
        const tk = (req.headers.authorization || '').split(' ')[1];
        try {
          const d = tk ? jwt.verify(tk, process.env.JWT_SECRET) : null;
          if (d && (d.role === 'astrologer' || d.astroId || d.vendorId)) return 'astrologer';
        } catch (_) {}
        return isVendor && !isCaller ? 'astrologer' : 'customer';
      })(),
    });
  } catch (e) {
    console.error('GET /api/session/:id/state error:', e.message);
    return res.status(500).json({ success: false, message: 'Could not read the session' });
  }
});

app.post('/api/call/end', async (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'sessionId is required' });
    }

    const { data: sessionRow } = await supabaseService
      .from('chat_sessions').select('id, caller_id, vendor_id').eq('id', sessionId).maybeSingle();
    if (!sessionRow) {
      return res.status(404).json({ success: false, message: 'Session not found' });
    }
    const customer = await resolveCustomerFromReq(req);
    const vendorId = await resolveVendorIdFromReq(req);
    const isParticipant =
      (customer?.id && String(customer.id) === String(sessionRow.caller_id)) ||
      (vendorId && String(vendorId) === String(sessionRow.vendor_id));
    if (!isParticipant) {
      return res.status(403).json({ success: false, message: 'Not a participant of this session' });
    }

    // WHICH SIDE hung up decides what the customer sees next on a free intro call:
    // the astrologer dropping out early hands the customer back to the list to pick
    // somebody else (and does not spend their free call), whereas the customer hanging
    // up early simply ends it. Taken from the verified token, never the request body.
    const endedBy = (vendorId && String(vendorId) === String(sessionRow.vendor_id))
      ? 'astrologer'
      : 'customer';
    await sessionManager.terminateSession(sessionId, 'Call ended by user', { endedBy });

    return res.status(200).json({ success: true, message: 'Session ended' });
  } catch (error) {
    console.error('POST /api/call/end error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to end session' });
  }
});

// Mock Gemstones
app.get('/api/astro-services/gemstones', (req, res) => {
  return res.status(200).json({
    totalPages: 1,
    gemstones: [
      { _id: 'gem_1', name: 'Ruby', price: 5000, images: ['https://cdn-icons-png.flaticon.com/512/11264/11264366.png'] },
      { _id: 'gem_2', name: 'Emerald', price: 8000, images: ['https://cdn-icons-png.flaticon.com/512/11264/11264366.png'] },
      { _id: 'gem_3', name: 'Sapphire', price: 12000, images: ['https://cdn-icons-png.flaticon.com/512/11264/11264366.png'] },
      { _id: 'gem_4', name: 'Pearl', price: 2000, images: ['https://cdn-icons-png.flaticon.com/512/11264/11264366.png'] }
    ]
  });
});

// Mock Gemstone Query
app.post('/api/astro-services/gemstone-query', (req, res) => {
  return res.status(200).json({ success: true, message: 'Query submitted successfully' });
});

// ─────────────────────────────────────────────────────────────────────────────
// WALLET: Get customer wallet balance + transactions
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/wallet', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const token = authHeader.replace('Bearer ', '');
    const decoded = jwt.verify(token, JWT_SECRET);
    const userId = decoded.userId || decoded._id || decoded.id;

    let userRow = null;
    let actualUserId = userId;

    if (decoded.phone) {
      // Tolerant of legacy JWT phone formats — see src/customerLookup.js.
      const cData = await findCustomerByPhone(supabase, decoded.phone, 'id, wallet_balance')
        .then((r) => (r ? [r] : []));
      if (cData && cData.length > 0) {
        userRow = cData[0];
        actualUserId = cData[0].id;
      }
    }

    if (!userRow && String(userId).includes('-')) { // crude uuid check
      const { data, error } = await supabase
        .from('customers')
        .select('wallet_balance')
        .eq('id', userId)
        .single();
      if (!error) userRow = data;
    }

    // ONE entry per consultation, not one per billed minute. A 10-minute call used to
    // render as eight separate "-Rs50" lines, which reads as being charged eight times,
    // and with a 20-row cap a single long call pushed everything else out of view.
    // See src/sessionFolding.js. Every row is fetched (bounded by pagedSelect) because
    // folding after a 20-row cut would split one call across the boundary and show a
    // partial total.
    const { rows: allTxns } = await pagedSelect(() =>
      supabase.from('wallet_transactions').select('*').eq('user_id', actualUserId)
        .order('created_at', { ascending: false })
    );
    const sessionMap = await sessionFolding.loadSessionMap(supabaseService, allTxns, 'astrologer');
    const folded = sessionFolding.foldBySession(allTxns, sessionMap, (sess) =>
      `${sessionFolding.callTypeLabel(sess.callType)} with ${sess.astrologerName}`
    ).slice(0, 30);

    return res.status(200).json({
      success: true,
      data: {
        balance: userRow?.wallet_balance ?? 0,
        transactions: folded.map(t => ({
          id: t.id,
          description: t.description || (t.type === 'credit' ? 'Money Added' : 'Chat/Call Charge'),
          amount: t.type === 'credit' ? t.amount : -t.amount,
          date: new Date(t.created_at).toLocaleDateString('en-IN'),
          // Folded consultations carry the session's real span so the app can show
          // "3:04 PM - 3:14 PM" instead of a bare date repeated on every row.
          folded: !!t.folded,
          startedAt: t.startedAt || null,
          endedAt: t.endedAt || null,
          isActive: !!t.isActive,
          minutesBilled: t.ticks || null,
          callType: t.callType || null,
          createdAt: t.created_at,
        })),
      },
    });
  } catch (err) {
    console.error('GET /api/wallet error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch wallet' });
  }
});

/**
 * What each of THIS customer's sessions actually cost, summed from the ledger.
 *
 * My Sessions used to compute the figure itself as
 * `round(duration_minutes * per_minute_charge)`, which over-reports: the first minute
 * is billed 60s after connect, and sessionManager PAUSES billing while a participant
 * is absent (resumeAfterPause pushes next_billing_at forward by the gap). A 10-minute
 * call that billed 8 minutes showed "Charged Rs500" next to a wallet that had lost
 * Rs400 — the app telling the customer it took more of their money than it did.
 *
 * So the amount now comes from the same wallet_transactions rows the wallet screen
 * shows, and a session with no resolvable charge reports null so the app can render
 * "—" rather than invent a number. The app cannot read wallet_transactions itself:
 * anon has no SELECT on it (sql/hardening_02_access_control.sql), which is why this
 * is an endpoint and not a client-side query.
 *
 * Scoped to the customer in the verified JWT — there is deliberately no id parameter.
 */
app.get('/api/sessions/charges', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);

    let customerId = decoded.userId || decoded._id || decoded.id;
    if (decoded.phone) {
      const c = await findCustomerByPhone(supabase, decoded.phone, 'id');
      if (c) customerId = c.id;
    }
    if (!customerId || !String(customerId).includes('-')) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const { rows } = await pagedSelect(() =>
      supabaseService.from('wallet_transactions')
        .select('session_id, amount, type')
        .eq('user_id', customerId)
        .not('session_id', 'is', null)
    );

    const charges = {};
    const minutes = {};
    for (const r of rows || []) {
      const amt = Number(r.amount) || 0;
      // A refund against a session nets off rather than adding to what was charged.
      charges[r.session_id] = (charges[r.session_id] || 0) + (r.type === 'debit' ? amt : -amt);
      if (r.type === 'debit') minutes[r.session_id] = (minutes[r.session_id] || 0) + 1;
    }

    return res.status(200).json({ success: true, charges, minutes });
  } catch (err) {
    console.error('GET /api/sessions/charges error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch session charges' });
  }
});

// Real referral program — replaces the customer app's old ReferAndEarnScreen.js mock
// (identical hardcoded code for every user, dead reward button). Lazily generates a code
// for customers who signed up before this feature existed.
/**
 * Apply a friend's referral code to THIS customer, moments after signup.
 *
 * The code used to be typed on the OTP screen and passed to verify; it is asked on
 * the name screen now (2026-09-20), which is after the account exists, so it needs
 * its own endpoint. Deliberately narrow:
 *   - only within REFERRAL_APPLY_WINDOW_MS of the account being created, so this can
 *     never become "enter a code any time and someone gets paid",
 *   - never your own code, never twice, never when a row already exists,
 *   - the reward itself is unchanged: the referrer is paid by sessionManager once
 *     this customer completes their first session.
 */
const REFERRAL_APPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
app.post('/api/customer/referral/apply', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    let decoded;
    try {
      decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    const code = String(req.body?.referralCode || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ success: false, code: 'CODE_REQUIRED' });

    const userId = decoded.userId || decoded.id;
    let me = null;
    if (decoded.phone) me = await findCustomerByPhone(supabaseService, decoded.phone, 'id, referral_code, created_at');
    if (!me && userId && String(userId).includes('-')) {
      const { data } = await supabaseService
        .from('customers').select('id, referral_code, created_at').eq('id', userId).maybeSingle();
      me = data || null;
    }
    if (!me) return res.status(404).json({ success: false, code: 'NO_ACCOUNT' });

    if (Date.now() - new Date(me.created_at).getTime() > REFERRAL_APPLY_WINDOW_MS) {
      return res.status(409).json({ success: false, code: 'TOO_LATE' });
    }
    if (String(me.referral_code || '').toUpperCase() === code) {
      return res.status(400).json({ success: false, code: 'OWN_CODE' });
    }

    const { data: existing } = await supabaseService
      .from('referrals').select('id').eq('referred_customer_id', me.id).limit(1);
    if (existing && existing.length) {
      return res.status(409).json({ success: false, code: 'ALREADY_REFERRED' });
    }

    const { data: referrer } = await supabaseService
      .from('customers').select('id').eq('referral_code', code).limit(1).maybeSingle();
    if (!referrer?.id || referrer.id === me.id) {
      return res.status(404).json({ success: false, code: 'INVALID_CODE' });
    }

    const { error: insertError } = await supabaseService.from('referrals').insert([{
      referrer_customer_id: referrer.id,
      referred_customer_id: me.id,
      referral_code: code,
      status: 'pending',
    }]);
    if (insertError) throw insertError;
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('POST /api/customer/referral/apply error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not apply the referral code' });
  }
});

app.get('/api/customer/referral-info', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const token = authHeader.replace('Bearer ', '');
    const decoded = jwt.verify(token, JWT_SECRET);
    const userId = decoded.userId || decoded._id || decoded.id;

    let customerRow = null;
    if (decoded.phone) {
      // Tolerant of legacy JWT phone formats — see src/customerLookup.js.
      customerRow = await findCustomerByPhone(supabaseService, decoded.phone, 'id, referral_code');
    }
    if (!customerRow && String(userId).includes('-')) {
      const { data } = await supabaseService
        .from('customers').select('id, referral_code').eq('id', userId).maybeSingle();
      customerRow = data;
    }
    if (!customerRow) return res.status(404).json({ success: false, message: 'Customer not found' });

    let code = customerRow.referral_code;
    if (!code) {
      code = generateReferralCode();
      await supabaseService.from('customers').update({ referral_code: code }).eq('id', customerRow.id);
    }

    const { data: referrals } = await supabaseService
      .from('referrals').select('status, reward_amount').eq('referrer_customer_id', customerRow.id);

    const totalReferred = (referrals || []).length;
    const totalEarned = (referrals || [])
      .filter((r) => r.status === 'rewarded')
      .reduce((sum, r) => sum + Number(r.reward_amount || 0), 0);

    return res.status(200).json({
      success: true,
      data: { code, totalReferred, totalEarned, rewardAmount: REFERRAL_REWARD_AMOUNT },
    });
  } catch (err) {
    console.error('GET /api/customer/referral-info error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch referral info' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// REMOVED 2026-08-07: POST /api/wallet/deduct-and-credit
//
// Dead code that was still live. No screen in either app called it (verified by
// grep across both src trees), yet it accepted an arbitrary `amount` from any
// authenticated customer and moved it from that customer to whichever vendor
// owned the supplied sessionId — with no session-membership check at all.
//
// It also wrote its ledger row using the raw JWT userId instead of the resolved
// customer UUID, which is where the 11 orphaned wallet_transactions rows
// belonging to "user_1781452835500" came from.
//
// Per-minute billing does not go through here — it runs server-side in
// sessionManager.processBilling() via the process_session_billing RPC.
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// CUSTOMER WALLET RECHARGE (Razorpay) — server-verified, replaces the old
// client-only RazorpayCheckout.open() call that never touched the backend at all.
//
// Flow: create-order (server creates the Razorpay Order, amount is server-trusted)
//   → app pays against that order_id → verify-payment (HMAC signature check,
//   idempotent on razorpay_payment_id) → only then is wallet_balance credited.
// ─────────────────────────────────────────────────────────────────────────────
const MIN_RECHARGE_RUPEES = 1;
const MAX_RECHARGE_RUPEES = 100000; // sanity ceiling — adjust if a legitimate need arises

// What recharge bonus is on offer right now, so the app can advertise it on the wallet
// screen. DISPLAY ONLY — the bonus that actually gets credited is resolved server-side in
// walletRecharge.completeRecharge, from the same config, and nothing the app sends back is
// trusted. Unauthenticated on purpose: it is a public price list, it carries no customer
// data, and the wallet screen should be able to show it before anything else has loaded.
// Answers 200 with `enabled:false` when there is no offer, so the app has one shape to
// render and a failure here never blocks a recharge.
app.get('/api/wallet/recharge-offer', async (_req, res) => {
  try {
    return res.status(200).json({ success: true, ...(await rechargeOffer.publicOffer()) });
  } catch (e) {
    console.warn('[wallet] recharge-offer read failed:', e.message);
    return res.status(200).json({ success: true, enabled: false, slabs: [] });
  }
});

app.post('/api/wallet/create-order', async (req, res) => {
  try {
    if (!razorpay.isConfigured()) {
      return res.status(503).json({ success: false, message: 'Payments are temporarily unavailable' });
    }
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const amount = Number(req.body?.amount);
    if (!Number.isFinite(amount) || amount < MIN_RECHARGE_RUPEES || amount > MAX_RECHARGE_RUPEES) {
      return res.status(400).json({ success: false, message: `Amount must be between ₹${MIN_RECHARGE_RUPEES} and ₹${MAX_RECHARGE_RUPEES}` });
    }

    const order = await razorpay.createOrder(amount, `wr_${Date.now()}`);

    const { error: insertErr } = await supabaseService.from('wallet_recharges').insert([{
      customer_id: customer.id,
      amount,
      razorpay_order_id: order.id,
      status: 'created',
    }]);
    if (insertErr) throw insertErr;

    return res.status(200).json({
      success: true,
      orderId: order.id,
      amount,
      currency: order.currency,
      keyId: razorpay.RAZORPAY_KEY_ID,
    });
  } catch (err) {
    console.error('POST /api/wallet/create-order error:', err.response?.data || err.message);
    return res.status(500).json({ success: false, message: 'Could not start payment' });
  }
});

app.post('/api/wallet/verify-payment', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, message: 'Missing payment verification fields' });
    }

    const validSignature = razorpay.verifySignature({
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    });
    if (!validSignature) {
      await supabaseService.from('wallet_recharges')
        .update({ status: 'failed' })
        .eq('razorpay_order_id', razorpay_order_id)
        .eq('customer_id', customer.id)
        .eq('status', 'created');
      return res.status(400).json({ success: false, message: 'Payment verification failed' });
    }

    // Claim + credit, exactly once — shared with the Razorpay webhook
    // (src/walletRecharge.js), which completes the same recharge if the app dies
    // before this call lands. Both key the credit on the payment id, so the two
    // paths cannot double-credit, and a claimed-but-uncredited recharge self-heals.
    const result = await walletRecharge.completeRecharge({
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      customerId: customer.id,
    });
    if (!result.matched || result.payable === false) {
      return res.status(409).json({ success: false, message: 'Order not found or not payable' });
    }
    if (result.alreadyProcessed) {
      return res.status(200).json({ success: true, alreadyProcessed: true, newBalance: result.newBalance ?? null });
    }
    return res.status(200).json({ success: true, newBalance: result.newBalance });
  } catch (err) {
    console.error('POST /api/wallet/verify-payment error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not verify payment' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// FREE BOT CHAT: no wallet reward anymore — this just marks the one-time free
// 5-min demo chat as used (column name kept as-is; it no longer means "paid").
// Called the moment the chat screen mounts, not on completion, so it sticks
// regardless of how the customer leaves — natural end, manual end, or the app
// getting closed/killed mid-chat. The referral nudge shown after the chat ends
// (ReferralPromptHost) is the replacement incentive.
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/free-bot-chat/mark-used', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { data: custRow, error: readErr } = await supabaseService
      .from('customers')
      .select('free_bot_chat_credited_at')
      .eq('id', customer.id)
      .single();
    if (readErr) throw readErr;

    if (!custRow?.free_bot_chat_credited_at) {
      await supabaseService
        .from('customers')
        .update({ free_bot_chat_credited_at: new Date().toISOString() })
        .eq('id', customer.id);
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('POST /api/free-bot-chat/mark-used error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not update' });
  }
});

// Persona/card shown in the free-bot-chat welcome popup — admin-editable via
// PATCH /api/admin/settings (key: free_bot_chat_persona, a JSON string), same
// key/value app_settings table already used for the banner interval and
// session-replay toggle, so no new migration is needed. Falls back to the
// original hardcoded demo persona if never configured or on any error, so an
// unconfigured/misconfigured value can never break the popup for customers.
const FREE_BOT_CHAT_PERSONA_DEFAULT = {
  enabled: true,
  name: 'Acharya Priya',
  image: '',
  experience: '12 years',
  specialities: 'Love & Relationship, Career, Vedic Astrology',
  headerText: "🎁 Here's your free chat for 5 minutes with an astrologer!",
  ctaText: 'Start Free Chat Now',
};
app.get('/api/free-bot-chat/persona', async (req, res) => {
  try {
    const raw = await getSetting('free_bot_chat_persona', null);
    if (!raw) return res.status(200).json(FREE_BOT_CHAT_PERSONA_DEFAULT);
    const parsed = JSON.parse(raw);
    return res.status(200).json({ ...FREE_BOT_CHAT_PERSONA_DEFAULT, ...parsed });
  } catch (err) {
    noteReadFailure('bot-persona', err);
    return res.status(200).json(FREE_BOT_CHAT_PERSONA_DEFAULT);
  }
});

// Customer-app "guide avatar" hint (Login + Register screens) — admin-editable
// via PATCH /api/admin/settings (key: guide_avatar_config, a JSON string), same
// app_settings table as the free-bot-chat persona above. Falls back to the
// original hardcoded copy so an unconfigured/misconfigured value never breaks
// either screen. Only enabled/text is admin-controlled — position/animation
// stay hardcoded per screen, not sensible to expose as raw pixel offsets.
//
// THE DEFAULT TEXT IS DELIBERATELY EMPTY. Both apps already carry their own
// localised copy and fall back to it when this is blank:
//     Login.js     ->  config.login.textEn    || t('login.guideHint')
//     Register.jsx ->  config.register.textEn || t('register.guideStep1')
//
// Shipping a non-empty default here duplicates that copy in a second place, and
// the backend copy WINS — which is exactly what went wrong. When signup became a
// three-step flow (commit 29e0b9c) the app got new step-aware copy ("Namaste!
// Let's start with your name and a photo.") but this default was left on the old
// pre-rewrite sentence, so customers kept seeing the stale line and the new copy
// was unreachable. The orphaned `register.fillInfoNote` key in the app's
// LanguageContext.js is the other half of that same rewrite.
//
// Empty means "the app decides", which also keeps step 1 consistent with steps 2
// and 3 — those have no backend counterpart and always use the bundled strings.
// An admin setting real text in the dashboard still overrides, exactly as before.
const GUIDE_AVATAR_CONFIG_DEFAULT = {
  login: {
    enabled: true,
    textEn: '',
    textHi: '',
  },
  register: {
    enabled: true,
    textEn: '',
    textHi: '',
  },
  // Guide mascot tips in the customer app (utils/mascotTips.js), keyed by tip id:
  // { enabled, textEn, textHi }. Same "empty text = the app's own copy" rule as above.
  // A tip missing here is ON with the bundled text.
  tips: {},
};
const GUIDE_TIP_IDS = ['home_free_chat', 'low_balance', 'waiting_astrologer', 'recharge_help'];
app.get('/api/guide-avatar/config', async (req, res) => {
  try {
    const raw = await getSetting('guide_avatar_config', null);
    if (!raw) return res.status(200).json(GUIDE_AVATAR_CONFIG_DEFAULT);
    const parsed = JSON.parse(raw);
    const tips = {};
    for (const id of GUIDE_TIP_IDS) {
      const t = parsed?.tips?.[id];
      if (t && typeof t === 'object') {
        tips[id] = {
          enabled: t.enabled !== false,
          textEn: typeof t.textEn === 'string' ? t.textEn : '',
          textHi: typeof t.textHi === 'string' ? t.textHi : '',
        };
      }
    }
    return res.status(200).json({
      login: { ...GUIDE_AVATAR_CONFIG_DEFAULT.login, ...parsed.login },
      register: { ...GUIDE_AVATAR_CONFIG_DEFAULT.register, ...parsed.register },
      tips,
    });
  } catch (err) {
    noteReadFailure('guide-avatar', err);
    return res.status(200).json(GUIDE_AVATAR_CONFIG_DEFAULT);
  }
});

// The in-session intro banner copy ("Your first minute is on us…"), for clients
// that cannot read app_settings directly.
//
// Both apps use the anon Supabase client for this (customer
// src/hooks/useSessionIntroBanner.js), which is fine there — app_settings is
// public-read and the key ships inside the APK anyway. The WEB client has no
// Supabase client at all and should not gain one just for three key/value rows,
// so it reads the same three keys through here.
//
// Fails to DISABLED rather than to hardcoded copy, matching the app's hook
// exactly: if the value cannot be read, an admin may have deliberately reworded
// or switched it off, and showing stale text nobody approved is worse than
// showing none.
app.get('/api/session-intro-banner', async (req, res) => {
  try {
    const enabled = await getSetting('session_intro_banner_enabled', 'false');
    if (enabled !== 'true') return res.status(200).json({ enabled: false, text: '' });
    const en = await getSetting('session_intro_banner_text', '');
    // Same convention as /api/remedies' title_hi: fall back to English when the
    // Hindi copy has not been filled in, rather than showing an empty banner.
    const hi = await getSetting('session_intro_banner_text_hi', '');
    const wantHindi = String(req.query.language || '').toLowerCase().startsWith('hi');
    const text = (wantHindi && hi) ? hi : en;
    return res.status(200).json({ enabled: !!text, text: text || '' });
  } catch (err) {
    noteReadFailure('session-intro-banner', err);
    return res.status(200).json({ enabled: false, text: '' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// VENDOR WALLET: Get vendor wallet balance + transactions
// ─────────────────────────────────────────────────────────────────────────────
app.get('/vendor/wallet', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const token = authHeader.replace('Bearer ', '');
    const decoded = jwt.verify(token, JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const { data: astroRow, error } = await supabase
      .from('astrologers')
      .select('wallet_balance')
      .eq('id', vendorId)
      .single();

    if (error) throw error;

    const { data: txns } = await supabase
      .from('vendor_wallet_transactions')
      .select('*')
      .eq('vendor_id', vendorId)
      .order('created_at', { ascending: false })
      .limit(20);

    // Resolve customer_id -> name in one batched query instead of one lookup per row.
    // customer_id is only populated going forward (sql/hardening_06_vendor_txn_counterparty.sql)
    // — older rows and non-customer transactions (withdrawals, admin corrections) have it
    // NULL and simply show no counterparty name, same as before this feature existed.
    const customerIds = [...new Set((txns || []).map(t => t.customer_id).filter(Boolean))];
    let nameById = {};
    if (customerIds.length > 0) {
      const { data: custRows } = await supabase
        .from('customers').select('id, name').in('id', customerIds);
      (custRows || []).forEach(c => { nameById[c.id] = c.name; });
    }

    return res.status(200).json({
      success: true,
      data: {
        balance: astroRow?.wallet_balance ?? 0,
        transactions: (txns || []).map(t => ({
          id: t.id,
          description: t.description || 'Consultation Earning',
          amount: t.type === 'credit' ? t.amount : -t.amount,
          date: new Date(t.created_at).toLocaleDateString('en-IN'),
          counterpartyName: t.customer_id ? (nameById[t.customer_id] || null) : null,
        })),
      },
    });
  } catch (err) {
    console.error('GET /vendor/wallet error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch vendor wallet' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// VENDOR WALLET: Request a withdrawal (deducts balance immediately, pending admin payout)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Astrologer signs out of the vendor app.
 *
 * Until this existed, logging out cleared AsyncStorage and nothing else — the row
 * kept whatever is_online said, so a signed-out astrologer went on showing as
 * reachable and every request to them rang an empty device until the 75s sweep
 * marked it 'missed'. See sql/astrologer_logout_tracking.sql.
 *
 * Clears fcm_token too: a push announcing an incoming request is worse than
 * useless on a device that can no longer accept it.
 *
 * The service toggles are deliberately LEFT ALONE. They are the astrologer's own
 * configuration, and wiping them would silently make them rebuild their setup after
 * every sign-in. logged_out_at is what hides them; the toggles are what they meant.
 *
 * Answers 200 even when the write fails. A logout that appears to fail invites the
 * astrologer to tap it again or, worse, leaves them stuck on a screen they have
 * already mentally left — and the app has cleared its own storage regardless, so
 * there is nothing for them to retry.
 */
/**
 * "Sign me in here and sign out my other devices."
 *
 * Called by the vendor app only after the astrologer CONFIRMS the warning shown
 * at login (see `otherDevices` on the OTP-verify response). Requires this device
 * to name itself, and keeps it — a takeover that signed out every device would
 * sign out the caller too.
 *
 * Blocking the second sign-in instead was considered and rejected: an astrologer
 * whose old phone is lost, broken or sold would be locked out of their own income
 * with no self-service way back in, and every case becomes a support ticket.
 *
 * Deliberately does NOT touch logged_out_at or fcm_token. This device stays signed
 * in, so the account is still reachable — the legacy columns describe the account,
 * and the account has not signed out.
 */
app.post('/api/vendor/devices/sign-out-others', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    let decoded;
    try {
      decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;
    if (!vendorId || !String(vendorId).includes('-')) {
      return res.status(400).json({ success: false, message: 'Not an astrologer token' });
    }

    const { deviceId } = req.body || {};
    if (!deviceId) {
      return res.status(400).json({ success: false, message: 'deviceId is required' });
    }

    // Read the other devices BEFORE deleting them — once the rows are gone there is
    // no way to address those handsets.
    let victims = [];
    try {
      victims = await vendorDevices.listOtherDevices(vendorId, deviceId);
    } catch (e) {
      console.error('[vendor devices] could not list devices before takeover:', e.message);
    }

    const signedOut = await vendorDevices.signOutOtherDevices(vendorId, deviceId);

    // Deleting the row stops that device being RUNG. It does not end its SESSION —
    // the app still holds a valid 30-day JWT and sits on Home showing "You are
    // Online". Measured 2026-09-10: the astrologer confirmed the takeover and the
    // old device stayed signed in. So tell it, over its own device room.
    //
    // Best-effort by design: a device that is backgrounded or killed never receives
    // this. That case is covered by the app re-checking on foreground
    // (GET /api/vendor/devices/check), not by this event.
    for (const d of victims) {
      if (!d || !d.device_id) continue;
      io.to(vendorDevices.deviceRoom(vendorId, d.device_id)).emit('force_signed_out', {
        reason: 'takeover',
        at: new Date().toISOString(),
      });
    }

    console.log(`[vendor devices] ${vendorId} took over: ${signedOut} other device(s) signed out, ${victims.length} notified`);
    return res.json({ success: true, signedOut });
  } catch (err) {
    console.error('[vendor devices] sign-out-others failed:', err.message);
    return res.status(500).json({ success: false, message: 'Could not sign out the other devices' });
  }
});

/**
 * "Is this device still signed in?"
 *
 * The safety net for the force-signed-out event above, which a backgrounded or
 * killed app never receives. The vendor app calls this when it returns to the
 * foreground; a false answer means another device took the account over.
 *
 * ⚠ FAILS OPEN, and every branch here matters. `signedIn: true` is returned for a
 * missing table, an unapplied migration, a read failure, a caller that sends no
 * deviceId, and an astrologer who has NO device rows at all (an old build that
 * never registered one). Signing somebody out wrongly kicks a working astrologer
 * off mid-shift and costs them income; leaving a stale session signed in merely
 * shows a screen they can log out of. Only an explicit "rows exist and yours is
 * not among them" is treated as signed out.
 */
app.get('/api/vendor/devices/check', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    let decoded;
    try {
      decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;
    const deviceId = req.query.deviceId;
    if (!vendorId || !String(vendorId).includes('-') || !deviceId) {
      return res.json({ success: true, signedIn: true });
    }

    const rows = await vendorDevices.listDevices(vendorId);
    if (rows === null) return res.json({ success: true, signedIn: true });   // unreadable / no table
    if (rows.length === 0) return res.json({ success: true, signedIn: true }); // never registered
    const mine = rows.some((d) => String(d.device_id) === String(deviceId));
    return res.json({ success: true, signedIn: mine });
  } catch (err) {
    console.error('[vendor devices] check failed:', err.message);
    return res.json({ success: true, signedIn: true });
  }
});

app.post('/api/vendor/logout', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    let decoded;
    try {
      decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;
    if (!vendorId || !String(vendorId).includes('-')) {
      return res.status(400).json({ success: false, message: 'Not an astrologer token' });
    }

    // Sign out THIS device only.
    //
    // THE BUG THIS FIXES: these two columns are account-level, so an unconditional
    // write here signed the astrologer out everywhere. Measured 2026-09-09 — an
    // astrologer online on an iPhone was hidden from every customer, and had their
    // push token wiped, because they logged out of the Android app afterwards.
    // Their own screen still read "You are Online".
    //
    // The legacy columns are only touched when the LAST device leaves, because only
    // then is the astrologer genuinely signed out. `remaining === null` means the
    // table is unavailable or the app sent no deviceId (an old build), and in both
    // cases we must behave exactly as before rather than guess.
    const { remaining } = await vendorDevices.removeDevice(vendorId, req.body?.deviceId);
    const isLastDevice = remaining === null || remaining === 0;

    if (!isLastDevice) {
      console.log(`[vendor logout] ${vendorId} signed out one device, ${remaining} still signed in — account left reachable`);
      return res.json({ success: true, remainingDevices: remaining });
    }

    const { error } = await (supabaseService || supabase)
      .from('astrologers')
      .update({ logged_out_at: new Date().toISOString(), fcm_token: null })
      .eq('id', vendorId);

    if (error) {
      // Most likely the migration has not been applied yet. Fall back to clearing the
      // push token on its own, which still stops pushes reaching a dead device.
      console.error('[vendor logout] could not mark signed out:', error.message);
      await (supabaseService || supabase)
        .from('astrologers').update({ fcm_token: null }).eq('id', vendorId);
    }
    return res.json({ success: true });
  } catch (err) {
    console.error('[vendor logout]', err.message);
    return res.json({ success: true });
  }
});

// Payout policy: a withdrawal has to be worth the admin's manual transfer, so very
// small requests are refused rather than queued. The vendor app checks the same
// number before it posts (its own MIN_WITHDRAWAL_AMOUNT) purely so the astrologer
// gets an instant popup instead of a round trip — THIS is the enforcement, and the
// `minimum` field is returned so an older bundle carrying a stale number still
// shows the right figure from the message below.
const MIN_WITHDRAWAL_AMOUNT = 2000;

// TDS withheld from a payout. The astrologer's wallet is debited the GROSS they
// asked for; this much is held back as tax and the remainder is what the admin
// actually transfers. The rate is stored on each withdrawal row (sql/withdrawal_tds.sql)
// rather than assumed at read time, so changing it here can never reinterpret
// withdrawals that were already settled under the old rate.
const WITHDRAWAL_TDS_PERCENT = 10;

/**
 * Split a gross withdrawal into tax withheld and net payable.
 * `net` is the REMAINDER, never an independently rounded figure, so the two parts
 * always add back to exactly the gross (same rule as the 50/50 billing split).
 */
function withdrawalBreakdown(gross) {
  const tds = Math.round(gross * WITHDRAWAL_TDS_PERCENT) / 100;
  return { gross, tds, net: Math.round((gross - tds) * 100) / 100, percent: WITHDRAWAL_TDS_PERCENT };
}

// 48h hold on withdrawals after an astrologer REPLACES their bank/UPI details — see
// the vendor profile route. Long enough for the real owner to see the alert and call
// support; short enough not to bother someone who simply changed banks.
const PAYOUT_CHANGE_HOLD_MS = 48 * 60 * 60 * 1000;

/** Alert the astrologer that their payout details changed. Best effort, never throws. */
function notifyPayoutDetailsChanged(astrologerId) {
  const title = 'Your payout details were changed';
  const body = 'Your bank account / UPI for payouts was just updated. Withdrawals are paused for 48 hours '
    + 'for your safety. If you did not make this change, contact Astrowani support immediately.';
  (async () => {
    try {
      const { recordInAppAsync } = require('./src/notifications/inApp');
      recordInAppAsync({ type: 'payout_update', astrologerId, title, body });
      const target = await vendorDevices.pushTargetFor(astrologerId);
      // 'admin_personal' is a type every installed astrologer build already displays.
      if (target?.fcm_token) await sendPush(target.fcm_token, { data: { type: 'admin_personal', title, body } });
    } catch (e) {
      console.warn('[payout] change alert failed:', e.message);
    }
  })();
}

app.post('/vendor/wallet/withdraw', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const token = authHeader.replace('Bearer ', '');
    const decoded = jwt.verify(token, JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const amount = Number(req.body.amount);
    if (!amount || amount <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid amount' });
    }

    // Checked BEFORE the balance test on purpose: an astrologer holding ₹500 who
    // asks for ₹500 is blocked by the policy, not by their balance, and telling
    // them "amount exceeds wallet balance" would send them chasing the wrong
    // thing. The real reason they cannot withdraw yet is the minimum.
    if (amount < MIN_WITHDRAWAL_AMOUNT) {
      return res.status(400).json({
        success: false,
        code: 'BELOW_MINIMUM_WITHDRAWAL',
        minimum: MIN_WITHDRAWAL_AMOUNT,
        message: `The minimum withdrawal amount is ₹${MIN_WITHDRAWAL_AMOUNT}. Please request ₹${MIN_WITHDRAWAL_AMOUNT} or more.`,
      });
    }

    // Service-role client — this endpoint is its own authorization boundary (JWT verified
    // above), and withdrawal_requests has RLS enabled with no anon-key insert policy.
    const db = supabaseService || supabase;

    const { data: astroRow, error: astroErr } = await db
      .from('astrologers')
      .select('wallet_balance, bank_account_holder, bank_account_number, bank_ifsc, bank_name, upi_id, payout_details_changed_at')
      .eq('id', vendorId)
      .single();
    if (astroErr) throw astroErr;

    // Held after the payout destination was replaced — see notifyPayoutDetailsChanged.
    const changedAt = astroRow?.payout_details_changed_at ? new Date(astroRow.payout_details_changed_at).getTime() : 0;
    if (changedAt && Date.now() - changedAt < PAYOUT_CHANGE_HOLD_MS) {
      const hrs = Math.ceil((changedAt + PAYOUT_CHANGE_HOLD_MS - Date.now()) / 3600000);
      return res.status(400).json({
        success: false,
        code: 'PAYOUT_DETAILS_RECENTLY_CHANGED',
        message: `For your security, withdrawals are paused for 48 hours after bank or UPI details change. You can request this withdrawal in about ${hrs} hour(s). If you did not change your details, contact support.`,
      });
    }

    // Admin has no way to actually pay out without either a bank account or a UPI id —
    // block the request at the source rather than accepting money-nowhere-to-go requests.
    const hasBankDetails = astroRow?.bank_account_number && astroRow?.bank_ifsc && astroRow?.bank_account_holder;
    const hasUpi = !!astroRow?.upi_id;
    if (!hasBankDetails && !hasUpi) {
      return res.status(400).json({
        success: false,
        message: 'Please add your bank account or UPI details in Edit Profile before requesting a withdrawal.',
      });
    }

    const currentBalance = astroRow?.wallet_balance ?? 0;
    if (amount > currentBalance) {
      return res.status(400).json({ success: false, message: 'Amount exceeds wallet balance' });
    }

    // Tax withheld at source. Stored on the row because the admin pays these out by
    // hand from the dashboard — it must show the NET, or every payout is over by the
    // TDS while the app has already promised the astrologer the net figure.
    const breakdown = withdrawalBreakdown(amount);

    // Create the request row FIRST, before touching the balance — if this fails (as it did
    // under RLS), nothing has moved yet. Deducting first and inserting second left a prior
    // test run with money silently gone from wallet_balance and no request row to show for it.
    const { data: withdrawal, error: insertErr } = await db
      .from('withdrawal_requests')
      .insert([{
        astrologer_id: vendorId,
        amount,
        tds_percent: breakdown.percent,
        tds_amount: breakdown.tds,
        net_amount: breakdown.net,
        status: 'pending',
        bank_account_holder: astroRow.bank_account_holder || null,
        bank_account_number: astroRow.bank_account_number || null,
        bank_ifsc: astroRow.bank_ifsc || null,
        bank_name: astroRow.bank_name || null,
        upi_id: astroRow.upi_id || null,
      }])
      .select()
      .single();
    if (insertErr) throw insertErr;

    // Put the money on hold. countEarnings:false — a withdrawal reduces the
    // balance but must not reduce today_earnings/total_earnings, which are
    // reporting figures on their own reset schedule.
    // The balance check above is advisory only; the authoritative one is inside
    // the function's UPDATE, so two withdrawal taps cannot both pass it.
    let newBalance;
    try {
      newBalance = await wallet.adjustVendorWallet(vendorId, -amount, {
        description: 'Withdrawal requested',
        requestId: withdrawal.id,
        idempotencyKey: `withdrawal:${withdrawal.id}`,
        countEarnings: false,
      });
    } catch (holdErr) {
      // Nothing moved — pull the request back out rather than leave a "pending"
      // row for money that was never actually held.
      await db.from('withdrawal_requests').delete().eq('id', withdrawal.id);
      if (holdErr instanceof wallet.InsufficientFunds) {
        return res.status(400).json({ success: false, message: 'Amount exceeds wallet balance' });
      }
      throw holdErr;
    }

    // The breakdown is echoed back so the app's confirmation screen shows the
    // figures the SERVER actually stored, not the ones it previewed locally — if a
    // rate change ever lands here before the apps are updated, the astrologer still
    // sees the true deduction on the screen that confirms it.
    return res.status(200).json({
      success: true,
      newBalance,
      withdrawal,
      amount: breakdown.gross,
      tdsPercent: breakdown.percent,
      tdsAmount: breakdown.tds,
      netAmount: breakdown.net,
    });
  } catch (err) {
    console.error('POST /vendor/wallet/withdraw error:', err.message, err.details, err.hint);
    // A broken wallet function is our problem, not the astrologer's. Saying
    // "Withdrawal request failed" for it reads as though they did something wrong
    // and invites them to retry a call that cannot succeed. Nothing moved — the
    // hold's own catch already removed the request row — so say so plainly.
    if (err instanceof wallet.WalletFunctionAmbiguous) {
      return res.status(503).json({
        success: false,
        message: 'Withdrawals are temporarily unavailable due to a server issue. Your balance is unchanged — please try again later.',
      });
    }
    return res.status(500).json({ success: false, message: 'Withdrawal request failed' });
  }
});

// GET vendor's own withdrawal request history
app.get('/vendor/wallet/withdrawals', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const token = authHeader.replace('Bearer ', '');
    const decoded = jwt.verify(token, JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const { data, error } = await (supabaseService || supabase)
      .from('withdrawal_requests')
      .select('*')
      .eq('astrologer_id', vendorId)
      .order('requested_at', { ascending: false });
    if (error) throw error;

    return res.status(200).json({ success: true, data: data || [] });
  } catch (err) {
    console.error('GET /vendor/wallet/withdrawals error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch withdrawal history' });
  }
});

// GET vendor's own performance metrics — response time, acceptance rate, repeat-customer rate.
app.get('/vendor/performance', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const token = authHeader.replace('Bearer ', '');
    const decoded = jwt.verify(token, JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const metrics = await computeAstrologerMetrics(supabaseService || supabase, [vendorId]);
    return res.status(200).json({ success: true, data: metrics[vendorId] || null });
  } catch (err) {
    console.error('GET /vendor/performance error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch performance metrics' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// VOICE NOTES — proactive check-ins from an astrologer to a past customer, no active
// session required. Audio is uploaded client-side via the existing /api/upload-image
// endpoint (which also accepts audio/* — see uploadRoutes.js) before calling this.
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/vendor/voice-notes', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const { customerId, audioUrl, durationSeconds } = req.body || {};

    // A voice note needs NO live session, so it was the one channel a blocked
    // astrologer could still use to reach a customer who had cut them off -- the exact
    // thing a block is for. Checked both ways: an astrologer the customer blocked
    // cannot send, and nor can one who blocked the customer themselves.
    if (customerId && await customerModeration.isContactBlocked(vendorId, customerId)) {
      return res.status(403).json({
        success: false,
        code: 'BLOCKED',
        message: 'You cannot send a voice note to this customer.',
      });
    }
    if (!customerId || !audioUrl) {
      return res.status(400).json({ success: false, message: 'customerId and audioUrl are required' });
    }

    const { data: note, error } = await supabaseService
      .from('voice_notes')
      .insert([{
        astrologer_id: vendorId,
        customer_id: customerId,
        audio_url: audioUrl,
        duration_seconds: durationSeconds || null,
      }])
      .select()
      .single();
    if (error) throw error;

    const [{ data: astro }, { data: cust }] = await Promise.all([
      supabaseService.from('astrologers').select('first_name, last_name').eq('id', vendorId).single(),
      supabaseService.from('customers').select('fcm_token').eq('id', customerId).single(),
    ]);
    const astroName = `${astro?.first_name || ''} ${astro?.last_name || ''}`.trim() || 'Your astrologer';

    if (cust?.fcm_token) {
      sendPush(cust.fcm_token, {
        title: `${astroName} sent you a voice note`,
        body: 'Tap to listen — checking in on how you\'re doing.',
        data: { type: 'voice_note', noteId: note.id },
      }).catch((e) => console.error('[voice-notes] push error:', e.message));
    }

    return res.status(200).json({ success: true, data: note });
  } catch (err) {
    console.error('POST /api/vendor/voice-notes error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to send voice note' });
  }
});

// Resolves a bounded set of customer ids to display name + photo — replaces the
// vendor app's session-history screens' direct reads of `customers` (some of
// which had no filter at all, dumping the whole table just to build a lookup
// map). `customers` gets REVOKE ALL with no grant back under hardening_02 since
// it carries every user's PII — see DATABASE_HARDENING_HANDOFF.md §3.1/§3.2.
// Any authenticated caller may resolve any id here (this only returns a display
// name and a public photo URL, not PII), but the request must supply the exact
// ids it wants — this is not a way to enumerate/dump the table.
app.post('/api/customers/names', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);

    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.filter(Boolean))] : [];
    if (!ids.length) return res.status(200).json({ success: true, data: {} });

    const { data, error } = await supabaseService
      .from('customers')
      .select('id, name, profile_image')
      .in('id', ids);
    if (error) throw error;

    const byId = {};
    (data || []).forEach((c) => {
      byId[c.id] = {
        name: c.name || 'Customer',
        profileImage: imageUrl.smallAvatarUrl(c.profile_image || null),
      };
    });
    return res.status(200).json({ success: true, data: byId });
  } catch (err) {
    console.error('POST /api/customers/names error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch customer names' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Vendor's own profile / wallet — replaces the vendor app's direct anon-key reads
// of the astrologers table (bank details, wallet_balance, full profile) so that
// table's anon SELECT grant can be restricted to public-facing columns only.
// See DATABASE_HARDENING_HANDOFF.md §3.1/§3.2, sql/hardening_02_access_control.sql.
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/vendor/profile', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const { data, error } = await supabaseService
      .from('astrologers')
      .select('*')
      .eq('id', vendorId)
      .single();
    if (error) throw error;
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('GET /api/vendor/profile error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch vendor profile' });
  }
});

// SECURITY (2026-08-08): EditProfile.js used to write these columns directly via the
// anon-key Supabase client — sql/hardening_02_access_control.sql's column-level GRANT
// deliberately still allows it (comment: "the vendor app DOES write this table directly...
// EditProfile"), but that meant ANY holder of the public key could rewrite ANY astrologer's
// charge rates (not just their own), since column grants have no row-ownership concept.
// Moving the write here closes that: astroId comes only from the vendor's own JWT.
app.put('/api/vendor/profile', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;
    if (!vendorId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const allowed = [
      'first_name', 'last_name', 'email', 'phone_number', 'gender', 'experience',
      'chat_charge_per_minute', 'call_charge_per_minute', 'video_charge_per_minute',
      // `specialties` (the skills picked at signup) was missing here until
      // 2026-10-03, so EditProfile had no way to offer them: anything the vendor
      // app sent was silently dropped by this whitelist and the astrologer was
      // stuck for good with whatever they chose during registration.
      'languages', 'specialties', 'bio', 'profile_pic_url',
      'bank_account_holder', 'bank_account_number', 'bank_ifsc', 'bank_name', 'upi_id',
    ];
    const body = {};
    for (const k of allowed) if (k in (req.body || {})) body[k] = req.body[k];
    // Strip markup from the text every customer sees (security audit 2026-11-13).
    Object.assign(body, cleanAstrologerProfile(body));

    // astrologers.specialties is uuid[] referencing categories.id. A non-uuid
    // member would make Postgres reject the whole UPDATE, losing every other
    // field in the same save — so bad members are refused up front with a reason
    // instead of taking the rest of the profile down with them.
    if ('specialties' in body) {
      if (!Array.isArray(body.specialties)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SPECIALTIES',
          message: 'Skills must be a list.',
        });
      }
      const specialties = body.specialties.map((s) => String(s));
      if (specialties.some((s) => !isUuid(s))) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_SPECIALTIES',
          message: 'One of the selected skills is not valid. Please re-pick your skills.',
        });
      }
      body.specialties = [...new Set(specialties)];
    }

    if ('email' in body) {
      if (!isValidEmail(body.email)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_EMAIL',
          message: 'Please enter a valid email address, like name@example.com',
        });
      }
      body.email = body.email.trim().toLowerCase();
    }

    // Charges can only be self-set ONCE — after that, only the admin dashboard
    // (PATCH /api/admin/astrologers/:id, unaffected by this lock) or an explicit
    // admin unlock (POST /api/admin/astrologers/:id/unlock-charges) can change
    // them. All three charge fields lock together as a single event.
    const CHARGE_FIELDS = ['chat_charge_per_minute', 'call_charge_per_minute', 'video_charge_per_minute'];
    const touchesCharges = CHARGE_FIELDS.some((f) => f in body);
    let chargesRejected = false;
    if (touchesCharges) {
      const { data: existing, error: readErr } = await supabaseService
        .from('astrologers').select('charges_locked_at').eq('id', vendorId).single();
      if (readErr) throw readErr;
      if (existing?.charges_locked_at) {
        // Already locked — drop the charge fields from this write but still save
        // everything else the vendor sent (e.g. bio/photo edited at the same time).
        CHARGE_FIELDS.forEach((f) => delete body[f]);
        chargesRejected = true;
      } else {
        body.charges_locked_at = new Date().toISOString();
      }
    }

    // Payout destination changes (security audit 2026-11-13). Whoever holds an
    // astrologer's login decides where their earnings are paid, and until now a
    // changed bank account or UPI id took effect silently and immediately. Replacing
    // existing details now (a) holds withdrawals for PAYOUT_CHANGE_HOLD_MS, (b) tells
    // the astrologer at once, so a hijacked account is noticed before money moves, and
    // (c) is shown to the admin on the withdrawals list. Adding details for the FIRST
    // time is not held — every new astrologer does that, and it moves no existing money.
    const PAYOUT_FIELDS = ['bank_account_holder', 'bank_account_number', 'bank_ifsc', 'bank_name', 'upi_id'];
    let payoutReplaced = false;
    if (PAYOUT_FIELDS.some((f) => f in body)) {
      const { data: current } = await supabaseService
        .from('astrologers').select(PAYOUT_FIELDS.join(', ')).eq('id', vendorId).maybeSingle();
      const norm = (v) => String(v ?? '').trim().toUpperCase();
      payoutReplaced = !!current && PAYOUT_FIELDS.some((f) => f in body
        && norm(current[f]) !== '' && norm(current[f]) !== norm(body[f]));
      if (payoutReplaced) body.payout_details_changed_at = new Date().toISOString();
    }

    let { data, error } = await supabaseService
      .from('astrologers').update(body).eq('id', vendorId).select().single();
    if (error && payoutReplaced && isMissingColumnError(error)) {
      // sql/payout_change_guard.sql not applied yet: save the profile anyway.
      delete body.payout_details_changed_at;
      ({ data, error } = await supabaseService
        .from('astrologers').update(body).eq('id', vendorId).select().single());
    }
    if (error) throw error;
    if (payoutReplaced) notifyPayoutDetailsChanged(vendorId);
    return res.status(200).json({ success: true, data, chargesLocked: chargesRejected });
  } catch (err) {
    console.error('PUT /api/vendor/profile error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update vendor profile' });
  }
});

app.get('/api/vendor/wallet', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const { data: astro, error } = await supabaseService
      .from('astrologers')
      .select('wallet_balance, today_earnings, total_earnings, bank_account_holder, bank_account_number, bank_ifsc, bank_name, upi_id')
      .eq('id', vendorId)
      .single();
    if (error) throw error;

    // ONE entry per consultation, not one per billed minute — an astrologer who took a
    // single 10-minute call used to see eight "+Rs25" rows, and with a 20-row cap three
    // calls filled the entire visible history. See src/sessionFolding.js. Fetched in full
    // (bounded) because folding after a cut would split one call across the boundary.
    const { rows: txns } = await pagedSelect(() =>
      supabaseService.from('vendor_wallet_transactions').select('*').eq('vendor_id', vendorId)
        .order('created_at', { ascending: false })
    );

    // Enrich with the real customer name + session type behind each transaction — the raw
    // row only has a generic "Automated chat earning" description and a session_id, which
    // read as vague/untrustworthy to a vendor trying to reconcile "who paid me what and
    // when" (reported 2026-08-08). One batched lookup, not per-row.
    const sessionIds = [...new Set((txns || []).map((t) => t.session_id).filter(Boolean))];
    let sessionMap = {};
    if (sessionIds.length) {
      const { data: sessions } = await supabaseService
        .from('chat_sessions').select('id, caller_id, call_type').in('id', sessionIds);
      const callerIds = [...new Set((sessions || []).map((s) => s.caller_id).filter(Boolean))];
      let nameMap = {};
      if (callerIds.length) {
        const { data: customers } = await supabaseService
          .from('customers').select('id, name').in('id', callerIds);
        (customers || []).forEach((c) => { nameMap[c.id] = c.name || 'Customer'; });
      }
      (sessions || []).forEach((s) => {
        sessionMap[s.id] = { customerName: nameMap[s.caller_id] || 'Customer', callType: s.call_type || null };
      });
    }

    // Gifts (live or profile) never had this resolve — a gift's session_id, when set at
    // all, points at a live_sessions row, not chat_sessions, so the lookup above always
    // missed it and every "Gift: X" row showed no sender name. customer_id
    // (sql/hardening_06_vendor_txn_counterparty.sql) is written directly on the ledger row
    // now and doesn't depend on which table session_id happens to reference — resolve it
    // directly and prefer it over the session-based lookup above.
    const directCustomerIds = [...new Set((txns || []).map((t) => t.customer_id).filter(Boolean))];
    let directNameMap = {};
    if (directCustomerIds.length) {
      const { data: directCustomers } = await supabaseService
        .from('customers').select('id, name').in('id', directCustomerIds);
      (directCustomers || []).forEach((c) => { directNameMap[c.id] = c.name || 'Customer'; });
    }

    // Fold the per-minute rows for one session into a single entry carrying the whole
    // session's span and total, then enrich what is left (gifts, withdrawals, payouts)
    // with the counterparty name as before.
    const foldMap = await sessionFolding.loadSessionMap(supabaseService, txns, 'customer');
    const foldedTxns = sessionFolding.foldBySession(txns, foldMap, (sess) =>
      `${sessionFolding.callTypeLabel(sess.callType)} with ${sess.customerName}`
    ).slice(0, 30);

    const enrichedTxns = foldedTxns.map((t) => ({
      ...t,
      customerName: t.customerName
        || (t.customer_id && directNameMap[t.customer_id])
        || sessionMap[t.session_id]?.customerName
        || null,
      // The session's callType is only backfilled onto a FOLDED row (an actual
      // consultation). An unfolded single (idempotency_key set — see
      // sessionFolding.js) is a one-off credit/debit that merely shares that
      // consultation's session_id — a Dakshina/Shagun share or a free-call payout
      // is not itself "a call", and backfilling callType onto it made the app show
      // a phone icon and "Call with <customer>" for a gift (2026-10-06).
      callType: t.folded ? (t.callType || sessionMap[t.session_id]?.callType || null) : (t.callType || null),
      minutesBilled: t.ticks || null,
    }));

    return res.status(200).json({
      success: true,
      data: { ...astro, transactions: enrichedTxns },
    });
  } catch (err) {
    console.error('GET /api/vendor/wallet error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch vendor wallet' });
  }
});

// What a set of sessions ACTUALLY paid this astrologer, from the ledger.
//
// WHY THIS EXISTS (bug found 2026-10-01). Session History computed its "Earned" column in
// the app as `wallet-clock minutes x per_minute_charge`. Both halves of that are wrong:
// `per_minute_charge` is what the CUSTOMER pays and the astrologer has earned half of it
// since the 50/50 split (subsystem DB), and wall-clock minutes are not billed minutes —
// billing pauses whenever a participant is missing from the session room, and a session can
// run for minutes while charging nothing. On 2026-10-01 eleven chats that paid out exactly
// Rs 0 were each displayed as "3 min / Rs 10/min / Rs 30", so the screen showed Rs 330 of
// earnings that do not exist while the Report screen (which reads this ledger) showed Rs 0.
//
// vendor_wallet_transactions is the only honest source: one row per billed minute, written
// inside the same transaction that debited the customer. So earned = SUM(amount) and
// minutesBilled = COUNT(rows), and a session that was never billed answers 0 rather than a
// plausible-looking number. Never recompute this in a client.
//
// Scoped to the caller's own vendor_id, so an astrologer cannot read anyone else's earnings
// by posting their session ids.
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
app.post('/api/vendor/sessions/earnings', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;
    if (!vendorId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : [])
      .filter((id) => typeof id === 'string' && SESSION_ID_RE.test(id)))].slice(0, 100);
    if (!ids.length) return res.status(200).json({ success: true, data: {} });

    const { data: rows, error } = await supabaseService
      .from('vendor_wallet_transactions')
      .select('session_id, amount, idempotency_key')
      .eq('vendor_id', vendorId)
      .eq('type', 'credit')
      .in('session_id', ids);
    if (error) throw error;

    const data = {};
    for (const id of ids) data[id] = { earned: 0, minutesBilled: 0 };
    for (const row of rows || []) {
      const entry = data[row.session_id];
      if (!entry) continue;
      const key = row.idempotency_key || '';
      // What the CALL earned, not everything money-shaped that ever touched this
      // session_id (2026-10-06). The real per-minute billing INSERT in
      // process_session_billing.sql never sets idempotency_key; a free call's own
      // flat milestone payout ("freecall-payout:<id>") is still part of what the call
      // itself earned. A Dakshina/Shagun tip or a profile/live gift sent afterward
      // ("dakshina:<id>", "gift:<id>") is a voluntary extra from the customer, not the
      // session's earning — a free call that paid out its ₹5 milestone and then
      // received a ₹6 thank-you tip earned ₹5, not ₹11. Anything else with its own
      // idempotency_key (a withdrawal refund, an admin correction, a referral bonus)
      // is equally not this session's earning and is excluded the same way.
      const isGiftOrTip = key.startsWith('dakshina:') || key.startsWith('gift:');
      const isRealEarning = !key || key.startsWith('freecall-payout:');
      if (isGiftOrTip || !isRealEarning) continue;
      entry.earned += Number(row.amount) || 0;
      if (!key) entry.minutesBilled += 1; // only an actual per-minute tick is a "minute"
    }
    for (const id of ids) data[id].earned = Math.round(data[id].earned * 100) / 100;

    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('POST /api/vendor/sessions/earnings error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch session earnings' });
  }
});

// Profile fields a registrant is allowed to set on their own astrologers row.
// Deliberately the exact set the Registration form collects and nothing more —
// every other column is either server-owned (see buildVendorRegistrationRow) or
// admin-owned.
// One email rule for every astrologer write path. Same regex as
// astrologerProfileComplete(): if a value passes here it counts as complete there,
// so an email the server accepted can never silently hide an approved astrologer.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function isValidEmail(v) {
  return typeof v === 'string' && EMAIL_RE.test(v.trim());
}

const VENDOR_REG_TEXT_FIELDS = ['first_name', 'last_name', 'email', 'gender', 'fcm_token'];
const VENDOR_REG_ARRAY_FIELDS = ['languages', 'specialties'];

/**
 * Build the astrologers row for a new registration.
 *
 * This exists because /api/vendor/register used to spread req.body straight into
 * the insert. Every column on the table was therefore settable by whoever was
 * registering: approval_status (register yourself pre-approved, skipping admin
 * review), wallet_balance and total_earnings (credit yourself), the three
 * *_charge_per_minute values (which customers are billed), is_suspended, badge,
 * average_rating. A verified phone number and curl were the only prerequisites.
 *
 * The allow-list drops anything not named. The server-owned block underneath
 * then sets the sensitive columns unconditionally, so they hold even if a future
 * client stops sending them — "the current app happens to send the right values"
 * is not a security property.
 */
function buildVendorRegistrationRow(body, verifiedPhone) {
  const src = body && typeof body === 'object' ? body : {};
  const row = {};

  for (const key of VENDOR_REG_TEXT_FIELDS) {
    const value = src[key];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) row[key] = trimmed.slice(0, 300);
  }
  if (row.email !== undefined) {
    if (isValidEmail(row.email)) row.email = row.email.toLowerCase();
    else delete row.email;
  }

  for (const key of VENDOR_REG_ARRAY_FIELDS) {
    const value = src[key];
    if (!Array.isArray(value)) continue;
    row[key] = value
      .filter((item) => typeof item === 'string' && item.trim())
      .slice(0, 40)
      .map((item) => item.trim().slice(0, 120));
  }

  // Only accept a photo URL our own upload endpoint could have produced. Without
  // the scheme check this is an arbitrary string rendered as an image URL in both
  // apps and the admin dashboard.
  if (typeof src.profile_pic_url === 'string' && /^https:\/\/\S+$/i.test(src.profile_pic_url.trim())) {
    row.profile_pic_url = src.profile_pic_url.trim().slice(0, 1000);
  }

  // Years of experience, clamped to what a human could plausibly claim.
  const experience = Number.parseInt(src.experience, 10);
  row.experience = Number.isFinite(experience) ? Math.min(Math.max(experience, 0), 80) : 0;

  return {
    ...row,
    // From the verified JWT, never the body.
    phone_number: verifiedPhone,

    // ---- server-owned: not settable by the registrant, at any value ----
    approval_status: 'pending',   // nobody approves their own account
    is_suspended: false,
    badge: null,                  // recognition badges are admin-assigned
    wallet_balance: 0,
    total_earnings: 0,
    today_earnings: 0,
    average_rating: 0,
    total_reviews: 0,
    is_live: false,
    is_online: false,
    // Services start off and charges start at zero: the astrologer is hidden
    // everywhere until they set charges (EditProfile) and enable services
    // (HomeScreen), which is what the client was asking for anyway.
    is_available: false,
    is_chat_enabled: false,
    is_call_enabled: false,
    is_video_call_enabled: false,
    chat_charge_per_minute: 0,
    call_charge_per_minute: 0,
    video_charge_per_minute: 0,
    chat_price: 0,
    audio_price: 0,
    video_price: 0,
  };
}

// Vendor registration — replaces the vendor app's direct client-side INSERT into
// astrologers (VerifyOtp.js). The phone number comes from the JWT issued by the
// preceding /api/users/mobile-otp-verify call, not from the request body, so a
// verified-number's identity can't be spoofed. Returns a fresh token carrying the
// real astroId, matching what mobile-otp-verify's own comment already expected
// ("app completes registration next and gets a real token from that step instead").
app.post('/api/vendor/register', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    if (!decoded.phone) {
      return res.status(401).json({ success: false, message: 'Phone verification required' });
    }

    // Tolerant of legacy JWT phone formats — see src/customerLookup.js.
    const existing = await findAstrologerByPhone(supabaseService, decoded.phone, 'id')
      .then((r) => (r ? [r] : []));
    if (existing && existing.length > 0) {
      return res.status(409).json({ success: false, message: 'This number is already registered' });
    }

    // Allow-listed + server-owned. The terms columns are not in the allow-list,
    // so a client-sent terms_accepted_at is dropped here and re-stamped by
    // insertAccountRow from the server's own clock.
    const { data: created, error } = await insertAccountRow(
      'astrologers',
      cleanAstrologerProfile(buildVendorRegistrationRow(req.body, decoded.phone)),
      'signup_form',
    );
    if (error) throw error;

    const token = jwt.sign(
      { id: created.id, userId: created.id, astroId: created.id, phone: decoded.phone, role: 'astrologer' },
      JWT_SECRET,
      { expiresIn: '30d' },
    );

    return res.status(200).json({
      success: true,
      token,
      user: { id: created.id, phoneNumber: decoded.phone, role: 'astrologer' },
    });
  } catch (err) {
    console.error('POST /api/vendor/register error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to complete registration' });
  }
});

// GET customer's own past customers this vendor has actually interacted with — powers the
// vendor's "My Customers" picker for who a voice note can be sent to.
app.get('/vendor/customers', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;

    const { data: sessions, error } = await supabaseService
      .from('chat_sessions')
      .select('caller_id, call_type, started_at, ended_at')
      .eq('vendor_id', vendorId)
      .not('caller_id', 'is', null)
      .order('started_at', { ascending: false });
    if (error) throw error;

    // Dedupe to the most recent session per customer.
    const latestByCustomer = {};
    (sessions || []).forEach((s) => {
      if (!latestByCustomer[s.caller_id]) latestByCustomer[s.caller_id] = s;
    });
    const customerIds = Object.keys(latestByCustomer);
    if (customerIds.length === 0) return res.status(200).json({ success: true, data: [] });

    // `profile_pic_url` is an astrologers column, not a customers one — customers'
    // photo field is `profile_image`. Pre-existing bug (this SELECT would have
    // failed outright with "column does not exist"), fixed in passing while
    // touching adjacent customer-photo-lookup code for the hardening_02 pass.
    const { data: customers } = await supabaseService
      .from('customers').select('id, name, profile_image').in('id', customerIds);
    const byId = {};
    (customers || []).forEach((c) => { byId[c.id] = c; });

    const data = customerIds.map((id) => ({
      id,
      name: byId[id]?.name || 'Customer',
      profileImage: imageUrl.smallAvatarUrl(byId[id]?.profile_image || null),
      lastSessionType: latestByCustomer[id].call_type,
      lastSessionAt: latestByCustomer[id].ended_at || latestByCustomer[id].started_at,
    })).sort((a, b) => new Date(b.lastSessionAt) - new Date(a.lastSessionAt));

    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('GET /vendor/customers error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch customers' });
  }
});

// ── Vendor chat history (WhatsApp-style) ────────────────────────────────────
//
// Built from `chat_messages` directly, not `chat_sessions` — the pairing that
// matters here is sender/receiver, not session_id or room_id (the two apps don't
// even agree on the same room_id shape — see /api/chat/message's callers). This
// also means a brand-new session with a returning customer naturally merges into
// their existing thread: every message either party has ever sent lives in the
// same table, keyed by the same two real ids.
//
// One list endpoint (who has the astrologer talked to, most recent first) and one
// thread endpoint (everything said with ONE customer, oldest first). Both are
// read-only — sending from history is done through the existing voice-note upload
// (POST /api/vendor/voice-notes), never a fresh text message outside a live,
// billed session.
app.get('/api/vendor/chat-threads', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;
    // Interpolated into the .or() below. The id comes from a token we signed, so this
    // is belt-and-braces rather than a live hole — but the cost of being wrong about
    // that is the whole chat_messages table (see src/pgrstFilter.js).
    if (!isUuid(vendorId)) return res.status(400).json({ success: false, message: 'Invalid id' });

    // A recent page, not the whole table — enough to build "who did I last talk
    // to"; a conversation with nothing said in months simply won't be near the
    // top, which is the correct WhatsApp-style behaviour.
    const { data: rows, error } = await supabaseService
      .from('chat_messages')
      .select('id, sender_id, receiver_id, message, created_at')
      .or(`sender_id.eq.${vendorId},receiver_id.eq.${vendorId}`)
      .order('created_at', { ascending: false })
      .limit(3000);
    if (error) throw error;

    // One row per customer: the FIRST one seen per id, since rows are already
    // newest-first — that first sighting is the last message in that thread.
    const byCustomer = {};
    (rows || []).forEach((m) => {
      const otherId = String(m.sender_id) === String(vendorId) ? m.receiver_id : m.sender_id;
      // Skip rows with no receiver (a legacy message predating receiverId always
      // being sent) or a stray message with the astrologer as both parties.
      if (!otherId || String(otherId) === String(vendorId)) return;
      if (!byCustomer[otherId]) {
        byCustomer[otherId] = {
          customerId: otherId,
          lastMessage: m.message,
          lastMessageAt: m.created_at,
          lastMessageFromMe: String(m.sender_id) === String(vendorId),
        };
      }
    });

    const customerIds = Object.keys(byCustomer);
    if (customerIds.length === 0) return res.status(200).json({ success: true, data: [] });

    const { data: customers } = await supabaseService
      .from('customers').select('id, name, profile_image').in('id', customerIds);
    const byId = {};
    (customers || []).forEach((c) => { byId[c.id] = c; });

    const data = customerIds
      .map((id) => ({
        ...byCustomer[id],
        name: byId[id]?.name || 'Customer',
        profileImage: imageUrl.smallAvatarUrl(byId[id]?.profile_image || null),
      }))
      .sort((a, b) => new Date(b.lastMessageAt) - new Date(a.lastMessageAt));

    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('GET /api/vendor/chat-threads error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch chat history' });
  }
});

// Every message ever exchanged between this astrologer and ONE customer, across
// every session/room they've had — a new session's messages land in the same
// table keyed by the same two ids, so they merge into this same thread with no
// extra work. Oldest first, capped at the most recent 1000 messages.
app.get('/api/vendor/chat-threads/:customerId', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const vendorId = decoded.astroId || decoded.vendorId || decoded.id;
    const { customerId } = req.params;
    if (!customerId) return res.status(400).json({ success: false, message: 'customerId is required' });
    // Both ids are interpolated into the .or() logic tree below, so a non-uuid must be
    // refused OUTRIGHT rather than passed through. A `customerId` carrying `)` and `,`
    // closes the and() group it lands in and appends predicates of its own — measured
    // 2026-10-02, a crafted value turned this correctly-scoped query into "every row in
    // chat_messages", on the service-role client that bypasses RLS. See src/pgrstFilter.js.
    if (!isUuid(customerId) || !isUuid(vendorId)) {
      return res.status(400).json({ success: false, message: 'Invalid id' });
    }

    const { data: rows, error } = await supabaseService
      .from('chat_messages')
      .select('id, sender_id, receiver_id, message, created_at, session_id')
      .or(`and(sender_id.eq.${vendorId},receiver_id.eq.${customerId}),and(sender_id.eq.${customerId},receiver_id.eq.${vendorId})`)
      .order('created_at', { ascending: false })
      .limit(1000);
    if (error) throw error;

    const { data: customer } = await supabaseService
      .from('customers').select('id, name, profile_image').eq('id', customerId).maybeSingle();

    return res.status(200).json({
      success: true,
      customer: customer
        ? { id: customer.id, name: customer.name || 'Customer', profileImage: imageUrl.smallAvatarUrl(customer.profile_image || null) }
        : { id: customerId, name: 'Customer', profileImage: null },
      // Reverse back to oldest-first for display — fetched newest-first so the
      // LIMIT keeps the most recent 1000 messages, not the oldest 1000.
      data: (rows || []).reverse().map((m) => ({ ...m, fromMe: String(m.sender_id) === String(vendorId) })),
    });
  } catch (err) {
    console.error('GET /api/vendor/chat-threads/:customerId error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch chat history' });
  }
});

// ── Customer chat history ───────────────────────────────────────────────────
//
// The customer-side mirror of /api/vendor/chat-threads above, built the same way:
// from `chat_messages` keyed by sender/receiver rather than session_id, so every
// session the customer has ever had with one astrologer merges into a single
// thread. Alongside it, the free welcome chat, which lives in its own table
// (sql/free_bot_chat_messages.sql) because the bot has no astrologers row and
// therefore no participant uuid to key `chat_messages` on.
//
// Every endpoint below refuses an ASTROLOGER token outright instead of letting
// resolveCustomerFromReq find a customer row by phone. One phone number can be
// both a customer and an astrologer — the store-reviewer account 9999999999 is
// exactly that — and resolveCustomerFromReq works by phone, so a vendor token
// would otherwise be served the private transcripts of the customer who shares
// the number. Same trap, same fix, as GET /api/requests/:kind/:id/status.

/** null when the caller is a customer; an error string otherwise. */
function astrologerTokenRefusal(req) {
  const authToken = (req.headers.authorization || '').split(' ')[1];
  let decoded = null;
  try { decoded = authToken ? jwt.verify(authToken, process.env.JWT_SECRET) : null; } catch (_) { decoded = null; }
  if (!decoded) return 'unauthenticated';
  if (decoded.role === 'astrologer' || decoded.astroId || decoded.vendorId) return 'astrologer';
  return null;
}

// A photo column can legitimately hold a base64 data URI on legacy rows (see
// formatAstrologer) — those must not be shipped inside a list payload.
const httpPhotoOnly = (url) => (typeof url === 'string' && url.startsWith('http') ? url : null);

app.get('/api/customer/chat-threads', async (req, res) => {
  try {
    const refusal = astrologerTokenRefusal(req);
    if (refusal) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });
    // Interpolated into the .or() logic tree below. The id comes from our own
    // reconciliation, not the request body, so this is belt-and-braces — but the
    // cost of being wrong is the whole chat_messages table (src/pgrstFilter.js).
    if (!isUuid(customer.id)) return res.status(400).json({ success: false, message: 'Invalid id' });

    const [{ data: rows, error }, { data: freeRows }] = await Promise.all([
      supabaseService
        .from('chat_messages')
        .select('id, sender_id, receiver_id, message, created_at')
        .or(`sender_id.eq.${customer.id},receiver_id.eq.${customer.id}`)
        .order('created_at', { ascending: false })
        .limit(3000),
      // The free chat is one merged thread regardless of how many times it was
      // granted, so only its newest message is needed for the list row.
      supabaseService
        .from('free_bot_chat_messages')
        .select('message, created_at, sender')
        .eq('customer_id', customer.id)
        .order('created_at', { ascending: false })
        .limit(1),
    ]);
    if (error) throw error;

    // One row per astrologer: the FIRST sighting of each id, since rows are already
    // newest-first — that first sighting is the last message in that thread.
    const byAstrologer = {};
    (rows || []).forEach((m) => {
      const otherId = String(m.sender_id) === String(customer.id) ? m.receiver_id : m.sender_id;
      if (!otherId || String(otherId) === String(customer.id)) return;
      if (!byAstrologer[otherId]) {
        byAstrologer[otherId] = {
          astrologerId: otherId,
          lastMessage: m.message,
          lastMessageAt: m.created_at,
          lastMessageFromMe: String(m.sender_id) === String(customer.id),
        };
      }
    });

    const astroIds = Object.keys(byAstrologer);
    let threads = [];
    if (astroIds.length) {
      const { data: astrologers } = await supabaseService
        .from('astrologers').select('id, first_name, last_name, profile_pic_url').in('id', astroIds);
      const byId = {};
      (astrologers || []).forEach((a) => { byId[a.id] = a; });
      threads = astroIds.map((id) => {
        const a = byId[id];
        const name = a ? `${a.first_name || ''} ${a.last_name || ''}`.trim() : '';
        return {
          ...byAstrologer[id],
          kind: 'astrologer',
          name: name || 'Astrologer',
          profileImage: imageUrl.avatarUrl(httpPhotoOnly(a?.profile_pic_url)),
        };
      });
    }

    // The free chat is returned as a thread of its own, flagged so the app can
    // label it rather than having to recognise a magic id. The app supplies its
    // own title ("Free Chat") and icon — no persona name is stored, because the
    // admin can change the persona at any time and a stale name would be worse
    // than none.
    if (freeRows && freeRows.length) {
      threads.push({
        kind: 'free_chat',
        astrologerId: 'free_chat',
        name: null,
        profileImage: null,
        lastMessage: freeRows[0].message,
        lastMessageAt: freeRows[0].created_at,
        lastMessageFromMe: freeRows[0].sender === 'customer',
      });
    }

    threads.sort((a, b) => new Date(b.lastMessageAt) - new Date(a.lastMessageAt));
    return res.status(200).json({ success: true, data: threads });
  } catch (err) {
    console.error('GET /api/customer/chat-threads error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch chat history' });
  }
});

// Every message ever exchanged between this customer and ONE astrologer, across
// every session they have had. Oldest first, capped at the most recent 1000.
app.get('/api/customer/chat-threads/:astrologerId', async (req, res) => {
  try {
    const refusal = astrologerTokenRefusal(req);
    if (refusal) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { astrologerId } = req.params;
    // Both ids land in the .or() logic tree below, so a non-uuid is refused
    // OUTRIGHT rather than sanitised: a value carrying `)` and `,` closes the
    // and() group it sits in and appends predicates of its own, which turns this
    // correctly-scoped query into "every row in chat_messages" on the
    // service-role client that bypasses RLS. See src/pgrstFilter.js.
    if (!isUuid(astrologerId) || !isUuid(customer.id)) {
      return res.status(400).json({ success: false, message: 'Invalid id' });
    }

    const { data: rows, error } = await supabaseService
      .from('chat_messages')
      .select('id, sender_id, receiver_id, message, created_at, session_id')
      .or(`and(sender_id.eq.${customer.id},receiver_id.eq.${astrologerId}),and(sender_id.eq.${astrologerId},receiver_id.eq.${customer.id})`)
      .order('created_at', { ascending: false })
      .limit(1000);
    if (error) throw error;

    const { data: astrologer } = await supabaseService
      .from('astrologers').select('id, first_name, last_name, profile_pic_url')
      .eq('id', astrologerId).maybeSingle();
    const name = astrologer
      ? `${astrologer.first_name || ''} ${astrologer.last_name || ''}`.trim()
      : '';

    return res.status(200).json({
      success: true,
      astrologer: {
        id: astrologerId,
        name: name || 'Astrologer',
        profileImage: imageUrl.avatarUrl(httpPhotoOnly(astrologer?.profile_pic_url)),
      },
      // Fetched newest-first so the LIMIT keeps the most recent 1000, then
      // reversed back to oldest-first for display.
      data: (rows || []).reverse().map((m) => ({
        id: m.id,
        message: m.message,
        created_at: m.created_at,
        fromMe: String(m.sender_id) === String(customer.id),
      })),
    });
  } catch (err) {
    console.error('GET /api/customer/chat-threads/:astrologerId error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch chat history' });
  }
});

// The free welcome chat's transcript, in the same message shape as the astrologer
// thread above so one screen renders both.
app.get('/api/customer/free-chat-thread', async (req, res) => {
  try {
    const refusal = astrologerTokenRefusal(req);
    if (refusal) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { data, error } = await supabaseService
      .from('free_bot_chat_messages')
      .select('id, sender, message, created_at')
      .eq('customer_id', customer.id)
      .order('created_at', { ascending: true })
      .limit(1000);
    // A missing table (migration not applied) degrades to an empty transcript
    // rather than a 500. PostgREST reports it as PGRST205, not 42P01.
    if (error) {
      if (['PGRST205', '42P01'].includes(String(error.code || ''))) {
        return res.status(200).json({ success: true, data: [] });
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      data: (data || []).map((m) => ({
        id: m.id,
        message: m.message,
        created_at: m.created_at,
        fromMe: m.sender === 'customer',
      })),
    });
  } catch (err) {
    console.error('GET /api/customer/free-chat-thread error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch chat history' });
  }
});

// Saves the free chat's transcript so it can be read back in Chat History.
//
// The app posts the WHOLE accumulated transcript after each message, not one
// append per message, so a request lost to a flaky connection self-heals on the
// next one instead of leaving a hole in the middle of the conversation. That is
// only safe because (customer_id, client_id) is UNIQUE and this insert ignores
// duplicates — see sql/free_bot_chat_messages.sql for why client_id must carry
// the chat id as well as the per-chat message index.
//
// Best-effort by design: the chat itself must never fail or stall over history
// bookkeeping, so the app fires this without awaiting it.
app.post('/api/free-bot-chat/messages', async (req, res) => {
  try {
    const refusal = astrologerTokenRefusal(req);
    if (refusal) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const customer = await resolveCustomerFromReq(req);
    if (!customer?.id) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { chatId, messages } = req.body || {};
    if (!chatId || typeof chatId !== 'string' || !Array.isArray(messages)) {
      return res.status(400).json({ success: false, message: 'chatId and messages are required' });
    }

    // Caps, because this is client-supplied: a free chat is 5 minutes of typing,
    // so anything beyond these is not a real transcript.
    const rows = messages
      .slice(0, 200)
      .filter((m) => m && typeof m.message === 'string' && m.message.trim()
        && (m.sender === 'customer' || m.sender === 'bot')
        && (typeof m.clientId === 'string' || typeof m.id === 'string'))
      .map((m) => ({
        customer_id: customer.id,
        chat_id: String(chatId).slice(0, 100),
        client_id: `${String(chatId).slice(0, 100)}:${String(m.clientId || m.id).slice(0, 60)}`,
        sender: m.sender,
        message: m.message.slice(0, 2000),
        // The client's own timestamp keeps the transcript in the order it was
        // actually said; a server stamp would collapse a re-post of ten messages
        // into one instant.
        created_at: m.created_at && !Number.isNaN(Date.parse(m.created_at))
          ? new Date(m.created_at).toISOString()
          : new Date().toISOString(),
      }));

    if (!rows.length) return res.status(200).json({ success: true, saved: 0 });

    const { error } = await supabaseService
      .from('free_bot_chat_messages')
      .upsert(rows, { onConflict: 'customer_id,client_id', ignoreDuplicates: true });
    if (error) {
      if (['PGRST205', '42P01'].includes(String(error.code || ''))) {
        return res.status(200).json({ success: true, saved: 0 });
      }
      throw error;
    }

    return res.status(200).json({ success: true, saved: rows.length });
  } catch (err) {
    console.error('POST /api/free-bot-chat/messages error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not save chat history' });
  }
});

// GET the current customer's received voice notes.
app.get('/api/customer/voice-notes', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const { data: notes, error } = await supabase
      .from('voice_notes')
      .select('*')
      .eq('customer_id', customer.id)
      .order('created_at', { ascending: false });
    if (error) throw error;

    const astroIds = [...new Set((notes || []).map((n) => n.astrologer_id))];
    const { data: astros } = astroIds.length
      ? await supabase.from('astrologers').select('id, first_name, last_name, profile_pic_url').in('id', astroIds)
      : { data: [] };
    const byId = {};
    (astros || []).forEach((a) => { byId[a.id] = a; });

    const data = (notes || []).map((n) => ({
      ...n,
      astrologerName: `${byId[n.astrologer_id]?.first_name || ''} ${byId[n.astrologer_id]?.last_name || ''}`.trim() || 'Astrologer',
      astrologerImage: imageUrl.avatarUrl(byId[n.astrologer_id]?.profile_pic_url) || null,
    }));

    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('GET /api/customer/voice-notes error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch voice notes' });
  }
});

app.post('/api/customer/voice-notes/:id/listened', async (req, res) => {
  try {
    const customer = await resolveCustomerFromReq(req);
    if (!customer) return res.status(401).json({ success: false, message: 'Unauthorized' });

    await supabaseService
      .from('voice_notes')
      .update({ listened_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('customer_id', customer.id);

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('POST /api/customer/voice-notes/:id/listened error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// LIVE STREAMING + GIFTS
// ─────────────────────────────────────────────────────────────────────────────
const GIFT_VENDOR_SHARE = 0.5; // astrologer gets 50%, platform keeps 50%

// Gift catalog (active) — used by the customer GiftModal.
app.get('/api/gifts', async (req, res) => {
  try {
    const payload = await contentCache.get('gifts:all', async () => {
      const { data, error } = await supabase
        .from('gifts').select('*').eq('is_active', true).order('sort_order', { ascending: true });
      if (error) throw error;
      return {
        data: (data || []).map((g) => ({ _id: g.id, name: g.name, price: g.price, image: imageUrl.iconUrl(g.image) })),
      };
    });
    return res.status(200).json(payload);
  } catch (err) {
    noteReadFailure('gifts', err);
    return res.status(200).json({ data: [] });
  }
});

// Astrologers currently broadcasting — customer Live list + Home strip.
app.get('/api/live/active', async (req, res) => {
  try {
    const { data: sessions, error } = await supabase
      .from('live_sessions').select('*').eq('is_active', true).order('started_at', { ascending: false });
    if (error) throw error;
    if (!sessions || sessions.length === 0) return res.status(200).json({ data: [] });

    const astroIds = sessions.map((s) => s.astrologer_id);
    const { data: astros } = await supabase.from('astrologers').select('*').in('id', astroIds);
    const categoryMap = await buildCategoryMap();
    const byId = {};
    // Same eligibility gate as every other customer-facing list — a suspended or
    // never-approved astrologer must not appear here even if their live_sessions row
    // is still (incorrectly, or from before they were suspended) marked active.
    const liveVisible = (astros || []).filter(astrologerVisibleToCustomers);
    const liveDeviceSet = await vendorDevices.buildDeviceMap(liveVisible.map((a) => a.id));
    liveVisible.forEach((a, i) => { byId[a.id] = formatAstrologer(a, i, categoryMap, {}, liveDeviceSet); });

    const data = sessions
      .filter((s) => byId[s.astrologer_id])
      .map((s) => ({
        ...byId[s.astrologer_id],
        sessionId: s.id,
        title: s.title || 'Live now',
        viewerCount: s.viewer_count || 0,
        isLive: true,
        isPaused: s.is_paused === true,
      }));
    return res.status(200).json({ data });
  } catch (err) {
    noteReadFailure('live-active', err);
    return res.status(200).json({ data: [] });
  }
});

// Vendor starts broadcasting.
// SECURITY (fixed 2026-08-08): had zero auth — astrologerId came straight from the body, so
// anyone could start (or repeatedly restart) a "live" broadcast impersonating any astrologer.
// astroId is now taken only from the vendor's own JWT, never from the request body.
app.post('/api/live/start', async (req, res) => {
  try {
    const astrologerId = await resolveVendorIdFromReq(req);
    if (!astrologerId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    // A suspended or not-yet-approved astrologer must not be able to broadcast at all —
    // resolveVendorIdFromReq only proves the JWT belongs to this astrologer, it says
    // nothing about their approval/suspension state.
    const { data: astroRow } = await supabaseService
      .from('astrologers')
      .select('approval_status, is_suspended')
      .eq('id', astrologerId)
      .single();
    if (!astroRow || astroRow.approval_status !== 'approved' || astroRow.is_suspended === true) {
      return res.status(403).json({ success: false, message: 'Your account is not eligible to go live.' });
    }

    // Optional: an astrologer who writes nothing goes live exactly as before.
    let title = liveExtras.liveTitle((req.body || {}).title);
    // GO LIVE sends no title; a live scheduled for around now keeps the title its
    // followers were told.
    if (title === 'Live now') title = (await liveExtras.scheduledTitle(astrologerId)) || title;
    // Close any stale active session for this astrologer first.
    await supabaseService.from('live_sessions')
      .update({ is_active: false, ended_at: new Date().toISOString() })
      .eq('astrologer_id', astrologerId).eq('is_active', true);

    const { data, error } = await supabaseService.from('live_sessions')
      .insert([{ astrologer_id: astrologerId, title: title || 'Live now', is_active: true }])
      .select().single();
    if (error) throw error;
    await supabaseService.from('astrologers').update({ is_live: true }).eq('id', astrologerId);
    // Followers (and, within limits, all customers) hear about it. Not awaited.
    liveExtras.onLiveStarted({ astrologerId, sessionId: data.id, title: data.title });
    return res.status(200).json({ success: true, sessionId: data.id });
  } catch (err) {
    console.error('POST /api/live/start error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to start live' });
  }
});

// End a broadcast (vendor End Live, or admin force-stop reuses this logic).
async function endLiveSession(sessionId, reason) {
  const { data: sess } = await supabaseService.from('live_sessions')
    .select('astrologer_id').eq('id', sessionId).single();
  await supabaseService.from('live_sessions')
    .update({ is_active: false, ended_at: new Date().toISOString() }).eq('id', sessionId);
  if (sess?.astrologer_id) {
    await supabaseService.from('astrologers').update({ is_live: false }).eq('id', sess.astrologer_id);
    // Same "just freed up" hook used on session end / stale-request timeout — an astrologer
    // ending their broadcast is another moment busyStatus flips back to free.
    notifyWaitlistIfFree(supabaseService, sendPush, sess.astrologer_id).catch((e) =>
      console.error('[live] notifyWaitlistIfFree error:', e.message));
  }
  io.to('live_' + sessionId).emit('live_ended', { sessionId, reason: reason || 'ended' });
  liveExtras.onLiveEnded(sessionId);
  // The astrologer's app shows an ongoing "you are live" notification; if it was in the
  // background when the stream ended (admin force-stop, host-lost sweep) nothing else
  // would clear it. Best-effort — must never affect ending the stream.
  if (sess?.astrologer_id) {
    vendorDevices.pushTargetFor(sess.astrologer_id)
      .then((astro) => (astro && astro.fcm_token
        ? sendPush(astro.fcm_token, { data: { type: 'session_ended', sessionId: String(sessionId) } })
        : null))
      .catch((e) => console.error('[live] session_ended push error:', e.message));
  }
}

// A broadcast whose host has vanished (app crashed, phone died, process killed) used to stay
// "live" forever: nothing ever marked it ended, so customers kept seeing a dead stream and
// the astrologer showed as busy until they happened to start another one. The host's socket
// carries socket.data.liveHostOf (set in live_join); if no such socket has been in the room
// for LIVE_HOST_LOST_MS the stream is ended. Five minutes matches the chat/call background
// allowance, so an astrologer who switches apps or loses signal briefly is not cut.
const LIVE_HOST_LOST_MS = 5 * 60 * 1000;
const liveHostLostSince = new Map(); // live session id -> ms first seen without a host
async function sweepLiveSessions() {
  try {
    const { data: lives } = await supabaseService
      .from('live_sessions').select('id').eq('is_active', true);
    const activeIds = new Set();
    for (const l of lives || []) {
      activeIds.add(l.id);
      const sockets = await io.in('live_' + l.id).fetchSockets();
      if (sockets.some((s) => s.data && s.data.liveHostOf === l.id)) {
        liveHostLostSince.delete(l.id);
        continue;
      }
      const since = liveHostLostSince.get(l.id);
      if (!since) { liveHostLostSince.set(l.id, Date.now()); continue; }
      if (Date.now() - since >= LIVE_HOST_LOST_MS) {
        liveHostLostSince.delete(l.id);
        console.warn(`[live] Host of ${l.id} gone for ${Math.round(LIVE_HOST_LOST_MS / 1000)}s — ending stream.`);
        await endLiveSession(l.id, 'broadcaster_lost');
      }
    }
    for (const id of [...liveHostLostSince.keys()]) {
      if (!activeIds.has(id)) liveHostLostSince.delete(id);
    }
  } catch (e) {
    console.error('[live] sweep error:', e.message);
  }
}
// LIVE_SWEEP=off silences this for a second instance pointed at the same database (a local
// run against production data): it would see every real host as "gone" — their sockets are
// connected to the real server — and end their live streams after five minutes. Exactly one
// instance, the production one, may run this.
if (process.env.LIVE_SWEEP !== 'off') {
  setInterval(sweepLiveSessions, 30 * 1000).unref?.();
} else {
  console.log('[live] sweep disabled (LIVE_SWEEP=off)');
}

// SECURITY (fixed 2026-08-08): had zero auth — anyone who read a sessionId off the public
// GET /api/live/active list could force-end any astrologer's broadcast on demand. Now
// requires the vendor's own JWT and checks the session actually belongs to that vendor.
// Admin force-stop bypasses this route entirely (calls endLiveSession() directly via
// app.locals.endLiveSession — see adminRoutes.js), so admin behavior is unaffected.
app.post('/api/live/:id/end', async (req, res) => {
  try {
    const astroId = await resolveVendorIdFromReq(req);
    if (!astroId) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const { data: sess } = await supabaseService
      .from('live_sessions')
      .select('astrologer_id')
      .eq('id', req.params.id)
      .single();
    if (!sess || sess.astrologer_id !== astroId) {
      return res.status(403).json({ success: false, message: 'Not your broadcast' });
    }
    await endLiveSession(req.params.id, 'broadcaster_ended');
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('POST /api/live/:id/end error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to end live' });
  }
});

// Customer sends a gift (live or profile). Money: customer wallet → astrologer wallet
// (50%); the rest is platform revenue, recorded in gift_transactions.
app.post('/api/gift/send', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const decoded = jwt.verify(authHeader.replace('Bearer ', ''), JWT_SECRET);
    const userId = decoded.userId || decoded._id || decoded.id;

    const { astrologerId, giftId, context, sessionId, clientRequestId } = req.body || {};
    if (!astrologerId || !giftId) {
      return res.status(400).json({ success: false, message: 'astrologerId and giftId required' });
    }

    // Resolve real customer row.
    //
    // `name` is selected here specifically for the live gift toast below. It used
    // to read the sender's name off the JWT (`decoded.name`), but the customer
    // token is signed as { id, userId, phone, role } — there is no name claim in
    // it at all, so that was undefined on EVERY request and the toast always
    // rendered the "Someone" fallback. Reading it from the row is also the right
    // source on principle: it's the authoritative name, and unlike a
    // client-supplied one it can't be spoofed into someone else's credit.
    let customer = null;
    if (decoded.phone) {
      // Tolerant of legacy JWT phone formats — see src/customerLookup.js.
      customer = await findCustomerByPhone(supabase, decoded.phone, 'id, name, wallet_balance');
    }
    if (!customer && String(userId).includes('-')) {
      const { data } = await supabase.from('customers').select('id, name, wallet_balance').eq('id', userId).single();
      if (data) customer = data;
    }
    if (!customer) return res.status(400).json({ success: false, message: 'Customer not found' });

    // Gift price
    const { data: gift, error: giftErr } = await supabase.from('gifts').select('*').eq('id', giftId).single();
    if (giftErr || !gift) return res.status(400).json({ success: false, message: 'Gift not found' });
    const amount = Number(gift.price) || 0;

    // Which balance pays. iOS must send 'coins': live gifting is a one-to-many digital
    // experience, which App Store Guideline 3.1.1 requires to go through In-App Purchase.
    // Android and every existing build send nothing and keep paying in rupees, so the
    // default must stay 'wallet'. 1 coin == 1 rupee of gift price.
    //
    // The ASTROLOGER is credited in rupees either way — they have no coin balance and must
    // never have one, since coins cannot be withdrawn. See transfer_coins_to_vendor.
    const payWithCoins = (req.body?.payWith || 'wallet') === 'coins';

    // Read lazily and only on the coin path, so the rupee path is unaffected before
    // sql/coin_schema.sql is applied. readSpendableBalance never throws.
    let balance;
    if (payWithCoins) {
      const coinRead = await coins.readSpendableBalance(customer.id);
      if (!coinRead.ok) {
        console.error('POST /api/gift/send coin balance unavailable:', coinRead.reason);
        return res.status(503).json({
          success: false,
          message: 'Gifting is temporarily unavailable. You have not been charged.',
        });
      }
      balance = coinRead.balance;
    } else {
      balance = Number(customer.wallet_balance) || 0;
    }
    if (balance < amount) {
      return res.status(400).json({
        success: false,
        message: payWithCoins ? 'Not enough coins' : 'Insufficient balance',
      });
    }

    // Round to PAISE (2 decimals), not to the nearest whole rupee. Math.round(amount *
    // GIFT_VENDOR_SHARE) used to round to an integer — a Rs21 gift split 10.5/10.5 became
    // Math.round(10.5) = 11 for the astrologer and a shorted Rs10 for the platform, instead
    // of Rs10.50 each. Same rounding convention as the 50/50 session-billing split
    // (sql/process_session_billing.sql's `ROUND(v_charge * 0.5, 2)`) — the astrologer's
    // half rounds, the platform takes the exact remainder, so the two always sum to
    // exactly what the customer paid.
    const vendorCredit = Math.round(amount * GIFT_VENDOR_SHARE * 100) / 100;
    const platformCut = amount - vendorCredit;

    // 1+2. Debit the customer and credit the astrologer as one transaction.
    // Previously these were four separate statements, so a failure between them
    // could take money from the customer and never credit the astrologer — or
    // credit the astrologer for a debit that never landed.
    // SECURITY (fixed 2026-08-14 — money/billing audit): the idempotency key used to embed
    // Date.now(), which is unique on every call by construction — defeating the whole point
    // of an idempotency key (wallet.js's own doc comment warns against exactly this: "never a
    // random value"). A double-tap or network-layer retry of the same "send gift" action
    // generated a fresh key each time and was charged twice. Newer app builds send a stable
    // clientRequestId (one per tap, reused across any retry of that tap) which is used
    // directly. Older, not-yet-updated clients that don't send one fall back to a 5-second
    // time bucket instead of a raw timestamp — still lets a user send the same gift again
    // deliberately a few seconds later, but collapses a rapid double-tap/retry into one charge.
    const giftIdempotencyKey = clientRequestId
      ? `gift:${customer.id}:${giftId}:${clientRequestId}`
      : `gift:${customer.id}:${giftId}:${Math.floor(Date.now() / 5000)}`;

    let giftBalances;
    try {
      if (payWithCoins) {
        // Coins out of the customer, RUPEES into the astrologer — both legs inside one
        // plpgsql function so they cannot come apart, exactly as the rupee path does.
        const r = await coins.transferCoinsToVendor(customer.id, astrologerId, amount, {
          vendorAmount: vendorCredit,
          description: `Gift: ${gift.name}`,
          sessionId: sessionId || null,
          idempotencyKey: giftIdempotencyKey,
        });
        // Normalised to the rupee path's shape so everything downstream is identical.
        giftBalances = { customerBalance: r.coinBalance, vendorBalance: r.vendorBalance };
      } else {
        giftBalances = await wallet.transferCustomerToVendor(customer.id, astrologerId, amount, {
          vendorAmount: vendorCredit,
          description: `Gift: ${gift.name}`,
          sessionId: sessionId || null,
          idempotencyKey: giftIdempotencyKey,
        });
      }
    } catch (giftErr2) {
      if (giftErr2 instanceof coins.InsufficientCoins) {
        return res.status(400).json({ success: false, message: 'Not enough coins' });
      }
      if (giftErr2.code === 'COIN_FN_UNAVAILABLE') {
        console.error('POST /api/gift/send coin schema missing:', giftErr2.message);
        return res.status(503).json({
          success: false,
          message: 'Gifting is temporarily unavailable. You have not been charged.',
        });
      }
      if (giftErr2 instanceof wallet.InsufficientFunds) {
        return res.status(400).json({ success: false, message: 'Insufficient balance' });
      }
      throw giftErr2;
    }

    // 3. Record the gift (platform_cut = platform revenue)
    await supabaseService.from('gift_transactions').insert([{
      sender_id: customer.id, astrologer_id: astrologerId, gift_id: giftId, gift_name: gift.name,
      amount, vendor_credit: vendorCredit, platform_cut: platformCut,
      context: context || 'profile', session_id: sessionId || null,
    }]);

    // 3b. Credit the platform's half to admin_wallet (2026-09-30).
    // Until now `platformCut` was only ever written to gift_transactions, so the
    // astrologer got their 50% but the platform's 50% never reached admin_wallet —
    // the balance the admin dashboard reports was missing ALL gift revenue. Reports
    // (astroRoutes.js) and the ₹1 free services (freeServicesRoutes.js) have always
    // credited it; gifts were the one money path that did not.
    //
    // Log-only, exactly like those two: the customer has already been debited and the
    // astrologer already paid by this point, so a ledger failure must not fail the gift
    // (and must not be retried, or the astrologer would be paid twice).
    //
    // Recorded in rupees for a COIN gift as well, because 1 coin == ₹1 of catalogue
    // price and nothing is credited when coins are bought — see coinRoutes.js. No
    // double count.
    //
    // The key is derived from giftIdempotencyKey, so it is stable across a retry of
    // the same tap and different for a deliberate second gift — the same guarantee
    // the customer debit itself has.
    if (platformCut > 0) {
      try {
        await wallet.adjustAdminWallet(platformCut, {
          description: `Platform share (50%) of gift: ${gift.name}`,
          serviceKey: 'gift',
          customerId: customer.id,
          idempotencyKey: `${giftIdempotencyKey}:admin`,
        });
      } catch (adminErr) {
        console.error(
          `POST /api/gift/send admin ledger credit failed (customer already charged, astrologer already paid): ${adminErr.message}`
        );
      }
    }

    // 4. If live, bump the session total and broadcast a gift toast
    if (context === 'live' && sessionId) {
      const { data: ls } = await supabaseService.from('live_sessions').select('total_gift_amount').eq('id', sessionId).single();
      await supabaseService.from('live_sessions')
        .update({ total_gift_amount: (Number(ls?.total_gift_amount) || 0) + amount }).eq('id', sessionId);
      // The viewer/broadcaster feeds render this as "<name> sent <gift> (₹N)",
      // and both already fall back to their own localized "Someone" when `name`
      // is blank — so send the real name and let a genuinely nameless account
      // (profile never filled in) hit that fallback, rather than sending the
      // literal English word "Someone" to a Hindi viewer.
      const senderName = (customer.name || '').trim() || null;
      io.to('live_' + sessionId).emit('live_gift', {
        sessionId, giftName: gift.name, amount, name: senderName,
      });
    }

    return res.status(200).json({ success: true, newBalance: giftBalances.customerBalance });
  } catch (err) {
    console.error('POST /api/gift/send error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to send gift' });
  }
});

// Expose for admin force-stop (used in adminRoutes via app.locals)
app.locals.endLiveSession = endLiveSession;

// Live Aarti / Pooja channel poller (src/liveAarti.js). Exposed on app.locals
// so the admin "refresh now" route can trigger a poll without importing the
// instance — same pattern as endLiveSession above.
const liveAartiPoller = createLiveAartiPoller(supabaseService);
app.locals.pollLiveAarti = () => liveAartiPoller.pollOnce();

// Catch-all Express error handler — must be registered last, after every route.
// Routes that already catch their own errors (most do, via try/catch + res.status(500))
// never reach this; it exists for anything that throws/rejects outside those blocks.
app.use((err, req, res, next) => {
  logError('express', err, { method: req.method, url: req.originalUrl });
  if (res.headersSent) return next(err);

  // A BODY-PARSER REJECTION IS NOT A SERVER FAULT, and saying 500 to the app makes
  // it unfixable from the user's side: "something went wrong, try again" for a
  // photo that will never fit, however many times they retry. express.json()
  // rejects before any route runs, so the route's own 413 can never be reached —
  // this is the only place that can tell the difference. Found while testing
  // POST /api/chat/image with an oversized photo (12 MB against the 10 MB limit),
  // but it applies to every endpoint that takes a base64 payload.
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, code: 'PAYLOAD_TOO_LARGE', message: 'That file is too large.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, code: 'BAD_JSON', message: 'Malformed request.' });
  }

  res.status(500).json({ success: false, message: 'Internal server error' });
});

server.listen(PORT, () => {
  console.log(`🚀 Astrowani backend server is running on http://localhost:${PORT}`);

  // ENABLE_SESSION_MANAGER must be exactly 'true' for the background loops below to
  // start. Those loops write to the shared database the moment they start —
  // checkEarningsResets() zeroes today_earnings across every astrologer, and
  // markStaleRequestsMissed() flips pending requests to 'missed'. Running a local
  // instance against production credentials to test an endpoint would otherwise
  // silently corrupt live data — which is exactly what happened once, on a local boot
  // with nothing set either way.
  //
  // This is deliberately an opt-IN, not the opt-out DISABLE_SESSION_MANAGER=1 it
  // replaces: that flag defaulted to running the billing worker unless someone
  // remembered to set it, which is precisely the failure mode above. A forgotten or
  // missing var must be the SAFE direction, so nothing in `.env.example` sets this —
  // production sets it explicitly (see the "Set backend env keys" GitHub Action).
  // One Realtime subscription for the whole system, rebroadcast over Socket.io,
  // replacing the four per-user subscriptions the customer app used to open.
  // Starts regardless of DISABLE_SESSION_MANAGER below: this is read-only — it
  // observes changes and emits socket events, and never writes to the database.
  // See src/astrologerFanout.js.
  startAstrologerFanout({
    io,
    supabaseUrl: SUPABASE_URL,
    supabaseKey: process.env.SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY,
    onChange: () => astrologerListCache.invalidate('astrologers:'),
  });

  // Same fanout pattern applied to the three other tables the 2026-08-13 perf
  // audit found still using the old per-client unfiltered-subscription anti-
  // pattern (finding G2) — see src/tableFanout.js. Each app-side hook
  // (useBlogListSync / useLiveListSync / useRemedyListSync) listens for the
  // matching event on the shared socket instead of opening its own Supabase
  // Realtime channel.
  const fanoutKey = process.env.SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;
  startTableFanout({
    io, supabaseUrl: SUPABASE_URL, supabaseKey: fanoutKey,
    table: 'blogs', eventName: 'blogs_changed',
    // No onChange here — GET /api/blogs is a direct paginated Supabase query,
    // never wrapped in contentCache (unlike remedies/gifts/astro-services), so
    // there is nothing to invalidate. The socket event alone is what matters:
    // it tells BlogList.js/Home.js to refetch.
  });
  startTableFanout({
    io, supabaseUrl: SUPABASE_URL, supabaseKey: fanoutKey,
    table: 'live_sessions', eventName: 'live_sessions_changed',
    onChange: () => astrologerListCache.invalidate('astrologers:live'),
  });
  startTableFanout({
    io, supabaseUrl: SUPABASE_URL, supabaseKey: fanoutKey,
    table: 'remedy_items', eventName: 'remedy_items_changed',
    onChange: () => contentCache.invalidate('remedies:'),
  });

  // Telling clients a session ended is NOT a billing concern: attach the socket server
  // unconditionally, before the gate below. terminateSession's `session_ended` emits are
  // all behind `if (this.io)`, so leaving this inside start() meant any process without
  // ENABLE_SESSION_MANAGER ended sessions silently and left the other side's screen hanging.
  sessionManager.attachIo(io);

  // Gates only the loops that WRITE (billing, earnings resets, stale-request sweep).
  if (process.env.ENABLE_SESSION_MANAGER === 'true') {
    sessionManager.start(io); // Start the SessionManager with io instance
  } else {
    console.warn('[startup] ENABLE_SESSION_MANAGER is not "true" — billing, earnings ' +
      'resets and the stale-request sweep are OFF. Production must have ' +
      'ENABLE_SESSION_MANAGER=true set, or real billing silently stops.');
  }

  // Live Aarti detection. Read-only against YouTube plus a cache write, so it is a
  // genuinely separate concern from the money-writing loops above and starts
  // regardless of ENABLE_SESSION_MANAGER.
  liveAartiPoller.start();

  // Daily failed-payment digest. Reads Razorpay and sends an email; it moves no
  // money, so like the Aarti poller it starts regardless of ENABLE_SESSION_MANAGER.
  // It is a no-op until RESEND_API_KEY / ALERT_EMAIL_FROM / ALERT_EMAIL_TO are set,
  // and the date it last sent lives in app_settings, so restarting does not resend.
  paymentFailureAlerts.startDigestTicker();

  // Support queue email: who is waiting on the team, and who is past the reply
  // time we promised them. Production only (gated inside start()).
  require('./src/supportAlerts').start();

  // Scheduled campaigns and notification automations.
  //
  // This one is gated on ENABLE_SESSION_MANAGER *inside* start(), unlike the two
  // pollers above, and that is the point: it is the only loop here that sends
  // something to thousands of customers unprompted, so it must be impossible for
  // a developer machine that boots index.js by accident to fire a campaign. The
  // flag already means "this process is the real production one".
  require('./src/notifications/worker').start(io);

  // Voice-note transcripts and contact flags. Production only (gated inside start()).
  require('./src/voiceNoteTranscripts').start();
});

