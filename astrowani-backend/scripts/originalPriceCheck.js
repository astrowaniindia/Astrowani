#!/usr/bin/env node
/**
 * Admin-set "original" (struck-through) prices: proof that they show only when
 * higher than the live rate, and that nothing that charges money reads them.
 *
 *   PORT=4611 node --env-file=.env scripts/originalPriceCheck.js            # offline + HTTP
 *   PORT=4611 node --env-file=.env scripts/originalPriceCheck.js --offline  # no network
 *
 * HTTP goes through scripts/devServer.js on a spare port, never index.js directly:
 * devServer refuses to start with ENABLE_SESSION_MANAGER=true, so the billing worker
 * cannot run against the live database. The script refuses an occupied port rather
 * than testing whatever is already listening there.
 *
 * Before sql/astrologer_original_prices.sql is applied, the HTTP section checks the
 * deploy-order fallback (lists still 200, admin PUT answers 503). After it is applied,
 * it writes original prices on ONE visible astrologer (invisible to customers until a
 * backend carrying this change is deployed), asserts what the real routes serve, then
 * restores the exact previous values and asserts the teardown.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const net = require('net');

const op = require('../src/originalPrice');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass += 1; console.log(`  ok   ${name}`); } else { fail += 1; console.log(`  FAIL ${name}${extra !== undefined ? `  -> ${JSON.stringify(extra)}` : ''}`); }
}

// ── 1. Pure rule ────────────────────────────────────────────────────────────
function offline() {
  console.log('\n1. strike rule (offline)');
  check('20 over 10 shows 20 (positive control)', op.strikePrice(20, 10) === 20);
  check('"20" string over 10 shows 20', op.strikePrice('20', 10) === 20);
  check('equal (10 vs 10) shows nothing', op.strikePrice(10, 10) === null);
  check('lower (5 vs 10) shows nothing', op.strikePrice(5, 10) === null);
  check('null shows nothing', op.strikePrice(null, 10) === null);
  check('0 shows nothing', op.strikePrice(0, 10) === null);
  check('negative shows nothing', op.strikePrice(-20, 10) === null);
  check('live 0 (free) shows nothing', op.strikePrice(20, 0) === null);
  check('live null shows nothing', op.strikePrice(20, null) === null);
  check('garbage shows nothing', op.strikePrice('abc', 10) === null);

  const row = {
    chat_charge_per_minute: 10, call_charge_per_minute: 15, video_charge_per_minute: 20,
    original_chat_price: 20, original_call_price: 15, original_video_price: 5,
  };
  const f = op.originalPriceFields(row);
  check('row: chat 20 over 10 served', f.originalChatPrice === 20, f);
  check('row: call equal served null', f.originalCallPrice === null, f);
  check('row: video lower served null', f.originalVideoPrice === null, f);
  // The astrologer raises their own rate after the admin set the strike.
  const raised = op.originalPriceFields({ ...row, chat_charge_per_minute: 25 });
  check('astrologer later raises chat to 25: strike 20 disappears', raised.originalChatPrice === null, raised);
  check('pre-migration row (no columns): all null',
    Object.values(op.originalPriceFields({ chat_charge_per_minute: 10 })).every((v) => v === null));

  console.log('\n2. admin input validation (offline)');
  check('20 accepted', op.parseOriginalPriceInput(20).value === 20);
  check('"19.999" rounded to 20', op.parseOriginalPriceInput('19.999').value === 20);
  check('null clears', op.parseOriginalPriceInput(null).ok && op.parseOriginalPriceInput(null).value === null);
  check('"" clears', op.parseOriginalPriceInput('').value === null);
  check('0 refused', op.parseOriginalPriceInput(0).ok === false);
  check('-5 refused', op.parseOriginalPriceInput(-5).ok === false);
  check('"abc" refused', op.parseOriginalPriceInput('abc').ok === false);
  check('true refused', op.parseOriginalPriceInput(true).ok === false);
  check('above cap refused', op.parseOriginalPriceInput(op.MAX_ORIGINAL_PRICE + 1).ok === false);

  console.log('\n3. nothing that charges money reads the new columns (source)');
  const root = path.join(__dirname, '..');
  const indexSrc = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  const billingSql = fs.readFileSync(path.join(root, 'sql', 'process_session_billing.sql'), 'utf8');
  const newCols = /original_(chat|call|video)_price|originalChatPrice|originalCallPrice|originalVideoPrice/;
  check('process_session_billing.sql never mentions them', !newCols.test(billingSql));
  check('process_session_billing.sql bills chat_sessions.per_minute_charge', /per_minute_charge/.test(billingSql));
  // Every place index.js reads a real rate, then: none of those lines touch the new columns.
  const lines = indexSrc.split('\n');
  const rateLines = lines.filter((l) => /_charge_per_minute/.test(l));
  check('index.js reads the real rates somewhere (positive control)', rateLines.length > 5, rateLines.length);
  const mixed = rateLines.filter((l) => newCols.test(l));
  check('no index.js line mixes a real rate with an original price', mixed.length === 0, mixed);
  const newRefs = lines.map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*\/\//.test(l) && /originalPrice[.']|original_(chat|call|video)_price/.test(l));
  // Only: the require, the column probe (2 lines), and formatAstrologer's spread.
  check('index.js references the new module only in the list columns + formatAstrologer',
    newRefs.length === 4 && newRefs.every(([, l]) => /require\('\.\/src\/originalPrice'\)|select\(originalPrice\.COLUMNS|originalPrice\.COLUMNS\.join|originalPriceFields\(astro\)/.test(l)),
    newRefs);
  for (const route of ["app.post('/api/call/initiate'", "app.post('/api/chat/initiate'", "app.post('/api/session/accept'"]) {
    const start = indexSrc.indexOf(route);
    check(`${route} exists (positive control)`, start >= 0);
    const body = indexSrc.slice(start, start + 15000);
    check(`${route} (next 15k chars) never reads an original price`, !newCols.test(body));
  }
}

// ── 4. HTTP ─────────────────────────────────────────────────────────────────
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '0.0.0.0');
  });
}

async function http() {
  const port = Number(process.env.PORT || 4611);
  if (!(await portFree(port))) { console.log(`\nPort ${port} is in use: refusing to test whatever is listening there.`); fail += 1; return; }

  const jwt = require('jsonwebtoken');
  const { createClient } = require('@supabase/supabase-js');
  if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  console.log(`\n4. HTTP via scripts/devServer.js on :${port}`);
  let bootLog = '';
  const child = spawn(process.execPath, [path.join(__dirname, 'devServer.js')], {
    env: { ...process.env, PORT: String(port), ENABLE_SESSION_MANAGER: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { bootLog += d; });
  child.stderr.on('data', (d) => { bootLog += d; });
  const base = `http://127.0.0.1:${port}`;
  const stop = () => { try { child.kill(); } catch (_) { /* gone */ } };
  try {
    let up = false;
    for (let i = 0; i < 150 && !up; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      if (/EADDRINUSE/.test(bootLog)) break;
      try { up = (await fetch(`${base}/api/astrologers`, { signal: AbortSignal.timeout(20000) })).status > 0; } catch (_) { /* not yet */ }
    }
    check('server booted with no EADDRINUSE', up && !/EADDRINUSE/.test(bootLog), bootLog.slice(-400));
    if (!up) return;

    const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
    const adminToken = jwt.sign({ id: admin.id, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const authH = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const put = (id, body, headers = authH) => fetch(`${base}/api/admin/astrologers/${id}/original-prices`, { method: 'PUT', headers, body: JSON.stringify(body) });
    const listAll = async () => (await (await fetch(`${base}/api/astrologers`)).json());
    const rowsOf = (j) => (Array.isArray(j) ? j : (j.data || j.astrologers || []));

    const probe = await db.from('astrologers').select(op.COLUMNS.join(', ')).limit(1);
    const migrated = !probe.error;
    console.log(`   migration applied: ${migrated}`);

    const list0 = rowsOf(await listAll());
    check('/api/astrologers serves astrologers (positive control)', list0.length > 0, list0.length);
    check('every row carries the three fields', list0.length > 0 && list0.every((a) => 'originalChatPrice' in a && 'originalCallPrice' in a && 'originalVideoPrice' in a));
    const adminList = await (await fetch(`${base}/api/admin/astrologers`, { headers: authH })).json();
    check('admin astrologer list still 200 + rows', adminList.success === true && adminList.data.length > 0);

    if (!migrated) {
      check('pre-migration: every strike field null', list0.every((a) => a.originalChatPrice === null && a.originalCallPrice === null && a.originalVideoPrice === null));
      const r = await put(list0[0].userId, { chat: 50 });
      check('pre-migration: admin PUT answers 503, not 500', r.status === 503, r.status);
      return;
    }

    // Pick a visible astrologer with all three live rates above zero.
    const target = list0.find((a) => a.chatPrice > 0 && a.chargePerMinute > 0 && a.videoPrice > 0);
    check('found a visible astrologer with chat, call and video rates', !!target);
    if (!target) return;
    const id = target.userId;
    const { data: before } = await db.from('astrologers').select(`${op.COLUMNS.join(', ')}, chat_charge_per_minute, call_charge_per_minute, video_charge_per_minute`).eq('id', id).single();
    console.log(`   target ${id}: chat ${before.chat_charge_per_minute}, call ${before.call_charge_per_minute}, video ${before.video_charge_per_minute}`);
    const chat = Number(before.chat_charge_per_minute);
    const call = Number(before.call_charge_per_minute);
    const video = Number(before.video_charge_per_minute);

    try {
      // Auth refusals, each after which nothing must have been written.
      let r = await put(id, { chat: chat + 10 }, { 'Content-Type': 'application/json' });
      check('no token -> 401', r.status === 401, r.status);
      const custToken = jwt.sign({ id, userId: id, phone: '0000000000', role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '5m' });
      r = await put(id, { chat: chat + 10 }, { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' });
      check('non-admin token -> 403', r.status === 403, r.status);
      for (const bad of [0, -5, 'abc', true]) {
        r = await put(id, { chat: bad });
        check(`chat ${JSON.stringify(bad)} -> 400`, r.status === 400, r.status);
      }
      r = await put(id, {});
      check('empty body -> 400', r.status === 400, r.status);
      const { data: still } = await db.from('astrologers').select(op.COLUMNS.join(', ')).eq('id', id).single();
      check('refused writes left the row untouched', JSON.stringify(still) === JSON.stringify(op.COLUMNS.reduce((o, c) => ({ ...o, [c]: before[c] }), {})), still);

      // Set: chat higher (shown), call equal (hidden), video lower (hidden).
      r = await put(id, { chat: chat + 10, call, video: Math.max(1, video - 1) });
      const j = await r.json();
      check('admin PUT 200', r.status === 200, j);
      check('response: chat shown', j.data?.chat?.shownToCustomers === true, j.data);
      check('response: call equal not shown', j.data?.call?.shownToCustomers === false, j.data);
      check('response: video lower not shown', j.data?.video?.shownToCustomers === false, j.data);

      const { data: stored } = await db.from('astrologers').select(`${op.COLUMNS.join(', ')}, chat_charge_per_minute, call_charge_per_minute, video_charge_per_minute`).eq('id', id).single();
      check('DB holds all three values (the hiding is a READ-time rule)',
        Number(stored.original_chat_price) === chat + 10 && Number(stored.original_call_price) === call && Number(stored.original_video_price) === Math.max(1, video - 1), stored);
      check('REAL rates unchanged by the PUT',
        Number(stored.chat_charge_per_minute) === chat && Number(stored.call_charge_per_minute) === call && Number(stored.video_charge_per_minute) === video, stored);

      await new Promise((res) => setTimeout(res, 11000)); // list cache is 10s
      const a = rowsOf(await listAll()).find((x) => x.userId === id);
      check('list: astrologer still listed', !!a);
      check('list: chat strike served = live + 10 (positive control)', a && a.originalChatPrice === chat + 10, a && a.originalChatPrice);
      check('list: chat live price unchanged', a && a.chatPrice === chat, a && a.chatPrice);
      check('list: call equal -> null', a && a.originalCallPrice === null, a && a.originalCallPrice);
      check('list: video lower -> null', a && a.originalVideoPrice === null, a && a.originalVideoPrice);
      check('list: call/video live prices unchanged', a && a.chargePerMinute === call && a.videoPrice === video);

      // Favorites + live lists use select('*') through formatAstrologer too.
      const liveList = rowsOf(await (await fetch(`${base}/api/astrologers/liveAstrologers`)).json());
      const inLive = liveList.find((x) => x.userId === id);
      check('liveAstrologers rows carry the fields', liveList.every((x) => 'originalChatPrice' in x));
      if (inLive) check('liveAstrologers: chat strike served', inLive.originalChatPrice === chat + 10, inLive.originalChatPrice);

      // Clear.
      r = await put(id, { chat: null, call: '', video: null });
      check('clear -> 200', r.status === 200, r.status);
    } finally {
      const restore = op.COLUMNS.reduce((o, c) => ({ ...o, [c]: before[c] }), {});
      await db.from('astrologers').update(restore).eq('id', id);
      const { data: after } = await db.from('astrologers').select(`${op.COLUMNS.join(', ')}, chat_charge_per_minute, call_charge_per_minute, video_charge_per_minute`).eq('id', id).single();
      check('teardown: original prices restored exactly', op.COLUMNS.every((c) => String(after[c]) === String(before[c])), after);
      check('teardown: real rates identical to before', ['chat_charge_per_minute', 'call_charge_per_minute', 'video_charge_per_minute'].every((c) => String(after[c]) === String(before[c])));
    }
  } finally {
    stop();
  }
}

(async () => {
  offline();
  if (!process.argv.includes('--offline')) await http();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
