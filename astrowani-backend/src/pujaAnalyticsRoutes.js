// Puja Analytics: Admin -> "Puja Analytics: Website" and "Puja Analytics: App", two
// separate sidebar sections with five screens each (astrowani-admin/src/pages/puja-analytics/).
//
// The owner's rule (2026-12-15): the website and the app are NEVER mixed. Every endpoint
// takes the surface in its path, and every number on a screen comes from that surface
// only:
//   database   puja_bookings.source and puja_waitlist.source ('website' | 'app'); reviews
//              and referrals follow the booking they belong to.
//   PostHog    website events carry app = 'website' (aw/analytics.js), app events carry
//              app = 'customer' (astrowani_customer-main/src/utils/Analytics.js).
//
//   GET /api/admin/puja-analytics/:surface/overview   headline numbers, by day, statuses
//   GET /api/admin/puja-analytics/:surface/funnel     each step, where people leave, speed
//   GET /api/admin/puja-analytics/:surface/pujas      by puja, by city, and the choices made
//   GET /api/admin/puja-analytics/:surface/sources    where the customers who booked came from
//   GET /api/admin/puja-analytics/:surface/customers  new vs returning, ratings, referrals
//   ?days=N (default 30, max 365) or ?from=YYYY-MM-DD&to=YYYY-MM-DD (IST days)
//
// Every section is computed independently: a failed PostHog query blanks one card and is
// listed in `errors`, it never takes the screen down. Database numbers do not depend on
// PostHog at all, so the booking side still shows when analytics is not configured.
//
// HogQL: every interpolation is a fixed string, a whitelisted surface, or comes from
// resolveDateWhere (ISO dates or a clamped integer only) and ENV_FILTER (production only,
// the analytics start date, excluded customers). Nothing from the request reaches a query
// unvalidated, and a new query here must keep both.

const { createClient } = require('@supabase/supabase-js');
const { requireAdmin } = require('./adminRoutes');
const { runHogQL, isConfigured, ENV_FILTER, resolveDateWhere } = require('./postHogRoutes');
const { classifySource } = require('./websiteAnalyticsRoutes');
const { displayChannelOf, DISPLAY_CHANNELS } = require('./acquisition');
const { withoutExcluded } = require('./analyticsExclusions');
const { pagedSelect } = require('./pagedSelect');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const SURFACES = ['website', 'app'];
const SCREENS = ['overview', 'funnel', 'pujas', 'sources', 'customers'];
const RANGE = { defaultDays: 30, maxDays: 365 };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const IST_MS = 5.5 * 3600000;
const LOCAL_DATE = "toDate(toTimeZone(timestamp, 'Asia/Kolkata'))";
const OPEN = ['requested', 'assigned', 'confirmed'];

let CATALOG = { pujas: [], cities: [], countries: [] };
try { CATALOG = require('./pujaCatalog.json'); } catch (_) { /* names fall back to slugs */ }
const pujaNames = new Map((CATALOG.pujas || []).map((p) => [p.slug, p.name]));
const placeInfo = new Map([
  ...(CATALOG.cities || []).map((c) => [c.slug, { name: c.name, live: !!c.live, kind: 'city' }]),
  ...(CATALOG.countries || []).map((c) => [c.slug, { name: c.name, live: !!c.live, kind: 'country' }]),
]);
const pujaName = (slug) => (slug === 'other' ? 'Other puja (customer named it)' : pujaNames.get(slug) || slug || 'Not chosen');
const placeName = (slug) => (placeInfo.get(slug) || {}).name || slug || 'Unknown';

// ── range ─────────────────────────────────────────────────────────────────────

function rangeOf(req) {
  const { from, to } = req.query;
  if (ISO_DATE.test(from || '') && ISO_DATE.test(to || '') && from <= to) {
    const end = new Date(`${to}T00:00:00+05:30`);
    end.setUTCDate(end.getUTCDate() + 1);
    const start = new Date(`${from}T00:00:00+05:30`);
    return { meta: { from, to }, startIso: start.toISOString(), endIso: end.toISOString(), days: Math.round((end - start) / 86400000) };
  }
  const n = parseInt(req.query.days, 10);
  const days = Number.isFinite(n) && n > 0 ? Math.min(n, RANGE.maxDays) : RANGE.defaultDays;
  return { meta: { days }, startIso: new Date(Date.now() - days * 86400000).toISOString(), endIso: null, days };
}

// The IST calendar day of an ISO timestamp, as YYYY-MM-DD.
function istDay(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t + IST_MS).toISOString().slice(0, 10);
}

