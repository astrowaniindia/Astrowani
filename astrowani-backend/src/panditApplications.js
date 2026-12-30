// Pandit registration ("Join as a Pandit", astrowani-website/pandit-registration.html,
// aw/pandit-join.js) and its review screen (Admin -> Astrowani Puja Bookings -> Pandit
// Applications). Table: sql/pandit_applications.sql. Private photo bucket: pandit-photos.
//
//   POST  /api/pandit/applications        signed in: send or update your application
//   GET   /api/pandit/applications/me     signed in: your application and its status
//   GET   /api/admin/pandit-applications  admin: list, ?status= ?city= ?puja=
//   PATCH /api/admin/pandit-applications/:id   admin: { status, adminNotes }
//
// The mobile number is NEVER typed into this form: it is the one the website's OTP
// sign-in verified, taken from the account. jaati and gothra are sensitive and only ever
// shown in the admin. The photo is decoded and re-encoded here (sharp), so what is stored
// is always a plain JPEG with no location data in it, whatever the phone sent.

const crypto = require('crypto');
const sharp = require('sharp');
const { createClient } = require('@supabase/supabase-js');
const { requireAdmin } = require('./adminRoutes');
const { customerFromReq } = require('./moderationRoutes');
const { isUuid } = require('./pgrstFilter');
const mailer = require('./mailer');
const CATALOG = require('./pujaCatalog.json');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const BUCKET = 'pandit-photos';
const SIGNED_SECONDS = 3600;
const STATUSES = ['new', 'contacted', 'approved', 'rejected'];
const PHOTO_MAX_BYTES = 8 * 1024 * 1024; // decoded, before we shrink it
const ADMIN_URL = (process.env.ADMIN_DASHBOARD_URL || 'https://manu.astrowani.com').replace(/\/+$/, '') + '/pandit-applications';

const CITY_SLUGS = new Set((CATALOG.cities || []).map((c) => c.slug));
// Cities taken off the puja list (owner, 2026-12-17). Pandits who applied earlier may
// still have them saved, so the admin keeps showing and filtering them by name.
// They are NOT accepted on a new or edited form (CITY_SLUGS above decides that).
const RETIRED_CITIES = [
  { slug: 'ujjain', name: 'Ujjain' }, { slug: 'haridwar', name: 'Haridwar' }, { slug: 'nashik', name: 'Nashik' },
  { slug: 'varanasi', name: 'Varanasi' }, { slug: 'chennai', name: 'Chennai' }, { slug: 'kolkata', name: 'Kolkata' },
].filter((c) => !CITY_SLUGS.has(c.slug));
const ADMIN_CITIES = [...(CATALOG.cities || []).map(({ slug, name }) => ({ slug, name })), ...RETIRED_CITIES];
const ADMIN_CITY_SLUGS = new Set(ADMIN_CITIES.map((c) => c.slug));
const PUJA_SLUGS = new Set((CATALOG.pujas || []).map((p) => p.slug));
const LANGUAGES = new Set(CATALOG.languages || []);

const str = (v, max) => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fail = (message, field) => ({ error: { message, field } });
const pickFrom = (list, allowed, max) => [...new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && allowed.has(x)))].slice(0, max);

/**
 * The form, checked field by field. Pure, tested offline. Returns { row } or
 * { error: { message, field } }, where field names the input to highlight.
 */
