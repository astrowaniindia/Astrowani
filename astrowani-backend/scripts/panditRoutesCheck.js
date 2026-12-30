#!/usr/bin/env node
// Checks for src/panditRoutes.js (the pandit app, on top of Pandit Applications).
//
//   node --env-file=.env scripts/panditRoutesCheck.js
//
// Part 1 is offline: the accept validator and what a pandit is allowed to see.
// Part 2 mounts ONLY the pandit routes on a bare Express app on an ephemeral port
// (index.js is never booted: it would start the billing worker against production)
// and drives them over real HTTP with locally signed tokens. It only READS: the
// signed-in caller is a made-up customer id with no application, so nothing it
// does can touch a real pandit or a real booking.

// Node 20 has no global WebSocket, which @supabase/realtime-js needs at import
// (CLAUDE.md EO3). Shimmed for this script only; ws is already a dependency.
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');

const assert = require('assert');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET;
if (!SECRET) { console.error('Run with --env-file=.env'); process.exit(2); }
const routes = require('../src/panditRoutes');
const { validateAccept, forPandit, summary } = routes;

let pass = 0; let fail = 0;
const check = (name, fn) => Promise.resolve().then(fn).then(
  () => { pass++; console.log('  ok  ', name); },
  (e) => { fail++; console.log('  FAIL', name, '-', e.message); },
);

async function offline() {
  console.log('Offline');
  const today = '2026-12-22';
  await check('accept: valid date, time, price passes (positive control)', () => {
    const r = validateAccept({ date: '2026-12-25', time: '10:30 am', price: 2100 }, { today });
    assert.deepStrictEqual(r.row, { preferred_date: '2026-12-25', muhurat_time: '10:30 am', final_price: 2100 });
  });
  await check('accept: a past date is refused', () => assert.ok(validateAccept({ date: '2026-12-21', time: '10:30 am', price: 1 }, { today }).error));
  await check('accept: today is allowed', () => assert.ok(validateAccept({ date: today, time: '6:00 pm', price: 1 }, { today }).row));
  await check('accept: zero or missing price refused', () => {
    assert.ok(validateAccept({ date: today, time: '6:00 pm', price: 0 }, { today }).error);
    assert.ok(validateAccept({ date: today, time: '6:00 pm' }, { today }).error);
  });
  await check('accept: missing time refused', () => assert.ok(validateAccept({ date: today, price: 500 }, { today }).error));

  const row = {
    id: 'x', reference: 'PJ-1', puja_slug: 'ganesh-puja', mode: 'home', customer_name: 'Asha', customer_phone: '9876543210',
    notes: 'gotra Kashyap', address_line: 'Flat 2', locality: 'Malviya Nagar', landmark: 'temple', city_name: 'Jaipur', pincode: '302017',
  };
  await check('pandit sees phone and full address while the puja is ahead', () => {
    const v = forPandit({ ...row, status: 'confirmed' });
    assert.strictEqual(v.customerPhone, '9876543210');
    assert.strictEqual(v.address.line, 'Flat 2');
    assert.strictEqual(v.notes, 'gotra Kashyap');
  });
  await check('after the puja, phone, house, pincode and notes are hidden', () => {
    const v = forPandit({ ...row, status: 'completed' });
    assert.strictEqual(v.customerPhone, null);
    assert.strictEqual(v.address.line, null);
    assert.strictEqual(v.address.pincode, null);
    assert.strictEqual(v.notes, null);
    assert.strictEqual(v.address.locality, 'Malviya Nagar');
  });
  await check('the app summary never carries gothra or jaati', () => {
    const s = summary({ id: 'a', full_name: 'R', gothra: 'Kashyap', jaati: 'X', status: 'approved', languages: [], pujas: [], cities: [] });
    assert.ok(!('gothra' in s) && !('jaati' in s));
    assert.strictEqual(s.isAvailable, true);
  });
}

async function overHttp() {
  console.log('Over HTTP (read-only)');
  const app = express();
  app.use(express.json());
  routes(app);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  // A customer id no real row has: customerFromReq returns it, and no application matches.
  const nobody = '00000000-0000-4000-8000-00000000c0de';
  const customer = jwt.sign({ role: 'customer', userId: nobody, id: nobody }, SECRET);
  const astrologer = jwt.sign({ role: 'astrologer', astroId: nobody, phone: '9123450008' }, SECRET);

  try {
    await check('no token -> 401', async () => assert.strictEqual((await call('GET', '/api/pandit/me')).status, 401));
    await check('an ASTROLOGER token is refused -> 401', async () => {
      assert.strictEqual((await call('GET', '/api/pandit/me', { token: astrologer })).status, 401);
    });
    await check('a forged token (wrong secret) -> 401', async () => {
      const bad = jwt.sign({ role: 'customer', userId: nobody }, 'y'.repeat(40));
      assert.strictEqual((await call('GET', '/api/pandit/me', { token: bad })).status, 401);
    });
    let live = false;
    await check('signed in, no application: /me -> 200 with pandit null and the form lists (positive control)', async () => {
      const r = await call('GET', '/api/pandit/me', { token: customer });
      if (r.json.code === 'NOT_LIVE') throw new Error('503 NOT_LIVE: sql/pandit_app_on_applications.sql is not applied');
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.strictEqual(r.json.pandit, null);
      assert.ok(r.json.lists.pujas.length > 0 && r.json.lists.languages.length > 0);
      live = true;
    });
    await check('no application: bookings -> 403 NOT_REGISTERED', async () => {
      const r = await call('GET', '/api/pandit/bookings', { token: customer });
      assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'NOT_REGISTERED');
    });
    await check('no application: accept / decline / complete / availability all refused', async () => {
      const id = '00000000-0000-4000-8000-0000000000aa';
      for (const [m, p] of [['POST', `/api/pandit/bookings/${id}/accept`], ['POST', `/api/pandit/bookings/${id}/decline`],
        ['POST', `/api/pandit/bookings/${id}/complete`], ['PATCH', '/api/pandit/availability']]) {
        const r = await call(m, p, { token: customer, body: { isAvailable: true } });
        assert.strictEqual(r.status, 403, `${m} ${p} -> ${r.status}`);
      }
    });
    await check('no application: deleting the pandit profile is a harmless success', async () => {
      const r = await call('DELETE', '/api/pandit/me', { token: customer });
      assert.strictEqual(r.status, 200);
    });
    await check('customer visit route: no token -> 401, unknown booking -> 404', async () => {
      assert.strictEqual((await call('GET', '/api/puja/bookings/00000000-0000-0000-0000-000000000000/visit')).status, 401);
      assert.strictEqual((await call('GET', '/api/puja/bookings/00000000-0000-4000-8000-0000000000bb/visit', { token: customer })).status, 404);
    });
    if (!live) console.log('        (the database change is not applied, so the routes that read it answered 503)');
  } finally {
    server.close();
  }
}

(async () => {
  await offline();
  await overHttp();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
