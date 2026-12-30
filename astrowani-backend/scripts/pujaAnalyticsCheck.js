#!/usr/bin/env node
/**
 * Check for Puja Analytics (src/pujaAnalyticsRoutes.js): the pure helpers offline, then
 * every screen of both surfaces over real HTTP against the LIVE database and PostHog, on
 * a bare Express app (index.js is never booted).
 *
 * The rule it guards: the website and the app are never mixed. It adds one website
 * booking and one app booking for the store reviewer customer (9999999999), reads every
 * screen before and after, and asserts each booking moved ONLY its own surface's numbers.
 * Comparing before and after, rather than absolute counts, keeps real bookings in the
 * same window from mattering. Everything it writes is removed and the teardown asserted.
 *
 *   node --env-file=.env scripts/pujaAnalyticsCheck.js
 */
try { globalThis.WebSocket = globalThis.WebSocket || require('ws'); } catch (_) {}
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  PASS ', n); } else { fail++; console.log('  FAIL ', n); } };

(async () => {
  const A = require('../src/pujaAnalyticsRoutes');
  const { attributionFrom, googleAdsCsv } = require('../src/pujaBookingRoutes');

  console.log('offline');
  const s = A.summarise([
    { customer_id: 'a', status: 'completed', final_price: 2100, samagri: true },
    { customer_id: 'a', status: 'cancelled', final_price: null },
    { customer_id: 'b', status: 'confirmed', confirmed_at: '2026-12-01T00:00:00Z' },
    { customer_id: 'c', status: 'requested' },
  ]);
  ok(s.requests === 4 && s.completed === 1 && s.cancelled === 1 && s.open === 2, 'summary counts each status');
  ok(s.revenue === 2100 && s.avgPrice === 2100 && s.customers === 3, 'revenue only from completed pujas; customers counted once');
  ok(s.confirmed === 2, 'confirmed includes completed pujas');
  ok(A.median([5, 1, 3]) === 3 && A.median([1, 2, 3, 4]) === 2.5 && A.median([]) === null, 'median');
  ok(A.websiteChannel({ utm_source: 'google', utm_medium: 'cpc' }).label === 'Google Ads', 'google cpc is Google Ads');
  ok(A.websiteChannel({ referrer_host: 'instagram.com' }).group === 'Social', 'an Instagram visit is Social');
  ok(A.websiteChannel({}).group === 'Direct', 'no source is Direct');
  ok(A.websiteChannel({ referral_code: 'AB12' }).group === 'Referral', 'a share code is a Referral');
  ok(A.appChannel({}, { acquisition_source: null, platform: 'ios' }).label === 'iPhone (not trackable)', 'an iPhone app customer has no install source');
  ok(A.newToAstrowani({ created_at: '2026-12-01T10:00:00Z' }, '2026-12-01T10:30:00Z') === true, 'an account made for the puja is new to Astrowani');
  ok(A.newToAstrowani({ created_at: '2026-10-01T10:00:00Z' }, '2026-12-01T10:30:00Z') === false, 'an older account was already a customer');
  const r = A.rangeOf({ query: { from: '2026-12-01', to: '2026-12-03' } });
  ok(r.days === 3 && A.daysOf(r).join() === '2026-12-01,2026-12-02,2026-12-03', 'a custom range lists every IST day');
  ok(A.istDay('2026-12-01T19:00:00Z') === '2026-12-02', 'an evening UTC time is the next IST day');
  const at = attributionFrom({ utmSource: 'google', utmMedium: 'cpc', landingPage: '/ganesh-puja.html', deviceClass: 'phone' }, 'website');
  ok(at.utm_source === 'google' && at.landing_page === '/ganesh-puja.html' && at.device_class === 'phone', 'the website source is kept');
  const bad = attributionFrom({ utmSource: '<b>x</b>', landingPage: 'https://evil.example/x', deviceClass: 'tv' }, 'website');
  ok(!bad.utm_source && !bad.landing_page && !bad.device_class, 'junk source values are dropped');
  ok(!attributionFrom({ utmSource: 'google' }, 'app').utm_source, 'an app booking never carries website campaign tags');
  const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();
  const ck = attributionFrom({ gclid: 'Cj0KCQiA_test-1234', gbraid: 'bad id!', adClickAt: daysAgo(2) }, 'website');
  ok(ck.gclid === 'Cj0KCQiA_test-1234' && ck.gbraid === null && !!ck.ad_click_at, 'a Google click id is kept, a malformed one dropped');
  ok(attributionFrom({ gclid: 'Cj0KCQiA_test-1234', adClickAt: daysAgo(200) }, 'website').ad_click_at === null, 'a click time older than 90 days is dropped');
  ok(attributionFrom({ gclid: 'Cj0KCQiA_test-1234' }, 'app').gclid === null, 'an app booking never carries a website click id');
  const csv = googleAdsCsv([
    { gclid: 'Cj0KCQiA_good-1234', status: 'completed', completed_at: '2026-12-15T12:30:00Z', ad_click_at: daysAgo(5), final_price: 2100 },
    { gclid: 'Cj0KCQiA_old_12345', status: 'completed', completed_at: new Date().toISOString(), ad_click_at: daysAgo(120), final_price: 500 },
    { gclid: null, gbraid: '0AAAAA_iphone_1', status: 'completed', completed_at: new Date().toISOString() },
    { gclid: 'Cj0KCQiA_notdone12', status: 'confirmed', completed_at: null },
  ], 'Puja completed');
  ok(csv.rows === 1 && csv.csv.includes('Cj0KCQiA_good-1234,Puja completed,2026-12-15 18:00:00+05:30,2100,INR'), 'the Google Ads file holds only completed, in-window clicks, in India time with the price');
  ok(csv.csv.startsWith('Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency'), 'the Google Ads file has the upload header');

  console.log('live');
  const { data: cust } = await db.from('customers').select('id').eq('mobile', '9999999999').maybeSingle();
  const { data: admin } = await db.from('admins').select('id').limit(1).maybeSingle();
  const adminTok = jwt.sign({ role: 'admin', id: admin.id }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const custTok = jwt.sign({ phone: '9999999999', userId: cust.id }, process.env.JWT_SECRET, { expiresIn: '10m' });

  const app = express(); app.use(express.json());
  require('../src/pujaAnalyticsRoutes')(app);
  const srv = await new Promise((res) => { const x = app.listen(0, () => res(x)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (p, tok = adminTok) => {
    const res = await fetch(base + p, { headers: tok ? { authorization: `Bearer ${tok}` } : {} });
    let out = {}; try { out = JSON.parse(await res.text()); } catch (_) {}
    return { status: res.status, ...out };
  };
  const all = async () => {
    const out = {};
    for (const sf of ['website', 'app']) for (const sc of ['overview', 'funnel', 'pujas', 'sources', 'customers']) out[`${sf}/${sc}`] = await get(`/api/admin/puja-analytics/${sf}/${sc}?days=7`);
    return out;
  };

  const ids = [];
  try {
    ok((await get('/api/admin/puja-analytics/website/overview', null)).status === 401, 'signed out is refused');
    ok((await get('/api/admin/puja-analytics/website/overview', custTok)).status >= 401, 'a customer is refused');
    ok((await get('/api/admin/puja-analytics/both/overview')).status === 404, 'an unknown surface is refused');
    ok((await get('/api/admin/puja-analytics/website/nope')).status === 404, 'an unknown screen is refused');

    const before = await all();
    for (const [k, v] of Object.entries(before)) ok(v.status === 200 && v.success, `${k} answers (errors: ${Object.keys(v.errors || {}).join(',') || 'none'})`);

    const mk = (source, extra) => ({
      customer_id: cust.id, customer_phone: '9999999999', customer_name: 'Analytics Test',
      reference: 'PJ-TA' + Math.random().toString(36).slice(2, 6).toUpperCase(), source,
      puja_slug: 'ganesh-puja', samagri: true, mode: 'home', language: 'Hindi', pandit_decides: true, time_slot: 'any',
      city_slug: 'jaipur', city_name: 'Jaipur', state: 'Rajasthan', country_slug: 'india', address_line: 'Flat 1',
      locality: 'Test', pincode: '302017', status: 'requested', team_reminded_at: new Date().toISOString(), ...extra,
    });
    const { data: web, error: e1 } = await db.from('puja_bookings').insert([mk('website', { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'zz-analytics-test', landing_page: '/ganesh-puja.html', device_class: 'phone', first_visit_at: new Date(Date.now() - 2 * 86400000).toISOString() })]).select('id').single();
    const { data: appB, error: e2 } = await db.from('puja_bookings').insert([mk('app', { device_class: 'phone' })]).select('id').single();
    if (e1 || e2) throw e1 || e2;
    ids.push(web.id, appB.id);

    // The status trigger stamps the times the funnel's speed numbers read.
    await db.from('puja_bookings').update({ status: 'confirmed' }).eq('id', web.id);
    await db.from('puja_bookings').update({ status: 'completed', final_price: 2100 }).eq('id', web.id);
    const { data: stamped } = await db.from('puja_bookings').select('confirmed_at, completed_at, assigned_at').eq('id', web.id).single();
    ok(!!stamped.confirmed_at && !!stamped.completed_at && !stamped.assigned_at, 'the trigger stamps confirmed and completed, and only those');

    const after = await all();
    const d = (k, f) => f(after[k]) - f(before[k]);
    const sum = (x) => x.summary;

    ok(d('website/overview', (x) => sum(x).requests) === 1 && d('app/overview', (x) => sum(x).requests) === 1, 'each surface counts exactly its own new booking');
    ok(d('website/overview', (x) => sum(x).revenue) === 2100 && d('app/overview', (x) => sum(x).revenue) === 0, 'the website revenue moved; the app revenue did not');
    ok(d('website/overview', (x) => sum(x).completed) === 1 && d('app/overview', (x) => sum(x).completed) === 0, 'completed counted on the website only');
    const todayW = after['website/overview'].daily.at(-1);
    ok(todayW && todayW.requests >= 1 && todayW.completed >= 1, 'the website chart has today\'s request and completion');

    const step = (x, key) => (x.steps.find((s) => s.key === key) || {}).bookings || 0;
    ok(d('website/funnel', (x) => step(x, 'completed')) === 1 && d('app/funnel', (x) => step(x, 'completed')) === 0, 'funnel: completed on the website only');
    ok(d('app/funnel', (x) => step(x, 'requested')) === 1, 'funnel: the app request is in the app funnel');
    ok(after['website/funnel'].speed.medianHoursToConfirm != null, 'the website has a time-to-confirm');

    const ganesh = (x) => (x.byPuja.find((p) => p.slug === 'ganesh-puja') || { requests: 0 }).requests;
    ok(d('website/pujas', ganesh) === 1 && d('app/pujas', ganesh) === 1, 'Ganesh Puja gained one request on each surface');
    const jaipur = (x) => (x.byPlace.find((p) => p.key === 'jaipur') || { requests: 0 }).requests;
    ok(d('website/pujas', jaipur) === 1 && after['website/pujas'].byPlace.find((p) => p.key === 'jaipur').open === true, 'Jaipur gained one website request and shows as open');

    const gAds = (x) => (x.channels.find((c) => c.label === 'Google Ads') || { requests: 0 }).requests;
    ok(d('website/sources', gAds) === 1, 'the website booking is credited to Google Ads');
    ok(after['website/sources'].campaigns.some((c) => c.campaign === 'zz-analytics-test' && c.revenue === 2100), 'its campaign shows with its revenue');
    ok(!after['app/sources'].channels.some((c) => c.label === 'Google Ads' && c.requests > (before['app/sources'].channels.find((x) => x.label === 'Google Ads') || { requests: 0 }).requests), 'the app sources did not gain the website\'s Google Ads booking');
    ok(after['app/sources'].campaigns.length === 0 && after['app/sources'].landingPages.length === 0, 'the app has no website campaigns or landing pages');

    ok(after['website/customers'].customers >= 1 && after['app/customers'].customers >= 1, 'the customer appears on both screens, once on each');
  } catch (e) {
    fail++; console.log('  FAIL  threw:', e.message);
  } finally {
    if (ids.length) await db.from('puja_bookings').delete().in('id', ids);
    const { count } = await db.from('puja_bookings').select('id', { count: 'exact', head: true }).in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
    ok((count || 0) === 0, 'teardown: no test bookings left');
    srv.close();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
