#!/usr/bin/env node
// "Give a free call" (one admin card, two audiences), against the LIVE database over real HTTP.
//
//   FREE_CALL_LOCAL_TEST=false node --env-file=.env scripts/freeCallGiveCheck.js
//
// index.js is NEVER booted (it starts the billing worker against production). Only
// freeCallRoutes is mounted on a bare Express app on an ephemeral port, and sendPush is
// stubbed before the module reads it, so no real phone is ever notified.
//
// Three synthetic customers (QA numbers that no real customer holds):
//   FRESH    - never had a free call            -> invited, not a re-grant
//   USED     - a 'completed' free call           -> re-granted: booking cancelled + invited
//   UPCOMING - a 'booked' free call still ahead  -> skipped, booking untouched
// Real customers are only ever READ (the 'all_not_booked' preview). Teardown is asserted.
global.WebSocket = require('ws');

const push = require('../src/push');
const pushCalls = [];
push.sendPush = async (tokens) => { pushCalls.push(tokens); return { successCount: tokens.length, failureCount: 0 }; };

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const registerFreeCallRoutes = require('../src/freeCallRoutes');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const MOBILES = { FRESH: '9123450011', USED: '9123450012', UPCOMING: '9123450013' };
const NAME_PREFIX = 'QA Give Check';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL:', m); } };

async function teardown(ids) {
  if (!ids.length) return;
  await db.from('notifications').delete().in('customer_id', ids);
  await db.from('free_call_invites').delete().in('customer_id', ids);
  await db.from('free_call_bookings').delete().in('customer_id', ids);
  await db.from('notification_broadcasts').delete().like('target_name', `%${NAME_PREFIX}%`);
  await db.from('customers').delete().in('id', ids);
}

