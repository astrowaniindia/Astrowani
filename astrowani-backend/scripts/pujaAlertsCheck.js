// Book a Pandit alerts, checked against the LIVE database through the real routes.
//
//   node --env-file=.env scripts/pujaAlertsCheck.js
//
// index.js is NEVER booted (it starts the billing worker against production): only
// src/pujaBookingRoutes.js is mounted on a bare Express app on an ephemeral port.
// The email (src/mailer.js) and push (src/push.js) senders are REPLACED before the
// routes load, so nothing is sent; every call is captured and asserted on instead.
// Uses the store-reviewer customer (9999999999); every row it writes is deleted, and
// the teardown is asserted.

try { globalThis.WebSocket = globalThis.WebSocket || require('ws'); } catch (_) {}
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

// ── stub the two senders before anything requires them ──────────────────────
const emails = [];
const pushes = [];
const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '..', 'src', rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
stub('mailer.js', { sendAlertEmail: async (m) => { emails.push(m); return { sent: true }; }, isConfigured: () => true });
const realPush = require('../src/push');
stub('push.js', { ...realPush, sendPush: async (tokens, m) => { pushes.push({ tokens, ...m }); return { successCount: 1, failureCount: 0 }; } });

const alerts = require('../src/pujaAlerts');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

let pass = 0; let fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  PASS ', name); } else { fail++; console.log('  FAIL ', name, extra); } };

function offline() {
  console.log('callDueAt (IST hours 8 am to 9 pm, 40 minutes)');
  const ist = (s) => new Date(s + '+05:30');
  const due = (s) => new Date(alerts.callDueAt(ist(s)).getTime() + 5.5 * 3600e3).toISOString().slice(0, 16);
  ok(due('2026-12-13T10:00:00') === '2026-12-13T10:40', 'daytime booking: 40 minutes later', due('2026-12-13T10:00:00'));
  ok(due('2026-12-13T20:50:00') === '2026-12-13T21:30', 'just before 9 pm: still 40 minutes', due('2026-12-13T20:50:00'));
  ok(due('2026-12-13T23:10:00') === '2026-12-14T08:40', 'late night: next morning 8:40', due('2026-12-13T23:10:00'));
  ok(due('2026-12-13T05:00:00') === '2026-12-13T08:40', 'early morning: same day 8:40', due('2026-12-13T05:00:00'));
  for (const st of ['assigned', 'confirmed', 'completed', 'cancelled']) {
    const b = { puja_slug: 'griha-pravesh-puja', reference: 'PJ-TEST', pandit_name: 'Pt. Shyam', pandit_decides: true };
    const [t, m] = alerts.STATUS_COPY[st].en(b); const [th, mh] = alerts.STATUS_COPY[st].hi(b);
    ok(t && m && th && mh && !/[₹]|\d+\s*(rs|rupees)/i.test(m + mh), `copy for ${st} in both languages, no price`);
  }
}

