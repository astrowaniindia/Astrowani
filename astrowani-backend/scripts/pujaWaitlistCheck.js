#!/usr/bin/env node
/**
 * Live check for the "Notify me" waitlist routes (src/pujaBookingRoutes.js) against
 * the real database, through real HTTP on a bare Express app. index.js is never booted.
 * Uses the store reviewer customer (9999999999) and removes every row it wrote.
 *
 *   node --env-file=.env scripts/pujaWaitlistCheck.js
 */
try { globalThis.WebSocket = globalThis.WebSocket || require('ws'); } catch (_) {}
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  PASS ', n); } else { fail++; console.log('  FAIL ', n); } };

(async () => {
  const { data: cust } = await db.from('customers').select('id').eq('mobile', '9999999999').maybeSingle();
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  if (!cust || !admin) { console.log('need the reviewer customer and one admin'); process.exit(1); }
  const before = (await db.from('puja_waitlist').select('id').eq('customer_id', cust.id)).data || [];
  if (before.length) { console.log('reviewer already has waitlist rows; refusing to run'); process.exit(1); }
  const custTok = jwt.sign({ phone: '9999999999', userId: cust.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const adminTok = jwt.sign({ role: 'admin', id: admin.id }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const app = express(); app.use(express.json());
  require('../src/pujaBookingRoutes')(app);
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, tok = custTok) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let out = {}; try { out = JSON.parse(await r.text()); } catch (_) {}
    return { status: r.status, ...out };
  };

  try {
    ok((await call('POST', '/api/puja/waitlist', { kind: 'city', place: 'mumbai' }, null)).status === 401, 'signed out is refused');
    ok((await call('POST', '/api/puja/waitlist', { kind: 'city', place: 'jaipur' })).status === 400, 'an open city is refused');
    let r = await call('POST', '/api/puja/waitlist', { kind: 'city', place: 'mumbai', puja: 'griha-pravesh-puja' });
    ok(r.status === 200 && r.place === 'Mumbai', 'a closed city is saved');
    r = await call('POST', '/api/puja/waitlist', { kind: 'city', place: 'mumbai' });
    ok(r.status === 200, 'a second tap is a success too');
    ok((await call('POST', '/api/puja/waitlist', { kind: 'country', place: 'usa' })).status === 200, 'a country is saved');
    const rows = (await db.from('puja_waitlist').select('*').eq('customer_id', cust.id)).data || [];
    ok(rows.length === 2, 'one row per place (no duplicate from the second tap)');
    ok(rows.find((x) => x.place_slug === 'mumbai')?.puja_slug === 'griha-pravesh-puja', 'the puja asked for is stored');
    r = await call('GET', '/api/puja/waitlist/me');
    ok(r.status === 200 && r.places.length === 2, 'the customer sees their own places');
    ok((await call('GET', '/api/admin/puja-waitlist', null, custTok)).status >= 401, 'a customer cannot read the admin list');
    r = await call('GET', '/api/admin/puja-waitlist', null, adminTok);
    const m = (r.places || []).find((x) => x.slug === 'mumbai');
    ok(r.status === 200 && m && m.waiting >= 1, 'the admin list counts Mumbai');
    const book = await call('POST', '/api/puja/bookings', { pujaSlug: 'griha-pravesh-puja', mode: 'home', panditDecides: true, customerName: 'Test', citySlug: 'mumbai', addressLine: 'Flat 1', locality: 'Andheri', pincode: '400053' });
    ok(book.status === 400 && book.code === 'NOT_IN_CITY', 'a booking in a closed city is refused by the server');
  } finally {
    await db.from('puja_waitlist').delete().eq('customer_id', cust.id);
    const left = (await db.from('puja_waitlist').select('id').eq('customer_id', cust.id)).data || [];
    ok(left.length === 0, 'teardown: no rows left');
    srv.close();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
