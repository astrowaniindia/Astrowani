// The customer referral programme: reading a typed code, recording a referral, and the
// admin's Referrals screen. The reward itself is paid by sessionManager
// (maybeRewardReferral) when the friend is first charged for a session.
const { createClient } = require('@supabase/supabase-js');
const { findCustomerByPhone } = require('./customerLookup');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

// Rupees for a NEW referral. Written on every row we insert, so what the app promises and
// what gets paid come from this one number and not from a column default that can drift
// (it had: the app said 50 while the database paid 25, found 2026-12-23).
const REFERRAL_REWARD_AMOUNT = 50;

const CODE = /^[A-HJ-NP-Z2-9]{7}$/; // the alphabet generateReferralCode uses: no 0/O, 1/I
const MAX_TEXT = 400;

/**
 * Codes a customer may have meant, most likely first. People paste the whole share
 * message, or type the code with spaces or a dash in it. Pure.
 */
function candidateCodes(raw) {
  const text = String(raw == null ? '' : raw).slice(0, MAX_TEXT).toUpperCase();
  const found = [];
  const add = (c) => { if (CODE.test(c) && !found.includes(c)) found.push(c); };
  add(text.replace(/[^A-Z0-9]/g, ''));
  const words = text.split(/[^A-Z0-9]+/).filter(Boolean);
  const after = words.indexOf('CODE');
  if (after >= 0 && words[after + 1]) add(words[after + 1]);
  words.forEach(add);
  return found.slice(0, 5);
}

/** The customer who owns a typed code, or null. Throws if the database cannot be read. */
async function findReferrer(raw) {
  const codes = candidateCodes(raw);
  if (!codes.length) return null;
  const { data, error } = await db.from('customers').select('id, referral_code').in('referral_code', codes);
  if (error) throw error;
  for (const c of codes) {
    const hit = (data || []).find((r) => r.referral_code === c);
    if (hit) return hit;
  }
  return null;
}

/** Best effort: losing this record must never fail a signup. */
async function recordAttempt(customerId, enteredText, outcome) {
  try {
    const { error } = await db.from('referral_code_attempts').insert([{
      customer_id: customerId, entered_text: String(enteredText).trim().slice(0, 80), outcome,
    }]);
    if (error) throw error;
  } catch (e) {
    console.error('[referrals] could not record a code attempt:', e.message);
  }
}

/** Inserts the pending referral. false when this friend already has one. */
async function createReferral(referrer, referredId) {
  const { error } = await db.from('referrals').insert([{
    referrer_customer_id: referrer.id,
    referred_customer_id: referredId,
    referral_code: referrer.referral_code,
    status: 'pending',
    reward_amount: REFERRAL_REWARD_AMOUNT,
  }]);
  if (error && error.code === '23505') return false; // unique referred_customer_id
  if (error) throw error;
  return true;
}

// 'legacy' is the shared placeholder on device rows copied from before device ids
// existed (8,684 customers carry it), so it must never count as a match.
const NO_DEVICE_ID = 'legacy';

/**
 * Have both accounts ever been signed in on one phone? Such a referral is not rewarded:
 * it is usually one person collecting the reward from themselves. Throws if unreadable.
 */
async function sharedPhone(customerA, customerB) {
  const { data, error } = await db.from('customer_devices')
    .select('customer_id, device_id').in('customer_id', [customerA, customerB]);
  if (error) throw error;
  const idsOf = (c) => data.filter((d) => d.customer_id === c && d.device_id && d.device_id !== NO_DEVICE_ID)
    .map((d) => d.device_id);
  const first = new Set(idsOf(customerA));
  return idsOf(customerB).some((d) => first.has(d));
}

// ── Admin ────────────────────────────────────────────────────────────────────

const PAGE = 1000; // PostgREST returns at most this many rows and does not say so
const IDS = 150;   // uuids per .in() before the URL gets too long

async function allPages(build) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

