/**
 * PAYMENT FAILURES — admin report (GET /api/admin/payment-failures?days=30).
 *
 * Every payment Razorpay recorded in the window, read from RAZORPAY rather than our own
 * tables: a payment that failed at the gateway leaves nothing in wallet_recharges beyond
 * an order stuck at 'created', with no reason. Razorpay is the only place the reason,
 * the method and the wallet are recorded.
 *
 * Each payment is then tied to a customer (by order id through wallet_recharges /
 * dakshina_payments / orders, else by phone number) so the admin can see, per failure,
 * what the person did next: retried, switched method, paid later, used the app for
 * free, or left. That is what the "call this customer" lists on the page are built from.
 *
 * Read-only. Cached in memory per window for CACHE_MS because one 90-day read is ~25
 * Razorpay API pages; ?refresh=1 bypasses it.
 */
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');
const razorpay = require('./razorpay');
const { requireAdmin } = require('./adminRoutes');
const { pagedSelect, chunkIds } = require('./pagedSelect');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const IST_OFFSET_MS = 5.5 * 3600e3;
const CACHE_MS = 10 * 60e3;
const METHODS_CACHE_MS = 6 * 3600e3;
const MAX_DAYS = 90;
const RECOVERED_WITHIN_MIN = 60;

const WALLET_LABELS = {
  phonepe: 'PhonePe Wallet', amazonpay: 'Amazon Pay', airtelmoney: 'Airtel Payments Bank',
  paytm: 'Paytm Wallet', mobikwik: 'MobiKwik', freecharge: 'Freecharge', jiomoney: 'JioMoney',
  olamoney: 'Ola Money', payzapp: 'PayZapp', phonepeswitch: 'PhonePe Switch',
};
const METHOD_LABELS = { upi: 'UPI', card: 'Card', netbanking: 'Net banking', emi: 'EMI', paylater: 'Pay Later', cardless_emi: 'Cardless EMI', bank_transfer: 'Bank transfer', app: 'App' };

const REASON_LABELS = {
  payment_timed_out: 'Not approved in time (UPI/app opened, never finished)',
  insufficient_funds: 'Not enough money in the account',
  payment_failed: 'Declined by the wallet or bank',
  payment_cancelled: 'Customer cancelled',
  incorrect_pin: 'Wrong UPI PIN',
  pin_attempts_exceeded: 'Too many wrong PIN attempts',
  instrument_not_accepted: 'UPI from a wallet or credit line: not enabled on our account',
  bank_account_invalid: 'Bank account invalid or closed',
  payment_declined: 'Declined by the bank or UPI network',
  debit_instrument_blocked: 'Bank account blocked or frozen',
  bank_technical_error: 'Bank technical error',
  card_declined: 'Card declined',
  authentication_failed: 'Card OTP / verification failed',
  incorrect_card_details: 'Wrong card details',
  transaction_limit_exceeded: 'Daily limit exceeded',
  transaction_amount_limit_exceeded: 'Amount over the limit',
  remitter_invalid_transaction: 'Rejected by the payer bank',
  request_validation_failed: 'Request rejected',
};

