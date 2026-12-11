// Book a Pandit: doorstep puja booking requests.
//
//   POST /api/puja/bookings              customer: send a request
//   GET  /api/puja/bookings              customer: own requests, newest first
//   POST /api/puja/bookings/:id/cancel   customer: cancel while still 'requested'
//   GET  /api/admin/puja-bookings        admin: list, filter by status/city
//   PATCH /api/admin/puja-bookings/:id   admin: assign pandit, change status, notes
//
// A booking is a REQUEST, not a sale: nothing is charged. Our team calls the
// customer back, assigns a pandit and agrees the price; the customer pays the
// pandit after the puja (owner's decision 2026-12-11). See sql/puja_bookings.sql.
//
// The customer id ALWAYS comes from the verified JWT (customerFromReq, which
// refuses an astrologer token), never from the body or the path.
//
// Every puja, package, city and country is checked against pujaCatalog.json,
// which astrowani-website/aw/puja-pages.js writes from the same content file the
// pages are built from, so the server and the pages cannot disagree about what
// can be booked. The PRICE is never taken from the client: quoted_from is looked
// up here.
//
// Until sql/puja_bookings.sql is applied, every route answers 503 NOT_LIVE
// rather than 500, so the website shows "not available yet" instead of an error.

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { customerFromReq } = require('./moderationRoutes');
const { requireAdmin } = require('./adminRoutes');
const { isUuid } = require('./pgrstFilter');
const CATALOG = require('./pujaCatalog.json');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const STATUSES = ['requested', 'assigned', 'confirmed', 'completed', 'cancelled'];
const MAX_OPEN_PER_CUSTOMER = 5;
const SLOTS = new Set(CATALOG.slots.map((s) => s.key));
const LANGS = new Set(CATALOG.languages);

const h = (fn) => (req, res) => fn(req, res).catch((err) => {
  if (isMissingTable(err)) return res.status(503).json({ success: false, code: 'NOT_LIVE', message: 'Puja booking is not available yet. Please try again soon.' });
  console.error('[pujaBooking]', err.message);
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
});

function isMissingTable(err) {
  const code = err && (err.code || (err.cause && err.cause.code));
  return code === 'PGRST205' || code === '42P01' || /puja_bookings/.test(String(err && err.message)) && /does not exist|schema cache/.test(String(err && err.message));
}