async function byIds(ids, build) {
  const parts = [];
  for (let i = 0; i < ids.length; i += IDS) parts.push(ids.slice(i, i + IDS));
  const res = await Promise.all(parts.map((p) => allPages(() => build(p))));
  return res.flat();
}

const groupBy = (rows, key) => {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r[key])) m.set(r[key], []);
    m.get(r[key]).push(r);
  }
  return m;
};
const sum = (rows, key) => rows.reduce((t, r) => t + Number(r[key] || 0), 0);

/**
 * Where a referral has got to:
 *   rewarded  the reward was paid
 *   blocked   both accounts have used one phone, so no reward will be paid
 *   missed    the friend HAS paid for a session but no reward went out
 *   free_only the friend has had a session, none of them charged
 *   joined    signed up, no session yet
 */
function stageOf({ status, paidSessions, sessions, sameDevice }) {
  if (status === 'rewarded') return 'rewarded';
  if (sameDevice) return 'blocked';
  if (paidSessions > 0) return 'missed';
  return sessions > 0 ? 'free_only' : 'joined';
}

async function overview() {
  const refs = await allPages(() => db.from('referrals').select('*')
    .order('created_at', { ascending: false }).order('id'));
  const friendIds = refs.map((r) => r.referred_customer_id);
  const peopleIds = [...new Set(refs.flatMap((r) => [r.referrer_customer_id, r.referred_customer_id]))];

  const attempts = await db.from('referral_code_attempts')
    .select('id, customer_id, entered_text, outcome, created_at')
    .order('created_at', { ascending: false }).limit(300);
  if (attempts.error) throw attempts.error;
  const attemptIds = [...new Set(attempts.data.map((a) => a.customer_id).filter(Boolean))];

  const [people, sessions, debits, recharges, credits, devices] = await Promise.all([
    byIds([...new Set([...peopleIds, ...attemptIds])], (ids) => db.from('customers')
      .select('id, name, mobile, referral_code, created_at').in('id', ids).order('id')),
    byIds(friendIds, (ids) => db.from('chat_sessions')
      .select('id, caller_id, ended_at').in('caller_id', ids).not('ended_at', 'is', null).order('id')),
    byIds(friendIds, (ids) => db.from('wallet_transactions')
      .select('id, user_id, amount, session_id, created_at').in('user_id', ids)
      .eq('type', 'debit').not('session_id', 'is', null).gt('amount', 0).order('id')),
    byIds(friendIds, (ids) => db.from('wallet_recharges')
      .select('id, customer_id, amount').in('customer_id', ids).eq('status', 'paid').order('id')),
    // The wallet ledger is the proof money went out; the referral's own status is not.
    byIds(refs.map((r) => `referral:${r.id}`), (keys) => db.from('wallet_transactions')
      .select('id, idempotency_key, amount, created_at').in('idempotency_key', keys).eq('type', 'credit').order('id')),
    byIds(peopleIds, (ids) => db.from('customer_devices')
      .select('id, customer_id, device_id').in('customer_id', ids)
      .neq('device_id', NO_DEVICE_ID).order('id')),
  ]);

  const person = new Map(people.map((p) => [p.id, p]));
  const sessionsOf = groupBy(sessions, 'caller_id');
  const debitsOf = groupBy(debits, 'user_id');
  const rechargesOf = groupBy(recharges, 'customer_id');
  const devicesOf = groupBy(devices, 'customer_id');
  const creditOf = new Map(credits.map((c) => [c.idempotency_key, c]));
  const show = (id) => {
    const p = person.get(id);
    if (!p) return { id, name: '', mobile: '', code: '' };
    const deleted = String(p.mobile || '').startsWith('deleted:');
    return { id, name: p.name || '', mobile: deleted ? '' : p.mobile || '', deleted, code: p.referral_code || '' };
  };

  const rows = refs.map((r) => {
    const spent = debitsOf.get(r.referred_customer_id) || [];
    const credit = creditOf.get(`referral:${r.id}`);
    const mine = new Set((devicesOf.get(r.referrer_customer_id) || []).map((d) => d.device_id));
    const facts = {
      status: r.status,
      sessions: (sessionsOf.get(r.referred_customer_id) || []).length,
      paidSessions: new Set(spent.map((d) => d.session_id)).size,
      sameDevice: (devicesOf.get(r.referred_customer_id) || []).some((d) => mine.has(d.device_id)),
    };
    return {
      id: r.id,
      createdAt: r.created_at,
      code: r.referral_code,
      referrer: show(r.referrer_customer_id),
      friend: show(r.referred_customer_id),
      stage: stageOf(facts),
      sessions: facts.sessions,
      paidSessions: facts.paidSessions,
      firstPaidAt: spent.map((d) => d.created_at).sort()[0] || null,
      friendSpent: sum(spent, 'amount'),
      friendRecharged: sum(rechargesOf.get(r.referred_customer_id) || [], 'amount'),
      rewardAmount: Number(r.reward_amount),
      paidAmount: credit ? Number(credit.amount) : 0,
      paidAt: credit ? credit.created_at : null,
      sameDevice: facts.sameDevice,
    };
  });

  return {
    rewardAmount: REFERRAL_REWARD_AMOUNT,
    rows,
    attempts: attempts.data.map((a) => ({
      id: a.id, at: a.created_at, text: a.entered_text, outcome: a.outcome, customer: show(a.customer_id),
    })),
  };
}

