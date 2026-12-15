// Book a Pandit: doorstep puja booking requests.
//
//   GET  /api/puja/catalog               public: pujas, cities, countries, slots (the app reads this)
//   POST /api/puja/bookings              customer: send a request
//   GET  /api/puja/bookings              customer: own requests, newest first
//   GET  /api/puja/referrals/me          customer: own share code, link and referrals
//   GET  /api/admin/puja-bookings        admin: list, filter by status/city
//   PATCH /api/admin/puja-bookings/:id   admin: assign pandit, change status, notes
//   GET  /api/admin/puja-referrals       admin: referral gifts (who earned one, address)
//   PATCH /api/admin/puja-referrals/:id  admin: mark a gift sent
//   POST /api/puja/waitlist              customer: "notify me" for a place not open yet
//   GET  /api/puja/waitlist/me           customer: the places they asked about
//   GET  /api/admin/puja-waitlist        admin: how many people wait, per place
//
// ONLY LIVE PLACES TAKE BOOKINGS (owner, 2026-12-13: "we are present in Jaipur right
// now"). A home booking needs a city marked live in aw/puja-content.js, an online one
// a country marked live; every other place has a coming-soon page with a "Notify me"
// button (sql/puja_waitlist.sql). Opening a city is one `live: true` and a rebuild.
//
// A booking is a REQUEST, not a sale: nothing is charged. Our team calls the
// customer back, assigns a pandit and agrees the price; the customer pays the
// pandit after the puja (owner's decision 2026-12-11). See sql/puja_bookings.sql.
//
// A CUSTOMER CANNOT CANCEL (owner's rule, 2026-12-13). There is deliberately no
// customer cancel route; only the team changes a booking, through the admin PATCH.
//
// The customer id ALWAYS comes from the verified JWT (customerFromReq, which
// refuses an astrologer token), never from the body or the path.
//
// Every puja, city and country is checked against pujaCatalog.json,
// which astrowani-website/aw/puja-pages.js writes from the same content file the
// pages are built from, so the server and the pages cannot disagree about what
// can be booked. No price is taken or stored at request time: the price is
// agreed on the call and recorded by the team as final_price.
//
// The team is emailed about every new booking and chased if nobody calls in time,
// and the customer is notified as the booking moves along: src/pujaAlerts.js.
//
// Until sql/puja_bookings.sql is applied, every route answers 503 NOT_LIVE
// rather than 500, so the website shows "not available yet" instead of an error.

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { customerFromReq } = require('./moderationRoutes');
const { requireAdmin } = require('./adminRoutes');
const { isUuid } = require('./pgrstFilter');
const CATALOG = require('./pujaCatalog.json');
const pujaAlerts = require('./pujaAlerts');
const pujaReferrals = require('./pujaReferrals');
const pujaFeedback = require('./pujaFeedback');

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
  return code === 'PGRST205' || code === '42P01' || /puja_(bookings|waitlist|reviews|proof)/.test(String(err && err.message)) && /does not exist|schema cache/.test(String(err && err.message));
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
  const fail = (message, field, code) => ({ error: { message, field, ...(code ? { code } : {}) } });

  const pujaSlug = str(b.pujaSlug, 60);
  const puja = CATALOG.pujas.find((p) => p.slug === pujaSlug);
  if (!puja && pujaSlug !== 'other') return fail('Please choose a puja.', 'puja');
  const otherPuja = pujaSlug === 'other' ? str(b.otherPuja, 80) : null;
  if (pujaSlug === 'other' && (!otherPuja || otherPuja.length < 3)) return fail('Please tell us which puja.', 'otherPuja');

  // No packages and no prices (owner, 2026-12-12): the price is agreed on the
  // call. A `package` field from an old page is simply ignored.
  const samagri = b.samagri === true;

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
    samagri,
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
    if (!city || !city.live) return fail(`We do not take puja bookings in ${city ? city.name : 'that city'} yet. It is coming soon.`, 'city', 'NOT_IN_CITY');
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
    const live = (CATALOG.countries.find((c) => c.slug === country) || {}).live;
    if (!live) return fail('Online puja is coming soon. We will open it as soon as we can.', 'country', 'NOT_IN_CITY');
    row.country_slug = country;
    row.city_name = str(b.cityName, 80);
    if (!row.city_name) return fail('Please enter your city.', 'abroadCity');
  }
  return { row };
}

/**
 * A "Notify me" tap: { kind: 'city'|'country', place, placeName?, puja? }. Only a place
 * that is NOT live yet can be waited for ('other' is any city not in the catalogue, with
 * its name). Pure, tested offline. Returns { row } or { error }.
 */
