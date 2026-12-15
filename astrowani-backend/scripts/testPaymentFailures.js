// Checks the Payment Failures report: pure arithmetic offline, then the real route on a
// bare Express app against the LIVE database (index.js is never booted).
//
// Razorpay keys live only on the VPS, so the live part stubs razorpay.listPayments with
// payments built from real wallet_recharges rows (real order ids, real customers): the
// joins, activity reads and customer lists are real, only the Razorpay read is not.
//
//   node --env-file=.env scripts/testPaymentFailures.js
if (typeof WebSocket === 'undefined') global.WebSocket = require('ws');
const path = require('path');
const { pathToFileURL } = require('url');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL', name); } };

const razorpay = require('../src/razorpay');
const routes = require('../src/paymentFailureRoutes');

const T0 = Date.parse('2026-12-01T06:30:00Z');
const pay = (o) => ({ order_id: null, amount: 5000, status: 'failed', method: 'upi', contact: '+919000000001', created_at: Math.floor((T0 + (o.min || 0) * 60e3) / 1000), ...o });

function offline() {
  const raw = [
    pay({ id: 'p1', method: 'wallet', wallet: 'phonepe', error_reason: 'payment_failed', dashboard_error_reason: 'Gateway – Technical error', min: 0 }),
    pay({ id: 'p2', method: 'wallet', wallet: 'phonepe', error_reason: 'payment_failed', min: 1 }),
    pay({ id: 'p3', method: 'upi', status: 'captured', min: 5 }),
    pay({ id: 'p4', contact: '+919000000002', error_reason: 'payment_timed_out', min: 10 }),
    pay({ id: 'p5', contact: '+919000000003', status: 'captured', min: 20 }),
    pay({ id: 'p6', contact: '+919000000003', error_reason: 'insufficient_funds', min: 30 }),
    pay({ id: 'p7', contact: '+919000000003', status: 'captured', min: 30 + 60 * 5 }),
  ];
  const payments = raw.map(routes.normalizePayment).map((p) => ({ ...p, purpose: 'Wallet recharge', customerId: null }));
  const r = routes.buildReport({
    payments, customers: new Map(), activity: { ev: new Map(), lastSeen: new Map(), paidBefore: new Map() },
    enabled: [{ key: 'upi', label: 'UPI', group: 'UPI' }, { key: 'wallet:amazonpay', label: 'Amazon Pay', group: 'Wallet' }],
    from: T0 - 86400e3, to: T0 + 86400e3, days: 2,
  });
  ok(r.totals.attempts === 7 && r.totals.failed === 4 && r.totals.paid === 3, 'totals count attempts, failures, successes');
  ok(r.totals.failedAmount === 200, 'money not collected sums failed amounts');
  ok(r.totals.peopleFailed === 3, 'three people had a failure');
  ok(r.outcome.paidSoon === 1 && r.outcome.paidLater === 1 && r.outcome.nothing === 1, 'outcome buckets: soon / later / nothing');
  ok(r.totals.neverPaid === 1 && r.totals.triedOnce === 1, 'never paid and tried once');
  ok(r.totals.switched === 1, 'the wallet customer counts as switching to UPI');
  const ph = r.byMethod.find((m) => m.key === 'wallet:phonepe');
  ok(ph && ph.label === 'PhonePe Wallet' && ph.failed === 2 && ph.failRate === 100, 'PhonePe Wallet row');
  ok(ph && ph.enabled === false, 'a used but not-enabled method is flagged');
  const amz = r.byMethod.find((m) => m.key === 'wallet:amazonpay');
  ok(amz && amz.attempts === 0 && amz.enabled, 'an enabled but unused method is still listed');
  const reason = r.byReason.find((x) => x.key === 'payment_failed');
  ok(reason && reason.failed === 2 && reason.recovered === 2 && reason.razorpay === 'Gateway – Technical error', 'reason row counts recovery and keeps Razorpay label');
  ok(r.byReason.find((x) => x.key === 'insufficient_funds').recovered === 1, 'insufficient funds recovered 5 h later');
  const first = r.firstVsReturning.find((g) => g.key === 'first');
  const ret = r.firstVsReturning.find((g) => g.key === 'returning');
  ok(first.attempts === 5 && first.failed === 3 && ret.attempts === 2 && ret.failed === 1, 'first-time vs returning split at the first success');
  ok(r.byHour.reduce((s, h) => s + h.attempts, 0) === 7, 'hours add up');
  ok(r.byDay.reduce((s, d) => s + d.attempts, 0) === 7, 'days add up');
  {
    const perMethod = {};
    for (const d of r.byDay) for (const [k, v] of Object.entries(d.methods || {})) {
      perMethod[k] = perMethod[k] || { attempts: 0, failed: 0 };
      perMethod[k].attempts += v.attempts; perMethod[k].failed += v.failed;
    }
    const used = r.byMethod.filter((m) => m.attempts > 0);
    ok(used.length > 0 && used.every((m) => perMethod[m.key]
      && perMethod[m.key].attempts === m.attempts && perMethod[m.key].failed === m.failed),
    'per-day method lines add up to each method total');
    const busy = r.byDay.filter((d) => d.attempts > 0);
    ok(busy.length > 0 && busy.every((d) => typeof d.failRate === 'number' && d.failRate >= 0 && d.failRate <= 100), 'daily failure rate is set on days with payments');
    ok(r.byDay.filter((d) => !d.attempts).every((d) => d.failRate === null), 'empty days have no rate (a gap, not 0%)');
  }
  ok(routes.purposeOf(null, 'More minutes with your astrologer') === 'More minutes after free call', 'more-minutes purpose');
  ok(routes.purposeOf('wallet', 'आपके ज्योतिषी के साथ और मिनट') === 'More minutes after free call', 'Hindi more-minutes purpose');
  ok(routes.purposeOf('shagun', '') === 'Shagun / Dakshina' && routes.purposeOf('shop', 'x') === 'Wani Shop order', 'shagun and shop purposes');
  return r;
}