// Every IST day in the range, oldest first, so a chart has no gaps on quiet days.
function daysOf(range) {
  const out = [];
  const end = range.endIso ? Date.parse(range.endIso) - 1 : Date.now();
  let d = Date.parse(range.startIso);
  const seen = new Set();
  while (d <= end && out.length < 400) {
    const k = istDay(new Date(d).toISOString());
    if (!seen.has(k)) { seen.add(k); out.push(k); }
    d += 86400000;
  }
  const last = istDay(new Date(end).toISOString());
  if (!seen.has(last)) out.push(last);
  return out;
}

// ── database ──────────────────────────────────────────────────────────────────

const BOOKING_COLUMNS = [
  'id', 'customer_id', 'puja_slug', 'other_puja', 'samagri', 'mode', 'language', 'preferred_date',
  'pandit_decides', 'time_slot', 'city_slug', 'city_name', 'country_slug', 'status', 'final_price',
  'cancelled_by', 'source', 'referral_code', 'created_at', 'assigned_at', 'confirmed_at', 'completed_at',
  'cancelled_at', 'utm_source', 'utm_medium', 'utm_campaign', 'referrer_host', 'landing_page',
  'first_visit_at', 'device_class',
].join(', ');

async function bookingsIn(surface, range) {
  const { rows } = await pagedSelect(() => {
    let q = db.from('puja_bookings').select(BOOKING_COLUMNS).eq('source', surface)
      .gte('created_at', range.startIso).order('created_at', { ascending: true });
    if (range.endIso) q = q.lt('created_at', range.endIso);
    return q;
  });
  return withoutExcluded(rows, 'customer_id');
}

// Every earlier booking by these customers, on EITHER surface: "returning" means they had
// booked a puja with us before, wherever. Only ids and dates are read.
async function earlierBookings(customerIds, beforeIso) {
  const ids = [...new Set(customerIds)].filter(Boolean);
  const out = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await db.from('puja_bookings').select('customer_id, created_at')
      .in('customer_id', ids.slice(i, i + 150)).lt('created_at', beforeIso).limit(5000);
    if (error) throw error;
    out.push(...(data || []));
  }
  return out;
}

async function customersById(ids) {
  const uniq = [...new Set(ids)].filter(Boolean);
  const map = new Map();
  for (let i = 0; i < uniq.length; i += 150) {
    const { data, error } = await db.from('customers').select('id, created_at, acquisition_source, acquisition_raw, platform')
      .in('id', uniq.slice(i, i + 150));
    if (error) throw error;
    for (const c of data || []) map.set(c.id, c);
  }
  return map;
}

async function reviewsFor(bookingIds) {
  const out = [];
  for (let i = 0; i < bookingIds.length; i += 150) {
    const { data, error } = await db.from('puja_reviews').select('booking_id, puja_slug, city_name, reviewer_name, rating, comment, hidden, created_at')
      .in('booking_id', bookingIds.slice(i, i + 150));
    if (error) throw error;
    out.push(...(data || []));
  }
  return out;
}

async function referralsFor(bookingIds) {
  const out = [];
  for (let i = 0; i < bookingIds.length; i += 150) {
    const { data, error } = await db.from('puja_referrals').select('booking_id, status, created_at')
      .in('booking_id', bookingIds.slice(i, i + 150));
    if (error) throw error;
    out.push(...(data || []));
  }
  return out;
}

async function waitlistIn(surface, range) {
  const { rows } = await pagedSelect(() => {
    let q = db.from('puja_waitlist').select('customer_id, place_kind, place_slug, place_name, puja_slug, created_at, notified_at')
      .eq('source', surface).gte('created_at', range.startIso);
    if (range.endIso) q = q.lt('created_at', range.endIso);
    return q;
  });
  return withoutExcluded(rows, 'customer_id');
}

// ── pure helpers (tested offline: scripts/pujaAnalyticsCheck.js) ──────────────

const isDone = (b) => b.status === 'completed';
const reachedConfirmed = (b) => !!b.confirmed_at || b.status === 'confirmed' || b.status === 'completed';
const revenueOf = (rows) => rows.filter(isDone).reduce((s, b) => s + (Number(b.final_price) || 0), 0);

function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Minutes between two timestamps, or null.
function minutesBetween(a, b) {
  const x = Date.parse(a); const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && y >= x ? (y - x) / 60000 : null;
}

function countBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
}