const humanize = (s) => String(s || '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

function methodOf(p) {
  if (p.method === 'wallet') {
    const w = String(p.wallet || 'other').toLowerCase();
    return { key: `wallet:${w}`, label: WALLET_LABELS[w] || `${humanize(w)} wallet`, group: 'Wallet' };
  }
  if (p.method === 'paylater') {
    const w = String(p.wallet || p.provider || 'other').toLowerCase();
    return { key: `paylater:${w}`, label: `Pay Later: ${humanize(w)}`, group: 'Pay Later' };
  }
  const m = String(p.method || 'unknown');
  return { key: m, label: METHOD_LABELS[m] || humanize(m), group: METHOD_LABELS[m] || humanize(m) };
}

function reasonOf(p) {
  if (p.status !== 'failed') return null;
  const key = p.error_reason || p.error_code || 'unknown';
  return {
    key,
    label: REASON_LABELS[key] || p.dashboard_error_reason || humanize(key),
    razorpay: p.dashboard_error_reason || null,
    source: p.error_source || null,
    detail: p.error_description || null,
  };
}

const PAID = new Set(['captured', 'refunded']);
const phone10 = (c) => { const d = String(c || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : null; };
const istDay = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const istHour = (ms) => new Date(ms + IST_OFFSET_MS).getUTCHours();

/** One Razorpay payment, reduced to what the page uses. Pure. */
function normalizePayment(p) {
  const m = methodOf(p);
  return {
    id: p.id,
    orderId: p.order_id || null,
    at: Number(p.created_at) * 1000,
    amount: Number(p.amount || 0) / 100,
    status: p.status,
    paid: PAID.has(p.status),
    failed: p.status === 'failed',
    methodKey: m.key,
    methodLabel: m.label,
    methodGroup: m.group,
    reason: reasonOf(p),
    description: p.description || '',
    phone: phone10(p.contact),
  };
}

/** Razorpay's enabled methods for this account, so methods nobody used still get listed. */
let methodsCache = { at: 0, list: null };
async function enabledMethods() {
  if (methodsCache.list && Date.now() - methodsCache.at < METHODS_CACHE_MS) return methodsCache.list;
  if (!razorpay.RAZORPAY_KEY_ID) return [];
  try {
    const { data } = await axios.get('https://api.razorpay.com/v1/methods', {
      auth: { username: razorpay.RAZORPAY_KEY_ID, password: '' }, timeout: 10000,
    });
    const list = [];
    if (data.upi) list.push({ key: 'upi', label: 'UPI', group: 'UPI' });
    if (data.card) list.push({ key: 'card', label: 'Card', group: 'Card' });
    if (data.netbanking && Object.keys(data.netbanking).length) list.push({ key: 'netbanking', label: 'Net banking', group: 'Net banking' });
    for (const [w, on] of Object.entries(data.wallet || {})) {
      if (on) list.push({ key: `wallet:${w}`, label: WALLET_LABELS[w] || `${humanize(w)} wallet`, group: 'Wallet' });
    }
    for (const [w, on] of Object.entries(data.paylater || {})) {
      if (on) list.push({ key: `paylater:${w}`, label: `Pay Later: ${humanize(w)}`, group: 'Pay Later' });
    }
    if (data.emi) list.push({ key: 'emi', label: 'EMI', group: 'EMI' });
    methodsCache = { at: Date.now(), list };
    return list;
  } catch (err) {
    console.warn('[paymentFailures] could not read enabled methods:', err.response?.status || err.message);
    return methodsCache.list || [];
  }
}

async function selectIn(table, cols, col, values, extra) {
  const out = [];
  for (const part of chunkIds(values)) {
    const { rows } = await pagedSelect(() => {
      let q = db.from(table).select(cols).in(col, part);
      if (extra) q = extra(q);
      return q;
    });
    out.push(...rows);
  }
  return out;
}

/** Who each payment belongs to, and what it was for. */
async function attachCustomers(payments) {
  const orderIds = [...new Set(payments.map((p) => p.orderId).filter(Boolean))];
  const byOrder = new Map();
  const put = (rows, purpose) => rows.forEach((r) => byOrder.set(r.razorpay_order_id, { customerId: r.customer_id, purpose }));
  put(await selectIn('wallet_recharges', 'razorpay_order_id, customer_id', 'razorpay_order_id', orderIds), 'wallet');
  put(await selectIn('dakshina_payments', 'razorpay_order_id, customer_id', 'razorpay_order_id', orderIds), 'shagun');
  put(await selectIn('orders', 'razorpay_order_id, customer_id', 'razorpay_order_id', orderIds), 'shop');

  const ids = new Set([...byOrder.values()].map((v) => v.customerId).filter(Boolean));
  const phonesNeeded = [...new Set(payments.filter((p) => !byOrder.get(p.orderId)?.customerId && p.phone).map((p) => p.phone))];
  const byPhone = new Map();
  if (phonesNeeded.length) {
    const variants = phonesNeeded.flatMap((ph) => [ph, `+91${ph}`, `91${ph}`]);
    for (const r of await selectIn('customers', 'id, mobile', 'mobile', variants)) {
      const ph = phone10(r.mobile);
      if (ph && !byPhone.has(ph)) byPhone.set(ph, r.id);
      ids.add(r.id);
    }
  }

  const customers = new Map();
  for (const r of await selectIn('customers', 'id, name, mobile, created_at, platform, acquisition_source, app_removed_at, wallet_balance', 'id', [...ids])) {
    customers.set(r.id, r);
  }

  for (const p of payments) {
    const link = byOrder.get(p.orderId);
    p.customerId = link?.customerId || (p.phone ? byPhone.get(p.phone) : null) || null;
    p.purpose = purposeOf(link?.purpose, p.description);
  }
  return customers;
}

function purposeOf(table, description) {
  const d = String(description || '').toLowerCase();
  if (table === 'shagun' || /shagun|dakshina/.test(d)) return 'Shagun / Dakshina';
  if (table === 'shop') return 'Wani Shop order';
  if (/minutes|मिनट/.test(d)) return 'More minutes after free call';
  if (table === 'wallet' || /wallet/.test(d)) return 'Wallet recharge';
  return description ? String(description).slice(0, 40) : 'Other';
}

/** App activity after the window start, per customer, as a sorted [{at, kind}] list. */
async function activityFor(customerIds, fromIso) {
  const ids = [...customerIds];
  const ev = new Map(ids.map((id) => [id, []]));
  const add = (id, at, kind) => { const l = ev.get(id); if (l && at) l.push({ at: new Date(at).getTime(), kind }); };
  if (!ids.length) return { ev, lastSeen: new Map(), paidBefore: new Map() };

  const since = (q, col) => q.gte(col, fromIso);
  for (const r of await selectIn('chat_sessions', 'caller_id, started_at, is_free, call_type', 'caller_id', ids, (q) => since(q, 'started_at'))) {
    add(r.caller_id, r.started_at, r.is_free ? 'free_session' : `paid_${r.call_type === 'video' ? 'video' : r.call_type === 'audio' || r.call_type === 'voice' ? 'call' : 'chat'}`);
  }
  for (const r of await selectIn('chat_requests', 'caller_id, created_at', 'caller_id', ids, (q) => since(q, 'created_at'))) add(r.caller_id, r.created_at, 'chat_request');
  for (const r of await selectIn('call_requests', 'customer_id, created_at', 'customer_id', ids, (q) => since(q, 'created_at'))) add(r.customer_id, r.created_at, 'call_request');
  for (const r of await selectIn('free_call_attempts', 'customer_id, created_at', 'customer_id', ids, (q) => since(q, 'created_at'))) add(r.customer_id, r.created_at, 'free_call');
  // One event per hour is plenty: a chat is dozens of messages.
  const botSeen = new Set();
  for (const r of await selectIn('free_bot_chat_messages', 'customer_id, created_at', 'customer_id', ids, (q) => since(q, 'created_at').eq('sender', 'customer'))) {
    const k = `${r.customer_id}|${String(r.created_at).slice(0, 13)}`;
    if (!botSeen.has(k)) { botSeen.add(k); add(r.customer_id, r.created_at, 'free_ai_chat'); }
  }
  for (const l of ev.values()) l.sort((a, b) => a.at - b.at);

  const lastSeen = new Map();
  for (const r of await selectIn('customer_devices', 'customer_id, last_seen_at', 'customer_id', ids)) {
    const t = r.last_seen_at ? new Date(r.last_seen_at).getTime() : 0;
    if (t > (lastSeen.get(r.customer_id) || 0)) lastSeen.set(r.customer_id, t);
  }
  // Paid recharges at ANY time, so "first-time payer" is not limited to the window.
  const paidBefore = new Map();
  for (const r of await selectIn('wallet_recharges', 'customer_id, created_at', 'customer_id', ids, (q) => q.eq('status', 'paid'))) {
    const t = new Date(r.created_at).getTime();
    const cur = paidBefore.get(r.customer_id);
    if (!cur || t < cur) paidBefore.set(r.customer_id, t);
  }
  return { ev, lastSeen, paidBefore };
}

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/**
 * Everything the page draws, from normalized payments + customer data. Pure, so the
 * arithmetic is testable without Razorpay or the database.
 */
function buildReport({ payments, customers, activity, enabled, from, to, days }) {
  const P = [...payments].sort((a, b) => a.at - b.at);
  const personKey = (p) => p.customerId || (p.phone ? `phone:${p.phone}` : `pay:${p.id}`);
  const people = new Map();
  for (const p of P) {
    const k = personKey(p);
    if (!people.has(k)) people.set(k, { key: k, customerId: p.customerId, phone: p.phone, payments: [] });
    people.get(k).payments.push(p);
  }
  const firstPaidEver = (person) => {
    const a = person.customerId ? activity.paidBefore.get(person.customerId) : null;
    const b = person.payments.find((p) => p.paid)?.at;
    return Math.min(a ?? Infinity, b ?? Infinity);
  };

  const F = P.filter((p) => p.failed);
  const totals = {
    attempts: P.length,
    paid: P.filter((p) => p.paid).length,
    failed: F.length,
    failRate: pct(F.length, P.length),
    failedAmount: Math.round(F.reduce((s, p) => s + p.amount, 0)),
    paidAmount: Math.round(P.filter((p) => p.paid).reduce((s, p) => s + p.amount, 0)),
  };

  // Per person: their FIRST failure in the window decides the outcome bucket.
  const outcome = { paidSoon: 0, paidLater: 0, usedApp: 0, nothing: 0 };
  let peopleFailed = 0, neverPaid = 0, uninstalled = 0, triedOnce = 0, switched = 0, firstTime = 0, firstTimeNever = 0;
  const personOut = [];
  for (const person of people.values()) {
    const fi = person.payments.findIndex((p) => p.failed);
    if (fi < 0) continue;
    peopleFailed += 1;
    const f = person.payments[fi];
    const later = person.payments.slice(fi + 1);
    const paid = later.find((p) => p.paid);
    const isFirst = !(firstPaidEver(person) < f.at);
    if (isFirst) firstTime += 1;
    const cust = person.customerId ? customers.get(person.customerId) : null;
    const acts = person.customerId ? (activity.ev.get(person.customerId) || []).filter((e) => e.at > f.at) : [];
    if (paid) {
      if ((paid.at - f.at) / 60e3 <= RECOVERED_WITHIN_MIN) outcome.paidSoon += 1; else outcome.paidLater += 1;
    } else {
      neverPaid += 1;
      if (isFirst) firstTimeNever += 1;
      if (acts.length) outcome.usedApp += 1; else outcome.nothing += 1;
      if (cust?.app_removed_at) uninstalled += 1;
      if (!later.length) triedOnce += 1;
    }
    if (new Set(person.payments.slice(fi).map((p) => p.methodKey)).size > 1) switched += 1;
    personOut.push({
      key: person.key,
      customerId: person.customerId,
      name: cust?.name || null,
      phone: phone10(cust?.mobile) || person.phone,
      signupAt: cust?.created_at || null,
      platform: cust?.platform || null,
      source: cust?.acquisition_source || null,
      removedAt: cust?.app_removed_at || null,
      lastSeen: person.customerId && activity.lastSeen.get(person.customerId) ? new Date(activity.lastSeen.get(person.customerId)).toISOString() : null,
      balance: cust ? Number(cust.wallet_balance || 0) : null,
      firstPaidAt: Number.isFinite(firstPaidEver(person)) ? new Date(firstPaidEver(person)).toISOString() : null,
      payments: person.payments.map((p) => ({
        id: p.id, at: new Date(p.at).toISOString(), amount: p.amount, status: p.status, paid: p.paid, failed: p.failed,
        methodKey: p.methodKey, methodLabel: p.methodLabel, purpose: p.purpose,
        reason: p.reason ? p.reason.label : null, razorpayReason: p.reason ? p.reason.razorpay : null,
      })),
      activity: (person.customerId ? activity.ev.get(person.customerId) || [] : [])
        .filter((e) => e.at >= f.at).slice(0, 300).map((e) => ({ at: new Date(e.at).toISOString(), kind: e.kind })),
    });
  }

  const group = (keyFn, labelFn) => {
    const m = new Map();
    for (const p of P) {
      const k = keyFn(p);
      if (!m.has(k)) m.set(k, { key: k, label: labelFn(p), attempts: 0, paid: 0, failed: 0, failedAmount: 0 });
      const g = m.get(k);
      g.attempts += 1; if (p.paid) g.paid += 1;
      if (p.failed) { g.failed += 1; g.failedAmount += p.amount; }
    }
    return [...m.values()].map((g) => ({ ...g, failedAmount: Math.round(g.failedAmount), failRate: pct(g.failed, g.attempts) }))
      .sort((a, b) => b.attempts - a.attempts);
  };

  const byMethod = group((p) => p.methodKey, (p) => p.methodLabel).map((g) => ({
    ...g, group: P.find((p) => p.methodKey === g.key)?.methodGroup || g.label, enabled: true,
  }));
  for (const m of enabled) {
    if (!byMethod.some((g) => g.key === m.key)) byMethod.push({ key: m.key, label: m.label, group: m.group, attempts: 0, paid: 0, failed: 0, failedAmount: 0, failRate: 0, enabled: true });
  }
  const enabledKeys = new Set(enabled.map((m) => m.key));
  if (enabled.length) byMethod.forEach((g) => { g.enabled = enabledKeys.has(g.key); });

  const reasons = new Map();
  for (const person of people.values()) {
    person.payments.forEach((p, i) => {
      if (!p.failed) return;
      const k = p.reason.key;
      if (!reasons.has(k)) reasons.set(k, { key: k, label: p.reason.label, razorpay: p.reason.razorpay, source: p.reason.source, failed: 0, recovered: 0, people: new Set() });
      const r = reasons.get(k);
      r.failed += 1; r.people.add(person.key);
      if (person.payments.slice(i + 1).some((q) => q.paid)) r.recovered += 1;
    });
  }
  const byReason = [...reasons.values()].map((r) => ({ ...r, people: r.people.size, recoveredRate: pct(r.recovered, r.failed) }))
    .sort((a, b) => b.failed - a.failed);

  const days_ = [];
  for (let t = from; t <= to; t += 86400e3) days_.push(istDay(t));
  const byDayMap = new Map([...new Set(days_)].map((d) => [d, { day: d, attempts: 0, paid: 0, failed: 0, methods: {} }]));
  for (const p of P) {
    const d = byDayMap.get(istDay(p.at));
    if (!d) continue;
    d.attempts += 1; if (p.paid) d.paid += 1; if (p.failed) d.failed += 1;
    const m = d.methods[p.methodKey] || (d.methods[p.methodKey] = { attempts: 0, failed: 0 });
    m.attempts += 1; if (p.failed) m.failed += 1;
  }
  for (const d of byDayMap.values()) d.failRate = d.attempts ? pct(d.failed, d.attempts) : null;
  const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: h, attempts: 0, failed: 0 }));
  for (const p of P) { const h = byHour[istHour(p.at)]; h.attempts += 1; if (p.failed) h.failed += 1; }
  byHour.forEach((h) => { h.failRate = pct(h.failed, h.attempts); });

  const firstVsReturning = [
    { key: 'first', label: 'First-time payers', attempts: 0, failed: 0 },
    { key: 'returning', label: 'Customers who had paid before', attempts: 0, failed: 0 },
  ];
  for (const person of people.values()) {
    const first = firstPaidEver(person);
    for (const p of person.payments) {
      const g = firstVsReturning[first < p.at ? 1 : 0];
      g.attempts += 1; if (p.failed) g.failed += 1;
    }
  }
  firstVsReturning.forEach((g) => { g.failRate = pct(g.failed, g.attempts); });

  return {
    range: { days, from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    totals: { ...totals, peopleFailed, neverPaid, uninstalled, triedOnce, switched, firstTime, firstTimeNever },
    outcome,
    byDay: [...byDayMap.values()],
    byHour,
    byMethod,
    byReason,
    byPurpose: group((p) => p.purpose, (p) => p.purpose),
    firstVsReturning,
    people: personOut.sort((a, b) => b.payments.find((p) => p.failed).at.localeCompare(a.payments.find((p) => p.failed).at)),
  };
}

