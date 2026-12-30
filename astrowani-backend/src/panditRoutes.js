// The pandit app (astrowani-pandit-app/): an APPROVED pandit's pujas.
//
//   GET    /api/pandit/me                      signed in: own application summary + the lists the form picks from
//   PATCH  /api/pandit/availability            approved: "taking new pujas" on/off
//   DELETE /api/pandit/me                      signed in: remove the pandit profile (App Store rule)
//   GET    /api/pandit/bookings                approved: pujas assigned to them
//   POST   /api/pandit/bookings/:id/accept     approved: assigned -> confirmed, with date, time and price
//   POST   /api/pandit/bookings/:id/decline    approved: assigned -> back to the team (requested)
//   POST   /api/pandit/bookings/:id/complete   approved: confirmed -> completed
//   GET    /api/puja/bookings/:id/visit        customer: the time the pandit fixed
//
// ONE PANDIT SYSTEM (owner, 2026-12-22). A pandit is a row in pandit_applications
// (src/panditApplications.js): they apply on the website's "Join as a Pandit" page
// or in the pandit app (the same POST /api/pandit/applications), and the team
// reviews them on Admin -> Pandit Applications. An application with status
// 'approved' is what lets a pandit into the app. There is no second approval list.
//
// SIGN-IN is the ordinary account OTP (/api/users/mobile-otp-request + verify), the
// same account the website's join page uses, so a token here is a customer token
// and customerFromReq resolves it; the application is found by customer_id.
//
// ASSIGNING stays on Admin -> Puja Bookings, where the team types the pandit's name
// and phone. When an approved pandit opens their pujas, every upcoming booking
// carrying their number is linked to their application (claimTypedBookings), and
// puja_bookings.pandit_id then points at pandit_applications.id.
//
// Every status move is a CONDITIONAL update (status and pandit_id in the WHERE), so a
// double tap, or the team changing the booking at the same moment, cannot move it
// twice. Status changes notify the customer exactly as an admin change does
// (pujaAlerts.statusChanged) and settle referrals (pujaReferrals).

const { createClient } = require('@supabase/supabase-js');
const { customerFromReq } = require('./moderationRoutes');
const { isUuid } = require('./pgrstFilter');
const CATALOG = require('./pujaCatalog.json');
const pujaAlerts = require('./pujaAlerts');
const pujaReferrals = require('./pujaReferrals');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const PHOTO_BUCKET = 'pandit-photos';

const str = (v, max) => {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

function todayIst() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function isMissing(err) {
  const code = err && (err.code || (err.cause && err.cause.code));
  if (code === 'PGRST205' || code === '42P01' || code === '42703' || code === 'PGRST204') return true;
  return /does not exist|schema cache|Could not find/.test(String(err && err.message)) && /pandit|muhurat/.test(String(err && err.message));
}

const h = (fn) => (req, res) => fn(req, res).catch((err) => {
  if (isMissing(err)) return res.status(503).json({ success: false, code: 'NOT_LIVE', message: 'The pandit app is not open yet. Please try again soon.' });
  console.error('[pandit]', err.message);
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
});

/** Accept: date (yyyy-mm-dd, not past), time text, agreed price. Pure. */
function validateAccept(body, { today = todayIst() } = {}) {
  const b = body || {};
  const date = str(b.date, 10);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return { error: 'Please choose the puja date.' };
  if (date < today) return { error: 'That date has passed.' };
  const time = str(b.time, 20);
  if (!time || time.length < 3) return { error: 'Please set the puja time.' };
  const price = Math.round(Number(b.price));
  if (!Number.isFinite(price) || price < 1 || price > 1000000) return { error: 'Please enter the price agreed with the customer.' };
  return { row: { preferred_date: date, muhurat_time: time, final_price: price } };
}

/** The application that makes this caller a pandit, or null. */
async function applicationFor(customerId) {
  const { data, error } = await db.from('pandit_applications')
    .select('id, full_name, phone, status, experience_years, languages, pujas, cities, other_cities, online_ok, current_city, is_available, created_at')
    .eq('customer_id', customerId).maybeSingle();
  if (error) throw error;
  return data || null;
}

function summary(a) {
  if (!a) return null;
  return {
    id: a.id, name: a.full_name, phone: a.phone, status: a.status, experienceYears: a.experience_years,
    languages: a.languages || [], pujas: a.pujas || [], cities: a.cities || [], otherCities: a.other_cities || '',
    onlineOk: !!a.online_ok, currentCity: a.current_city || '', isAvailable: a.is_available !== false, createdAt: a.created_at,
  };
}

const BOOKING_COLUMNS = 'id, reference, puja_slug, other_puja, samagri, mode, language, preferred_date, pandit_decides, '
  + 'time_slot, notes, customer_name, customer_phone, city_name, state, country_slug, address_line, locality, landmark, '
  + 'pincode, status, final_price, muhurat_time, pandit_accepted_at, pandit_completed_at, created_at, updated_at, pandit_id';

/** What the pandit sees. Phone and full address only while the puja is ahead. */
function forPandit(b) {
  const live = b.status === 'assigned' || b.status === 'confirmed';
  return {
    id: b.id, reference: b.reference, pujaSlug: b.puja_slug, otherPuja: b.other_puja, samagri: b.samagri,
    mode: b.mode, language: b.language, preferredDate: b.preferred_date, panditDecides: b.pandit_decides,
    timeSlot: b.time_slot, notes: live ? b.notes : null, customerName: b.customer_name,
    customerPhone: live ? b.customer_phone : null,
    address: b.mode === 'home' ? {
      line: live ? b.address_line : null, locality: b.locality, landmark: live ? b.landmark : null,
      city: b.city_name, state: b.state, pincode: live ? b.pincode : null,
    } : { city: b.city_name, country: b.country_slug },
    status: b.status, finalPrice: b.final_price, muhuratTime: b.muhurat_time,
    acceptedAt: b.pandit_accepted_at, completedAt: b.pandit_completed_at, createdAt: b.created_at,
  };
}

const digits10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);

