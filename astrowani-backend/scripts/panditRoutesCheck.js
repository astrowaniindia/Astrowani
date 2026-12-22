#!/usr/bin/env node
// Checks for src/panditRoutes.js.
//
//   node --env-file=.env scripts/panditRoutesCheck.js
//
// Part 1 is offline: the pure validators and what a pandit is allowed to see.
// Part 2 mounts ONLY the pandit routes on a bare Express app on an ephemeral port
// (index.js is never booted: it would start the billing worker against production)
// and drives them over real HTTP with locally signed tokens. It only READS the
// database. Before sql/pandits.sql is applied the routes must answer 503 NOT_LIVE,
// and the auth checks must refuse before any database read at all.

// Node 20 has no global WebSocket, which @supabase/realtime-js needs at import
// (CLAUDE.md EO3). Shimmed for this script only; ws is already a dependency.
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');

const assert = require('assert');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(40);
const SECRET = process.env.JWT_SECRET;
const routes = require('../src/panditRoutes');
const { validateProfile, validateAccept, forPandit } = routes;

let pass = 0; let fail = 0;
const check = (name, fn) => Promise.resolve().then(fn).then(
  () => { pass++; console.log('  ok  ', name); },
  (e) => { fail++; console.log('  FAIL', name, '-', e.message); },
);

async function offline() {
  console.log('Offline');
  const good = { name: 'Ramesh Sharma', citySlug: 'jaipur', languages: ['Hindi', 'Klingon'], pujas: ['ganesh-puja', 'nope'], experienceYears: 12 };
  await check('a complete profile passes (positive control)', () => {
    const r = validateProfile(good);
    assert.ok(r.row, r.error);
    assert.deepStrictEqual(r.row.languages, ['Hindi']);
    assert.deepStrictEqual(r.row.pujas, ['ganesh-puja']);
    assert.strictEqual(r.row.city_name, 'Jaipur');
  });
  await check('unknown city refused', () => assert.ok(validateProfile({ ...good, citySlug: 'atlantis' }).error));
  await check('no real language refused', () => assert.ok(validateProfile({ ...good, languages: ['Klingon'] }).error));
  await check('no real puja refused', () => assert.ok(validateProfile({ ...good, pujas: ['nope'] }).error));
  await check('experience must be a whole number 0-80', () => {
    assert.ok(validateProfile({ ...good, experienceYears: 81 }).error);
    assert.ok(validateProfile({ ...good, experienceYears: '3.5' }).error);
    assert.ok(validateProfile({ ...good, experienceYears: 0 }).row);
  });
  await check('partial edit only touches what was sent', () => {
    const r = validateProfile({ about: 'Trained in Varanasi' }, { partial: true });
    assert.deepStrictEqual(Object.keys(r.row), ['about']);
  });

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
}

async function overHttp() {
  console.log('Over HTTP (read-only)');
  const app = express();
  app.use(express.json());
  const otp = new Map();
  routes(app, {
    otpStore: { get: async (p) => otp.get(p) || null, delete: async (p) => otp.delete(p), recordFailedAttempt: async (_p, a) => a + 1 },
    otpGuard: { lockedUntil: async () => null, recordFailure: async () => null, clear: async () => {} },
    otpLockedMessage: () => 'locked',
    normalizePhone: (v) => (/^\d{10}$/.test(String(v || '')) ? String(v) : null),
    hashOtp: (c) => `h${c}`, safeEqualHex: (a, b) => a === b, maxAttempts: 5, jwtSecret: SECRET,
  });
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
  const panditToken = jwt.sign({ role: 'pandit', phone: '9123450007' }, SECRET);
  const customerToken = jwt.sign({ role: 'customer', phone: '9123450007', userId: '00000000-0000-0000-0000-000000000000' }, SECRET);

  try {
    await check('no token -> 401', async () => assert.strictEqual((await call('GET', '/api/pandit/me')).status, 401));
    await check('a CUSTOMER token is refused by pandit routes -> 401', async () => {
      assert.strictEqual((await call('GET', '/api/pandit/me', { token: customerToken })).status, 401);
      assert.strictEqual((await call('GET', '/api/pandit/bookings', { token: customerToken })).status, 401);
    });
    await check('a forged pandit token (wrong secret) -> 401', async () => {
      const bad = jwt.sign({ role: 'pandit', phone: '9123450007' }, 'y'.repeat(40));
      assert.strictEqual((await call('GET', '/api/pandit/me', { token: bad })).status, 401);
    });
    await check('verify: no code requested -> 400 OTP_NOT_REQUESTED', async () => {
      const r = await call('POST', '/api/pandit/auth/verify', { body: { phoneNumber: '9123450007', otp: '123456' } });
      assert.strictEqual(r.status, 400); assert.strictEqual(r.json.code, 'OTP_NOT_REQUESTED');
    });
    await check('verify: wrong code -> 400 OTP_INVALID, code kept', async () => {
      otp.set('9123450007', { otpHash: 'h111111', attempts: 0, expiresAt: Date.now() + 60000 });
      const r = await call('POST', '/api/pandit/auth/verify', { body: { phoneNumber: '9123450007', otp: '222222' } });
      assert.strictEqual(r.json.code, 'OTP_INVALID');
      assert.ok(otp.has('9123450007'));
    });
    await check('verify: expired code -> 400 OTP_EXPIRED and burned', async () => {
      otp.set('9123450007', { otpHash: 'h111111', attempts: 0, expiresAt: Date.now() - 1 });
      const r = await call('POST', '/api/pandit/auth/verify', { body: { phoneNumber: '9123450007', otp: '111111' } });
      assert.strictEqual(r.json.code, 'OTP_EXPIRED'); assert.ok(!otp.has('9123450007'));
    });
    // With the right code the route reads `pandits`. Before sql/pandits.sql is applied
    // that must be 503 NOT_LIVE (and the code is already burned), after it 200 + a token.
    await check('verify: right code -> 200 with a pandit token, or 503 NOT_LIVE before the migration', async () => {
      otp.set('9123450007', { otpHash: 'h111111', attempts: 0, expiresAt: Date.now() + 60000 });
      const r = await call('POST', '/api/pandit/auth/verify', { body: { phoneNumber: '9123450007', otp: '111111' } });
      assert.ok(!otp.has('9123450007'), 'code must be burned on success');
      if (r.status === 200) assert.strictEqual(jwt.verify(r.json.token, SECRET).role, 'pandit');
      else assert.strictEqual(r.json.code, 'NOT_LIVE', JSON.stringify(r.json));
      console.log('        (database state:', r.status === 200 ? 'migration applied' : 'migration NOT applied', ')');
    });
    await check('a valid pandit token on /me -> 200, or 503 NOT_LIVE before the migration', async () => {
      const r = await call('GET', '/api/pandit/me', { token: panditToken });
      assert.ok(r.status === 200 || r.json.code === 'NOT_LIVE', JSON.stringify(r.json));
      if (r.status === 200) assert.ok(Array.isArray(r.json.lists.pujas) && r.json.lists.pujas.length > 0);
    });
    await check('customer visit route refuses no token -> 401', async () => {
      assert.strictEqual((await call('GET', '/api/puja/bookings/00000000-0000-0000-0000-000000000000/visit')).status, 401);
    });
    await check('admin routes refuse a pandit token', async () => {
      const r = await call('GET', '/api/admin/pandits', { token: panditToken });
      assert.ok(r.status === 401 || r.status === 403, String(r.status));
    });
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
