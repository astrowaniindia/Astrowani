// Pandit accounts and the pandit app (astrowani-pandit-app/).
//
//   POST   /api/pandit/auth/verify             pandit: verify the OTP, get a pandit token
//   GET    /api/pandit/me                      pandit: own account (null = not registered) + the lists to pick from
//   POST   /api/pandit/register                pandit: create the account (status 'pending')
//   PUT    /api/pandit/me                      pandit: edit the profile
//   PATCH  /api/pandit/availability            pandit: "taking new pujas" on/off
//   DELETE /api/pandit/me                      pandit: delete the account (App Store rule)
//   GET    /api/pandit/bookings                pandit: pujas assigned to them
//   POST   /api/pandit/bookings/:id/accept     pandit: assigned -> confirmed, with date, time and price
//   POST   /api/pandit/bookings/:id/decline    pandit: assigned -> back to the team (requested)
//   POST   /api/pandit/bookings/:id/complete   pandit: confirmed -> completed
//   GET    /api/puja/bookings/:id/visit        customer: the time the pandit fixed
//   GET    /api/admin/pandits                  admin: list, filter by status
//   PATCH  /api/admin/pandits/:id              admin: approve / reject / suspend, notes
//   POST   /api/admin/puja-bookings/:id/assign-pandit   admin: assign a booking to a pandit account
//
// HOW IT FITS THE WEBSITE'S FLOW. The customer's booking is still a request
// (src/pujaBookingRoutes.js). The team still decides who goes, but assigns a pandit
// ACCOUNT instead of typing a name. The website already tells the customer, for an
// assigned booking, "Your pandit will confirm the date and price": that is now
// literally the pandit's Accept button. The customer still pays the pandit after
// the puja; nothing is charged here.
//
// SIGN-IN. The app asks for the code through the ordinary
// /api/users/mobile-otp-request (no `intent`, so no customer row is created), and
// verifies it here against the same otp_codes store, so the same attempt limits and
// lockouts apply. A pandit token carries role 'pandit' and only the phone; the
// pandit row is always looked up by phone, so registering needs no new token.
// panditFromReq accepts nothing but role 'pandit', so a customer or astrologer
// token never reaches a pandit route. The reverse is NOT fully true: customer
// routes resolve a token by its phone claim, so a pandit token would be read as the
// customer with the same number. That grants nothing new (both tokens come only
// from an OTP sent to that number), but do not rely on role separation there.
//
// Every status move goes through a CONDITIONAL update (status and pandit_id in the
// WHERE), so a double tap, or the team changing the booking at the same moment,
// cannot move it twice. Status changes notify the customer exactly as an admin
// change does (pujaAlerts.statusChanged) and settle referrals (pujaReferrals).
//
// Until sql/pandits.sql is applied, every route answers 503 NOT_LIVE.

const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const { customerFromReq } = require('./moderationRoutes');
const { requireAdmin } = require('./adminRoutes');
const { isUuid } = require('./pgrstFilter');
const CATALOG = require('./pujaCatalog.json');
const pujaAlerts = require('./pujaAlerts');
const pujaReferrals = require('./pujaReferrals');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const PANDIT_STATUSES = ['pending', 'approved', 'rejected', 'suspended'];
const LANGS = new Set(CATALOG.languages);
const PUJAS = new Set(CATALOG.pujas.map((p) => p.slug));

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
  const m = String(err && err.message);
  return /pandit/.test(m) && /does not exist|schema cache|Could not find/.test(m);
}

const h = (fn) => (req, res) => fn(req, res).catch((err) => {
  if (isMissing(err)) return res.status(503).json({ success: false, code: 'NOT_LIVE', message: 'The pandit app is not open yet. Please try again soon.' });
  console.error('[pandit]', err.message);
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
});

/**
 * Profile fields from a request body. Pure, tested offline
 * (scripts/panditRoutesCheck.js). `partial` allows leaving fields out (edit).
 */
