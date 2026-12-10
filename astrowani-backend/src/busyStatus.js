// astrowani-backend/src/busyStatus.js
//
// Single source of truth for "is this astrologer currently busy" — an active
// chat_sessions row (already connected to someone) OR an unanswered pending
// call_requests/chat_requests row (still ringing for someone). Shared by index.js
// (to gate new requests) and sessionManager.js (to know when to notify the
// "notify me" waitlist) so the two can never disagree about what "busy" means.

const holds = require('./astrologerHolds');
const adminBusy = require('./adminBusy');

/**
 * How long an UNANSWERED request may keep an astrologer "busy".
 *
 * A pending row used to make someone busy forever. Nothing in the database ever
 * resolves a request the client abandoned, and the 45s auto-cancel that should
 * do it lives in the CLIENT — so a killed app, a crashed phone or (far more
 * often, now that there is a web client) a closed browser tab leaves a `pending`
 * row behind and the astrologer silently stops receiving work from everyone.
 * Observed repeatedly while testing the web client.
 *
 * 90s is comfortably past the 45s both clients ring for, so a genuinely live
 * request is never discounted; anything older was never going to be answered.
 * This only affects the BUSY view — the row itself is untouched, and accepting
 * it still goes through the same atomic claim.
 */
const PENDING_REQUEST_TTL_MS = 90 * 1000;

function isFresh(createdAt) {
  if (!createdAt) return false;
  const t = new Date(createdAt).getTime();
  if (!Number.isFinite(t)) return false;
  return Date.now() - t < PENDING_REQUEST_TTL_MS;
}

// LIVE STREAMING. From 2026-08-08 a live astrologer was busy (blocked from all chat/call/
// video), because accepting one mid-broadcast left the stream running with nobody behind
// it. Owner's decision 2026-12-07: a live astrologer takes consultations, and accepting
// PAUSES the stream instead (src/livePause.js), ending the consultation resumes it.
//
// That is behind app_settings.live_consultations_enabled ({"enabled": true}), OFF by
// default and when unreadable, because astrologer app builds without the pause code
// handle it badly: their dashboard pops back to Home when a request arrives, which
// unmounts the live screen and kills the stream. Turn it on only once the astrologer app
// update carrying utils/liveControl.js is installed widely.
//
// Free introductory calls never interrupt a live (opts.liveIsBusy / isFreeCall), the same
// as freeCallRoutes.busyWithSomeoneElse.
const LIVE_FLAG_KEY = 'live_consultations_enabled';
const LIVE_FLAG_TTL_MS = 60 * 1000;
let liveFlagCache = { value: false, at: 0 };

async function liveTakesConsultations(supabase) {
  if (Date.now() - liveFlagCache.at < LIVE_FLAG_TTL_MS) return liveFlagCache.value;
  let value = false;
  try {
    const { data } = await supabase.from('app_settings').select('value').eq('key', LIVE_FLAG_KEY).maybeSingle();
    if (data && data.value != null) {
      const v = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
      value = v === true || (v && v.enabled === true);
    }
  } catch (_) {
    value = false;
  }
  liveFlagCache = { value, at: Date.now() };
  return value;
}

async function liveCountsAsBusy(supabase, opts) {
  if (opts.liveIsBusy === true || opts.isFreeCall === true) return true;
  if (opts.liveIsBusy === false) return false;
  return !(await liveTakesConsultations(supabase));
}

