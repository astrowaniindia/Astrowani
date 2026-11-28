#!/usr/bin/env node
/**
 * Admin call recording list (GET /api/admin/call-recordings) over real HTTP.
 *
 *   node --env-file=.env scripts/testCallRecordingList.js
 *
 * Mounts ONLY the call recording routes on a bare Express app (index.js is never booted).
 * Inserts rows for the store-reviewer astrologer only (borrowing two old session ids to have
 * one free and one paid call), with keys that point at no file, then deletes exactly those
 * rows and asserts they are gone.
 */
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');
const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

let pass = 0, fail = 0;
const ok = (c, m, extra) => { if (c) pass++; else { fail++; console.log(`FAIL  ${m}${extra !== undefined ? `  (${JSON.stringify(extra)})` : ''}`); } };

(async () => {
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  const { data: astro } = await db.from('astrologers').select('id, first_name, phone_number')
    .ilike('phone_number', '%9999999999').limit(1).maybeSingle();
  if (!admin || !astro) { console.log('FAIL  need an admin row and the reviewer astrologer'); process.exit(1); }
  const token = jwt.sign({ id: admin.id, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const app = express(); app.use(express.json());
  require('../src/callRecordingRoutes')(app);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (qs = '', auth = token) => {
    const r = await fetch(`${base}/api/admin/call-recordings${qs}`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
    return { status: r.status, body: await r.json().catch(() => null) };
  };

  // A real past free and paid session give the free/paid filter something true to read.
  // Only call_recordings rows are written; the sessions themselves are untouched.
  const pick = async (isFree) => (await db.from('chat_sessions').select('id').eq('is_free', isFree)
    .not('ended_at', 'is', null).order('started_at', { ascending: true }).limit(1).maybeSingle()).data?.id;
  const [both, single] = [await pick(true), await pick(false)];
  const orphan = crypto.randomUUID(); // a recording whose session no longer exists
  const row = (session_id, role, extra) => ({
    session_id, role, call_type: 'voice', astrologer_id: astro.id, flagged: false, created_at: new Date().toISOString(),
    storage_key: `test/${session_id}-${role}.aac`, ...extra,
  });
  try {
    const ins = await db.from('call_recordings').insert([
      row(both, 'customer', { status: 'transcribed', bytes: 1000, duration_ms: 31000, transcript: 'test words', flagged: true }),
      row(both, 'astrologer', { status: 'pending_upload' }),
      row(single, 'astrologer', { status: 'transcribed', bytes: 500, duration_ms: 9000 }),
      row(orphan, 'astrologer', { status: 'transcribed', bytes: 500, created_at: '2020-01-01T00:00:00Z' }),
    ]);
    if (ins.error) throw ins.error;

    ok((await get('', null)).status === 401, 'no token is refused');
    const forged = jwt.sign({ id: astro.id, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '5m' });
    ok((await get('', forged)).status === 403, 'a token naming a non-admin is refused');

    const all = await get(`?astrologerId=${astro.id}`);
    ok(all.status === 200, 'list answers 200', all.body);
    const mine = (r) => (r.body?.data || []).filter((c) => c.sessionId === both || c.sessionId === single);
    ok(mine(all).length === 2, 'one entry per call, not per recording', mine(all).length);
    const b = mine(all).find((c) => c.sessionId === both);
    ok(b && b.sides.length === 2, 'both sides are grouped together', b?.sides);
    const cust = b?.sides.find((s) => s.role === 'customer');
    const ast = b?.sides.find((s) => s.role === 'astrologer');
    ok(cust?.hasAudio === true, 'a confirmed upload can be played (positive control)');
    ok(ast?.hasAudio === false, 'a side whose upload never arrived cannot');
    ok(b?.flagged === true && cust?.transcript === 'test words', 'flag and transcript come through');
    ok(b?.astrologer.phone === astro.phone_number, 'astrologer is named', b?.astrologer);
    ok(!JSON.stringify(all.body).includes('storage_key') && !JSON.stringify(all.body).includes('test/'), 'storage keys are not exposed');

    const A = `astrologerId=${astro.id}`;
    ok(all.body.counts.free === 1 && all.body.counts.paid === 1 && all.body.counts.all === 3, 'section counts', all.body.counts);
    const free = await get(`?${A}&type=free`);
    ok(free.body.data.length === 1 && free.body.data[0].sessionId === both && free.body.data[0].isFree === true, 'Free section', free.body.data);
    const paid = await get(`?${A}&type=paid`);
    ok(paid.body.data.length === 1 && paid.body.data[0].sessionId === single && paid.body.data[0].isFree === false, 'Paid section', paid.body.data);

    const today = new Date(Date.now() - 3600e3).toISOString();
    const recent = await get(`?${A}&from=${today}`);
    ok(recent.body.total === 2, 'from= drops older calls', recent.body.total);
    const old = await get(`?${A}&to=2021-01-01T00:00:00Z`);
    ok(old.body.total === 1 && old.body.data[0].sessionId === orphan, 'to= keeps only older calls', old.body);

    const fl = await get(`?${A}&flagged=true`);
    ok(fl.body.total === 1 && fl.body.data[0].sessionId === both && fl.body.data[0].sides.length === 2, 'flagged filter keeps both sides', fl.body);
    ok(all.body.astrologers.some((a) => a.id === astro.id && a.count === 3), 'astrologer picker with counts', all.body.astrologers);
    const other = await get(`?astrologerId=${crypto.randomUUID()}`);
    ok(other.status === 200 && other.body.total === 0, 'another astrologer sees none of these', other.body.total);
    const none = await get('?customer=zzzz-no-such-person');
    ok(none.status === 200 && none.body.total === 0, 'a customer search matching nobody is empty, not everything', none.body);
    const odd = await get(`?${A}&customer=${encodeURIComponent('a),id.not.is.null,(x"')}`);
    ok(odd.status === 200 && odd.body.total === 0, 'filter characters in the search do not widen it', odd.body);
    ok((await get(`?${A}&offset=25`)).body.data.length === 0, 'offset pages forward');
    ok((await get('?from=garbage&type=nonsense&astrologerId=1&offset=-4')).status === 200, 'bad parameters are ignored');

    // Customer search and customer filter, on a real customer attached to one test row.
    const { data: person } = await db.from('customers').select('id, mobile').ilike('mobile', '%9999999999').limit(1).maybeSingle();
    if (person) {
      await db.from('call_recordings').update({ customer_id: person.id }).eq('session_id', single).eq('astrologer_id', astro.id);
      const byPhone = await get(`?${A}&customer=${encodeURIComponent(person.mobile)}`);
      ok(byPhone.body.total === 1 && byPhone.body.data[0].sessionId === single, 'customer search by number', byPhone.body.total);
      const byId = await get(`?${A}&customerId=${person.id}`);
      ok(byId.body.total === 1 && byId.body.data[0].customer.id === person.id, 'filter by one customer', byId.body.total);
    } else {
      ok(false, 'no reviewer customer row to test the customer filter with');
    }

    // The audio-bytes route (needs R2 keys to return a file, so only its refusals are checked here).
    const file = async (rid, auth) => (await fetch(`${base}/api/admin/call-recordings/${rid}/file`,
      { headers: auth ? { Authorization: `Bearer ${auth}` } : {} })).status;
    ok(await file(crypto.randomUUID(), null) === 401, 'audio bytes need an admin login');
    ok(await file(crypto.randomUUID(), token) === 404, 'unknown recording is a 404');
    ok(await file('not-an-id', token) === 404, 'a malformed id is a 404');
    ok((await get(`?astrologerId=${astro.id}`)).body.data.every((c) => c.sides.every((s) => s.startedAt)), 'each side carries its start time');
  } catch (e) {
    fail++; console.log('FAIL  threw:', e.message);
  } finally {
    await db.from('call_recordings').delete().in('session_id', [both, single, orphan]).eq('astrologer_id', astro.id);
    const { count } = await db.from('call_recordings').select('id', { count: 'exact', head: true }).in('session_id', [both, single, orphan]).eq('astrologer_id', astro.id);
    ok(count === 0, 'teardown removed the test rows', count);
    server.close();
    console.log(`${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