/**
 * Records a referral the signup missed (a mistyped code). Pays nothing by itself: it is
 * an ordinary pending referral, rewarded when the friend next pays for a session.
 */
async function linkMissed(referrerMobile, friendMobile) {
  const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);
  const [a, b] = [digits(referrerMobile), digits(friendMobile)];
  const refuse = (message) => ({ ok: false, message });
  if (a.length !== 10 || b.length !== 10) return refuse('Enter both 10-digit mobile numbers.');
  if (a === b) return refuse('A customer cannot refer themselves.');
  const [referrer, friend] = await Promise.all([
    findCustomerByPhone(db, a, 'id, name, referral_code, created_at'),
    findCustomerByPhone(db, b, 'id, name, created_at'),
  ]);
  if (!referrer) return refuse(`No customer has the number ${a}.`);
  if (!friend) return refuse(`No customer has the number ${b}.`);
  if (!referrer.referral_code) return refuse('The first customer has no referral code yet. Ask them to open Refer A Friend once.');
  if (new Date(friend.created_at) < new Date(referrer.created_at)) {
    return refuse('The friend joined before the person who shared the code, so this cannot be a referral.');
  }
  if (await sharedPhone(referrer.id, friend.id)) {
    return refuse('Both accounts have been used on the same phone, so this referral would not be rewarded.');
  }
  if (!(await createReferral(referrer, friend.id))) return refuse('This friend is already linked to a referral.');
  await recordAttempt(friend.id, referrer.referral_code, 'linked_by_admin');
  return { ok: true, message: `Linked: ${referrer.name || a} referred ${friend.name || b}. ₹${REFERRAL_REWARD_AMOUNT} will be paid after the friend's next paid session.` };
}

function registerAdminReferralRoutes(app) {
  const { requireAdmin } = require('./adminAuth');
  const h = (fn) => (req, res) => fn(req, res).catch((e) => {
    console.error(`[referrals] ${req.method} ${req.path}:`, e.message);
    res.status(500).json({ success: false, message: 'Could not load referrals. Please try again.' });
  });
  app.get('/api/admin/referrals', requireAdmin, h(async (req, res) => {
    res.json({ success: true, ...(await overview()) });
  }));
  app.post('/api/admin/referrals/link', requireAdmin, h(async (req, res) => {
    const r = await linkMissed(req.body?.referrerMobile, req.body?.friendMobile);
    res.status(r.ok ? 200 : 400).json({ success: r.ok, message: r.message });
  }));
}

module.exports = {
  REFERRAL_REWARD_AMOUNT, candidateCodes, findReferrer, recordAttempt, createReferral, sharedPhone,
  stageOf, overview, linkMissed, registerAdminReferralRoutes,
};