(async () => {
  const { data: clash } = await db.from('customers').select('id').in('mobile', Object.values(MOBILES));
  if (clash && clash.length) { console.log('QA numbers already in use, refusing to run'); process.exit(2); }

  const { data: admins } = await db.from('admins').select('id, email').limit(1);
  if (!admins || !admins.length) { console.log('no admin row to sign as'); process.exit(2); }
  const adminToken = jwt.sign({ id: admins[0].id, email: admins[0].email, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const ids = {};
  for (const [k, mobile] of Object.entries(MOBILES)) {
    const { data, error } = await db.from('customers')
      .insert({ name: `${NAME_PREFIX} ${k}`, mobile, fcm_token: `qa-token-${k}` }).select('id').single();
    if (error) { console.log('customer insert failed', error.message); await teardown(Object.values(ids)); process.exit(2); }
    ids[k] = data.id;
  }
  const allIds = Object.values(ids);

  // Far-past slots so they cannot collide with any real one.
  const slot = (min) => new Date(Date.UTC(2020, 0, 1, 0, min)).toISOString();
  const mkBooking = (k, status, min) => db.from('free_call_bookings').insert({
    customer_id: ids[k], status, kind: 'instant', duration_minutes: 7,
    slot_start: slot(min), slot_end: slot(min + 7),
    customer_name: `${NAME_PREFIX} ${k}`, customer_phone: MOBILES[k],
  }).select('id').single();

  let server;
  try {
    const used = await mkBooking('USED', 'completed', 11);
    const upcoming = await mkBooking('UPCOMING', 'booked', 29);
    ok(!used.error && !upcoming.error, `fixtures: ${used.error?.message || ''} ${upcoming.error?.message || ''}`);

    const app = express();
    app.use(express.json());
    registerFreeCallRoutes(app);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (path, body, token = adminToken) => {
      const r = await fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };

    // ── auth ──
    ok((await post('/api/admin/free-call-invites/send', { audience: 'customers', targetIds: allIds }, null)).status === 401, 'no token is refused');

    // ── preview, specific customers ──
    const pv = await post('/api/admin/free-call-invites/preview', { audience: 'customers', targetIds: allIds });
    ok(pv.status === 200, `preview 200 (got ${pv.status})`);
    ok(pv.body.recipientCount === 2, `preview reaches FRESH + USED = 2 (got ${pv.body.recipientCount})`);
    ok(pv.body.regrantCount === 1, `preview counts 1 re-grant (got ${pv.body.regrantCount})`);
    ok(pv.body.skippedUpcoming === 1, `preview skips UPCOMING (got ${pv.body.skippedUpcoming})`);
    ok(pv.body.skippedBooked === 0, 'specific customers never report skippedBooked');

    // ── preview, everyone: used people stay LEFT OUT (read-only over real data) ──
    const pa = await post('/api/admin/free-call-invites/preview', { audience: 'all_not_booked' });
    ok(pa.status === 200, 'all preview 200');
    ok(pa.body.regrantCount === 0, `bulk audience never re-grants (got ${pa.body.regrantCount})`);
    ok(pa.body.skippedBooked > 0, `bulk audience leaves out people with a free call (got ${pa.body.skippedBooked})`);

    // ── send to the three ──
    const sent = await post('/api/admin/free-call-invites/send', {
      audience: 'customers', targetIds: allIds, title: 'QA title', body: 'QA body', validDays: 1,
    });
    ok(sent.status === 200, `send 200 (got ${sent.status} ${JSON.stringify(sent.body)})`);
    ok(sent.body.recipientCount === 2 && sent.body.regrantCount === 1 && sent.body.releasedBookings === 1,
      `send result ${JSON.stringify(sent.body)}`);
    ok(pushCalls.flat().sort().join() === ['qa-token-FRESH', 'qa-token-USED'].join(), `push went to FRESH + USED only: ${pushCalls.flat()}`);

    const bookingStatus = async (id) => (await db.from('free_call_bookings').select('status').eq('id', id).single()).data?.status;
    ok((await bookingStatus(used.data.id)) === 'cancelled', 'USED booking is now cancelled (row kept)');
    ok((await bookingStatus(upcoming.data.id)) === 'booked', 'UPCOMING booking untouched');

    const { data: inv } = await db.from('free_call_invites').select('customer_id').in('customer_id', allIds);
    const invited = new Set((inv || []).map((r) => r.customer_id));
    ok(invited.has(ids.FRESH) && invited.has(ids.USED) && !invited.has(ids.UPCOMING), 'invites: FRESH + USED, not UPCOMING');

    const { data: notes } = await db.from('notifications').select('customer_id').in('customer_id', allIds).eq('type', 'free_call_invite');
    ok((notes || []).length === 2 && !(notes || []).some((n) => n.customer_id === ids.UPCOMING), 'in-app notification for FRESH + USED only');

    // ── the delivery path: does the app now offer USED the free call? ──
    const custToken = jwt.sign({ userId: ids.USED, phone: MOBILES.USED, role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const offerRes = await fetch(`${base}/api/free-call/offer`, { headers: { authorization: `Bearer ${custToken}` } });
    const offer = await offerRes.json().catch(() => ({}));
    ok(offerRes.status === 200, `offer 200 for USED (got ${offerRes.status})`);
    ok(offer.invited === true, `USED is reported invited (got ${JSON.stringify({ invited: offer.invited, eligible: offer.eligible, alreadyBooked: offer.alreadyBooked })})`);
    ok(!offer.booking || offer.booking.status === 'cancelled', 'USED no longer has a live booking blocking it');

    // ── sending again to only UPCOMING finds nobody ──
    const none = await post('/api/admin/free-call-invites/send', { audience: 'customers', targetIds: [ids.UPCOMING], title: 't', body: 'b' });
    ok(none.status === 404 && none.body.skippedUpcoming === 1, `UPCOMING alone -> 404 (got ${none.status})`);
  } catch (e) {
    fail++;
    console.log('  ERROR:', e.message);
  } finally {
    if (server) server.close();
    await teardown(allIds);
    const { data: left } = await db.from('customers').select('id').in('mobile', Object.values(MOBILES));
    const { data: leftB } = await db.from('free_call_bookings').select('id').in('customer_id', allIds);
    ok(!(left || []).length && !(leftB || []).length, 'teardown left nothing behind');
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