async function storyChecks(report) {
  const story = await import(pathToFileURL(path.resolve(__dirname, '../../astrowani-admin/src/utils/paymentFailureStory.js')).href);
  const rows = story.customerRows(report.people, 'wallet:phonepe');
  ok(rows.length === 1, 'PhonePe call list has the one wallet customer');
  const s = rows[0].story;
  ok(s.failuresOnMethod.length === 2, 'both PhonePe failures are counted');
  ok(/^Switched to UPI and paid ₹50, 5 min later$/.test(s.outcome), `outcome text: ${s.outcome}`);
  ok(s.stepsText === 'PhonePe Wallet failed → paid ₹50 by UPI', `steps text: ${s.stepsText}`);
  const all = story.customerRows(report.people, null);
  ok(all.length === 3, 'all-methods list has every customer with a failure');
  const once = all.find((r) => r.story.triedOnce);
  ok(once && once.story.outcome === 'Never tried to pay again', 'tried-once text');
  ok(story.appStory({ activity: [{ at: '2026-12-01T07:00:00Z', kind: 'free_ai_chat' }, { at: '2026-12-01T05:00:00Z', kind: 'paid_chat' }] }, '2026-12-01T06:30:00Z').text === '1 free AI chat',
    'app story counts only what happened after the failure');
  ok(story.fmtIst('2026-12-08T20:33:58Z') === '9 Dec 2026, 02:03 am', `IST formatting: ${story.fmtIst('2026-12-08T20:33:58Z')}`);
}

async function live() {
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const since = new Date(Date.now() - 14 * 86400e3).toISOString();
  const { data: recharges, error } = await db.from('wallet_recharges')
    .select('razorpay_order_id, customer_id, amount, status, created_at').gte('created_at', since).not('razorpay_order_id', 'is', null);
  if (error) throw error;
  ok(recharges.length > 10, `positive control: ${recharges.length} real recharges in 14 days`);
  const stub = recharges.map((w, i) => ({
    id: `pay_test${i}`, order_id: w.razorpay_order_id, amount: Math.round(Number(w.amount) * 100),
    status: w.status === 'paid' ? 'captured' : 'failed', method: i % 3 ? 'upi' : 'wallet', wallet: i % 3 ? null : 'phonepe',
    error_reason: w.status === 'paid' ? null : 'payment_timed_out', contact: null,
    created_at: Math.floor(new Date(w.created_at).getTime() / 1000), description: 'Wallet Recharge',
  }));
  razorpay.listPayments = async () => stub;
  razorpay.isConfigured = () => true;

  const app = express();
  routes(app);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
    const token = jwt.sign({ id: admin.id, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const noAuth = await fetch(`${base}/api/admin/payment-failures?days=14`);
    ok(noAuth.status === 401, `no token refused (${noAuth.status})`);
    const custToken = jwt.sign({ id: '00000000-0000-0000-0000-000000000000', role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const asCustomer = await fetch(`${base}/api/admin/payment-failures?days=14`, { headers: { Authorization: `Bearer ${custToken}` } });
    ok(asCustomer.status === 403, `customer token refused (${asCustomer.status})`);

    const t0 = Date.now();
    const res = await fetch(`${base}/api/admin/payment-failures?days=14&refresh=1`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json();
    ok(res.status === 200 && body.success, `admin gets the report (${res.status} ${body.message || ''})`);
    console.log(`  built in ${Date.now() - t0} ms: ${body.totals?.attempts} payments, ${body.people?.length} people with a failure`);
    ok(body.totals.attempts === stub.length, 'every stubbed payment is counted');
    ok(body.totals.failed === stub.filter((s) => s.status === 'failed').length, 'failures counted');
    const failedCustomers = new Set(recharges.filter((r) => r.status !== 'paid').map((r) => r.customer_id));
    ok(body.people.length === failedCustomers.size, `one person per real customer with a failure (${body.people.length} vs ${failedCustomers.size})`);
    ok(body.people.every((p) => p.customerId && p.phone), 'every person resolved to a customer with a phone');
    ok(body.people.filter((p) => p.name).length >= body.people.length * 0.9, 'names resolved');
    ok(body.people.some((p) => p.activity.length > 0), 'app activity attached for at least one person');
    ok(body.people.every((p) => p.payments.some((x) => x.failed)), 'only people with a failure are listed');
    ok(body.byPurpose.some((g) => g.label === 'Wallet recharge'), 'purpose resolved from wallet_recharges');
    const again = await fetch(`${base}/api/admin/payment-failures?days=14`, { headers: { Authorization: `Bearer ${token}` } });
    ok((await again.json()).cached === true, 'second read is served from cache');
  } finally {
    server.close();
  }
}

(async () => {
  const report = offline();
  await storyChecks(report);
  await live();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