// Headline numbers for a list of bookings.
function summarise(rows) {
  const completed = rows.filter(isDone);
  const prices = completed.map((b) => Number(b.final_price)).filter((n) => n > 0);
  return {
    requests: rows.length,
    open: rows.filter((b) => OPEN.includes(b.status)).length,
    confirmed: rows.filter(reachedConfirmed).length,
    completed: completed.length,
    cancelled: rows.filter((b) => b.status === 'cancelled').length,
    revenue: revenueOf(rows),
    avgPrice: prices.length ? Math.round(prices.reduce((s, n) => s + n, 0) / prices.length) : null,
    customers: new Set(rows.map((b) => b.customer_id)).size,
    completionRate: rows.length ? completed.length / rows.length : null,
    withSamagri: rows.filter((b) => b.samagri).length,
  };
}

// A booking's channel on the WEBSITE: the campaign tags if there are any, else the site
// that sent the visitor (the same classification as Website Analytics), else direct.
function websiteChannel(b) {
  const src = String(b.utm_source || '').toLowerCase();
  const med = String(b.utm_medium || '').toLowerCase();
  if (src === 'google' && /cpc|paid|ppc/.test(med)) return { group: 'Paid ads', label: 'Google Ads' };
  if ((src === 'meta' || src === 'facebook' || src === 'instagram') && /cpc|paid|ppc|ads?/.test(med)) return { group: 'Paid ads', label: 'Meta ads' };
  if (b.utm_source) return { group: 'Campaign links', label: `${b.utm_source}${b.utm_medium ? ` / ${b.utm_medium}` : ''}` };
  if (b.referral_code) return { group: 'Referral', label: 'A friend\'s share link' };
  return classifySource({ utm: null, domain: b.referrer_host || '$direct', adClick: null });
}

// A booking's channel in the APP: how that customer installed the app.
function appChannel(b, customer) {
  if (b.referral_code) return { group: 'Referral', label: 'A friend\'s share code' };
  const key = displayChannelOf(customer && customer.acquisition_source, customer && customer.acquisition_raw, customer && customer.platform);
  const label = (DISPLAY_CHANNELS.find((c) => c.key === key) || {}).label || key;
  return { group: key === 'google_ads' || key === 'facebook' ? 'Paid ads' : 'App install source', label };
}

// "New to Astrowani" = their account was made within a day of their first puja booking:
// the puja brought them. Otherwise they were already an astrology customer.
function newToAstrowani(customer, firstBookingIso) {
  if (!customer || !customer.created_at) return null;
  const gap = Date.parse(firstBookingIso) - Date.parse(customer.created_at);
  return Number.isFinite(gap) ? gap < 86400000 : null;
}

// ── PostHog ───────────────────────────────────────────────────────────────────

// Everything a surface sends, in range. `surface` is whitelisted before it gets here.
function scopeOf(surface, dateWhere) {
  const app = surface === 'website' ? "properties.app = 'website'" : "properties.app = 'customer'";
  return `${app} AND ${ENV_FILTER} AND ${dateWhere}`;
}

// "Looked at pujas": on the website, a pageview of a puja page other than the account
// pages; in the app, opening the Pujas side, a puja page or the booking screen.
function viewedCondition(surface) {
  if (surface === 'website') {
    return "(event = '$pageview' AND properties.business = 'puja' AND coalesce(properties.puja_page, '') NOT IN ('account', 'my_pujas'))";
  }
  return "((event = 'home_mode_switch' AND properties.mode = 'puja') OR event IN ('puja_page_view', 'puja_card_tap', 'puja_book_tap', 'puja_booking_opened') OR (event = '$screen' AND properties.$screen_name IN ('PujaDetail', 'PujaBooking', 'MyPujas')))";
}

async function hog(sql) {
  return runHogQL(sql);
}

// ── the screens ───────────────────────────────────────────────────────────────

