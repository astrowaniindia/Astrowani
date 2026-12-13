// Book a Pandit referrals, checked against the LIVE database through the real routes.
//
//   node --env-file=.env scripts/pujaReferralsCheck.js
//
// index.js is NEVER booted: only src/pujaBookingRoutes.js is mounted on a bare Express
// app on an ephemeral port. Email and push are stubbed before anything loads them, so
// nothing is sent. The sharer is the store-reviewer customer (9999999999, an OLD
// account); two NEW synthetic customers (QA numbers 9123450004 / 5) are created as the
// friends. Every row written is deleted, and the teardown is asserted.

try { globalThis.WebSocket = globalThis.WebSocket || require('ws'); } catch (_) {}
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const emails = [];
const pushes = [];
const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '..', 'src', rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
stub('mailer.js', { sendAlertEmail: async (m) => { emails.push(m); return { sent: true }; }, isConfigured: () => true });
const realPush = require('../src/push');
stub('push.js', { ...realPush, sendPush: async (tokens, m) => { pushes.push({ tokens, ...m }); return { successCount: 1, failureCount: 0 }; } });

const refs = require('../src/pujaReferrals');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

let pass = 0; let fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  PASS ', name); } else { fail++; console.log('  FAIL ', name, extra); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRIENDS = ['9123450004', '9123450005'];

function offline() {
  console.log('code handling');
  ok(refs.normaliseCode(' ab2cd3e ') === 'AB2CD3E', 'a code is trimmed and upper-cased');
  ok(refs.normaliseCode('AB0CD1E') === null, '0 and 1 are not in the alphabet: rejected');
  ok(refs.normaliseCode('ABC') === null && refs.normaliseCode('') === null && refs.normaliseCode(null) === null, 'short, empty and null are rejected');
  ok(refs.shareLink('AB2CD3E').endsWith('/book-pandit.html?ref=AB2CD3E'), 'the share link carries the code');
}

