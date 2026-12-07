// astrowani-backend/src/liveExtras.js
//
// Live features added 2026-12-07, on top of the WebRTC mesh in index.js:
//
//   reactions        free floating hearts/emojis, batched per room (liveRoomState.js)
//   host controls    pin an announcement or a comment, mute one viewer for this live,
//                    optional slow mode. All OFF by default; nothing here is strict.
//   paid question    a customer pays (default Rs 21) to pin a question on the live.
//                    50/50 between the astrologer and the platform, like gifts.
//   go-live alerts   followers (the favorites table) and, at most once per astrologer
//                    per few hours, all customers, through the notification platform so
//                    quiet hours and opt-outs are respected.
//   schedules        an astrologer announces a live in advance; followers are told and
//                    reminded shortly before it starts.
//
// Every entry point here is best-effort for the stream: a failure must never stop a
// live from starting, a comment from showing, or a viewer from connecting.

const { createClient } = require('@supabase/supabase-js');
const liveModeration = require('./liveModeration');
const roomState = require('./liveRoomState');
const wallet = require('./wallet');
const customerModeration = require('./customerModeration');
const { maskContacts } = require('./contactLeakDetector');
const { astrologerVisibleToCustomers } = require('./astrologerVisibility');
const imageUrl = require('./imageUrl');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co';
const db = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUESTION_SHARE_TO_ASTROLOGER = 0.5;
const QUESTION_MAX = 200;
const PIN_MAX = 200;
const TITLE_MAX = 80;

let ioRef = null;
function init(io) { ioRef = io; }

// ── Settings (60s cache) ─────────────────────────────────────────────────────
const settingCache = new Map();
async function readSetting(key) {
  const hit = settingCache.get(key);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.value;
  let value = null;
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
    if (data && data.value != null) {
      try { value = typeof data.value === 'string' ? JSON.parse(data.value) : data.value; } catch (_) { value = data.value; }
    }
  } catch (_) { value = null; }
  settingCache.set(key, { value, at: Date.now() });
  return value;
}

/** { enabled, price }. Default on at Rs 21. Stored as "21" or {"price":21,"enabled":false}. */
function parseQuestionConfig(v) {
  const out = { enabled: true, price: 21 };
  if (v == null || v === '') return out;
  if (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)))) {
    const n = Number(v);
    if (n <= 0) return { enabled: false, price: out.price };
    out.price = n;
  } else if (typeof v === 'object') {
    if (v.enabled === false) out.enabled = false;
    if (Number.isFinite(Number(v.price)) && Number(v.price) > 0) out.price = Number(v.price);
  }
  out.price = Math.min(5000, Math.max(1, Math.round(out.price * 100) / 100));
  return out;
}
async function questionConfig() { return parseQuestionConfig(await readSetting('live_question_price')); }

/** Only a literal false switches a part off; a typo reads as on. */
function parseAlertConfig(v) {
  const o = v && typeof v === 'object' ? v : {};
  const num = (x, d, lo, hi) => (Number.isFinite(Number(x)) ? Math.min(hi, Math.max(lo, Number(x))) : d);
  return {
    followers: o.followers !== false,
    allCustomers: o.allCustomers !== false,
    allCooldownHours: num(o.allCooldownHours, 3, 0, 72),
    allPerDay: num(o.allPerDay, 4, 0, 50),
    followerCooldownMinutes: num(o.followerCooldownMinutes, 30, 0, 1440),
  };
}
async function alertConfig() { return parseAlertConfig(await readSetting('live_alerts')); }

// ── Helpers ──────────────────────────────────────────────────────────────────
const nameOf = (a) => `${a?.first_name || ''} ${a?.last_name || ''}`.trim() || 'Astrologer';
const photoOf = (a) => (a?.profile_pic_url && !String(a.profile_pic_url).startsWith('data:')
  ? imageUrl.avatarUrl(a.profile_pic_url) : null);

function cleanText(raw, max) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const cut = Array.from(s).slice(0, max).join('');
  return maskContacts(liveModeration.filterComment(cut)).text;
}

