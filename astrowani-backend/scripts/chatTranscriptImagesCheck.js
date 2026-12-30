#!/usr/bin/env node
/**
 * Admin chat transcript shows photos sent in the chat — over real HTTP.
 *
 *   node --env-file=.env scripts/chatTranscriptImagesCheck.js
 *
 * READ-ONLY against the live database. Mounts ONLY consultationRoutes on a bare
 * Express app on an ephemeral port (index.js is never booted). Picks a real session
 * that has a photo, asserts the transcript route returns its URL, and fetches the
 * URL to prove the picture itself loads — a URL that 404s is still spelled right.
 * Positive control: a text message in a session keeps imageUrl null.
 */
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`PASS  ${m}`); } else { fail += 1; console.log(`FAIL  ${m}`); } };

function call(port, path, token) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => { let body = null; try { body = JSON.parse(b); } catch (_) { body = b; } resolve({ status: res.statusCode, body }); });
    });
    req.on('error', reject); req.end();
  });
}

(async () => {
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  if (!admin) { console.log('FAIL  no admin row'); process.exit(1); }
  const token = jwt.sign({ id: admin.id, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const { data: photo } = await db.from('chat_messages').select('id, session_id, image_url')
    .not('image_url', 'is', null).not('session_id', 'is', null)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  ok(!!photo, 'a real photo message exists to test with');
  if (!photo) process.exit(1);

  const app = express();
  app.use(express.json());
  require('../src/consultationRoutes')(app);
  const server = app.listen(0); const port = server.address().port;
  try {
    ok((await call(port, `/api/admin/consultations/${photo.session_id}/chat`)).status === 401, 'no token -> 401');
    const r = await call(port, `/api/admin/consultations/${photo.session_id}/chat`, token);
    ok(r.status === 200, `transcript 200 (got ${r.status})`);
    const msgs = r.body?.messages || [];
    ok(msgs.length > 0, `transcript has messages (${msgs.length})`);
    const m = msgs.find((x) => String(x.id) === String(photo.id));
    ok(!!m, 'the photo message is in the transcript');
    ok(m && m.imageUrl === photo.image_url, 'transcript returns the photo URL');
    const withImg = msgs.filter((x) => x.imageUrl);
    const withoutImg = msgs.filter((x) => !x.imageUrl);
    ok(withImg.length > 0 && withImg.every((x) => /^https:\/\//.test(x.imageUrl)), 'every returned photo URL is https');
    // Positive control: if the session also has text, those stay null (not every row gets a URL).
    if (withoutImg.length) ok(withoutImg.every((x) => x.imageUrl === null), 'text messages keep imageUrl null');

    const img = await fetch(m.imageUrl);
    const buf = Buffer.from(await img.arrayBuffer());
    ok(img.status === 200, `photo URL loads (${img.status})`);
    ok(/^image\//.test(img.headers.get('content-type') || ''), `served as an image (${img.headers.get('content-type')})`);
    ok(buf.length > 1000, `photo has real bytes (${buf.length})`);

    // ── Photo library ──
    const { count: dbTotal } = await db.from('chat_messages').select('id', { count: 'exact', head: true }).not('image_url', 'is', null);
    ok((await call(port, '/api/admin/chat-images')).status === 401, 'library: no token -> 401');
    const lib = await call(port, '/api/admin/chat-images?page=1&limit=20', token);
    ok(lib.status === 200, `library 200 (got ${lib.status})`);
    const items = lib.body?.items || [];
    ok(lib.body?.total === dbTotal, `library total matches the table (${lib.body?.total} vs ${dbTotal})`);
    ok(items.length === Math.min(20, dbTotal), `page 1 holds ${items.length} items`);
    ok(items.length > 0 && String(items[0].id) === String(photo.id), 'newest photo is first');
    ok(items.length > 0 && items.every((it) => it.imageUrl && it.thumbUrl), 'every tile has a full URL and a thumbnail');
    ok(items.every((it, i) => i === 0 || new Date(items[i - 1].at).getTime() >= new Date(it.at).getTime()), 'sorted newest first');
    const linked = items.filter((it) => it.sessionId);
    ok(linked.length > 0 && linked.every((it) => it.astrologer && it.customer && it.senderName), 'tiles with a session carry names');
    // Image -> chat: the tile's session opens a transcript that contains that same photo.
    const tile = linked[linked.length - 1];
    const tr = await call(port, `/api/admin/consultations/${tile.sessionId}/chat`, token);
    ok(tr.status === 200 && (tr.body?.messages || []).some((x) => String(x.id) === String(tile.id) && x.imageUrl === tile.imageUrl),
      'tapping a tile opens the chat that contains that photo');
    const th = await fetch(tile.thumbUrl);
    const thBuf = Buffer.from(await th.arrayBuffer());
    ok(th.status === 200 && /^image\//.test(th.headers.get('content-type') || ''), `thumbnail loads (${th.status}, ${thBuf.length} bytes)`);
    const p2 = await call(port, '/api/admin/chat-images?page=2&limit=20', token);
    const p2ids = new Set((p2.body?.items || []).map((x) => String(x.id)));
    ok(dbTotal <= 20 || (p2ids.size > 0 && !items.some((x) => p2ids.has(String(x.id)))), 'page 2 does not repeat page 1');
  } finally {
    server.close();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