function validateProfile(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  const has = (k) => b[k] !== undefined;

  if (!partial || has('name')) {
    const name = str(b.name, 80);
    if (!name || name.length < 2) return { error: 'Please enter your full name.' };
    out.name = name;
  }
  if (!partial || has('citySlug')) {
    const city = CATALOG.cities.find((c) => c.slug === b.citySlug);
    if (!city) return { error: 'Please choose your city.' };
    out.city_slug = city.slug;
    out.city_name = city.name;
  }
  if (!partial || has('languages')) {
    const langs = Array.isArray(b.languages) ? [...new Set(b.languages.filter((l) => LANGS.has(l)))] : [];
    if (!langs.length) return { error: 'Choose at least one language you perform pujas in.' };
    out.languages = langs;
  }
  if (!partial || has('pujas')) {
    const pujas = Array.isArray(b.pujas) ? [...new Set(b.pujas.filter((p) => PUJAS.has(p)))] : [];
    if (!pujas.length) return { error: 'Choose at least one puja you perform.' };
    out.pujas = pujas;
  }
  if (!partial || has('experienceYears')) {
    const n = Number(b.experienceYears);
    if (!Number.isInteger(n) || n < 0 || n > 80) return { error: 'Please enter your years of experience.' };
    out.experience_years = n;
  }
  if (has('about')) out.about = str(b.about, 600);
  return { row: out };
}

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

function panditToken(phone, secret) {
  return jwt.sign({ role: 'pandit', phone }, secret, { expiresIn: '60d' });
}

/** The pandit row behind a request's token, or null. Only a role:'pandit' token counts. */
async function panditFromReq(req, secret) {
  const hdr = String(req.headers.authorization || '');
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7) : null;
  if (!token) return { phone: null, pandit: null };
  let claims;
  try { claims = jwt.verify(token, secret); } catch (_) { return { phone: null, pandit: null }; }
  if (!claims || claims.role !== 'pandit' || !/^\d{10}$/.test(String(claims.phone || ''))) return { phone: null, pandit: null };
  const { data, error } = await db.from('pandits').select('*').eq('phone', claims.phone).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  return { phone: claims.phone, pandit: data || null };
}