// Single-astrologer check — used right before creating a new call/chat request.
//
// HOLDS (2026-09-27): after a free introductory call ends, the astrologer is reserved for
// a moment so that customer can buy more minutes with the same person — see
// src/astrologerHolds.js. Whether a hold counts as "busy" depends on WHO is asking, which
// is what `opts` is for:
//
//   opts.customerId   the customer trying to reach the astrologer. Their OWN hold never
//                     blocks them — that is the whole point of reserving somebody.
//   opts.isFreeCall   true only for a free introductory call. A 'decision'-phase hold
//                     blocks those but lets a PAYING customer through, because real
//                     revenue beats a maybe.
//
// The defaults ({} -> customerId null, isFreeCall false) are deliberately the right
// answer for every pre-existing caller: a payment-phase hold blocks them (somebody is
// mid-Razorpay for this astrologer), a decision-phase one does not.
async function checkAstrologerBusy(supabase, astrologerId, opts = {}) {
  const { customerId = null, isFreeCall = false } = opts;
  try {
    const [{ data: liveSession }, { data: activeSession }, { data: pendingCall }, { data: pendingChat }, hold, liveIsBusy] = await Promise.all([
      supabase.from('live_sessions').select('id, started_at').eq('astrologer_id', astrologerId).eq('is_active', true).limit(1),
      supabase.from('chat_sessions').select('started_at').eq('vendor_id', astrologerId).eq('is_active', true).limit(1),
      supabase.from('call_requests').select('created_at').eq('astrologer_id', astrologerId).eq('status', 'pending').limit(1),
      supabase.from('chat_requests').select('created_at').eq('receiver_id', astrologerId).eq('status', 'pending').limit(1),
      holds.getHold(supabase, astrologerId),
      liveCountsAsBusy(supabase, opts),
    ]);
    if (liveIsBusy && liveSession && liveSession.length) {
      return { busy: true, busySince: liveSession[0].started_at, reason: 'live', liveSessionId: liveSession[0].id };
    }
    if (activeSession && activeSession.length) return { busy: true, busySince: activeSession[0].started_at, reason: 'session' };
    if (pendingCall && pendingCall.length && isFresh(pendingCall[0].created_at)) {
      return { busy: true, busySince: pendingCall[0].created_at, reason: 'session' };
    }
    if (pendingChat && pendingChat.length && isFresh(pendingChat[0].created_at)) {
      return { busy: true, busySince: pendingChat[0].created_at, reason: 'session' };
    }
    if (holds.holdBlocks(hold, { customerId, isFreeCall })) {
      return {
        busy: true,
        busySince: hold.created_at,
        reason: 'hold',
        holdPhase: hold.phase,
        holdCustomerId: hold.customer_id,
      };
    }
    // Admin "Make busy" (src/adminBusy.js). Checked LAST so a real consultation always
    // wins, and reported as 'session' so a customer cannot tell it apart.
    if (opts.ignoreAdminBusy !== true) {
      const forced = (await adminBusy.activeMap(supabase))[astrologerId];
      if (forced) return { busy: true, busySince: forced.at || null, reason: 'session', adminBusy: true };
    }
    return { busy: false, busySince: null, reason: null };
  } catch (e) {
    console.error('[busyStatus] checkAstrologerBusy error:', e.message);
    // Fail open — a transient DB error must never block a legitimate request.
    return { busy: false, busySince: null, reason: null };
  }
}