async function overview(surface, req, range, section) {
  const dateWhere = resolveDateWhere(req, RANGE);
  const scope = scopeOf(surface, dateWhere);
  const rows = await bookingsIn(surface, range);

  // The same length of time just before, for the "vs previous" arrows.
  const prevRange = { startIso: new Date(Date.parse(range.startIso) - range.days * 86400000).toISOString(), endIso: range.startIso };
  // Every card's query at once: one slow PostHog query must not hold up the others.
  const [prev, doneInRange, visitorData, reviews] = await Promise.all([
    section('previous', async () => summarise(await bookingsIn(surface, prevRange))),
    // Completed and revenue on the day the puja was marked done, not the day it was asked for.
    section('completedByDay', async () => {
      const { rows: done } = await pagedSelect(() => {
        let q = db.from('puja_bookings').select('customer_id, completed_at, final_price').eq('source', surface)
          .eq('status', 'completed').gte('completed_at', range.startIso);
        if (range.endIso) q = q.lt('completed_at', range.endIso);
        return q;
      });
      return withoutExcluded(done, 'customer_id');
    }),
    section('visitors', async () => {
      if (!isConfigured()) return null;
      const [[total], daily] = await Promise.all([
        hog(`SELECT uniq(person_id) FROM events WHERE ${viewedCondition(surface)} AND ${scope}`),
        hog(`SELECT ${LOCAL_DATE} AS d, uniq(person_id) FROM events WHERE ${viewedCondition(surface)} AND ${scope} GROUP BY d ORDER BY d`),
      ]);
      return { total: Number(total && total[0]) || 0, daily };
    }),
    section('reviews', async () => reviewsFor(rows.map((b) => b.id))),
  ]);

  const days = daysOf(range);
  const byDay = new Map(days.map((d) => [d, { day: d, requests: 0, completed: 0, revenue: 0, visitors: visitorData ? 0 : null }]));
  for (const b of rows) {
    const r = byDay.get(istDay(b.created_at));
    if (r) r.requests++;
  }
  for (const b of doneInRange || []) {
    const r = byDay.get(istDay(b.completed_at));
    if (r) { r.completed++; r.revenue += Number(b.final_price) || 0; }
  }
  for (const [d, n] of (visitorData && visitorData.daily) || []) {
    const r = byDay.get(String(d));
    if (r) r.visitors = Number(n) || 0;
  }
  const visitors = visitorData ? visitorData.total : null;
  const ratings = (reviews || []).map((r) => r.rating);

  return {
    summary: {
      ...summarise(rows),
      visitors,
      visitorToRequest: visitors ? rows.length / visitors : null,
      avgRating: ratings.length ? ratings.reduce((s, n) => s + n, 0) / ratings.length : null,
      reviews: ratings.length,
      medianHoursToConfirm: (() => {
        const m = median(rows.map((b) => minutesBetween(b.created_at, b.confirmed_at)));
        return m == null ? null : m / 60;
      })(),
    },
    previous: prev,
    daily: [...byDay.values()],
    statuses: ['requested', 'assigned', 'confirmed', 'completed', 'cancelled'].map((s) => ({ key: s, count: rows.filter((b) => b.status === s).length })),
  };
}