function validateApplication(body) {
  const b = body || {};
  const fullName = str(b.fullName, 80);
  if (!fullName || fullName.length < 2) return fail('Please enter your full name.', 'fullName');
  if (!/^[\p{L}\p{M} .'-]+$/u.test(fullName)) return fail('Please use letters only in your name.', 'fullName');
  const gothra = str(b.gothra, 40);
  if (!gothra || gothra.length < 2) return fail('Please enter your gothra.', 'gothra');
  const jaati = str(b.jaati, 60);
  if (!jaati || jaati.length < 2) return fail('Please enter your jaati.', 'jaati');
  const languages = pickFrom(b.languages, LANGUAGES, 11);
  if (!languages.length) return fail('Choose at least one language you perform pujas in.', 'languages');
  let experience = null;
  if (b.experienceYears !== undefined && b.experienceYears !== null && b.experienceYears !== '') {
    experience = Math.round(Number(b.experienceYears));
    if (!(experience >= 0 && experience <= 80)) return fail('Please enter your years of experience as a number.', 'experienceYears');
  }
  // Where the pandit lives now (2026-12-17). Free text: any city, town or village, as typed.
  // Required, but ANY text is accepted (2026-12-17): letters in any script, numbers, symbols,
  // even one character. Only an empty box is refused. Saved as typed (spaces tidied).
  const currentCity = str(b.currentCity, 500);
  if (!currentCity) return fail('Please tell us where you live now.', 'currentCity');
  const cities = pickFrom(b.cities, CITY_SLUGS, 40);
  // Places from the search box on the form, joined by "; " (2026-12-15: any number of them).
  const otherCities = str(b.otherCities, 1000);
  const onlineOk = b.onlineOk === true;
  if (!cities.length && !otherCities && !onlineOk) return fail('Choose at least one city you can go to, or online puja.', 'cities');
  const pujas = pickFrom(b.pujas, PUJA_SLUGS, 300);
  const otherPujas = str(b.otherPujas, 300);
  return {
    row: {
      full_name: fullName, gothra, jaati, languages, experience_years: experience,
      current_city: currentCity, cities, other_cities: otherCities, online_ok: onlineOk, pujas, other_pujas: otherPujas,
      about: str(b.about, 600),
    },
  };
}

/** A data: URL (jpeg/png/webp) to a clean 800px JPEG. Throws a user-facing message. */
async function cleanPhoto(dataUrl) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) throw Object.assign(new Error('Please choose a photo (JPG or PNG).'), { field: 'photo' });
  const raw = Buffer.from(m[2], 'base64');
  if (!raw.length || raw.length > PHOTO_MAX_BYTES) throw Object.assign(new Error('That photo is too large. Please choose a smaller one.'), { field: 'photo' });
  try {
    const meta = await sharp(raw).metadata();
    if (!meta.width || !meta.height || meta.width < 120 || meta.height < 120) {
      throw Object.assign(new Error('That photo is too small. Please choose a clearer one.'), { field: 'photo' });
    }
    // .rotate() first: a phone portrait stores its turn in EXIF, which re-encoding drops.
    return await sharp(raw).rotate().resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  } catch (e) {
    if (e.field) throw e;
    throw Object.assign(new Error('That file is not a photo we can open. Please choose another.'), { field: 'photo' });
  }
}

async function signedPhotos(paths) {
  const list = paths.filter(Boolean);
  if (!list.length) return new Map();
  const { data, error } = await db.storage.from(BUCKET).createSignedUrls(list, SIGNED_SECONDS);
  if (error) return new Map();
  return new Map((data || []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
}

const cityName = (slug) => (ADMIN_CITIES.find((c) => c.slug === slug) || {}).name || slug;
const pujaName = (slug) => ((CATALOG.pujas || []).find((p) => p.slug === slug) || {}).name || slug;

async function emailTeam(app, isNew) {
  try {
    const places = [...app.cities.map(cityName), app.other_cities, app.online_ok ? 'Online' : null].filter(Boolean).join(', ');
    await mailer.sendAlertEmail({
      subject: `${isNew ? 'New pandit application' : 'Pandit application updated'}: ${app.full_name}`,
      html: `<p>${isNew ? 'A pandit has applied to join Astrowani.' : 'A pandit has updated their application.'}</p>
<ul>
<li><b>Name:</b> ${esc(app.full_name)}</li>
<li><b>Mobile:</b> ${esc(app.phone || '')}</li>
<li><b>Lives in:</b> ${esc(app.current_city || '')}</li>
<li><b>Cities:</b> ${esc(places)}</li>
${app.pujas.length || app.other_pujas ? `<li><b>Pujas:</b> ${esc(app.pujas.length)} chosen${app.other_pujas ? `, plus: ${esc(app.other_pujas)}` : ''}</li>\n` : ''}<li><b>Languages:</b> ${esc(app.languages.join(', '))}</li>
</ul>
<p><a href="${ADMIN_URL}">Open Pandit Applications in the admin</a></p>`,
    });
  } catch (e) {
    console.error('[panditApplications] team email failed:', e.message);
  }
}

const h = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('[panditApplications]', e.message);
  if (/pandit_applications/.test(e.message || '') && /does not exist|PGRST205/.test(`${e.code} ${e.message}`)) {
    return res.status(503).json({ success: false, message: 'Pandit registration is not open yet.' });
  }
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
});

