#!/usr/bin/env node
/**
 * Offline checks for the Book a Pandit backend (src/pujaBookingRoutes.js).
 * No network, no database: validateBooking is pure.
 *
 *   node scripts/pujaBookingCheck.js
 *
 * Every refusal is paired with an acceptance first, so a validator that refused
 * everything could not pass.
 */
// Node 20 has no global WebSocket, which supabase-js needs at import (CLAUDE.md EO3).
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(40);

const { validateBooking, validateWaitlist, newReference } = require('../src/pujaBookingRoutes');
const CATALOG = require('../src/pujaCatalog.json');

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log('  PASS ', name); } else { fail++; console.log('  FAIL ', name); } };
const TODAY = '2026-12-12';
const v = (b) => validateBooking(b, { today: TODAY });

const home = {
  pujaSlug: 'griha-pravesh-puja', samagri: true, mode: 'home',
  preferredDate: '2026-12-20', timeSlot: 'morning', language: 'Hindi', customerName: 'Ravi Kumar',
  citySlug: 'jaipur', addressLine: 'Flat 204, Tower B', locality: 'Malviya Nagar', pincode: '302017',
};

// Positive controls
let r = v(home);
ok(r.row && !r.error, 'a complete home booking is accepted');
ok(r.row.samagri === true && !('quoted_from' in r.row) && !('package' in r.row), 'samagri is kept; no price or package is stored');
ok(r.row.city_name === 'Jaipur' && r.row.state === 'Rajasthan', 'city and state come from the catalogue');
ok(!('quoted_from' in v({ ...home, quotedFrom: 1, price: 1, package: 'gold' }).row), 'a client-sent price or package is ignored');
ok(v({ ...home, samagri: false }).row.samagri === false, 'without samagri is recorded');
ok(v({ ...home, samagri: 'yes' }).row.samagri === false, 'only a real true means with samagri');
ok(v({ ...home, preferredDate: null, panditDecides: true }).row.pandit_decides === true, '"Pandit Ji decides" needs no date');
ok(v({ ...home, preferredDate: TODAY }).row, 'today is an allowed date');
const online = { ...home, mode: 'online', countrySlug: 'usa', cityName: 'New Jersey', citySlug: null, addressLine: null, locality: null, pincode: null };
// Online checks run as if the USA were open, then it is closed again for the live-place checks below.
const usa = CATALOG.countries.find((c) => c.slug === 'usa');
const usaWasLive = usa.live;
usa.live = true;
r = v(online);
ok(r.row && r.row.country_slug === 'usa' && r.row.address_line === undefined, 'an online booking needs no address');
ok(v({ ...home, pujaSlug: 'other', otherPuja: 'Durga Saptashati Path' }).row.puja_slug === 'other', '"Other puja" is accepted when named');
ok(v({ ...home, language: 'Klingon' }).row.language === 'Hindi', 'an unknown language falls back to Hindi');
ok(v({ ...home, timeSlot: 'midnight' }).row.time_slot === 'any', 'an unknown slot falls back to any');
ok(v({ ...home, notes: 'x'.repeat(2000) }).row.notes.length === 600, 'notes are capped');