module.exports = function registerPanditRoutes(app) {
  // `approved: true` refuses anyone whose application is not approved.
  const requirePandit = (fn, { approved = false } = {}) => h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in again.' });
    const application = await applicationFor(customerId);
    if (approved) {
      if (!application) return res.status(403).json({ success: false, code: 'NOT_REGISTERED', message: 'Please send your application first.' });
      if (application.status !== 'approved') return res.status(403).json({ success: false, code: 'NOT_APPROVED', message: 'Your application is not approved yet.' });
    }
    return fn(req, res, { customerId, application });
  });

  // ── account ────────────────────────────────────────────────────────────────
  app.get('/api/pandit/me', requirePandit(async (req, res, { application }) => {
    res.json({
      success: true,
      pandit: summary(application),
      lists: {
        pujas: CATALOG.pujas.map(({ slug, name, hi }) => ({ slug, name, hi })),
        cities: CATALOG.cities.map(({ slug, name, state, live }) => ({ slug, name, state, live })),
        languages: CATALOG.languages,
      },
    });
  }));

  app.patch('/api/pandit/availability', requirePandit(async (req, res, { application }) => {
    if (typeof (req.body || {}).isAvailable !== 'boolean') return res.status(400).json({ success: false, message: 'isAvailable must be true or false.' });
    const { data, error } = await db.from('pandit_applications').update({ is_available: req.body.isAvailable, updated_at: new Date().toISOString() })
      .eq('id', application.id).select('id, full_name, phone, status, experience_years, languages, pujas, cities, other_cities, online_ok, current_city, is_available, created_at').single();
    if (error) throw error;
    res.json({ success: true, pandit: summary(data) });
  }, { approved: true }));

  // Removes the pandit profile: pujas still ahead go back to the team (so no family
  // is left without a pandit), then the application and its photo are deleted. The
  // app then deletes the account itself through POST /api/account/delete.
  app.delete('/api/pandit/me', requirePandit(async (req, res, { application }) => {
    if (!application) return res.json({ success: true });
    const { data: ahead, error: aErr } = await db.from('puja_bookings').select('*')
      .eq('pandit_id', application.id).in('status', ['assigned', 'confirmed']);
    if (aErr) throw aErr;
    for (const b of ahead || []) {
      const { data: after } = await db.from('puja_bookings').update({
        status: 'requested', pandit_id: null, pandit_name: null, pandit_phone: null, pandit_accepted_at: null,
        muhurat_time: null, team_reminded_at: null, updated_at: new Date().toISOString(),
      }).eq('id', b.id).eq('pandit_id', application.id).select('*').maybeSingle();
      if (after) pujaAlerts.statusChanged(b, after);
    }
    const { data: full } = await db.from('pandit_applications').select('photo_path').eq('id', application.id).maybeSingle();
    const { error } = await db.from('pandit_applications').delete().eq('id', application.id);
    if (error) throw error;
    if (full && full.photo_path) await db.storage.from(PHOTO_BUCKET).remove([full.photo_path]);
    res.json({ success: true });
  }));

  // ── bookings ───────────────────────────────────────────────────────────────
  // Admin -> Puja Bookings assigns a pandit by TYPING a name and phone. A booking
  // whose typed phone is this pandit's number, and which no application holds yet,
  // is linked here. Matched on the last 10 digits, so "+91 98765 43210" and
  // "9876543210" agree. Only bookings still ahead; the link is a conditional update
  // on pandit_id IS NULL, so two pandits can never both claim one.
  async function claimTypedBookings(application) {
    const phone = digits10(application.phone);
    if (phone.length !== 10) return;
    const { data, error } = await db.from('puja_bookings').select('id, pandit_phone')
      .is('pandit_id', null).in('status', ['assigned', 'confirmed'])
      .like('pandit_phone', `%${phone.slice(-4)}`).limit(100);
    if (error) throw error;
    for (const b of data || []) {
      if (digits10(b.pandit_phone) !== phone) continue;
      await db.from('puja_bookings').update({ pandit_id: application.id }).eq('id', b.id).is('pandit_id', null);
    }
  }

  app.get('/api/pandit/bookings', requirePandit(async (req, res, { application }) => {
    await claimTypedBookings(application);
    const { data, error } = await db.from('puja_bookings').select(BOOKING_COLUMNS)
      .eq('pandit_id', application.id).order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    res.json({ success: true, bookings: (data || []).map(forPandit) });
  }, { approved: true }));

  async function loadMine(id, application) {
    if (!isUuid(id)) return null;
    const { data, error } = await db.from('puja_bookings').select('*').eq('id', id).eq('pandit_id', application.id).maybeSingle();
    if (error) throw error;
    return data;
  }

  // Move a booking still in `from` and still this pandit's. Returns the new row or null.
  async function move(before, from, patch) {
    const { data, error } = await db.from('puja_bookings').update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', before.id).eq('pandit_id', before.pandit_id).eq('status', from).select('*').maybeSingle();
    if (error) throw error;
    if (data) {
      pujaAlerts.statusChanged(before, data);
      pujaReferrals.onBookingStatus(before, data);
    }
    return data;
  }

  app.post('/api/pandit/bookings/:id/accept', requirePandit(async (req, res, { application }) => {
    const before = await loadMine(req.params.id, application);
    if (!before) return res.status(404).json({ success: false, message: 'Booking not found.' });
    if (before.status !== 'assigned') return res.status(409).json({ success: false, message: 'This puja is not waiting for you to accept.' });
    const { row, error } = validateAccept(req.body);
    if (error) return res.status(400).json({ success: false, message: error });
    const after = await move(before, 'assigned', {
      ...row, status: 'confirmed', pandit_decides: false, pandit_accepted_at: new Date().toISOString(),
    });
    if (!after) return res.status(409).json({ success: false, message: 'This puja changed a moment ago. Please refresh.' });
    res.json({ success: true, booking: forPandit(after) });
  }, { approved: true }));

  app.post('/api/pandit/bookings/:id/decline', requirePandit(async (req, res, { application }) => {
    const before = await loadMine(req.params.id, application);
    if (!before) return res.status(404).json({ success: false, message: 'Booking not found.' });
    if (before.status !== 'assigned') return res.status(409).json({ success: false, message: 'Only a puja you have not accepted yet can be declined. Please call our team.' });
    const reason = str((req.body || {}).reason, 200) || 'no reason given';
    const note = `[${new Date().toISOString().slice(0, 10)}] Declined by pandit ${application.full_name}: ${reason}`;
    // Back to the team: unassigned (the typed phone too, so it is not re-linked), and
    // team_reminded_at cleared so the "still waiting" email chases it again.
    const after = await move(before, 'assigned', {
      status: 'requested', pandit_id: null, pandit_name: null, pandit_phone: null, team_reminded_at: null,
      admin_notes: [before.admin_notes, note].filter(Boolean).join('\n').slice(0, 1000),
    });
    if (!after) return res.status(409).json({ success: false, message: 'This puja changed a moment ago. Please refresh.' });
    res.json({ success: true });
  }, { approved: true }));

  app.post('/api/pandit/bookings/:id/complete', requirePandit(async (req, res, { application }) => {
    const before = await loadMine(req.params.id, application);
    if (!before) return res.status(404).json({ success: false, message: 'Booking not found.' });
    if (before.status !== 'confirmed') return res.status(409).json({ success: false, message: 'Only a confirmed puja can be marked done.' });
    if (before.preferred_date && before.preferred_date > todayIst()) return res.status(409).json({ success: false, message: 'You can mark it done on or after the puja date.' });
    const after = await move(before, 'confirmed', { status: 'completed', pandit_completed_at: new Date().toISOString() });
    if (!after) return res.status(409).json({ success: false, message: 'This puja changed a moment ago. Please refresh.' });
    res.json({ success: true, booking: forPandit(after) });
  }, { approved: true }));

  // ── customer: the time the pandit fixed (not in the booking list's columns) ─
  app.get('/api/puja/bookings/:id/visit', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    if (!isUuid(req.params.id)) return res.status(404).json({ success: false, message: 'Booking not found.' });
    const { data: b, error } = await db.from('puja_bookings')
      .select('id, customer_id, status, muhurat_time, pandit_id').eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!b || b.customer_id !== customerId) return res.status(404).json({ success: false, message: 'Booking not found.' });
    let experienceYears = null;
    if (b.pandit_id && (b.status === 'confirmed' || b.status === 'completed')) {
      const { data: p } = await db.from('pandit_applications').select('experience_years').eq('id', b.pandit_id).maybeSingle();
      experienceYears = p ? p.experience_years : null;
    }
    res.json({ success: true, muhuratTime: b.muhurat_time || null, panditExperienceYears: experienceYears });
  }));
};

module.exports.validateAccept = validateAccept;
module.exports.forPandit = forPandit;
module.exports.summary = summary;