function publicPandit(p) {
  if (!p) return null;
  return {
    id: p.id, phone: p.phone, name: p.name, citySlug: p.city_slug, cityName: p.city_name,
    languages: p.languages || [], pujas: p.pujas || [], experienceYears: p.experience_years,
    about: p.about || '', status: p.status, isAvailable: p.is_available, createdAt: p.created_at,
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

module.exports = function registerPanditRoutes(app, deps) {
  const { otpStore, otpGuard, otpLockedMessage, normalizePhone, hashOtp, safeEqualHex, maxAttempts, jwtSecret } = deps;

  const requirePandit = (fn, { approved = false } = {}) => h(async (req, res) => {
    const { phone, pandit } = await panditFromReq(req, jwtSecret);
    if (!phone) return res.status(401).json({ success: false, message: 'Please sign in again.' });
    if (approved) {
      if (!pandit) return res.status(403).json({ success: false, code: 'NOT_REGISTERED', message: 'Please complete your registration first.' });
      if (pandit.status !== 'approved') return res.status(403).json({ success: false, code: 'NOT_APPROVED', message: 'Your account is not approved yet.' });
    }
    return fn(req, res, { phone, pandit });
  });

  // ── sign in ────────────────────────────────────────────────────────────────
  app.post('/api/pandit/auth/verify', h(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phoneNumber);
    const code = String((req.body && req.body.otp) || '').trim();
    if (!phone || !/^\d{4,6}$/.test(code)) return res.status(400).json({ success: false, message: 'Please enter the mobile number and the code.' });

    const lockedTill = await otpGuard.lockedUntil(phone);
    if (lockedTill) return res.status(429).json({ success: false, code: 'OTP_LOCKED', message: otpLockedMessage(lockedTill) });
    const stored = await otpStore.get(phone);
    if (!stored) return res.status(400).json({ success: false, code: 'OTP_NOT_REQUESTED', message: 'Please request a new code.' });
    if (Date.now() > stored.expiresAt) {
      await otpStore.delete(phone);
      return res.status(400).json({ success: false, code: 'OTP_EXPIRED', message: 'That code has expired. Please request a new one.' });
    }
    if (stored.attempts >= maxAttempts) {
      await otpStore.delete(phone);
      return res.status(429).json({ success: false, code: 'OTP_ATTEMPTS_EXCEEDED', message: 'Too many wrong attempts. Please request a new code.' });
    }
    const ok = stored.otpHash ? safeEqualHex(stored.otpHash, hashOtp(code)) : stored.otp === code;
    if (!ok) {
      const used = await otpStore.recordFailedAttempt(phone, stored.attempts);
      const locked = await otpGuard.recordFailure(phone);
      if (locked) {
        await otpStore.delete(phone);
        return res.status(429).json({ success: false, code: 'OTP_LOCKED', message: otpLockedMessage(locked) });
      }
      const left = Math.max(0, maxAttempts - used);
      if (!left) await otpStore.delete(phone);
      return res.status(400).json({ success: false, code: 'OTP_INVALID', message: left ? `Wrong code. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Too many wrong attempts. Please request a new code.' });
    }
    await otpStore.delete(phone);
    otpGuard.clear(phone);

    const { data: pandit, error } = await db.from('pandits').select('*').eq('phone', phone).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    res.json({ success: true, token: panditToken(phone, jwtSecret), registered: !!pandit, pandit: publicPandit(pandit) });
  }));

  // ── account ────────────────────────────────────────────────────────────────
  app.get('/api/pandit/me', requirePandit(async (req, res, { phone, pandit }) => {
    res.json({
      success: true, phone, pandit: publicPandit(pandit),
      lists: {
        pujas: CATALOG.pujas.map(({ slug, name, hi }) => ({ slug, name, hi })),
        cities: CATALOG.cities.map(({ slug, name, state, live }) => ({ slug, name, state, live })),
        languages: CATALOG.languages,
      },
    });
  }));

  app.post('/api/pandit/register', requirePandit(async (req, res, { phone, pandit }) => {
    if (pandit) return res.status(409).json({ success: false, message: 'You are already registered.' });
    const { row, error } = validateProfile(req.body);
    if (error) return res.status(400).json({ success: false, message: error });
    const { data, error: iErr } = await db.from('pandits').insert([{ ...row, phone }]).select('*').single();
    if (iErr && iErr.code === '23505') return res.status(409).json({ success: false, message: 'You are already registered.' });
    if (iErr) throw iErr;
    res.json({ success: true, pandit: publicPandit(data) });
  }));

  app.put('/api/pandit/me', requirePandit(async (req, res, { pandit }) => {
    if (!pandit) return res.status(404).json({ success: false, code: 'NOT_REGISTERED', message: 'Please register first.' });
    if (pandit.status === 'suspended') return res.status(403).json({ success: false, message: 'Your account is on hold. Please contact our team.' });
    const { row, error } = validateProfile(req.body, { partial: true });
    if (error) return res.status(400).json({ success: false, message: error });
    // A rejected pandit who fixes their profile goes back to the team for review.
    if (pandit.status === 'rejected') row.status = 'pending';
    const { data, error: uErr } = await db.from('pandits').update({ ...row, updated_at: new Date().toISOString() })
      .eq('id', pandit.id).select('*').single();
    if (uErr) throw uErr;
    res.json({ success: true, pandit: publicPandit(data) });
  }));

  app.patch('/api/pandit/availability', requirePandit(async (req, res, { pandit }) => {
    if (typeof (req.body || {}).isAvailable !== 'boolean') return res.status(400).json({ success: false, message: 'isAvailable must be true or false.' });
    const { data, error } = await db.from('pandits').update({ is_available: req.body.isAvailable, updated_at: new Date().toISOString() })
      .eq('id', pandit.id).select('*').single();
    if (error) throw error;
    res.json({ success: true, pandit: publicPandit(data) });
  }, { approved: true }));

  app.delete('/api/pandit/me', requirePandit(async (req, res, { pandit }) => {
    if (!pandit) return res.json({ success: true });
    // Pujas still ahead go back to the team, so no customer is left without a pandit.
    const { data: ahead, error: aErr } = await db.from('puja_bookings').select('id, status, team_reminded_at')
      .eq('pandit_id', pandit.id).in('status', ['assigned', 'confirmed']);
    if (aErr) throw aErr;
    for (const b of ahead || []) {
      const { data: after } = await db.from('puja_bookings').update({
        status: 'requested', pandit_id: null, pandit_name: null, pandit_phone: null, pandit_accepted_at: null,
        muhurat_time: null, team_reminded_at: null, updated_at: new Date().toISOString(),
      }).eq('id', b.id).eq('pandit_id', pandit.id).select('*').maybeSingle();
      if (after) pujaAlerts.statusChanged(b, after);
    }
    // Kept (bookings reference it), but anonymised: the number is free to register again.
    const { error } = await db.from('pandits').update({
      phone: `deleted-${pandit.id}`, name: 'Deleted pandit', about: null, is_available: false,
      status: 'suspended', deleted_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', pandit.id);
    if (error) throw error;
    res.json({ success: true });
  }));

  // ── bookings ───────────────────────────────────────────────────────────────
  app.get('/api/pandit/bookings', requirePandit(async (req, res, { pandit }) => {
    await claimTypedBookings(pandit);
    const { data, error } = await db.from('puja_bookings').select(BOOKING_COLUMNS)
      .eq('pandit_id', pandit.id).order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    res.json({ success: true, bookings: (data || []).map(forPandit) });
  }, { approved: true }));

  // The admin's Puja Bookings page assigns a pandit by TYPING a name and phone
  // (pandit_name / pandit_phone), not by account. So a booking whose typed phone is
  // this pandit's number, and which no account holds yet, is linked to them here.
  // Matched on the last 10 digits, so "+91 98765 43210" and "9876543210" agree.
  // Only bookings still ahead (assigned / confirmed); the link is a conditional
  // update on pandit_id IS NULL, so two pandits can never both claim one.
  async function claimTypedBookings(pandit) {
    const last4 = String(pandit.phone).slice(-4);
    const { data, error } = await db.from('puja_bookings').select('id, pandit_phone')
      .is('pandit_id', null).in('status', ['assigned', 'confirmed'])
      .like('pandit_phone', `%${last4}`).limit(100);
    if (error) throw error;
    const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);
    for (const b of data || []) {
      if (digits(b.pandit_phone) !== pandit.phone) continue;
      await db.from('puja_bookings').update({ pandit_id: pandit.id }).eq('id', b.id).is('pandit_id', null);
    }
  }

  async function loadMine(id, pandit) {
    if (!isUuid(id)) return null;
    const { data, error } = await db.from('puja_bookings').select('*').eq('id', id).eq('pandit_id', pandit.id).maybeSingle();
    if (error) throw error;
    return data;
  }

  // Move a booking that is still in `from` and still this pandit's. Returns the new row or null.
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

  app.post('/api/pandit/bookings/:id/accept', requirePandit(async (req, res, { pandit }) => {
    const before = await loadMine(req.params.id, pandit);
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

  app.post('/api/pandit/bookings/:id/decline', requirePandit(async (req, res, { pandit }) => {
    const before = await loadMine(req.params.id, pandit);
    if (!before) return res.status(404).json({ success: false, message: 'Booking not found.' });
    if (before.status !== 'assigned') return res.status(409).json({ success: false, message: 'Only a puja you have not accepted yet can be declined. Please call our team.' });
    const reason = str((req.body || {}).reason, 200) || 'no reason given';
    const note = `[${new Date().toISOString().slice(0, 10)}] Declined by pandit ${pandit.name}: ${reason}`;
    // Back to the team: unassigned, and team_reminded_at cleared so the "still
    // waiting" email (pujaAlerts.sweepOverdue) chases it again.
    const after = await move(before, 'assigned', {
      status: 'requested', pandit_id: null, pandit_name: null, pandit_phone: null, team_reminded_at: null,
      admin_notes: [before.admin_notes, note].filter(Boolean).join('\n').slice(0, 1000),
    });
    if (!after) return res.status(409).json({ success: false, message: 'This puja changed a moment ago. Please refresh.' });
    res.json({ success: true });
  }, { approved: true }));

  app.post('/api/pandit/bookings/:id/complete', requirePandit(async (req, res, { pandit }) => {
    const before = await loadMine(req.params.id, pandit);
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
      const { data: p } = await db.from('pandits').select('experience_years').eq('id', b.pandit_id).maybeSingle();
      experienceYears = p ? p.experience_years : null;
    }
    res.json({ success: true, muhuratTime: b.muhurat_time || null, panditExperienceYears: experienceYears });
  }));

  // ── admin ──────────────────────────────────────────────────────────────────
  app.get('/api/admin/pandits', requireAdmin, h(async (req, res) => {
    let q = db.from('pandits').select('*').is('deleted_at', null).order('created_at', { ascending: false }).limit(500);
    if (PANDIT_STATUSES.includes(req.query.status)) q = q.eq('status', req.query.status);
    const { data, error } = await q;
    if (error) throw error;
    res.json({ success: true, pandits: (data || []).map((p) => ({ ...publicPandit(p), adminNotes: p.admin_notes })) });
  }));

  app.patch('/api/admin/pandits/:id', requireAdmin, h(async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Unknown pandit.' });
    const b = req.body || {};
    const patch = { updated_at: new Date().toISOString() };
    if (b.status !== undefined) {
      if (!PANDIT_STATUSES.includes(b.status)) return res.status(400).json({ success: false, message: 'Unknown status.' });
      patch.status = b.status;
    }
    if (b.adminNotes !== undefined) patch.admin_notes = str(b.adminNotes, 1000);
    const { data, error } = await db.from('pandits').update(patch).eq('id', req.params.id).is('deleted_at', null).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Pandit not found.' });
    res.json({ success: true, pandit: { ...publicPandit(data), adminNotes: data.admin_notes } });
  }));

  app.post('/api/admin/puja-bookings/:id/assign-pandit', requireAdmin, h(async (req, res) => {
    if (!isUuid(req.params.id) || !isUuid((req.body || {}).panditId)) return res.status(400).json({ success: false, message: 'Unknown booking or pandit.' });
    const { data: p, error: pErr } = await db.from('pandits').select('*').eq('id', req.body.panditId).is('deleted_at', null).maybeSingle();
    if (pErr) throw pErr;
    if (!p || p.status !== 'approved') return res.status(409).json({ success: false, message: 'That pandit is not approved.' });
    const { data: before, error: bErr } = await db.from('puja_bookings').select('*').eq('id', req.params.id).maybeSingle();
    if (bErr) throw bErr;
    if (!before) return res.status(404).json({ success: false, message: 'Booking not found.' });
    if (!['requested', 'assigned'].includes(before.status)) return res.status(409).json({ success: false, message: 'Only a waiting or assigned puja can be given to a pandit.' });
    const { data: after, error } = await db.from('puja_bookings').update({
      pandit_id: p.id, pandit_name: p.name, pandit_phone: p.phone, status: 'assigned',
      pandit_accepted_at: null, muhurat_time: null,
      team_reminded_at: before.team_reminded_at || new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', before.id).eq('status', before.status).select('*').maybeSingle();
    if (error) throw error;
    if (!after) return res.status(409).json({ success: false, message: 'This booking changed a moment ago. Please refresh.' });
    res.json({ success: true, booking: after });
    pujaAlerts.statusChanged(before, after);
  }));
};

module.exports.validateProfile = validateProfile;
module.exports.validateAccept = validateAccept;
module.exports.forPandit = forPandit;
module.exports.panditFromReq = panditFromReq;