module.exports = function registerPanditApplicationRoutes(app) {
  app.post('/api/pandit/applications', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please verify your mobile number first.' });

    const { row, error } = validateApplication(req.body);
    if (error) return res.status(400).json({ success: false, ...error });

    const { data: existing, error: eErr } = await db.from('pandit_applications')
      .select('id, status, photo_path').eq('customer_id', customerId).maybeSingle();
    if (eErr) throw eErr;
    if (existing && existing.status !== 'new') {
      return res.status(409).json({ success: false, code: 'ALREADY_REVIEWED', message: 'Our team has already looked at your application. They will call you, or you can write to support.' });
    }

    // A photo is required the first time; after that only if they choose a new one.
    let photo = null;
    if (req.body && req.body.photo) {
      try { photo = await cleanPhoto(req.body.photo); } catch (e) { return res.status(400).json({ success: false, message: e.message, field: e.field || 'photo' }); }
    } else if (!existing || !existing.photo_path) {
      return res.status(400).json({ success: false, message: 'Please add a clear photo of yourself.', field: 'photo' });
    }

    const { data: cust } = await db.from('customers').select('mobile').eq('id', customerId).maybeSingle();
    const now = new Date().toISOString();
    // 'app' when it comes from the pandit iPhone app (astrowani-pandit-app/), which sends
    // the same form; anything else is the website.
    const values = { ...row, customer_id: customerId, phone: cust ? cust.mobile : null, updated_at: now, source: (req.body && req.body.source) === 'app' ? 'app' : 'website' };

    const { data: saved, error: sErr } = await db.from('pandit_applications')
      .upsert([values], { onConflict: 'customer_id' }).select('id, photo_path, status, created_at').single();
    if (sErr) throw sErr;

    if (photo) {
      const path = `${saved.id}/${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.jpg`;
      const { error: upErr } = await db.storage.from(BUCKET).upload(path, photo, { contentType: 'image/jpeg', upsert: false });
      if (upErr) throw upErr;
      const { error: pErr } = await db.from('pandit_applications').update({ photo_path: path }).eq('id', saved.id);
      if (pErr) throw pErr;
      if (saved.photo_path && saved.photo_path !== path) await db.storage.from(BUCKET).remove([saved.photo_path]);
    }

    res.json({ success: true, application: { id: saved.id, status: saved.status, createdAt: saved.created_at } });
    emailTeam(values, !existing);
  }));

  app.get('/api/pandit/applications/me', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    const { data, error } = await db.from('pandit_applications')
      .select('id, full_name, phone, photo_path, gothra, jaati, languages, experience_years, current_city, cities, other_cities, online_ok, pujas, other_pujas, about, status, created_at, updated_at')
      .eq('customer_id', customerId).maybeSingle();
    if (error) throw error;
    if (!data) return res.json({ success: true, application: null });
    const urls = await signedPhotos([data.photo_path]);
    const { photo_path: p, ...rest } = data;
    res.json({ success: true, application: { ...rest, photoUrl: urls.get(p) || null } });
  }));

  app.get('/api/admin/pandit-applications', requireAdmin, h(async (req, res) => {
    let q = db.from('pandit_applications').select('*').order('created_at', { ascending: false }).limit(500);
    if (STATUSES.includes(req.query.status)) q = q.eq('status', req.query.status);
    if (ADMIN_CITY_SLUGS.has(req.query.city)) q = q.contains('cities', [req.query.city]);
    if (PUJA_SLUGS.has(req.query.puja)) q = q.contains('pujas', [req.query.puja]);
    const { data, error } = await q;
    if (error) throw error;
    const urls = await signedPhotos((data || []).map((r) => r.photo_path));
    const counts = {};
    const { data: all } = await db.from('pandit_applications').select('status').limit(5000);
    for (const r of all || []) counts[r.status] = (counts[r.status] || 0) + 1;
    res.json({
      success: true,
      applications: (data || []).map((r) => ({ ...r, photo_url: urls.get(r.photo_path) || null })),
      counts,
      catalog: {
        cities: ADMIN_CITIES,
        pujas: (CATALOG.pujas || []).map(({ slug, name }) => ({ slug, name })),
      },
    });
  }));

  app.patch('/api/admin/pandit-applications/:id', requireAdmin, h(async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Unknown application.' });
    const b = req.body || {};
    const patch = { updated_at: new Date().toISOString() };
    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) return res.status(400).json({ success: false, message: 'Unknown status.' });
      patch.status = b.status;
      patch.reviewed_at = b.status === 'new' ? null : new Date().toISOString();
    }
    if (b.adminNotes !== undefined) patch.admin_notes = str(b.adminNotes, 1000);
    const { data, error } = await db.from('pandit_applications').update(patch).eq('id', req.params.id).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Application not found.' });
    res.json({ success: true, application: data });
  }));
};

module.exports.validateApplication = validateApplication;
module.exports.cleanPhoto = cleanPhoto;
