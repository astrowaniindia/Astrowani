#!/usr/bin/env node
/**
 * Live check for ratings and proof of the puja (src/pujaFeedback.js), against the real
 * database and the private puja-proof bucket, through real HTTP on a bare Express app.
 * index.js is never booted. Uses the store reviewer customer (9999999999); every row,
 * file and notification it writes is removed, and the teardown is asserted.
 *
 *   node --env-file=.env scripts/pujaFeedbackCheck.js
 */
try { globalThis.WebSocket = globalThis.WebSocket || require('ws'); } catch (_) {}
const express = require('express');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');
const { createClient } = require('@supabase/supabase-js');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  PASS ', n); } else { fail++; console.log('  FAIL ', n); } };

(async () => {
  const { validateReview } = require('../src/pujaFeedback');
  ok(validateReview({ rating: 5 }).rating === 5, 'a 5-star rating is valid');
  ok(validateReview({ rating: 0 }).error && validateReview({ rating: 6 }).error && validateReview({ rating: 3.5 }).error, 'ratings outside 1 to 5 whole stars are refused');
  ok(/\*/.test(validateReview({ rating: 4, comment: 'call me on 9876543210' }).comment), 'a phone number in the comment is masked');

  const started = new Date().toISOString();
  const { data: cust } = await db.from('customers').select('id').eq('mobile', '9999999999').maybeSingle();
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  const custTok = jwt.sign({ phone: '9999999999', userId: cust.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const adminTok = jwt.sign({ role: 'admin', id: admin.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const mk = (status) => ({ customer_id: cust.id, customer_phone: '9999999999', reference: 'PJ-TST' + Math.random().toString(36).slice(2, 5).toUpperCase(), source: 'website', puja_slug: 'satyanarayan-puja', samagri: false, mode: 'home', language: 'Hindi', pandit_decides: true, time_slot: 'any', customer_name: 'Test', city_slug: 'jaipur', city_name: 'Jaipur', state: 'Rajasthan', country_slug: 'india', address_line: 'Flat 1', locality: 'Malviya Nagar', pincode: '302017', status, team_reminded_at: new Date().toISOString() });
  const { data: done, error: e1 } = await db.from('puja_bookings').insert([mk('completed')]).select('id').single();
  const { data: open, error: e2 } = await db.from('puja_bookings').insert([mk('confirmed')]).select('id').single();
  if (e1 || e2) { console.log('could not create test bookings', e1 || e2); process.exit(1); }

  const app = express(); app.use(express.json());
  require('../src/pujaBookingRoutes')(app);
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, tok = custTok) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let out = {}; try { out = JSON.parse(await r.text()); } catch (_) {}
    return { status: r.status, ...out };
  };
  const paths = [];
  try {
    // ratings
    let before = await call('GET', '/api/puja/reviews?puja=satyanarayan-puja', null, null);
    ok(before.status === 200 && typeof before.count === 'number', 'the public reviews endpoint answers without sign-in');
    ok((await call('POST', `/api/puja/bookings/${open.id}/review`, { rating: 5 })).status === 409, 'a puja that is not completed cannot be rated');
    ok((await call('POST', `/api/puja/bookings/${done.id}/review`, { rating: 5 }, null)).status === 401, 'signed out cannot rate');
    let r = await call('POST', `/api/puja/bookings/${done.id}/review`, { rating: 4, comment: 'Pandit Ji was on time. Call 9876543210' });
    ok(r.status === 200 && r.review.rating === 4 && !/9876543210/.test(r.review.comment), 'the owner rates a completed puja; the number is masked');
    r = await call('POST', `/api/puja/bookings/${done.id}/review`, { rating: 5, comment: 'Very good' });
    ok(r.status === 200 && r.review.rating === 5, 'rating again updates the same review');
    const rows = (await db.from('puja_reviews').select('id').eq('booking_id', done.id)).data || [];
    ok(rows.length === 1, 'one review per booking');
    let pub = await call('GET', '/api/puja/reviews?puja=satyanarayan-puja', null, null);
    ok(pub.count === before.count + 1 && pub.reviews.some((x) => x.comment === 'Very good'), 'the review shows on the puja page');
    ok(!pub.reviews.some((x) => 'phone' in x || 'customer_id' in x), 'no phone or customer id is served');
    const mine = await call('GET', '/api/puja/bookings');
    ok(mine.bookings.find((b) => b.id === done.id)?.review?.rating === 5, "the customer's own list carries their rating");
    ok((await call('PATCH', `/api/admin/puja-reviews/${rows[0].id}`, { hidden: true }, custTok)).status >= 401, 'a customer cannot hide reviews');
    ok((await call('PATCH', `/api/admin/puja-reviews/${rows[0].id}`, { hidden: true }, adminTok)).status === 200, 'an admin hides a review');
    pub = await call('GET', '/api/puja/reviews?puja=satyanarayan-puja', null, null);
    ok(pub.count === before.count, 'a hidden review is no longer served');

    // proof
    ok((await call('POST', `/api/admin/puja-bookings/${done.id}/proof/upload-url`, { kind: 'photo', ext: 'jpg' }, custTok)).status >= 401, 'a customer cannot get an upload URL');
    ok((await call('POST', `/api/admin/puja-bookings/${done.id}/proof/upload-url`, { kind: 'photo', ext: 'exe' }, adminTok)).status === 400, 'an unknown file type is refused');
    const up = await call('POST', `/api/admin/puja-bookings/${done.id}/proof/upload-url`, { kind: 'photo', ext: 'jpg' }, adminTok);
    ok(up.status === 200 && up.signedUrl && up.path.startsWith(done.id + '/'), 'an admin gets a signed upload URL for this booking');
    paths.push(up.path);
    ok((await call('POST', `/api/admin/puja-bookings/${done.id}/proof`, { path: up.path, kind: 'photo' }, adminTok)).status === 409, 'a file that was never uploaded is not recorded');
    // Upload exactly as the admin browser does: PUT a form with the file.
    const jpg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c8a040' } }).jpeg().toBuffer();
    const fd = new FormData(); fd.append('cacheControl', '3600'); fd.append('', new Blob([jpg], { type: 'image/jpeg' }), 'p.jpg');
    const put = await fetch(up.signedUrl, { method: 'PUT', body: fd });
    ok(put.ok, `the browser-style upload is accepted (${put.status})`);
    r = await call('POST', `/api/admin/puja-bookings/${done.id}/proof`, { path: up.path, kind: 'photo' }, adminTok);
    ok(r.status === 200 && r.id, 'the uploaded file is recorded');
    ok((await call('POST', `/api/admin/puja-bookings/${open.id}/proof`, { path: up.path, kind: 'photo' }, adminTok)).status === 400, "another booking cannot claim this booking's file");
    let list = await call('GET', '/api/puja/bookings');
    ok((list.bookings.find((b) => b.id === done.id)?.proof || []).length === 0, 'the customer sees nothing before it is shared');
    r = await call('POST', `/api/admin/puja-bookings/${done.id}/proof/share`, null, adminTok);
    ok(r.status === 200, 'the admin shares it');
    list = await call('GET', '/api/puja/bookings');
    const proof = list.bookings.find((b) => b.id === done.id)?.proof || [];
    ok(proof.length === 1 && /token=/.test(proof[0].url), 'the customer now gets a signed URL');
    const img = await fetch(proof[0].url);
    ok(img.ok && (img.headers.get('content-type') || '').startsWith('image/'), 'the signed URL serves the photo');
    const { data: pubTry } = db.storage.from('puja-proof').getPublicUrl(up.path);
    const pubRes = await fetch(pubTry.publicUrl);
    ok(!pubRes.ok, 'the file is NOT reachable without a signature (private bucket)');
    await new Promise((x) => setTimeout(x, 800));
    const { data: notes } = await db.from('notifications').select('id').eq('customer_id', cust.id).eq('type', 'puja_update').gte('created_at', started);
    ok((notes || []).length >= 1, 'the customer is notified');
    const adm = await call('GET', `/api/admin/puja-bookings/${done.id}/proof`, null, adminTok);
    ok(adm.items.length === 1 && adm.sharedAt, 'the admin sees the file and the shared time');
    ok((await call('DELETE', `/api/admin/puja-proof/${adm.items[0].id}`, null, adminTok)).status === 200, 'an admin removes a file');
    const { data: gone } = await db.storage.from('puja-proof').list(done.id);
    ok(!(gone || []).length, 'the file is gone from storage');
  } finally {
    await db.storage.from('puja-proof').remove(paths);
    await db.from('notifications').delete().eq('customer_id', cust.id).eq('type', 'puja_update').gte('created_at', started);
    await db.from('puja_bookings').delete().in('id', [done.id, open.id]);
    const left = await Promise.all([
      db.from('puja_bookings').select('id').in('id', [done.id, open.id]),
      db.from('puja_reviews').select('id').eq('booking_id', done.id),
      db.from('puja_proof').select('id').eq('booking_id', done.id),
      db.from('notifications').select('id').eq('customer_id', cust.id).eq('type', 'puja_update').gte('created_at', started),
    ]);
    ok(left.every((x) => !(x.data || []).length), 'teardown: no bookings, reviews, files or notifications left');
    srv.close();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