const str = (v, max) => {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

function todayIst() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Validate and normalise a booking request body. Pure: no I/O, so it is unit
 * tested offline (scripts/pujaBookingCheck.js). Returns { row } or { error }.
 */
function validateBooking(body, { today = todayIst() } = {}) {
  const b = body || {};
  const fail = (message, field) => ({ error: { message, field } });

  const pujaSlug = str(b.pujaSlug, 60);
  const puja = CATALOG.pujas.find((p) => p.slug === pujaSlug);
  if (!puja && pujaSlug !== 'other') return fail('Please choose a puja.', 'puja');
  const otherPuja = pujaSlug === 'other' ? str(b.otherPuja, 80) : null;
  if (pujaSlug === 'other' && (!otherPuja || otherPuja.length < 3)) return fail('Please tell us which puja.', 'otherPuja');

  let pkg = null;
  let quotedFrom = null;
  const samagri = b.samagri === true;
  if (puja) {
    pkg = String(b.package || '');
    if (!puja.packages[pkg]) return fail('Please choose a package.', 'package');
    quotedFrom = puja.packages[pkg].price + (samagri ? puja.packages[pkg].samagri : 0);
  }

  const mode = b.mode === 'online' ? 'online' : b.mode === 'home' ? 'home' : null;
  if (!mode) return fail('Please choose at home or online.', 'mode');

  const panditDecides = b.panditDecides === true;
  let preferredDate = null;
  if (!panditDecides) {
    preferredDate = str(b.preferredDate, 10);
    if (!preferredDate || !/^\d{4}-\d{2}-\d{2}$/.test(preferredDate) || Number.isNaN(Date.parse(preferredDate))) {
      return fail('Choose a date, or let Pandit Ji decide.', 'date');
    }
    if (preferredDate < today) return fail('That date has passed.', 'date');
  }

  const timeSlot = SLOTS.has(b.timeSlot) ? b.timeSlot : 'any';
  const language = LANGS.has(b.language) ? b.language : 'Hindi';
  const customerName = str(b.customerName, 80);
  if (!customerName || customerName.length < 2) return fail('Please enter your name.', 'name');

  const row = {
    puja_slug: puja ? puja.slug : 'other',
    other_puja: otherPuja,
    package: pkg,
    samagri,
    quoted_from: quotedFrom,
    mode,
    language,
    preferred_date: preferredDate,
    pandit_decides: panditDecides,
    time_slot: timeSlot,
    notes: str(b.notes, 600),
    customer_name: customerName,
  };

  if (mode === 'home') {
    const city = CATALOG.cities.find((c) => c.slug === b.citySlug);
    row.city_slug = city ? city.slug : null;
    row.city_name = city ? city.name : str(b.cityName, 60);
    row.state = city ? city.state : str(b.state, 60);
    row.country_slug = 'india';
    row.address_line = str(b.addressLine, 120);
    row.locality = str(b.locality, 120);
    row.landmark = str(b.landmark, 120);
    row.pincode = str(b.pincode, 6);
    if (!row.city_name) return fail('Please choose your city.', 'city');
    if (!row.state) return fail('Please enter the state.', 'state');
    if (!row.address_line) return fail('Please enter the house or flat number.', 'house');
    if (!row.locality) return fail('Please enter the area or locality.', 'locality');
    if (!/^[1-9]\d{5}$/.test(row.pincode || '')) return fail('Please enter a 6-digit pincode.', 'pincode');
  } else {
    const country = b.countrySlug === 'india' || b.countrySlug === 'other'
      ? b.countrySlug
      : (CATALOG.countries.find((c) => c.slug === b.countrySlug) || {}).slug;
    if (!country) return fail('Please choose your country.', 'country');
    row.country_slug = country;
    row.city_name = str(b.cityName, 80);
    if (!row.city_name) return fail('Please enter your city.', 'abroadCity');
  }
  return { row };
}

function newReference() {
  // No 0/O/1/I: it is read out over the phone.
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  return 'PJ-' + Array.from(bytes, (x) => A[x % A.length]).join('');
}

const PUBLIC_COLUMNS = 'id, reference, puja_slug, other_puja, package, samagri, quoted_from, mode, language, preferred_date, pandit_decides, time_slot, city_name, locality, status, pandit_name, final_price, created_at';

module.exports = function registerPujaBookingRoutes(app) {
  app.post('/api/puja/bookings', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in to book.' });

    const { row, error } = validateBooking(req.body);
    if (error) return res.status(400).json({ success: false, code: 'INVALID', ...error });

    const { count, error: cErr } = await db.from('puja_bookings')
      .select('id', { count: 'exact', head: true })
      .eq('customer_id', customerId).eq('status', 'requested');
    if (cErr) throw cErr;
    if ((count || 0) >= MAX_OPEN_PER_CUSTOMER) {
      return res.status(429).json({ success: false, code: 'TOO_MANY', message: 'You already have several requests waiting. Our team will call you about them first.' });
    }

    const { data: cust } = await db.from('customers').select('mobile').eq('id', customerId).maybeSingle();
    const insert = { ...row, customer_id: customerId, customer_phone: cust ? cust.mobile : null, reference: newReference(), source: 'website' };

    let { data, error: iErr } = await db.from('puja_bookings').insert([insert]).select(PUBLIC_COLUMNS).single();
    // A reference collision is ~1 in 10^9; retry once with a fresh one.
    if (iErr && iErr.code === '23505') {
      insert.reference = newReference();
      ({ data, error: iErr } = await db.from('puja_bookings').insert([insert]).select(PUBLIC_COLUMNS).single());
    }
    if (iErr) throw iErr;
    res.json({ success: true, booking: data });
  }));

  app.get('/api/puja/bookings', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    const { data, error } = await db.from('puja_bookings').select(PUBLIC_COLUMNS)
      .eq('customer_id', customerId).order('created_at', { ascending: false }).limit(50);
    if (error) throw error;
    res.json({ success: true, bookings: data || [] });
  }));

  app.post('/api/puja/bookings/:id/cancel', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Unknown booking.' });
    // One conditional update: only this customer's row, only while still
    // 'requested'. A booking our team has already acted on is not cancelled here.
    const { data, error } = await db.from('puja_bookings')
      .update({ status: 'cancelled', cancelled_by: 'customer', updated_at: new Date().toISOString() })
      .eq('id', req.params.id).eq('customer_id', customerId).eq('status', 'requested')
      .select('id').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(409).json({ success: false, code: 'NOT_CANCELLABLE', message: 'This booking can no longer be cancelled here. Please contact our team.' });
    res.json({ success: true });
  }));

  app.get('/api/admin/puja-bookings', requireAdmin, h(async (req, res) => {
    let q = db.from('puja_bookings').select('*').order('created_at', { ascending: false }).limit(500);
    if (STATUSES.includes(req.query.status)) q = q.eq('status', req.query.status);
    if (req.query.city && /^[a-z-]{2,40}$/.test(req.query.city)) q = q.eq('city_slug', req.query.city);
    const { data, error } = await q;
    if (error) throw error;
    res.json({ success: true, bookings: data || [], catalog: { pujas: CATALOG.pujas.map(({ slug, name }) => ({ slug, name })), cities: CATALOG.cities } });
  }));

  app.patch('/api/admin/puja-bookings/:id', requireAdmin, h(async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Unknown booking.' });
    const b = req.body || {};
    const patch = { updated_at: new Date().toISOString() };
    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) return res.status(400).json({ success: false, message: 'Unknown status.' });
      patch.status = b.status;
      if (b.status === 'cancelled') patch.cancelled_by = 'admin';
    }
    if (b.panditName !== undefined) patch.pandit_name = str(b.panditName, 80);
    if (b.panditPhone !== undefined) patch.pandit_phone = str(b.panditPhone, 20);
    if (b.adminNotes !== undefined) patch.admin_notes = str(b.adminNotes, 1000);
    if (b.finalPrice !== undefined) {
      const n = b.finalPrice === null || b.finalPrice === '' ? null : Math.round(Number(b.finalPrice));
      if (n !== null && !(n >= 0 && n <= 1000000)) return res.status(400).json({ success: false, message: 'Price looks wrong.' });
      patch.final_price = n;
    }
    const { data, error } = await db.from('puja_bookings').update(patch).eq('id', req.params.id).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Booking not found.' });
    res.json({ success: true, booking: data });
  }));
};

module.exports.validateBooking = validateBooking;
module.exports.newReference = newReference;