async function activeLive(sessionId) {
  if (!UUID_RE.test(String(sessionId || ''))) return null;
  const { data } = await db.from('live_sessions')
    .select('id, astrologer_id, is_active').eq('id', sessionId).maybeSingle();
  return data && data.is_active ? data : null;
}

async function openQuestions(sessionId) {
  try {
    const { data } = await db.from('live_questions')
      .select('id, customer_name, question, amount, created_at')
      .eq('live_session_id', sessionId).eq('status', 'open')
      .order('created_at', { ascending: true }).limit(30);
    return (data || []).map(publicQuestion);
  } catch (_) { return []; }
}
const publicQuestion = (q) => ({
  id: q.id, name: q.customer_name || null, question: q.question,
  amount: Number(q.amount), createdAt: q.created_at,
});

const emitRoom = (sessionId, ev, payload) => {
  if (ioRef) ioRef.to('live_' + sessionId).emit(ev, { sessionId: String(sessionId), ...payload });
};

// ── Sockets ──────────────────────────────────────────────────────────────────
/** Everything a viewer needs on joining (or re-joining) a live. Never throws. */
async function sendLiveState(socket, sessionId, viewerId) {
  try {
    const snap = roomState.snapshot(sessionId);
    const [questions, qc] = await Promise.all([openQuestions(sessionId), questionConfig()]);
    socket.emit('live_state', {
      sessionId: String(sessionId),
      pinnedAnnouncement: snap.pinnedAnnouncement,
      pinnedComment: snap.pinnedComment,
      slowSeconds: snap.slowSeconds,
      questions,
      questionPrice: qc.enabled ? qc.price : null,
      reactions: roomState.REACTIONS,
    });
  } catch (e) {
    console.error('[liveExtras] live_state failed:', e.message);
  }
}

function registerLiveSocket(io, socket) {
  const token = () => socket.handshake.auth && socket.handshake.auth.token;
  const isHost = (sessionId) => liveModeration.isSessionHost(token(), sessionId);

  // Free and generous: one reaction per tap, up to 10 a second per viewer, sent to the
  // room as one counted batch per interval. The tapper draws their own at once.
  socket.on('live_reaction', (data) => {
    const sessionId = String(data?.sessionId || '');
    if (!UUID_RE.test(sessionId) || !socket.rooms.has('live_' + sessionId)) return;
    if (!roomState.allowReaction(socket.id)) return;
    roomState.queueReaction(sessionId, String(data?.emoji || ''), (counts) => {
      io.to('live_' + sessionId).emit('live_reactions', { sessionId, counts });
    });
  });

  // Host pins an announcement OR a viewer's comment, two independent slots (see
  // liveRoomState.js), so pinning one never clears the other. text null/empty unpins
  // just that slot.
  socket.on('live_pin', async (data) => {
    const sessionId = String(data?.sessionId || '');
    if (!(await isHost(sessionId))) return;
    const kind = data?.kind === 'comment' ? 'comment' : 'announcement';
    const text = cleanText(data?.text, PIN_MAX);
    const pinned = text
      ? { text, name: data?.name ? cleanText(data.name, 40) : null, kind, at: new Date().toISOString() }
      : null;
    roomState.setPinned(sessionId, kind, pinned);
    io.to('live_' + sessionId).emit('live_pinned', { sessionId, kind, pinned });
  });

  // Host mutes one viewer for THIS live only. Deliberately NEVER told, in either
  // direction: not when the host flips the switch, and not when they try to comment
  // (see prepareLiveComment in src/liveModeration.js). Their own messages simply
  // never arrive back, same as a slow connection would look, so there is nothing to
  // give the mute away. Blocking for good stays in the report sheet.
  socket.on('live_mute', async (data) => {
    const sessionId = String(data?.sessionId || '');
    const customerId = String(data?.customerId || '');
    if (!UUID_RE.test(customerId) || !(await isHost(sessionId))) return;
    const muted = roomState.setMuted(sessionId, customerId, data?.muted !== false);
    socket.emit('live_mute_ack', { sessionId, customerId, muted });
  });

  socket.on('live_slow_mode', async (data) => {
    const sessionId = String(data?.sessionId || '');
    if (!(await isHost(sessionId))) return;
    const seconds = roomState.setSlowMode(sessionId, data?.seconds);
    io.to('live_' + sessionId).emit('live_slow_mode', { sessionId, seconds });
  });

  socket.on('disconnect', () => roomState.forgetSocket(socket.id));
}