const cache = new Map();

module.exports = function registerPaymentFailureRoutes(app) {
  app.get('/api/admin/payment-failures', requireAdmin, async (req, res) => {
    const days = Math.min(MAX_DAYS, Math.max(1, parseInt(req.query.days, 10) || 30));
    const hit = cache.get(days);
    if (hit && !req.query.refresh && Date.now() - hit.at < CACHE_MS) {
      return res.json({ success: true, cached: true, generatedAt: new Date(hit.at).toISOString(), ...hit.data });
    }
    if (!razorpay.isConfigured()) {
      return res.status(503).json({ success: false, message: 'Razorpay keys are not set on this server.' });
    }
    try {
      const to = Date.now();
      const from = to - days * 86400e3;
      const raw = await razorpay.listPayments({ fromUnix: Math.floor(from / 1000), toUnix: Math.floor(to / 1000), hardCap: 8000 });
      const payments = raw.map(normalizePayment);
      const [customers, enabled] = await Promise.all([attachCustomers(payments), enabledMethods()]);
      const ids = new Set(payments.map((p) => p.customerId).filter(Boolean));
      const activity = await activityFor(ids, new Date(from).toISOString());
      const data = buildReport({ payments, customers, activity, enabled, from, to, days });
      data.truncated = raw.length >= 8000;
      cache.set(days, { at: Date.now(), data });
      return res.json({ success: true, cached: false, generatedAt: new Date().toISOString(), ...data });
    } catch (err) {
      console.error('[paymentFailures]', err.response?.data || err.message);
      return res.status(502).json({ success: false, message: 'Could not build the payment failure report.' });
    }
  });
};

module.exports.normalizePayment = normalizePayment;
module.exports.buildReport = buildReport;
module.exports.purposeOf = purposeOf;
