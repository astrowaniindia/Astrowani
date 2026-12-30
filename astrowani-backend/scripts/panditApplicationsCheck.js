// Join as a Pandit: offline checks of the form rules, then the real routes over HTTP
// against the live database and storage, on a bare Express app (index.js is never
// booted). Uses a synthetic customer on QA number 9123450004, refuses to run if that
// number already has an account, and removes everything it made.
//
//   node --env-file=.env scripts/panditApplicationsCheck.js
// (Node 20 needs a WebSocket shim for supabase-js: add -r <a ws shim> if it complains.)

const express = require('express');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');
const { createClient } = require('@supabase/supabase-js');

const mailer = require('../src/mailer');
const sent = [];
mailer.sendAlertEmail = async (m) => { sent.push(m); return { sent: true }; };

const register = require('../src/panditApplications');
const { validateApplication, cleanPhoto } = register;
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const QA = '9123450004';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };

const good = {
  fullName: 'Pandit Test Sharma', gothra: 'Bharadwaj', jaati: 'Gaur Brahmin', experienceYears: '12', currentCity: '  Phalodi,   Jodhpur (Rajasthan) ',
  languages: ['Hindi', 'Sanskrit', 'Klingon'], cities: ['jaipur', 'nowhere-city'], otherCities: 'Ajmer',
  onlineOk: true, pujas: ['ganesh-puja', 'satyanarayan-puja', 'made-up-puja'], about: 'Serves at a temple.',
};

