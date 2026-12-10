// Checks the admin "Make busy" switch end to end against the LIVE database.
//   node --env-file=.env scripts/adminBusyCheck.js
// index.js is NEVER booted: the routes are mounted on a bare Express app on an
// ephemeral port. Uses the hidden store-reviewer astrologer (9999999999) so no real
// customer could ever see the change (any astrologer hidden from customers), and restores the setting exactly at the end.

if (typeof globalThis.WebSocket === 'undefined') {
  try { globalThis.WebSocket = require('ws'); } catch (_) { /* node 22+ */ }
}
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
let pass = 0; let fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok  ', msg); } else { fail++; console.log('  FAIL', msg); } };

async function main() {
  const adminBusy = require('../src/adminBusy');
  const busy = require('../src/busyStatus');

  // An astrologer no customer can see (pending approval), so the test never changes
  // anything a real customer looks at.
  const { data: astro } = await db.from('astrologers').select('id, approval_status')
    .eq('approval_status', 'pending').limit(1).maybeSingle();
  if (!astro) throw new Error('no pending astrologer to test with');
  const { data: admin } = await db.from('admins').select('id, email').limit(1).maybeSingle();
  if (!admin) throw new Error('no admin row');
  const { data: before } = await db.from('app_settings').select('value').eq('key', adminBusy.KEY).maybeSingle();

  // Is the reviewer really busy right now? Then the free-state assertions mean nothing.
  const real = await busy.checkAstrologerBusy(db, astro.id, { ignoreAdminBusy: true });
  if (real.busy) throw new Error('test astrologer is really busy right now; rerun later');

  const app = express();
  app.use(express.json());
  app.locals.io = { emit: () => {} };
  let invalidated = 0;
  require('../src/adminBusyRoutes')(app, { onChange: () => { invalidated++; } });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ id: admin.id, email: admin.email, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const call = async (method, path, body, tok = token) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  try {
    // Positive control first: free before.
    adminBusy._resetCache();
    let r = await busy.checkAstrologerBusy(db, astro.id);
    ok(r.busy === false, 'control: astrologer is free before');

    ok((await call('GET', '/api/admin/make-busy', null, null)).status === 401, 'no token -> 401');
    ok((await call('POST', `/api/admin/make-busy/${astro.id}`, { minutes: 999999 })).status === 400, 'absurd minutes -> 400');
    ok((await call('POST', '/api/admin/make-busy/not-a-uuid', { minutes: 15 })).status === 400, 'bad id -> 400');

    const set = await call('POST', `/api/admin/make-busy/${astro.id}`, { minutes: 15 });
    ok(set.status === 200 && set.body.entry && set.body.entry.until, 'make busy 15 min -> 200 with an end time');
    ok(invalidated === 1, 'customer list cache invalidated');

    r = await busy.checkAstrologerBusy(db, astro.id);
    ok(r.busy === true && r.reason === 'session', 'customers now see busy, reason "session" (looks real)');
    const map = await busy.buildBusyMap(db);
    ok(map[astro.id] && map[astro.id].isBusy === true && map[astro.id].reason === 'session', 'list view shows busy too');
    r = await busy.checkAstrologerBusy(db, astro.id, { ignoreAdminBusy: true });
    ok(r.busy === false, 'astrologer\'s own checks ignore it');

    const list = await call('GET', '/api/admin/make-busy');
    const row = (list.body.astrologers || []).find((a) => a.id === astro.id);
    ok(list.status === 200 && (list.body.astrologers || []).length > 0, 'admin list loads');
    // Hidden astrologers are not in the list (they are not shown to customers), so check
    // the module view instead for the reviewer, and the shape on whoever is there.
    ok(!row, 'unapproved astrologer is not offered in the list');
    const sample = list.body.astrologers[0];
    ok(sample && 'real' in sample && 'adminBusy' in sample, 'rows carry real vs admin busy');

    const free = await call('POST', `/api/admin/make-busy/${astro.id}/free`);
    ok(free.status === 200, 'make free -> 200');
    r = await busy.checkAstrologerBusy(db, astro.id);
    ok(r.busy === false, 'free again after make free');

    // Expiry: an entry in the past counts as not busy.
    ok(adminBusy.isActive({ until: new Date(Date.now() - 1000).toISOString() }) === false, 'expired entry is not busy');
    ok(adminBusy.isActive({ until: null }) === true, '"until turned off" stays busy');
  } finally {
    server.close();
    if (before) await db.from('app_settings').upsert({ key: adminBusy.KEY, value: before.value }, { onConflict: 'key' });
    else await db.from('app_settings').delete().eq('key', adminBusy.KEY);
    const { data: after } = await db.from('app_settings').select('value').eq('key', adminBusy.KEY).maybeSingle();
    ok(JSON.stringify(after && after.value) === JSON.stringify(before && before.value), 'teardown: setting restored exactly');
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