async function live() {
  const { data: sharer } = await db.from('customers').select('id, referral_code, created_at').eq('mobile', '9999999999').maybeSingle();
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  if (!sharer || !admin) { ok(false, 'fixtures exist'); return; }
  const { data: clash } = await db.from('customers').select('id').in('mobile', FRIENDS);
  if (clash && clash.length) { ok(false, 'QA friend numbers are free', JSON.stringify(clash)); return; }

  const friends = [];
  for (const m of FRIENDS) {
    const { data, error } = await db.from('customers').insert([{ mobile: m, name: m.endsWith('4') ? 'Neha Test' : 'Arun Test', wallet_balance: 0 }]).select('id').single();
    if (error) { ok(false, 'create synthetic friend', error.message); return; }
    friends.push(data.id);
  }
  const tok = (phone, id) => jwt.sign({ phone, userId: id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const sharerTok = tok('9999999999', sharer.id);
  const friendTok = tok(FRIENDS[0], friends[0]);
  const friend2Tok = tok(FRIENDS[1], friends[1]);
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
  const booking = (extra = {}) => ({ pujaSlug: 'satyanarayan-puja', mode: 'home', panditDecides: true, customerName: 'Test', citySlug: 'jaipur', addressLine: 'House 1', locality: 'Malviya Nagar', pincode: '302017', ...extra });
  const bookingIds = [];
  let addressId = null;
  try {
    console.log('the sharer sees their code and link');
    const [s0] = await call('GET', '/api/puja/referrals/me', null, null);
    ok(s0 === 401, 'signed out: refused');
    const [s1, me] = await call('GET', '/api/puja/referrals/me', null, sharerTok);
    ok(s1 === 200 && refs.normaliseCode(me.code) === me.code, 'code returned', me && me.code);
    ok(me.link && me.link.endsWith('?ref=' + me.code), 'share link returned');
    ok(Array.isArray(me.referrals) && me.referrals.length === 0, 'no referrals yet');
    const code = me.code;

    console.log('a NEW friend books with the link');
    const [sb, rb] = await call('POST', '/api/puja/bookings', booking({ referralCode: code.toLowerCase() }), friendTok);
    ok(sb === 200, 'booking accepted');
    bookingIds.push(rb.booking.id);
    await wait(1200);
    const { data: r1 } = await db.from('puja_referrals').select('*').eq('referred_customer_id', friends[0]).maybeSingle();
    ok(r1 && r1.status === 'pending' && r1.referrer_customer_id === sharer.id, 'referral recorded as pending, to the sharer');
    const { data: b1 } = await db.from('puja_bookings').select('referral_code').eq('id', rb.booking.id).maybeSingle();
    ok(b1 && b1.referral_code === code, 'the booking shows the code for the team');

    console.log('things that must NOT count');
    const [, rOwn] = await call('POST', '/api/puja/bookings', booking({ referralCode: code, notes: 'own' }), sharerTok);
    bookingIds.push(rOwn.booking.id);
    await wait(800);
    const { count: ownRows } = await db.from('puja_referrals').select('id', { count: 'exact', head: true }).eq('referred_customer_id', sharer.id);
    ok(!ownRows, 'the sharer using their own code: nothing recorded');
    const { data: fr } = await db.from('customers').select('referral_code').eq('id', friends[0]).maybeSingle();
    const friendCode = await refs.ensureCode(friends[0]);
    ok(friendCode && !fr.referral_code, 'a code is created for an account that had none');
    const notNew = await refs.recordOnBooking({ customerId: sharer.id, booking: { id: rOwn.booking.id, created_at: new Date().toISOString() }, code: friendCode });
    ok(notNew.reason === 'not_new', 'an OLD customer booking with a friend\'s code: not new, nothing recorded', notNew.reason);
    const [, rb2] = await call('POST', '/api/puja/bookings', booking({ notes: 'second' }), friendTok);
    bookingIds.push(rb2.booking.id);
    const second = await refs.recordOnBooking({ customerId: friends[0], booking: rb2.booking, code });
    ok(second.recorded === false, 'the same friend cannot count twice', second.reason);
    const bad = await refs.recordOnBooking({ customerId: friends[1], booking: rb2.booking, code: 'ZZZZZZZ' });
    ok(bad.reason === 'unknown_code', 'an unknown code: nothing recorded', bad.reason);

    console.log('nothing is earned until the puja is completed');
    const e0 = emails.length; const p0 = pushes.length;
    await call('PATCH', `/api/admin/puja-bookings/${rb.booking.id}`, { status: 'confirmed' }, adminTok);
    await wait(800);
    const { data: r2 } = await db.from('puja_referrals').select('status').eq('id', r1.id).maybeSingle();
    ok(r2.status === 'pending', 'confirmed: still pending');
    ok(!emails.slice(e0).some((e) => /Referral gift due/.test(e.subject)), 'no gift email yet');

    const { data: addr } = await db.from('customer_addresses').insert([{ customer_id: sharer.id, label: 'home', full_name: 'Test User', phone: '9999999999', house_flat: 'Flat 9', city: 'Jaipur', state: 'Rajasthan', pincode: '302017', is_default: false }]).select('id').single();
    addressId = addr && addr.id;

    await call('PATCH', `/api/admin/puja-bookings/${rb.booking.id}`, { status: 'completed' }, adminTok);
    await wait(1500);
    const { data: r3 } = await db.from('puja_referrals').select('status, earned_at').eq('id', r1.id).maybeSingle();
    ok(r3.status === 'earned' && r3.earned_at, 'completed: the gift is earned');
    ok(emails.slice(e0).some((e) => /Referral gift due/.test(e.subject)), 'the team is emailed that a gift is due');
    const { data: n1 } = await db.from('notifications').select('title').eq('customer_id', sharer.id).eq('type', 'puja_referral');
    ok(n1 && n1.length === 1 && /gift/i.test(n1[0].title), 'the sharer is notified in the app', n1 && n1.map((x) => x.title));
    const [, me2] = await call('GET', '/api/puja/referrals/me', null, sharerTok);
    const mineRow = (me2.referrals || [])[0];
    ok(mineRow && mineRow.status === 'earned' && mineRow.friend === 'Neha', 'the sharer sees the friend\'s FIRST name and "earned"', JSON.stringify(mineRow));
    ok(!JSON.stringify(me2).includes(FRIENDS[0]), 'the friend\'s phone number is never sent to the sharer');

    console.log('the admin sends the gift');
    const [sa0] = await call('GET', '/api/admin/puja-referrals?status=earned', null, null);
    ok(sa0 === 401, 'admin list refuses no token');
    const [sa1] = await call('GET', '/api/admin/puja-referrals?status=earned', null, sharerTok);
    ok(sa1 === 401 || sa1 === 403, 'admin list refuses a customer token', sa1);
    const [, al] = await call('GET', '/api/admin/puja-referrals?status=earned', null, adminTok);
    const row = (al.referrals || []).find((x) => x.id === r1.id);
    ok(row && /Flat 9/.test(row.address) && row.referrer.mobile, 'the gift list shows the sharer\'s address and phone', row && row.address);
    ok(row && row.booking && row.booking.reference === rb.booking.reference, 'and the booking it came from');
    const [sm0] = await call('PATCH', `/api/admin/puja-referrals/${r1.id}`, { status: 'earned' }, adminTok);
    ok(sm0 === 400, 'only "gift sent" can be set');
    const n2before = pushes.length;
    const [sm1] = await call('PATCH', `/api/admin/puja-referrals/${r1.id}`, { status: 'gift_sent', giftNote: 'rudraksha mala' }, adminTok);
    await wait(800);
    ok(sm1 === 200, 'marked sent');
    const { data: r4 } = await db.from('puja_referrals').select('status, gift_note, gift_sent_at').eq('id', r1.id).maybeSingle();
    ok(r4.status === 'gift_sent' && r4.gift_note === 'rudraksha mala' && r4.gift_sent_at, 'saved with the note');
    const { data: n2 } = await db.from('notifications').select('title').eq('customer_id', sharer.id).eq('type', 'puja_referral');
    ok(n2 && n2.length === 2, 'the sharer is told the gift is on its way');
    const [sm2] = await call('PATCH', `/api/admin/puja-referrals/${r1.id}`, { status: 'gift_sent' }, adminTok);
    ok(sm2 === 409, 'it cannot be sent twice');
    void n2before; void p0;

    console.log('a cancelled booking earns nothing');
    const [, rc] = await call('POST', '/api/puja/bookings', booking({ referralCode: code, notes: 'friend 2' }), friend2Tok);
    bookingIds.push(rc.booking.id);
    await wait(1200);
    await call('PATCH', `/api/admin/puja-bookings/${rc.booking.id}`, { status: 'cancelled' }, adminTok);
    await wait(800);
    const { data: r5 } = await db.from('puja_referrals').select('status').eq('referred_customer_id', friends[1]).maybeSingle();
    ok(r5 && r5.status === 'void', 'team cancels the friend\'s booking: referral void', r5 && r5.status);
    await call('PATCH', `/api/admin/puja-bookings/${rc.booking.id}`, { status: 'completed' }, adminTok);
    await wait(800);
    const { data: r6 } = await db.from('puja_referrals').select('status').eq('referred_customer_id', friends[1]).maybeSingle();
    ok(r6.status === 'void', 'and it stays void even if later marked completed');
  } finally {
    srv.close();
    await db.from('puja_referrals').delete().in('referred_customer_id', [...friends, sharer.id]);
    if (bookingIds.length) await db.from('puja_bookings').delete().in('id', bookingIds);
    await db.from('notifications').delete().in('customer_id', [...friends, sharer.id]).in('type', ['puja_update', 'puja_referral']);
    if (addressId) await db.from('customer_addresses').delete().eq('id', addressId);
    if (friends.length) await db.from('customers').delete().in('id', friends);
    if (!sharer.referral_code) await db.from('customers').update({ referral_code: null }).eq('id', sharer.id);
    const { count: a } = await db.from('puja_referrals').select('id', { count: 'exact', head: true });
    const { count: b } = await db.from('puja_bookings').select('id', { count: 'exact', head: true });
    const { count: c } = await db.from('customers').select('id', { count: 'exact', head: true }).in('mobile', FRIENDS);
    const { count: n } = await db.from('notifications').select('id', { count: 'exact', head: true }).eq('customer_id', sharer.id).in('type', ['puja_update', 'puja_referral']);
    ok(!a && !b && !c && !n, 'teardown: no referrals, bookings, test customers or notifications left', JSON.stringify({ a, b, c, n }));
  }
}

(async () => {
  offline();
  await live();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