// ── Notifications ────────────────────────────────────────────────────────────
// A campaign through the notification platform (src/notifications), so quiet hours,
// category opt-outs and (for all-customer alerts) the frequency cap all apply.
async function sendCampaign({ name, targetIds, title, body, titleHi, bodyHi, data, respectFrequencyCap, expiresMinutes }) {
  const sender = require('./notifications/sender');
  const row = {
    name,
    category: 'engagement',
    audience: targetIds ? 'customer' : 'all_customers',
    target_ids: targetIds || null,
    title, body, title_hi: titleHi || null, body_hi: bodyHi || null,
    deep_link: 'Live',
    data,
    respect_quiet_hours: true,
    respect_frequency_cap: respectFrequencyCap !== false,
    expires_at: new Date(Date.now() + (expiresMinutes || 120) * 60 * 1000).toISOString(),
    status: 'draft',
    created_by: 'live_alerts',
  };
  const { data: inserted, error } = await db.from('notification_campaigns').insert([row]).select('id');
  if (error) throw error;
  return sender.deliverCampaign(inserted[0].id, ioRef);
}

async function followerIds(astrologerId) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('favorites').select('customer_id')
      .eq('astrologer_id', astrologerId).range(from, from + 999);
    if (error) throw error;
    (data || []).forEach((r) => r.customer_id && out.push(r.customer_id));
    if (!data || data.length < 1000) break;
  }
  return [...new Set(out)];
}

async function recentAlert(match, sinceMs) {
  const { data } = await db.from('notification_campaigns').select('id')
    .contains('data', match).gte('created_at', new Date(Date.now() - sinceMs).toISOString()).limit(1);
  return !!(data && data.length);
}

function istDayStart() {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600 * 1000);
}

async function visibleAstrologer(astrologerId) {
  const { data } = await db.from('astrologers').select('*').eq('id', astrologerId).maybeSingle();
  return data && astrologerVisibleToCustomers(data) ? data : null;
}

/** Called when a live starts. Never throws; never delays the stream. */
async function onLiveStarted({ astrologerId, sessionId, title }) {
  try {
    await markScheduleStarted(astrologerId, sessionId);
    const cfg = await alertConfig();
    if (!cfg.followers && !cfg.allCustomers) return { skipped: 'off' };
    const astro = await visibleAstrologer(astrologerId);
    if (!astro) return { skipped: 'not_visible' };
    const name = nameOf(astro);
    const customTitle = title && title !== 'Live now' ? title : null;
    const copy = {
      title: `🔴 ${name} is live now`,
      body: customTitle || 'Join the live and ask your questions.',
      titleHi: `🔴 ${name} अभी लाइव हैं`,
      bodyHi: customTitle || 'लाइव से जुड़ें और अपने सवाल पूछें।',
    };
    const base = { liveSessionId: String(sessionId), astrologerId: String(astrologerId), liveAlertAstrologerId: String(astrologerId) };

    if (cfg.allCustomers && cfg.allPerDay > 0) {
      const cooled = cfg.allCooldownHours > 0
        && await recentAlert({ liveAlertAstrologerId: String(astrologerId), liveAlertKind: 'all' }, cfg.allCooldownHours * 3600 * 1000);
      const { count } = await db.from('notification_campaigns').select('id', { count: 'exact', head: true })
        .contains('data', { liveAlertKind: 'all' }).gte('created_at', istDayStart().toISOString());
      if (!cooled && (count || 0) < cfg.allPerDay) {
        const r = await sendCampaign({ name: `Live alert (all): ${name}`, ...copy, data: { ...base, liveAlertKind: 'all' }, respectFrequencyCap: true });
        return { sent: 'all', stats: r?.stats };
      }
    }

    if (cfg.followers) {
      const ids = await followerIds(astrologerId);
      if (!ids.length) return { skipped: 'no_followers' };
      if (cfg.followerCooldownMinutes > 0
        && await recentAlert({ liveAlertAstrologerId: String(astrologerId), liveAlertKind: 'followers' }, cfg.followerCooldownMinutes * 60 * 1000)) {
        return { skipped: 'follower_cooldown' };
      }
      // Followers asked for this, so the daily frequency cap does not hold it back.
      // Quiet hours and their opt-outs still do.
      const r = await sendCampaign({ name: `Live alert (followers): ${name}`, targetIds: ids, ...copy, data: { ...base, liveAlertKind: 'followers' }, respectFrequencyCap: false });
      return { sent: 'followers', stats: r?.stats };
    }
    return { skipped: 'nothing_to_send' };
  } catch (e) {
    console.error('[liveExtras] go-live alert failed:', e.message);
    return { error: e.message };
  }
}