async function funnel(surface, req, range, section) {
  const dateWhere = resolveDateWhere(req, RANGE);
  const scope = scopeOf(surface, dateWhere);
  const rows = await bookingsIn(surface, range);
  const stepNames = surface === 'website' ? ['Your details', 'Puja details', 'Address'] : ['Choose the puja', 'Date and time', 'Address'];

  const eventsP = section('events', async () => {
    if (!isConfigured()) return null;
    const [r] = await hog(`
      SELECT
        uniqIf(person_id, ${viewedCondition(surface)}),
        uniqIf(person_id, event = 'puja_booking_opened'),
        uniqIf(person_id, event = 'puja_booking_step' AND toInt(toString(properties.step)) >= 2),
        uniqIf(person_id, event = 'puja_booking_step' AND toInt(toString(properties.step)) >= 3),
        uniqIf(person_id, event = 'puja_booking_requested'),
        uniqIf(person_id, event IN ('puja_waitlist_joined', 'puja_waitlist_join', 'puja_booking_waitlist'))
      FROM events WHERE ${scope}`);
    return { viewed: +r[0] || 0, opened: +r[1] || 0, step2: +r[2] || 0, step3: +r[3] || 0, requested: +r[4] || 0, waitlist: +r[5] || 0 };
  });

  const closedAtP = section('closedAt', async () => {
    if (!isConfigured()) return null;
    const res = await hog(`SELECT toInt(toString(properties.step)) AS s, count(), uniq(person_id) FROM events WHERE event = 'puja_booking_closed' AND ${scope} GROUP BY s ORDER BY s`);
    return res.map(([s, n, people]) => ({ step: +s, label: stepNames[(+s || 1) - 1] || `Step ${s}`, count: +n, people: +people }));
  });

  const errorsP = section('fieldErrors', async () => {
    if (!isConfigured()) return null;
    const res = await hog(`SELECT toInt(toString(properties.step)) AS s, properties.fields AS f, count() AS n FROM events WHERE event = 'puja_booking_error' AND ${scope} GROUP BY s, f ORDER BY n DESC LIMIT 15`);
    return res.map(([s, f, n]) => ({ step: +s, label: stepNames[(+s || 1) - 1] || `Step ${s}`, fields: String(f || ''), count: +n }));
  });

  const failuresP = section('failures', async () => {
    if (!isConfigured()) return null;
    const res = await hog(`SELECT coalesce(nullIf(toString(properties.code), ''), 'unknown') AS c, count() AS n FROM events WHERE event = 'puja_booking_failed' AND ${scope} GROUP BY c ORDER BY n DESC LIMIT 10`);
    return res.map(([c, n]) => ({ code: String(c), count: +n }));
  });

  // Website only: signing in inside the booking form is a step the app does not have.
  const signInP = surface !== 'website' ? null : section('signIn', async () => {
    if (!isConfigured()) return null;
    const [r] = await hog(`
      SELECT countIf(event = 'login_otp_sent'), countIf(event IN ('login_completed', 'signup_completed')), countIf(event = 'login_failed')
      FROM events WHERE properties.surface = 'puja_booking' AND ${scope}`);
    return { otpSent: +r[0] || 0, signedIn: +r[1] || 0, failed: +r[2] || 0 };
  });

  // All at once: one slow query must not hold up the others.
  const [events, closedAt, errors, failures, signIn] = await Promise.all([eventsP, closedAtP, errorsP, failuresP, signInP]);
  const assigned = rows.map((b) => minutesBetween(b.created_at, b.assigned_at));
  const confirmed = rows.map((b) => minutesBetween(b.created_at, b.confirmed_at));
  const completed = rows.map((b) => minutesBetween(b.created_at, b.completed_at));
  const hours = (m) => (m == null ? null : m / 60);

  return {
    steps: [
      { key: 'viewed', label: surface === 'website' ? 'Visited a puja page' : 'Opened the Pujas side or a puja', people: events && events.viewed, source: 'analytics' },
      { key: 'opened', label: 'Opened the booking form', people: events && events.opened, source: 'analytics' },
      { key: 'step2', label: `Reached step 2: ${stepNames[1]}`, people: events && events.step2, source: 'analytics' },
      { key: 'step3', label: `Reached step 3: ${stepNames[2]}`, people: events && events.step3, source: 'analytics' },
      { key: 'requested', label: 'Sent a booking request', people: new Set(rows.map((b) => b.customer_id)).size, bookings: rows.length, source: 'database' },
      { key: 'confirmed', label: 'Confirmed by our team', bookings: rows.filter(reachedConfirmed).length, source: 'database' },
      { key: 'completed', label: 'Puja completed', bookings: rows.filter(isDone).length, source: 'database' },
    ],
    waitlistPeople: events && events.waitlist,
    closedAt,
    fieldErrors: errors,
    failures,
    signIn,
    speed: {
      medianHoursToAssign: hours(median(assigned)),
      medianHoursToConfirm: hours(median(confirmed)),
      medianDaysToComplete: (() => { const m = median(completed); return m == null ? null : m / 1440; })(),
      waitingOver24h: rows.filter((b) => b.status === 'requested' && Date.now() - Date.parse(b.created_at) > 86400000).length,
    },
    cancellations: countBy(rows.filter((b) => b.status === 'cancelled'), (b) => (b.cancelled_by === 'customer' ? 'By the customer' : 'By our team')),
  };
}