async function main() {
  console.log('offline');
  const v = validateApplication(good);
  ok(v.row && v.row.full_name === 'Pandit Test Sharma', 'a full form passes');
  ok(v.row && v.row.languages.join() === 'Hindi,Sanskrit', 'an unknown language is dropped');
  ok(v.row && v.row.cities.join() === 'jaipur', 'an unknown city is dropped');
  // Puja city list changed (owner, 2026-12-17): 11 added, 6 removed.
  for (const c of ['udaipur', 'jodhpur', 'ajmer', 'bikaner', 'sikar', 'indore', 'bhopal', 'surat', 'vadodara', 'nagpur', 'chandigarh']) {
    const r = validateApplication({ ...good, cities: [c] }); ok(r.row && r.row.cities.join() === c, `new puja city ${c} is accepted`); }
  for (const c of ['ujjain', 'haridwar', 'nashik', 'varanasi', 'chennai', 'kolkata']) {
    const r = validateApplication({ ...good, cities: ['jaipur', c] }); ok(r.row && r.row.cities.join() === 'jaipur', `removed puja city ${c} is no longer offered`); }
  ok(v.row && v.row.pujas.join() === 'ganesh-puja,satyanarayan-puja', 'an unknown puja is dropped');
  ok(v.row && v.row.experience_years === 12, 'experience becomes a number');
  ok(v.row && v.row.current_city === 'Phalodi, Jodhpur (Rajasthan)', 'where they live is kept as typed, spaces tidied');
  ok(validateApplication({ ...good, currentCity: 'गाँव रामपुरा, सीकर' }).row, 'a Hindi place name passes');
  ok(validateApplication({ ...good, currentCity: 'जोधपुर ,राजस्थान' }).row, 'Hindi with a stray comma passes');
  ok(validateApplication({ ...good, currentCity: '#12/B, Near Shiv Mandir! (Raj.) @ 342001' }).row, 'any letters and symbols pass');
  ok(validateApplication({ ...good, currentCity: 'x' }).row, 'one character passes');
  ok(validateApplication({ ...good, currentCity: '12' }).row, 'a number passes');
  { const r = validateApplication({ ...good, currentCity: '   ' }); ok(r.error && r.error.field === 'currentCity', 'only an empty box is refused'); }
  for (const [field, patch] of [
    ['fullName', { fullName: '' }], ['fullName', { fullName: 'Ram <b>' }], ['gothra', { gothra: '' }],
    ['jaati', { jaati: ' ' }], ['languages', { languages: [] }], ['experienceYears', { experienceYears: 'abc' }],
    ['cities', { cities: [], otherCities: '', onlineOk: false }],
  ]) {
    const r = validateApplication({ ...good, ...patch });
    ok(r.error && r.error.field === field, `a bad ${field} is refused on ${field}`);
  }
  ok(validateApplication({ ...good, cities: [], otherCities: '', onlineOk: true }).row, 'online only is enough for cities');
  { const many = Array.from({ length: 25 }, (_, i) => `Town ${i}, Rajasthan`).join('; ');
    const r = validateApplication({ ...good, otherCities: many }); ok(r.row && r.row.other_cities === many, 'many added places are kept whole (2026-12-15)'); }
  ok(validateApplication({ ...good, pujas: [], otherPujas: '' }).row, 'pujas are optional (2026-12-15: removed from the form)');
  ok(validateApplication({ ...good, fullName: 'राम शर्मा' }).row, 'a Hindi name passes');

  const png = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#a33' } }).png().toBuffer();
  const photo = `data:image/png;base64,${png.toString('base64')}`;
  const jpg = await cleanPhoto(photo);
  const meta = await sharp(jpg).metadata();
  ok(meta.format === 'jpeg' && meta.width === 800, 'a photo becomes an 800px JPEG');
  let refused = '';
  try { await cleanPhoto('data:text/plain;base64,aGVsbG8='); } catch (e) { refused = e.field; }
  ok(refused === 'photo', 'a non-photo is refused');
  const tiny = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#fff' } }).png().toBuffer();
  refused = '';
  try { await cleanPhoto(`data:image/png;base64,${tiny.toString('base64')}`); } catch (e) { refused = e.field; }
  ok(refused === 'photo', 'a tiny photo is refused');

  console.log('live');
  const { data: clash } = await db.from('customers').select('id').eq('mobile', QA).maybeSingle();
  if (clash) throw new Error(`${QA} already has an account; refusing to run`);
  const { data: cust, error: cErr } = await db.from('customers').insert([{ mobile: QA, name: 'Pandit Check' }]).select('id').single();
  if (cErr) throw cErr;
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  const adminTok = jwt.sign({ role: 'admin', id: admin.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const custTok = jwt.sign({ phone: QA, userId: cust.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const astroTok = jwt.sign({ phone: QA, astroId: cust.id, role: 'astrologer' }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  register(app);
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, tok, body) => {
    const res = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  let appId = null;
  try {
    let r = await call('POST', '/api/pandit/applications', null, { ...good, photo });
    ok(r.status === 401, 'no sign-in is refused');
    r = await call('POST', '/api/pandit/applications', astroTok, { ...good, photo });
    ok(r.status === 401, 'an astrologer token is refused');
    r = await call('POST', '/api/pandit/applications', custTok, { ...good });
    ok(r.status === 400 && r.body.field === 'photo', 'a first application needs a photo');
    r = await call('POST', '/api/pandit/applications', custTok, { ...good, jaati: '', photo });
    ok(r.status === 400 && r.body.field === 'jaati', 'a missing jaati is refused with its field');
    r = await call('GET', '/api/pandit/applications/me', custTok);
    ok(r.status === 200 && r.body.application === null, 'nothing saved before a valid send');

    r = await call('POST', '/api/pandit/applications', custTok, { ...good, photo });
    ok(r.status === 200 && r.body.application && r.body.application.status === 'new', 'a full application is saved');
    appId = r.body.application && r.body.application.id;
    const { data: row } = await db.from('pandit_applications').select('*').eq('id', appId).maybeSingle();
    ok(row && row.phone === QA, 'the mobile comes from the verified account');
    ok(row && /^[0-9a-f-]{36}\/.+\.jpg$/.test(row.photo_path || ''), 'the photo is stored');
    ok(row && row.cities.join() === 'jaipur' && row.pujas.length === 2, 'only real cities and pujas are stored');
    ok(row && row.current_city === 'Phalodi, Jodhpur (Rajasthan)', 'where they live is saved in the database');
    await new Promise((res) => setTimeout(res, 300));
    ok(sent.length === 1 && /New pandit application/.test(sent[0].subject), 'the team gets one email');
    ok(sent[0] && !/Bharadwaj|Gaur/.test(sent[0].html), 'the email leaves out gothra and jaati');
    ok(sent[0] && sent[0].html.includes('<b>Lives in:</b> Phalodi, Jodhpur (Rajasthan)'), 'the email says where they live');

    const pub = `${process.env.SUPABASE_URL}/storage/v1/object/public/pandit-photos/${row.photo_path}`;
    const pubRes = await fetch(pub);
    ok(pubRes.status >= 400, 'the photo is not public');

    r = await call('GET', '/api/pandit/applications/me', custTok);
    ok(r.status === 200 && r.body.application && r.body.application.full_name === good.fullName, 'the pandit can read their application back');
    ok(r.body.application && r.body.application.current_city === 'Phalodi, Jodhpur (Rajasthan)', 'the form gets where they live back');
    const signed = r.body.application && r.body.application.photoUrl;
    ok(signed && (await fetch(signed)).status === 200, 'their photo opens through a signed link');
    ok(r.body.application && !('photo_path' in r.body.application), 'the storage path is not sent');

    const firstPath = row.photo_path;
    r = await call('POST', '/api/pandit/applications', custTok, { ...good, gothra: 'Kashyap' });
    ok(r.status === 200, 'an update without a new photo keeps the old one');
    const { data: row2 } = await db.from('pandit_applications').select('gothra, photo_path').eq('id', appId).maybeSingle();
    ok(row2 && row2.gothra === 'Kashyap' && row2.photo_path === firstPath, 'the update is saved, the photo kept');
    const { count } = await db.from('pandit_applications').select('id', { count: 'exact', head: true }).eq('customer_id', cust.id);
    ok(count === 1, 'still one application per account');

    r = await call('GET', '/api/admin/pandit-applications', custTok);
    ok(r.status === 401 || r.status === 403, 'a customer cannot open the admin list');
    r = await call('GET', '/api/admin/pandit-applications?status=new&city=jaipur&puja=ganesh-puja', adminTok);
    const mine = r.status === 200 && (r.body.applications || []).find((a) => a.id === appId);
    ok(!!mine, 'the admin finds it by status, city and puja');
    ok(mine && mine.photo_url && mine.gothra === 'Kashyap', 'the admin sees the photo link and gothra');
    ok(mine && mine.current_city === 'Phalodi, Jodhpur (Rajasthan)', 'the admin sees where they live');
    r = await call('GET', '/api/admin/pandit-applications?puja=lakshmi-puja', adminTok);
    ok(r.status === 200 && !(r.body.applications || []).some((a) => a.id === appId), 'a puja they did not choose does not match');
    ok(r.body.catalog && r.body.catalog.pujas.length > 100, 'the admin gets the puja names');
    { const names = Object.fromEntries((r.body.catalog && r.body.catalog.cities || []).map((c) => [c.slug, c.name]));
      ok(names.udaipur === 'Udaipur' && names.chandigarh === 'Chandigarh', 'the admin gets the new city names');
      ok(names.ujjain === 'Ujjain' && names.kolkata === 'Kolkata', 'older applications still show a removed city by name'); }

    r = await call('PATCH', `/api/admin/pandit-applications/${appId}`, adminTok, { status: 'maybe' });
    ok(r.status === 400, 'an unknown status is refused');
    r = await call('PATCH', `/api/admin/pandit-applications/${appId}`, adminTok, { status: 'contacted', adminNotes: 'Called' });
    ok(r.status === 200 && r.body.application.status === 'contacted' && r.body.application.reviewed_at, 'the admin can mark it');
    r = await call('POST', '/api/pandit/applications', custTok, { ...good });
    ok(r.status === 409, 'a reviewed application cannot be changed by the pandit');
    r = await call('PATCH', '/api/admin/pandit-applications/not-a-uuid', adminTok, { status: 'new' });
    ok(r.status === 400, 'a bad id is refused');
  } finally {
    server.close();
    const { data: rows } = await db.from('pandit_applications').select('id, photo_path').eq('customer_id', cust.id);
    for (const a of rows || []) {
      const { data: files } = await db.storage.from('pandit-photos').list(a.id);
      if (files && files.length) await db.storage.from('pandit-photos').remove(files.map((f) => `${a.id}/${f.name}`));
    }
    await db.from('pandit_applications').delete().eq('customer_id', cust.id);
    await db.from('customers').delete().eq('id', cust.id);
    const { count: left } = await db.from('pandit_applications').select('id', { count: 'exact', head: true }).eq('customer_id', cust.id);
    const { data: c2 } = await db.from('customers').select('id').eq('mobile', QA).maybeSingle();
    const { data: f2 } = appId ? await db.storage.from('pandit-photos').list(appId) : { data: [] };
    ok(left === 0 && !c2 && !(f2 || []).length, 'teardown left nothing behind');
  }
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