// Batched version for list endpoints (GET /api/astrologers etc) — 4 queries total
// instead of 4 per astrologer.
async function buildBusyMap(supabase, opts = {}) {
  const busyMap = {};
  try {
    const [{ data: liveSessions }, { data: activeSessions }, { data: pendingCalls }, { data: pendingChats }, holdMap, liveIsBusy] = await Promise.all([
      supabase.from('live_sessions').select('id, astrologer_id, started_at').eq('is_active', true),
      supabase.from('chat_sessions').select('vendor_id, started_at').eq('is_active', true),
      supabase.from('call_requests').select('astrologer_id, created_at').eq('status', 'pending'),
      supabase.from('chat_requests').select('receiver_id, created_at').eq('status', 'pending'),
      holds.buildHoldMap(supabase),
      liveCountsAsBusy(supabase, opts),
    ]);
    // With the flag on, live is carried as INFORMATION, not as busy: `isLive` +
    // `liveSessionId` let a card offer "watch live" beside its chat/call buttons. Installed
    // customer apps only switch a card to "watch live" when busyReason === 'live', which is
    // then never sent, so they show ordinary buttons and the astrologer is reachable.
    const isBusyAlready = (id) => busyMap[id]?.isBusy === true;
    const markBusy = (id, entry) => {
      const live = busyMap[id];
      busyMap[id] = live && live.isLive
        ? { ...entry, isLive: true, liveSessionId: live.liveSessionId }
        : entry;
    };
    (liveSessions || []).forEach((s) => {
      if (!s.astrologer_id) return;
      busyMap[s.astrologer_id] = liveIsBusy
        ? { isBusy: true, busySince: s.started_at, reason: 'live', isLive: true, liveSessionId: s.id }
        : { isBusy: false, busySince: null, reason: null, isLive: true, liveSessionId: s.id };
    });
    (activeSessions || []).forEach((s) => {
      if (s.vendor_id && !isBusyAlready(s.vendor_id)) markBusy(s.vendor_id, { isBusy: true, busySince: s.started_at, reason: 'session' });
    });
    // Same staleness rule as checkAstrologerBusy — an abandoned request must not
    // show an astrologer as busy in every list on the platform, indefinitely.
    (pendingCalls || []).forEach((r) => {
      if (r.astrologer_id && !isBusyAlready(r.astrologer_id) && isFresh(r.created_at)) {
        markBusy(r.astrologer_id, { isBusy: true, busySince: r.created_at, reason: 'session' });
      }
    });
    (pendingChats || []).forEach((r) => {
      if (r.receiver_id && !isBusyAlready(r.receiver_id) && isFresh(r.created_at)) {
        markBusy(r.receiver_id, { isBusy: true, busySince: r.created_at, reason: 'session' });
      }
    });
    // A reserved astrologer is unavailable to everyone browsing a list, whatever the
    // hold's phase — the held customer reaches them through their own upsell sheet, not
    // by finding them here. `holdCustomerId` is carried so a caller that cares (the
    // instant free-call list) can still tell whose reservation it is.
    Object.values(holdMap || {}).forEach((h) => {
      if (h.astrologer_id && !isBusyAlready(h.astrologer_id)) {
        markBusy(h.astrologer_id, {
          isBusy: true,
          busySince: h.created_at,
          reason: 'hold',
          holdPhase: h.phase,
          holdCustomerId: h.customer_id,
        });
      }
    });
    // Admin "Make busy" last, so it never overwrites a real reason. `adminBusy: true`
    // is for admin screens only; customers just see an ordinary busy 'session'.
    if (opts.ignoreAdminBusy !== true) {
      const forced = await adminBusy.activeMap(supabase);
      Object.entries(forced).forEach(([id, f]) => {
        if (!isBusyAlready(id)) markBusy(id, { isBusy: true, busySince: f.at || null, reason: 'session', adminBusy: true });
      });
    }
  } catch (e) {
    console.error('[busyStatus] buildBusyMap error:', e.message);
  }
  return busyMap;
}

// FAIRNESS FIX (added 2026-08-14 — money/billing audit): checkAstrologerBusy only ever
// gated the ASTROLOGER side. Nothing stopped one customer from opening concurrent sessions
// with two different astrologers against a single wallet — not a fund leak (each session's
// billing tick locks the customer row, so whichever bills second just fails cleanly once
// funds run out — see process_session_billing.sql), but a real astrologer could be mid-paid
// session when the customer's balance silently gets drained by a second, unrelated session,
// with no warning. Mirrors checkAstrologerBusy's shape/columns but keyed on the customer.
async function checkCustomerBusy(supabase, customerId) {
  try {
    const [{ data: activeSession }, { data: pendingCall }, { data: pendingChat }] = await Promise.all([
      supabase.from('chat_sessions').select('started_at').eq('caller_id', customerId).eq('is_active', true).limit(1),
      supabase.from('call_requests').select('created_at').eq('customer_id', customerId).eq('status', 'pending').limit(1),
      supabase.from('chat_requests').select('created_at').eq('caller_id', customerId).eq('status', 'pending').limit(1),
    ]);
    if (activeSession && activeSession.length) return { busy: true, busySince: activeSession[0].started_at, reason: 'session' };
    if (pendingCall && pendingCall.length && isFresh(pendingCall[0].created_at)) {
      return { busy: true, busySince: pendingCall[0].created_at, reason: 'session' };
    }
    if (pendingChat && pendingChat.length && isFresh(pendingChat[0].created_at)) {
      return { busy: true, busySince: pendingChat[0].created_at, reason: 'session' };
    }
    return { busy: false, busySince: null, reason: null };
  } catch (e) {
    console.error('[busyStatus] checkCustomerBusy error:', e.message);
    // Fail open — a transient DB error must never block a legitimate request.
    return { busy: false, busySince: null, reason: null };
  }
}

module.exports = { checkAstrologerBusy, buildBusyMap, checkCustomerBusy, liveTakesConsultations };