function validateWaitlist(body) {
  const b = body || {};
  const kind = b.kind === 'country' ? 'country' : b.kind === 'city' ? 'city' : null;
  if (!kind) return { error: 'Unknown place.' };
  const list = kind === 'city' ? CATALOG.cities : CATALOG.countries;
  const slug = str(b.place, 40);
  const known = list.find((x) => x.slug === slug);
  let placeName = null;
  if (known) {
    if (known.live) return { error: `${known.name} is already open: you can book now.` };
    placeName = known.name;
  } else if (slug === 'other' || (kind === 'country' && slug === 'india')) {
    placeName = slug === 'india' ? 'India (online)' : str(b.placeName, 80);
    if (!placeName || placeName.length < 2) return { error: 'Please tell us your city.' };
  } else {
    return { error: 'Unknown place.' };
  }
  const puja = CATALOG.pujas.find((p) => p.slug === b.puja);
  return { row: { place_kind: kind, place_slug: slug, place_name: placeName, puja_slug: puja ? puja.slug : null } };
}

/**
 * Where the customer first came from, as the website remembers it (aw/analytics.js
 * firstVisit): campaign tags, the site that sent them, the first page, when, and the
 * screen size. Labels only, each trimmed and checked, never trusted for anything but a
 * report. An app booking is always a phone; where an app customer came from is read
 * from customers.acquisition_source by the analytics instead (src/pujaAnalyticsRoutes.js).
 * Pure, tested offline.
 */
const clickId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{10,250}$/.test(v) ? v : null);

/**
 * Completed pujas from Google Ads clicks, as Google Ads' offline-conversion upload file
 * (Goals -> Conversions -> Uploads). Pure, tested offline. One row per booking with a
 * gclid, completed within 90 days of the click (Google refuses older clicks), valued at
 * the agreed price. Times carry India's offset, so no time-zone setting is needed.
 */