// Refusals
ok(v({ ...home, pujaSlug: 'made-up' }).error?.field === 'puja', 'an unknown puja is refused');
ok(v({ ...home, mode: 'teleport' }).error?.field === 'mode', 'an unknown mode is refused');
ok(v({ ...home, preferredDate: '2026-12-01' }).error?.field === 'date', 'a past date is refused');
ok(v({ ...home, preferredDate: null }).error?.field === 'date', 'no date and no "Pandit decides" is refused');
ok(v({ ...home, preferredDate: 'tomorrow' }).error?.field === 'date', 'a malformed date is refused');
ok(v({ ...home, customerName: ' ' }).error?.field === 'name', 'a blank name is refused');
ok(v({ ...home, pincode: '012345' }).error?.field === 'pincode', 'a pincode starting with 0 is refused');
ok(v({ ...home, pincode: '30201' }).error?.field === 'pincode', 'a 5-digit pincode is refused');
ok(v({ ...home, locality: '' }).error?.field === 'locality', 'a missing locality is refused');
ok(v({ ...home, addressLine: '' }).error?.field === 'house', 'a missing house number is refused');
ok(v({ ...online, countrySlug: 'atlantis' }).error?.field === 'country', 'an unknown country is refused');
ok(v({ ...online, cityName: '' }).error?.field === 'abroadCity', 'online without a city is refused');
usa.live = usaWasLive;
ok(v({ ...home, pujaSlug: 'other', otherPuja: 'ab' }).error?.field === 'otherPuja', '"Other puja" without a name is refused');
ok(v(null).error, 'an empty body is refused');

// Only live places take bookings (owner, 2026-12-13). Jaipur is accepted above.
ok(CATALOG.cities.find((c) => c.slug === 'jaipur').live === true, 'Jaipur is live');
const closedCity = CATALOG.cities.find((c) => !c.live);
ok(closedCity && v({ ...home, citySlug: closedCity.slug }).error?.code === 'NOT_IN_CITY', `a city that is not open (${closedCity && closedCity.name}) is refused`);
ok(v({ ...home, citySlug: null, cityName: 'Kota', state: 'Rajasthan' }).error?.code === 'NOT_IN_CITY', 'an unlisted city is refused as coming soon');
if (!usaWasLive) ok(v(online).error?.code === 'NOT_IN_CITY', 'online puja is refused while no country is open');
ok(v({ ...online, countrySlug: 'india' }).error?.code === 'NOT_IN_CITY', 'online puja from India is refused while it is not open');

// "Notify me" for a place not open yet
const w = (b) => validateWaitlist(b);
ok(w({ kind: 'city', place: closedCity.slug }).row?.place_name === closedCity.name, 'a closed city can be waited for');
ok(w({ kind: 'city', place: closedCity.slug, puja: 'griha-pravesh-puja' }).row?.puja_slug === 'griha-pravesh-puja', 'the puja they wanted is kept');
ok(w({ kind: 'city', place: closedCity.slug, puja: 'made-up' }).row?.puja_slug === null, 'an unknown puja is dropped, not refused');
ok(w({ kind: 'country', place: 'uae' }).row?.place_kind === 'country', 'a country can be waited for');
ok(w({ kind: 'city', place: 'other', placeName: 'Kota' }).row?.place_name === 'Kota', 'an unlisted city is kept by name');
ok(w({ kind: 'country', place: 'india' }).row?.place_name === 'India (online)', 'online from India can be waited for');
ok(w({ kind: 'city', place: 'jaipur' }).error, 'an open city is refused (book it instead)');
ok(w({ kind: 'city', place: 'other', placeName: '' }).error, 'an unlisted city needs a name');
ok(w({ kind: 'city', place: 'atlantis' }).error, 'an unknown place is refused');
ok(w({ kind: 'planet', place: 'mars' }).error, 'an unknown kind is refused');
ok(w(null).error, 'an empty body is refused');

// Reference
const refs = new Set(Array.from({ length: 2000 }, newReference));
ok([...refs].every((x) => /^PJ-[A-HJ-NP-Z2-9]{6}$/.test(x)), 'references are PJ- plus 6 unambiguous characters');
ok(refs.size > 1990, 'references do not repeat');

// Catalogue sanity: what the website generated is what the server validates.
ok(CATALOG.pujas.length >= 10 && CATALOG.cities.length >= 10, 'the catalogue is populated');
ok(CATALOG.pujas.every((p) => !p.packages && Array.isArray(p.hours) && p.hours[0] <= p.hours[1]), 'no puja carries packages or prices; each has a duration');
ok(!CATALOG.tiers, 'the catalogue has no package tiers');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