function onLiveEnded(sessionId) { roomState.clear(sessionId); }

// ── Schedules ────────────────────────────────────────────────────────────────
function whenText(iso, lang) {
  const d = new Date(iso);
  return d.toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  });
}

/**
 * The title of a live this astrologer scheduled for around now, or null. GO LIVE is one
 * tap with no title, so a scheduled live keeps the title followers were already told.
 * Same window as markScheduleStarted. Never throws.
 */
async function scheduledTitle(astrologerId) {
  try {
    const now = Date.now();
    const { data } = await db.from('live_schedules').select('title, starts_at')
      .eq('astrologer_id', astrologerId).eq('status', 'scheduled')
      .gte('starts_at', new Date(now - 3 * 3600 * 1000).toISOString())
      .lte('starts_at', new Date(now + 2 * 3600 * 1000).toISOString());
    const rows = (data || []).filter((r) => r.title && r.title.trim());
    if (!rows.length) return null;
    rows.sort((a, b) => Math.abs(new Date(a.starts_at) - now) - Math.abs(new Date(b.starts_at) - now));
    return liveTitle(rows[0].title);
  } catch (_) {
    return null;
  }
}

async function markScheduleStarted(astrologerId, sessionId) {
  try {
    const now = Date.now();
    await db.from('live_schedules').update({ status: 'started', live_session_id: sessionId })
      .eq('astrologer_id', astrologerId).eq('status', 'scheduled')
      .gte('starts_at', new Date(now - 3 * 3600 * 1000).toISOString())
      .lte('starts_at', new Date(now + 2 * 3600 * 1000).toISOString());
  } catch (_) {}
}

async function announceSchedule(schedule, kind) {
  const astro = await visibleAstrologer(schedule.astrologer_id);
  if (!astro) return { skipped: 'not_visible' };
  const ids = await followerIds(schedule.astrologer_id);
  if (!ids.length) return { skipped: 'no_followers' };
  const name = nameOf(astro);
  const topic = schedule.title ? ` ${schedule.title}` : '';
  const copy = kind === 'reminder'
    ? {
      title: `⏰ ${name} goes live in a few minutes`,
      body: schedule.title || 'Get ready to join the live.',
      titleHi: `⏰ ${name} कुछ ही मिनट में लाइव होंगे`,
      bodyHi: schedule.title || 'लाइव से जुड़ने के लिए तैयार रहें।',
    }
    : {
      title: `📅 ${name} will be live on ${whenText(schedule.starts_at, 'en')}`,
      body: `Mark your time.${topic}`.trim(),
      titleHi: `📅 ${name} ${whenText(schedule.starts_at, 'hi')} को लाइव होंगे`,
      bodyHi: `समय याद रखें।${topic}`.trim(),
    };
  return sendCampaign({
    name: `Live ${kind}: ${name}`,
    targetIds: ids,
    ...copy,
    data: { astrologerId: String(schedule.astrologer_id), scheduleId: String(schedule.id), liveAlertKind: kind },
    respectFrequencyCap: false,
    expiresMinutes: kind === 'reminder' ? 30 : 24 * 60,
  });
}