async function live() {
  const { data: cust } = await db.from('customers').select('id, mobile').eq('mobile', '9999999999').maybeSingle();
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  if (!cust || !admin) { ok(false, 'fixtures: reviewer customer and an admin exist'); return; }
  const custTok = jwt.sign({ phone: '9999999999', userId: cust.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const adminTok = jwt.sign({ role: 'admin', id: admin.id }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const app = express(); app.use(express.json());
  require('../src/pujaBookingRoutes')(app);
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const call = async (m, u, body, t) => {
    const r = await fetch(base + u, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: body && JSON.stringify(body) });
    const text = await r.text();
    let out = null; try { out = JSON.parse(text); } catch (_) { out = text; }
    return [r.status, out];
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ids = [];
  try {
    console.log('new booking emails the team');
    const good = { pujaSlug: 'griha-pravesh-puja', mode: 'home', panditDecides: true, customerName: 'Test User', citySlug: 'jaipur', addressLine: 'Flat 12', locality: 'Malviya Nagar', pincode: '302017', notes: 'test booking' };
    ok(emails.length === 0, 'control: no email before the booking');
    const [s1, r1] = await call('POST', '/api/puja/bookings', good, custTok);
    ok(s1 === 200 && r1.booking, 'booking accepted', s1);
    ids.push(r1.booking.id);
    await wait(400);
    const e1 = emails.find((e) => e.subject.includes(r1.booking.reference));
    ok(!!e1, 'team email sent for the new booking');
    ok(e1 && e1.subject.startsWith('New puja booking'), 'subject says it is new', e1 && e1.subject);
    ok(e1 && e1.html.includes('tel:+919999999999'), 'email has a tap-to-call phone number');
    ok(e1 && e1.html.includes('Malviya Nagar') && e1.html.includes('Griha Pravesh'), 'email has the address and puja');
    ok(e1 && /Please call them by \d\d:\d\d IST/.test(e1.html), 'email states the call-by time');

    console.log('overdue reminder, once');
    const created = new Date(r1.booking.created_at);
    const dueAt = alerts.callDueAt(created);
    const before = emails.length;
    await alerts.sweepOverdue(new Date(created.getTime() + 60 * 1000));
    ok(emails.length === before, 'control: one minute in, no reminder');
    // Give the sweep's query a "now" past the due time.
    const late = new Date(Math.max(dueAt.getTime(), created.getTime() + 41 * 60e3) + 60e3);
    await alerts.sweepOverdue(late);
    const rem = emails.slice(before).filter((e) => e.subject.startsWith('STILL WAITING') && e.subject.includes(r1.booking.reference));
    ok(rem.length === 1, 'past the promised time: exactly one reminder', rem.length);
    await alerts.sweepOverdue(new Date(late.getTime() + 30 * 60e3));
    ok(emails.slice(before).filter((e) => e.subject.startsWith('STILL WAITING') && e.subject.includes(r1.booking.reference)).length === 1, 'a later sweep does not send it again');

    console.log('a booking the team has touched is not chased');
    const [, r2] = await call('POST', '/api/puja/bookings', { ...good, notes: 'second' }, custTok);
    ids.push(r2.booking.id);
    await wait(300);
    const [sN] = await call('PATCH', `/api/admin/puja-bookings/${r2.booking.id}`, { adminNotes: 'called, waiting for a pandit' }, adminTok);
    ok(sN === 200, 'admin note saved');
    const b2 = emails.length;
    await alerts.sweepOverdue(new Date(Math.max(alerts.callDueAt(new Date(r2.booking.created_at)).getTime(), new Date(r2.booking.created_at).getTime() + 41 * 60e3) + 60e3));
    ok(!emails.slice(b2).some((e) => e.subject.includes(r2.booking.reference)), 'touched booking: no reminder');

    console.log('customer is told when the status moves');
    const p0 = pushes.length;
    const [sP] = await call('PATCH', `/api/admin/puja-bookings/${r1.booking.id}`, { panditName: 'Pt. Shyam Sharma' }, adminTok);
    await wait(500);
    ok(sP === 200 && pushes.length === p0, 'control: a pandit name alone (no status change) sends nothing');
    for (const st of ['assigned', 'confirmed', 'completed']) {
      const n = pushes.length;
      await call('PATCH', `/api/admin/puja-bookings/${r1.booking.id}`, { status: st }, adminTok);
      await wait(800);
      const { data: rows } = await db.from('notifications').select('title').eq('customer_id', cust.id).eq('type', 'puja_update').order('created_at', { ascending: false }).limit(1);
      const latest = rows && rows[0] && rows[0].title;
      const want = alerts.STATUS_COPY[st].en({ puja_slug: 'griha-pravesh-puja' })[0];
      ok(latest === want || latest === alerts.STATUS_COPY[st].hi({ puja_slug: 'griha-pravesh-puja' })[0], `${st}: saved in the app's notification list`, latest);
      const sentPush = pushes.length > n;
      const { count: tokenHolders } = await db.from('customer_devices').select('id', { count: 'exact', head: true }).eq('customer_id', cust.id).not('fcm_token', 'is', null);
      ok(sentPush || !tokenHolders, `${st}: push sent to the customer's phone (or they have none)`);
      if (sentPush) ok(pushes[pushes.length - 1].data.type === 'puja_update', `${st}: push carries type puja_update`);
    }
    const n2 = pushes.length;
    await call('PATCH', `/api/admin/puja-bookings/${r1.booking.id}`, { status: 'completed', adminNotes: 'done' }, adminTok);
    await wait(500);
    ok(pushes.length === n2, 'saving the same status again sends nothing');

    console.log('a customer cannot cancel');
    const [sC] = await call('POST', `/api/puja/bookings/${r2.booking.id}/cancel`, {}, custTok);
    ok(sC === 404, 'there is no customer cancel route', sC);
    const { data: still } = await db.from('puja_bookings').select('status').eq('id', r2.booking.id).maybeSingle();
    ok(still && still.status === 'requested', 'the booking is untouched', still && still.status);
  } finally {
    srv.close();
    if (ids.length) await db.from('puja_bookings').delete().in('id', ids);
    await db.from('notifications').delete().eq('customer_id', cust.id).eq('type', 'puja_update');
    const { count: leftB } = await db.from('puja_bookings').select('id', { count: 'exact', head: true }).in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
    const { count: leftN } = await db.from('notifications').select('id', { count: 'exact', head: true }).eq('customer_id', cust.id).eq('type', 'puja_update');
    ok(!leftB && !leftN, 'teardown: no test bookings or notifications left');
  }
}

(async () => {
  offline();
  await live();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