function googleAdsCsv(rows, conversionName) {
  const ist = (iso) => {
    const d = new Date(Date.parse(iso) + 330 * 60000);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+05:30`;
  };
  const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = ['Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency'];
  let used = 0;
  for (const r of rows) {
    if (!r.gclid || !r.completed_at || r.status !== 'completed') continue;
    const click = Date.parse(r.ad_click_at || r.created_at);
    if (Number.isFinite(click) && Date.parse(r.completed_at) - click > 90 * 86400000) continue;
    const value = Number(r.final_price) > 0 ? String(Number(r.final_price)) : '';
    lines.push([r.gclid, conversionName, ist(r.completed_at), value, value ? 'INR' : ''].map(cell).join(','));
    used++;
  }
  return { csv: lines.join('\r\n') + '\r\n', rows: used };
}

function attributionFrom(body, source) {
  const b = body || {};
  const label = (v, max) => { const t = str(v, max); return t && /^[\w .:/@+-]+$/.test(t) ? t : null; };
  const out = {
    utm_source: label(b.utmSource, 100),
    utm_medium: label(b.utmMedium, 100),
    utm_campaign: label(b.utmCampaign, 100),
    utm_content: label(b.utmContent, 100),
    utm_term: label(b.utmTerm, 100),
    referrer_host: label(b.referrerHost, 100),
    landing_page: typeof b.landingPage === 'string' && /^\/[\w./-]{0,199}$/.test(b.landingPage) ? b.landingPage : null,
    first_visit_at: null,
    device_class: source === 'app' ? 'phone' : (['phone', 'tablet', 'desktop'].includes(b.deviceClass) ? b.deviceClass : null),
    // Google Ads click ids (aw/analytics.js adClick): what lets a completed puja be
    // reported back to Google Ads (GET /api/admin/puja-bookings/google-ads.csv).
    gclid: clickId(b.gclid),
    gbraid: clickId(b.gbraid),
    wbraid: clickId(b.wbraid),
    ad_click_at: null,
  };
  const c = Date.parse(b.adClickAt);
  if ((out.gclid || out.gbraid || out.wbraid) && Number.isFinite(c) && c <= Date.now() + 60000 && c > Date.now() - 91 * 86400000) out.ad_click_at = new Date(c).toISOString();
  const t = Date.parse(b.firstVisitAt);
  if (Number.isFinite(t) && t <= Date.now() + 60000 && t > Date.now() - 400 * 86400000) out.first_visit_at = new Date(t).toISOString();
  if (source === 'app') { for (const k of Object.keys(out)) if (k !== 'device_class') out[k] = null; }
  return out;
}

function newReference() {
  // No 0/O/1/I: it is read out over the phone.
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  return 'PJ-' + Array.from(bytes, (x) => A[x % A.length]).join('');
}

const PUBLIC_COLUMNS = 'id, reference, customer_name, puja_slug, other_puja, samagri, mode, language, preferred_date, pandit_decides, time_slot, city_name, locality, status, pandit_name, final_price, created_at';

module.exports = function registerPujaBookingRoutes(app) {
  // The "nobody has called yet" reminder (only on the production process).
  pujaAlerts.start();
  // Ratings and proof of the puja (src/pujaFeedback.js).
  pujaFeedback(app, { h, customerFromReq, requireAdmin });

  // The same catalogue the server validates against, so the app can never offer a
  // puja or a city the server would refuse. Public: it holds nothing personal.
  app.get('/api/puja/catalog', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ success: true, catalog: CATALOG });
  });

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
    // The app sends source 'app'; anything else (the website, an old page) is 'website'.
    const source = req.body && req.body.source === 'app' ? 'app' : 'website';
    const insert = { ...row, customer_id: customerId, customer_phone: cust ? cust.mobile : null, reference: newReference(), source, ...attributionFrom(req.body, source) };

    let { data, error: iErr } = await db.from('puja_bookings').insert([insert]).select(PUBLIC_COLUMNS).single();
    // A reference collision is ~1 in 10^9; retry once with a fresh one.
    if (iErr && iErr.code === '23505') {
      insert.reference = newReference();
      ({ data, error: iErr } = await db.from('puja_bookings').insert([insert]).select(PUBLIC_COLUMNS).single());
    }
    if (iErr) throw iErr;
    res.json({ success: true, booking: data });
    // The team is emailed straight away (src/pujaAlerts.js). After the response,
    // and never awaited: the booking is already safe, an email must not slow it.
    pujaAlerts.newBooking({ ...insert, ...data });
    // A friend's share link (?ref=CODE, carried by the website): recorded only for a
    // NEW customer's first booking, and earns nothing until the puja is completed.
    if (req.body && req.body.referralCode) {
      pujaReferrals.recordOnBooking({ customerId, booking: data, code: req.body.referralCode });
    }
  }));

  app.get('/api/puja/bookings', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    const { data, error } = await db.from('puja_bookings').select(PUBLIC_COLUMNS)
      .eq('customer_id', customerId).order('created_at', { ascending: false }).limit(50);
    if (error) throw error;
    // The customer's own rating, and the photos/video once the team shares them.
    res.json({ success: true, bookings: await pujaFeedback.attachToBookings(data || []) });
  }));

  app.get('/api/admin/puja-bookings', requireAdmin, h(async (req, res) => {
    let q = db.from('puja_bookings').select('*').order('created_at', { ascending: false }).limit(500);
    if (STATUSES.includes(req.query.status)) q = q.eq('status', req.query.status);
    if (req.query.city && /^[a-z-]{2,40}$/.test(req.query.city)) q = q.eq('city_slug', req.query.city);
    // Website and app bookings sit in one list, each tagged with where it came from (owner,
    // 2026-12-15); ?source= narrows it to one. The counts follow the status filter.
    const source = ['website', 'app'].includes(req.query.source) ? req.query.source : null;
    if (source) q = q.eq('source', source);
    const countFor = (src) => {
      let c = db.from('puja_bookings').select('id', { count: 'exact', head: true }).eq('source', src);
      if (STATUSES.includes(req.query.status)) c = c.eq('status', req.query.status);
      return c;
    };
    const [{ data, error }, web, appC] = await Promise.all([q, countFor('website'), countFor('app')]);
    if (error) throw error;
    res.json({ success: true, bookings: data || [], sourceCounts: { website: web.count || 0, app: appC.count || 0 }, catalog: { pujas: CATALOG.pujas.map(({ slug, name }) => ({ slug, name })), cities: CATALOG.cities } });
  }));

  // Completed pujas from Google Ads clicks, for Google Ads -> Conversions -> Uploads.
  // ?days= how far back to look (1-90, default 60); ?name= the conversion action's
  // exact name in Google Ads (default "Puja completed"). ?summary=1 returns counts only.
  app.get('/api/admin/puja-bookings/google-ads.csv', requireAdmin, h(async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 60));
    const name = String(req.query.name || 'Puja completed').replace(/[^\w .()&+-]/g, '').slice(0, 100) || 'Puja completed';
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const { data, error } = await db.from('puja_bookings')
      .select('reference, status, gclid, gbraid, wbraid, ad_click_at, created_at, completed_at, final_price')
      .eq('source', 'website').eq('status', 'completed').gte('completed_at', since)
      .order('completed_at', { ascending: true }).limit(5000);
    if (error) throw error;
    const list = data || [];
    const out = googleAdsCsv(list, name);
    const fromAds = list.filter((r) => r.gclid || r.gbraid || r.wbraid).length;
    const iphoneOnly = list.filter((r) => !r.gclid && (r.gbraid || r.wbraid)).length;
    if (req.query.summary) return res.json({ success: true, days, completed: list.length, fromAds, rows: out.rows, iphoneOnly });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="astrowani-puja-completed-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(out.csv);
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
    // The row as it was, so the customer is told only when the status really moved.
    const { data: before } = await db.from('puja_bookings').select('status, team_reminded_at').eq('id', req.params.id).maybeSingle();
    // Any admin save means somebody has the booking in hand, so the "still waiting"
    // email (src/pujaAlerts.js sweepOverdue) must not go out for it. Marked here rather
    // than inferred from updated_at: that is this server's clock against created_at
    // from the database's, and a few seconds of skew made the comparison unreliable.
    if (before && !before.team_reminded_at) patch.team_reminded_at = new Date().toISOString();
    const { data, error } = await db.from('puja_bookings').update(patch).eq('id', req.params.id).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Booking not found.' });
    res.json({ success: true, booking: data });
    // Pandit assigned / confirmed / completed / cancelled: a push to the customer's
    // phones and a row in the app's notification list (src/pujaAlerts.js).
    pujaAlerts.statusChanged(before, data);
    // Completed earns the sharer's gift; cancelled voids it (src/pujaReferrals.js).
    pujaReferrals.onBookingStatus(before, data);
  }));

  app.post('/api/puja/waitlist', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    const { row, error } = validateWaitlist(req.body);
    if (error) return res.status(400).json({ success: false, message: error });
    // One row per customer per place: a second tap is a success, not a duplicate.
    const { error: e } = await db.from('puja_waitlist')
      .upsert([{ ...row, customer_id: customerId, source: req.body && req.body.source === 'app' ? 'app' : 'website' }], { onConflict: 'customer_id,place_kind,place_slug', ignoreDuplicates: true });
    if (e) throw e;
    res.json({ success: true, place: row.place_name });
  }));

  app.get('/api/puja/waitlist/me', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    const { data, error } = await db.from('puja_waitlist').select('place_kind, place_slug, place_name, created_at')
      .eq('customer_id', customerId).limit(100);
    if (error) throw error;
    res.json({ success: true, places: data || [] });
  }));

  app.get('/api/admin/puja-waitlist', requireAdmin, h(async (req, res) => {
    // Paged: PostgREST returns at most 1000 rows per request on this project.
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('puja_waitlist')
        .select('place_kind, place_slug, place_name, puja_slug, created_at, notified_at, source')
        .order('created_at', { ascending: true }).range(from, from + 999);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    const by = new Map();
    for (const r of rows) {
      // 'other' cities are counted by the name people typed, not as one bucket.
      const key = `${r.place_kind}:${r.place_slug === 'other' ? 'other:' + String(r.place_name || '').toLowerCase() : r.place_slug}`;
      const g = by.get(key) || { kind: r.place_kind, slug: r.place_slug, name: r.place_name, waiting: 0, notified: 0, latest: null, pujas: {}, website: 0, app: 0 };
      if (r.notified_at) g.notified++; else g.waiting++;
      if (r.source === 'app') g.app++; else g.website++;
      g.latest = r.created_at;
      if (r.puja_slug) g.pujas[r.puja_slug] = (g.pujas[r.puja_slug] || 0) + 1;
      by.set(key, g);
    }
    res.json({ success: true, places: [...by.values()].sort((a, b) => b.waiting - a.waiting) });
  }));

  app.get('/api/puja/referrals/me', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    res.json({ success: true, ...(await pujaReferrals.mine(customerId)) });
  }));

  app.get('/api/admin/puja-referrals', requireAdmin, h(async (req, res) => {
    const status = ['pending', 'earned', 'gift_sent', 'void'].includes(req.query.status) ? req.query.status : null;
    res.json({ success: true, referrals: await pujaReferrals.adminList(status) });
  }));

  app.patch('/api/admin/puja-referrals/:id', requireAdmin, h(async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Unknown referral.' });
    if ((req.body || {}).status !== 'gift_sent') return res.status(400).json({ success: false, message: 'Only marking a gift sent is supported.' });
    const r = await pujaReferrals.markSent(req.params.id, req.body.giftNote);
    if (!r) return res.status(409).json({ success: false, message: 'This gift is not due (already sent, or the puja is not completed yet).' });
    res.json({ success: true, referral: r });
  }));
};

module.exports.validateBooking = validateBooking;
module.exports.validateWaitlist = validateWaitlist;
module.exports.newReference = newReference;
module.exports.attributionFrom = attributionFrom;
module.exports.googleAdsCsv = googleAdsCsv;