/** Reminders ~10 minutes before, and expiry of schedules nobody started. */
async function runScheduleTick() {
  try {
    const now = Date.now();
    const { data: due } = await db.from('live_schedules').select('*')
      .eq('status', 'scheduled').is('reminded_at', null)
      .lte('starts_at', new Date(now + 10 * 60 * 1000).toISOString())
      .gte('starts_at', new Date(now - 15 * 60 * 1000).toISOString())
      .limit(20);
    for (const s of due || []) {
      // Claimed in the database before anything else, so two ticks cannot both send.
      const { data: claimed } = await db.from('live_schedules').update({ reminded_at: new Date().toISOString() })
        .eq('id', s.id).is('reminded_at', null).select('id');
      if (!claimed || !claimed.length) continue;
      await announceSchedule(s, 'reminder').catch((e) => console.error('[liveExtras] reminder failed:', e.message));
    }
    await db.from('live_schedules').update({ status: 'expired' })
      .eq('status', 'scheduled').lt('starts_at', new Date(now - 3 * 3600 * 1000).toISOString());
  } catch (e) {
    console.error('[liveExtras] schedule tick failed:', e.message);
  }
}

let workerStarted = false;
function startScheduleWorker() {
  if (workerStarted) return;
  // Same rule as the notification worker: only the real production process sends.
  if (process.env.ENABLE_SESSION_MANAGER !== 'true' || process.env.LIVE_SWEEP === 'off') {
    console.log('[liveExtras] schedule reminders off on this process');
    return;
  }
  workerStarted = true;
  setInterval(runScheduleTick, 60 * 1000).unref?.();
}