async function pujas(surface, req, range, section) {
  const dateWhere = resolveDateWhere(req, RANGE);
  const scope = scopeOf(surface, dateWhere);
  const rows = await bookingsIn(surface, range);

  const viewsP = section('viewsByPuja', async () => {
    if (!isConfigured()) return null;
    const cond = surface === 'website'
      ? "event = '$pageview' AND properties.business = 'puja' AND coalesce(toString(properties.puja), '') != ''"
      : "event IN ('puja_page_view', 'puja_card_tap')";
    const [res, opened] = await Promise.all([
      hog(`SELECT toString(properties.puja) AS p, uniq(person_id) FROM events WHERE ${cond} AND ${scope} GROUP BY p`),
      hog(`SELECT toString(properties.puja) AS p, uniq(person_id) FROM events WHERE event = 'puja_booking_opened' AND ${scope} GROUP BY p`),
    ]);
    const m = new Map();
    for (const [p, people] of res) m.set(String(p), +people || 0);
    return { viewed: m, opened: new Map(opened.map(([p, n]) => [String(p), +n || 0])) };
  });

  const placeViewsP = section('viewsByPlace', async () => {
    if (!isConfigured()) return null;
    const res = surface === 'website'
      ? await hog(`SELECT toString(properties.puja_place) AS c, uniq(person_id) FROM events WHERE event = '$pageview' AND properties.business = 'puja' AND properties.puja_place != '' AND ${scope} GROUP BY c`)
      : await hog(`SELECT coalesce(nullIf(toString(properties.city), ''), toString(properties.country)) AS c, uniq(person_id) FROM events WHERE event IN ('puja_city_tap', 'puja_country_tap') AND ${scope} GROUP BY c`);
    return new Map(res.map(([c, n]) => [String(c), +n || 0]));
  });

  const reviewsP = section('reviews', async () => reviewsFor(rows.map((b) => b.id)));
  const waitlistP = section('waitlist', async () => waitlistIn(surface, range));
  // All at once: one slow query must not hold up the others.
  const [views, placeViews, reviews, waitlist] = await Promise.all([viewsP, placeViewsP, reviewsP, waitlistP]);
  const ratingBy = new Map();
  for (const r of reviews || []) {
    const s = ratingBy.get(r.puja_slug) || { sum: 0, n: 0 };
    s.sum += r.rating; s.n++;
    ratingBy.set(r.puja_slug, s);
  }

  const bySlug = new Map();
  for (const b of rows) {
    const k = b.puja_slug || 'other';
    if (!bySlug.has(k)) bySlug.set(k, []);
    bySlug.get(k).push(b);
  }
  const slugs = new Set([...bySlug.keys(), ...(views ? [...views.viewed.keys()] : [])].filter((s) => s && s !== 'none' && s !== 'null'));
  const byPuja = [...slugs].map((slug) => {
    const list = bySlug.get(slug) || [];
    const s = summarise(list);
    const r = ratingBy.get(slug);
    const viewed = views ? views.viewed.get(slug) || 0 : null;
    return {
      slug, name: pujaName(slug), viewed, opened: views ? views.opened.get(slug) || 0 : null,
      requests: s.requests, completed: s.completed, cancelled: s.cancelled, revenue: s.revenue,
      samagriShare: s.requests ? s.withSamagri / s.requests : null,
      viewToRequest: viewed ? s.requests / viewed : null,
      avgRating: r ? r.sum / r.n : null, reviews: r ? r.n : 0,
    };
  }).sort((a, b) => b.requests - a.requests || (b.viewed || 0) - (a.viewed || 0));

  const byPlaceKey = (b) => (b.mode === 'online' ? b.country_slug : b.city_slug || `other:${b.city_name || ''}`);
  const placeKeys = new Set([...rows.map(byPlaceKey), ...(placeViews ? [...placeViews.keys()] : []), ...(waitlist || []).map((w) => w.place_slug)]);
  const byPlace = [...placeKeys].filter((k) => k && k !== 'null').map((key) => {
    const list = rows.filter((b) => byPlaceKey(b) === key);
    const s = summarise(list);
    const info = placeInfo.get(key);
    const other = key.startsWith('other:');
    return {
      key, name: other ? `${key.slice(6) || 'Other city'} (not on our list)` : placeName(key),
      kind: info ? info.kind : 'city', open: info ? info.live : false,
      viewed: placeViews ? placeViews.get(key) || 0 : null,
      requests: s.requests, completed: s.completed, revenue: s.revenue,
      waitlist: (waitlist || []).filter((w) => w.place_slug === key).length,
    };
  }).sort((a, b) => b.requests - a.requests || b.waitlist - a.waitlist || (b.viewed || 0) - (a.viewed || 0));

  // What people wanted most where we are not open yet: the waitlist, by place.
  const demand = countBy(waitlist || [], (w) => `${w.place_kind}:${w.place_slug === 'other' ? w.place_name : w.place_slug}`)
    .map(({ key, count }) => {
      const [kind, slug] = key.split(':');
      return { kind, name: placeInfo.has(slug) ? placeName(slug) : slug, count };
    });

  const share = (fn) => countBy(rows, fn).map((x) => ({ ...x, share: rows.length ? x.count / rows.length : 0 }));
  const lead = rows.map((b) => (b.preferred_date ? (Date.parse(`${b.preferred_date}T00:00:00+05:30`) - Date.parse(b.created_at)) / 86400000 : null)).filter((n) => n != null);
  const weekday = (b) => (b.preferred_date ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(`${b.preferred_date}T12:00:00+05:30`).getUTCDay()] : 'Pandit Ji decides');

  return {
    byPuja,
    byPlace,
    demand,
    choices: {
      mode: share((b) => (b.mode === 'online' ? 'Online (video)' : 'At home')),
      samagri: share((b) => (b.samagri ? 'With samagri' : 'Without samagri')),
      language: share((b) => b.language || 'Not said'),
      timeSlot: share((b) => (b.pandit_decides ? 'Pandit Ji decides' : b.time_slot || 'Not said')),
      weekday: share(weekday),
      device: share((b) => b.device_class || 'Not known'),
    },
    medianDaysAhead: median(lead),
  };
}

async function sources(surface, req, range, section) {
  const dateWhere = resolveDateWhere(req, RANGE);
  const scope = scopeOf(surface, dateWhere);
  const rows = await bookingsIn(surface, range);
  const customers = surface === 'app' ? await section('customers', async () => customersById(rows.map((b) => b.customer_id))) : null;

  const channelOf = (b) => (surface === 'website' ? websiteChannel(b) : appChannel(b, customers && customers.get(b.customer_id)));
  const groups = new Map();
  for (const b of rows) {
    const c = channelOf(b);
    const k = `${c.group}|${c.label}`;
    if (!groups.has(k)) groups.set(k, { group: c.group, label: c.label, list: [] });
    groups.get(k).list.push(b);
  }

  // Website: how many people each channel sent to the puja pages, so each channel has a
  // conversion rate, not only a count.
  const visitors = surface !== 'website' ? null : await section('visitorsByChannel', async () => {
    if (!isConfigured()) return null;
    const res = await hog(`
      SELECT coalesce(nullIf(toString(properties.utm_source), ''), '') AS u,
             coalesce(nullIf(toString(properties.came_from), ''), '$direct') AS d,
             coalesce(nullIf(toString(properties.ad_click), ''), '') AS a,
             uniq(person_id)
      FROM events WHERE ${viewedCondition('website')} AND ${scope} GROUP BY u, d, a`);
    const m = new Map();
    for (const [u, d, a, n] of res) {
      const c = a === 'google' ? { group: 'Paid ads', label: 'Google Ads' }
        : a === 'meta' ? { group: 'Paid ads', label: 'Meta ads' }
        : u ? { group: 'Campaign links', label: String(u) }
        : classifySource({ utm: null, domain: d, adClick: null });
      const k = `${c.group}|${c.label}`;
      m.set(k, { group: c.group, label: c.label, people: (m.get(k) || { people: 0 }).people + (+n || 0) });
    }
    return m;
  });

  const keys = new Set([...groups.keys(), ...(visitors ? [...visitors.keys()] : [])]);
  const channels = [...keys].map((k) => {
    const g = groups.get(k);
    const v = visitors && visitors.get(k);
    const s = summarise(g ? g.list : []);
    return {
      group: (g || v).group, label: (g || v).label, visitors: v ? v.people : null,
      requests: s.requests, completed: s.completed, revenue: s.revenue,
      conversion: v && v.people ? s.requests / v.people : null,
    };
  }).sort((a, b) => b.requests - a.requests || (b.visitors || 0) - (a.visitors || 0));

  const groupTotals = countBy(rows, (b) => channelOf(b).group);
  const campaigns = surface !== 'website' ? [] : countBy(rows.filter((b) => b.utm_campaign), (b) => b.utm_campaign)
    .map(({ key, count }) => {
      const list = rows.filter((b) => b.utm_campaign === key);
      return { campaign: key, requests: count, completed: list.filter(isDone).length, revenue: revenueOf(list) };
    });
  const landing = surface !== 'website' ? [] : countBy(rows, (b) => b.landing_page || 'Not known').slice(0, 15);
  const firstVisitDays = rows.map((b) => (b.first_visit_at ? (Date.parse(b.created_at) - Date.parse(b.first_visit_at)) / 86400000 : null)).filter((n) => n != null && n >= 0);

  // App: where the Pujas side was opened from (the switch on Home, a puja card...).
  const appEntry = surface !== 'app' ? null : await section('appEntry', async () => {
    if (!isConfigured()) return null;
    const res = await hog(`SELECT event, coalesce(nullIf(toString(properties.surface), ''), '') AS s, uniq(person_id) FROM events WHERE event IN ('home_mode_switch', 'puja_book_tap', 'puja_card_tap') AND ${scope} AND (event != 'home_mode_switch' OR properties.mode = 'puja') GROUP BY event, s ORDER BY uniq(person_id) DESC LIMIT 20`);
    const NAMES = { home_mode_switch: 'Switched Home to Pujas', puja_book_tap: 'Tapped Book', puja_card_tap: 'Opened a puja card' };
    return res.map(([e, s, n]) => ({ label: `${NAMES[e] || e}${s ? ` (${s})` : ''}`, people: +n || 0 }));
  });

  return {
    channels,
    groups: groupTotals,
    campaigns,
    landingPages: landing,
    referralBookings: rows.filter((b) => b.referral_code).length,
    medianDaysFirstVisitToBooking: median(firstVisitDays),
    tracked: rows.filter((b) => b.utm_source || b.referrer_host || b.landing_page).length,
    appEntry,
    total: rows.length,
  };
}