// ── Routes ───────────────────────────────────────────────────────────────────
function registerLiveExtrasRoutes(app) {
  const who = (req) => liveModeration.identityFromToken(req.headers.authorization);

  app.get('/api/live/question-config', async (req, res) => {
    const qc = await questionConfig();
    return res.json({ success: true, enabled: qc.enabled, price: qc.price });
  });

  app.get('/api/live/:id/questions', async (req, res) => {
    if (!UUID_RE.test(String(req.params.id))) return res.status(400).json({ success: false });
    return res.json({ success: true, data: await openQuestions(req.params.id) });
  });

  // Customer pays to pin a public question. The money moves first (idempotent on the
  // tap's clientRequestId), then the question is recorded and shown to the room.
  app.post('/api/live/:id/question', async (req, res) => {
    try {
      const me = await who(req);
      if (!me || me.kind !== 'customer') return res.status(401).json({ success: false, message: 'Please log in.' });
      const qc = await questionConfig();
      if (!qc.enabled) return res.status(403).json({ success: false, message: 'Questions are not available right now.' });

      const live = await activeLive(req.params.id);
      if (!live) return res.status(409).json({ success: false, message: 'This live has ended.' });
      const sessionId = live.id;
      const hostId = live.astrologer_id;

      const question = cleanText(req.body?.question, QUESTION_MAX);
      if (Array.from(question).length < 3) return res.status(400).json({ success: false, message: 'Please write your question.' });
      // A muted viewer is never told anything: no charge, no pin, no message.
      // The app sees `silent` and just closes the sheet.
      if (roomState.isMuted(sessionId, me.id)) {
        return res.json({ success: true, silent: true });
      }
      if (await liveModeration.isBanned(me.id)
        || await customerModeration.isBlocked(hostId, me.id)) {
        return res.status(403).json({ success: false, message: 'You cannot ask a question on this live.' });
      }

      const reqId = String(req.body?.clientRequestId || '').slice(0, 64);
      const key = reqId
        ? `liveq:${me.id}:${sessionId}:${reqId}`
        : `liveq:${me.id}:${sessionId}:${Math.floor(Date.now() / 5000)}`;

      const { data: existing } = await db.from('live_questions').select('*').eq('idempotency_key', key).maybeSingle();
      if (existing) return res.json({ success: true, question: publicQuestion(existing), repeated: true });

      const amount = qc.price;
      const vendorCredit = Math.round(amount * QUESTION_SHARE_TO_ASTROLOGER * 100) / 100;
      const platformCut = Math.round((amount - vendorCredit) * 100) / 100;

      let balances;
      try {
        balances = await wallet.transferCustomerToVendor(me.id, hostId, amount, {
          vendorAmount: vendorCredit,
          description: 'Live question',
          idempotencyKey: key,
        });
      } catch (e) {
        if (e instanceof wallet.InsufficientFunds) {
          return res.status(400).json({ success: false, code: 'INSUFFICIENT_BALANCE', message: 'Insufficient balance' });
        }
        throw e;
      }

      if (platformCut > 0) {
        try {
          await wallet.adjustAdminWallet(platformCut, {
            description: 'Platform share (50%) of a live question',
            serviceKey: 'live_question',
            customerId: me.id,
            idempotencyKey: `${key}:admin`,
          });
        } catch (e) {
          console.error('[liveExtras] admin ledger credit failed (customer already charged):', e.message);
        }
      }

      const row = {
        live_session_id: sessionId, astrologer_id: hostId, customer_id: me.id,
        customer_name: me.name ? liveModeration.filterComment(me.name) : null,
        question, amount, vendor_credit: vendorCredit, platform_cut: platformCut,
        idempotency_key: key,
      };
      let saved = null;
      const { data: ins, error: insErr } = await db.from('live_questions').insert([row]).select('*');
      if (!insErr) saved = ins[0];
      else if (insErr.code === '23505') {
        const { data: again } = await db.from('live_questions').select('*').eq('idempotency_key', key).maybeSingle();
        if (again) return res.json({ success: true, question: publicQuestion(again), repeated: true });
      } else {
        // Paid already: show it anyway rather than taking money for nothing.
        console.error('[liveExtras] question saved failed after payment:', insErr.message);
      }
      const pub = saved ? publicQuestion(saved) : { id: key, name: row.customer_name, question, amount, createdAt: new Date().toISOString() };
      emitRoom(sessionId, 'live_question', { question: pub });
      return res.json({ success: true, question: pub, newBalance: balances?.customerBalance });
    } catch (e) {
      console.error('[liveExtras] question failed:', e.message);
      return res.status(500).json({ success: false, message: 'Could not post your question. Please try again.' });
    }
  });

  // Host marks a question answered; it leaves the pinned list on every screen.
  app.post('/api/live/questions/:qid/answered', async (req, res) => {
    try {
      const me = await who(req);
      if (!me || me.kind !== 'astrologer') return res.status(401).json({ success: false });
      if (!UUID_RE.test(String(req.params.qid))) return res.status(400).json({ success: false });
      const { data: q } = await db.from('live_questions').select('id, astrologer_id, live_session_id').eq('id', req.params.qid).maybeSingle();
      if (!q || q.astrologer_id !== me.id) return res.status(403).json({ success: false });
      await db.from('live_questions').update({ status: 'answered', answered_at: new Date().toISOString() }).eq('id', q.id);
      emitRoom(q.live_session_id, 'live_question_done', { id: q.id });
      return res.json({ success: true });
    } catch (e) {
      console.error('[liveExtras] answered failed:', e.message);
      return res.status(500).json({ success: false });
    }
  });

  // Upcoming scheduled lives for the customer Live tab.
  app.get('/api/live/upcoming', async (req, res) => {
    try {
      const now = Date.now();
      const { data: rows } = await db.from('live_schedules').select('id, astrologer_id, title, starts_at')
        .eq('status', 'scheduled')
        .gte('starts_at', new Date(now - 30 * 60 * 1000).toISOString())
        .lte('starts_at', new Date(now + 7 * 24 * 3600 * 1000).toISOString())
        .order('starts_at', { ascending: true }).limit(50);
      const ids = [...new Set((rows || []).map((r) => r.astrologer_id))];
      if (!ids.length) return res.json({ success: true, data: [] });
      const { data: astros } = await db.from('astrologers').select('*').in('id', ids);
      const byId = new Map((astros || []).filter(astrologerVisibleToCustomers).map((a) => [a.id, a]));
      const data = (rows || []).filter((r) => byId.has(r.astrologer_id)).map((r) => {
        const a = byId.get(r.astrologer_id);
        return { id: r.id, astrologerId: r.astrologer_id, name: nameOf(a), profileImage: photoOf(a), title: r.title || null, startsAt: r.starts_at };
      });
      return res.json({ success: true, data });
    } catch (e) {
      console.error('[liveExtras] upcoming failed:', e.message);
      return res.json({ success: true, data: [] });
    }
  });

  // ── Astrologer schedules ──
  const vendor = async (req, res) => {
    const me = await who(req);
    if (!me || me.kind !== 'astrologer') { res.status(401).json({ success: false, message: 'Unauthorized' }); return null; }
    return me;
  };

  app.get('/api/vendor/live-schedules', async (req, res) => {
    const me = await vendor(req, res); if (!me) return;
    const { data } = await db.from('live_schedules').select('id, title, starts_at, status')
      .eq('astrologer_id', me.id).eq('status', 'scheduled')
      .gte('starts_at', new Date(Date.now() - 3 * 3600 * 1000).toISOString())
      .order('starts_at', { ascending: true }).limit(20);
    return res.json({ success: true, data: (data || []).map((s) => ({ id: s.id, title: s.title, startsAt: s.starts_at })) });
  });

  app.post('/api/vendor/live-schedules', async (req, res) => {
    try {
      const me = await vendor(req, res); if (!me) return;
      const { data: astro } = await db.from('astrologers').select('approval_status, is_suspended').eq('id', me.id).maybeSingle();
      if (!astro || astro.approval_status !== 'approved' || astro.is_suspended === true) {
        return res.status(403).json({ success: false, message: 'Your account is not eligible to go live.' });
      }
      const startsAt = new Date(req.body?.startsAt);
      const t = startsAt.getTime();
      if (!Number.isFinite(t) || t < Date.now() + 5 * 60 * 1000 || t > Date.now() + 14 * 24 * 3600 * 1000) {
        return res.status(400).json({ success: false, message: 'Pick a time between 5 minutes and 14 days from now.' });
      }
      const { count } = await db.from('live_schedules').select('id', { count: 'exact', head: true })
        .eq('astrologer_id', me.id).eq('status', 'scheduled').gte('starts_at', new Date().toISOString());
      if ((count || 0) >= 5) return res.status(400).json({ success: false, message: 'You can have up to 5 upcoming lives.' });
      const title = cleanText(req.body?.title, TITLE_MAX) || null;
      const { data, error } = await db.from('live_schedules')
        .insert([{ astrologer_id: me.id, title, starts_at: startsAt.toISOString() }]).select('*');
      if (error) throw error;
      const s = data[0];
      // Tell followers now; best-effort, after the response is decided.
      db.from('live_schedules').update({ announced_at: new Date().toISOString() }).eq('id', s.id).then(() => {});
      announceSchedule(s, 'scheduled').catch((e) => console.error('[liveExtras] announce failed:', e.message));
      return res.json({ success: true, schedule: { id: s.id, title: s.title, startsAt: s.starts_at } });
    } catch (e) {
      console.error('[liveExtras] schedule failed:', e.message);
      return res.status(500).json({ success: false, message: 'Could not schedule the live.' });
    }
  });

  app.post('/api/vendor/live-schedules/:id/cancel', async (req, res) => {
    const me = await vendor(req, res); if (!me) return;
    if (!UUID_RE.test(String(req.params.id))) return res.status(400).json({ success: false });
    const { data } = await db.from('live_schedules').update({ status: 'cancelled' })
      .eq('id', req.params.id).eq('astrologer_id', me.id).eq('status', 'scheduled').select('id');
    return res.json({ success: !!(data && data.length) });
  });
}

/** Optional title for /api/live/start. Empty -> the old default. */
function liveTitle(raw) {
  return cleanText(raw, TITLE_MAX) || 'Live now';
}

module.exports = {
  init,
  registerLiveSocket,
  registerLiveExtrasRoutes,
  sendLiveState,
  onLiveStarted,
  onLiveEnded,
  startScheduleWorker,
  runScheduleTick,
  liveTitle,
  scheduledTitle,
  // for tests
  parseQuestionConfig,
  parseAlertConfig,
};