async function customersScreen(surface, req, range, section) {
  const dateWhere = resolveDateWhere(req, RANGE);
  const scope = scopeOf(surface, dateWhere);
  const rows = await bookingsIn(surface, range);
  const ids = [...new Set(rows.map((b) => b.customer_id))];

  const earlier = await section('earlier', async () => earlierBookings(ids, range.startIso));
  const before = new Set((earlier || []).map((r) => r.customer_id));
  const perCustomer = countBy(rows, (b) => b.customer_id);
  const firstBy = new Map();
  for (const b of rows) if (!firstBy.has(b.customer_id)) firstBy.set(b.customer_id, b.created_at);

  const custMap = await section('customers', async () => customersById(ids));
  let newToUs = 0; let astrologyCustomers = 0;
  for (const id of ids) {
    const n = newToAstrowani(custMap && custMap.get(id), firstBy.get(id));
    if (n === true) newToUs++; else if (n === false) astrologyCustomers++;
  }

  const reviews = await section('reviews', async () => reviewsFor(rows.map((b) => b.id)));
  const referrals = await section('referrals', async () => referralsFor(rows.map((b) => b.id)));

  const engagement = await section('engagement', async () => {
    if (!isConfigured()) return null;
    const [[r], shares] = await Promise.all([hog(`
      SELECT uniqIf(person_id, event = 'my_pujas_viewed'), uniqIf(person_id, event = 'puja_proof_opened'),
             countIf(event = 'puja_referral_share'), uniqIf(person_id, event = 'puja_rated')
      FROM events WHERE ${scope}`),
      hog(`SELECT toString(properties.channel) AS c, count() AS n FROM events WHERE event = 'puja_referral_share' AND ${scope} GROUP BY c ORDER BY n DESC`)]);
    return { viewedBookings: +r[0] || 0, openedPhotos: +r[1] || 0, shares: +r[2] || 0, rated: +r[3] || 0, sharesBy: shares.map(([c, n]) => ({ key: String(c || 'unknown'), count: +n })) };
  });

  const ratingDist = [5, 4, 3, 2, 1].map((n) => ({ stars: n, count: (reviews || []).filter((r) => r.rating === n).length }));
  const completed = rows.filter(isDone);
  return {
    customers: ids.length,
    returning: ids.filter((id) => before.has(id) || perCustomer.find((p) => p.key === id).count > 1).length,
    bookedTwiceInRange: perCustomer.filter((p) => p.count > 1).length,
    newToAstrowani: newToUs,
    alreadyAstrologyCustomers: astrologyCustomers,
    bookingsPerCustomer: countBy(perCustomer, (p) => (p.count >= 4 ? '4 or more' : String(p.count))),
    ratings: {
      distribution: ratingDist,
      count: (reviews || []).length,
      average: (reviews || []).length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : null,
      ratedShare: completed.length ? (reviews || []).length / completed.length : null,
      latest: (reviews || []).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 8)
        .map((r) => ({ puja: pujaName(r.puja_slug), city: r.city_name, name: r.reviewer_name, rating: r.rating, comment: r.comment, hidden: r.hidden, at: r.created_at })),
    },
    referrals: countBy(referrals || [], (r) => r.status),
    engagement,
  };
}

const HANDLERS = { overview, funnel, pujas, sources, customers: customersScreen };

module.exports = function registerPujaAnalyticsRoutes(app) {
  app.get('/api/admin/puja-analytics/:surface/:screen', requireAdmin, async (req, res) => {
    const { surface, screen } = req.params;
    if (!SURFACES.includes(surface) || !SCREENS.includes(screen)) {
      return res.status(404).json({ success: false, message: 'Unknown analytics screen.' });
    }
    const range = rangeOf(req);
    const errors = {};
    const section = async (key, fn) => {
      try { return await fn(); } catch (e) {
        errors[key] = 'query failed';
        console.error(`[pujaAnalytics] ${surface}/${screen}/${key}:`, (e.response && e.response.data) || e.message);
        return null;
      }
    };
    try {
      const data = await HANDLERS[screen](surface, req, range, section);
      res.json({ success: true, surface, screen, range: range.meta, analyticsConfigured: isConfigured(), errors, ...data });
    } catch (e) {
      console.error(`[pujaAnalytics] ${surface}/${screen}:`, e.message);
      res.status(500).json({ success: false, message: 'Could not load puja analytics.' });
    }
  });
};

module.exports.summarise = summarise;
module.exports.websiteChannel = websiteChannel;
module.exports.appChannel = appChannel;
module.exports.newToAstrowani = newToAstrowani;
module.exports.median = median;
module.exports.daysOf = daysOf;
module.exports.istDay = istDay;
module.exports.rangeOf = rangeOf;
