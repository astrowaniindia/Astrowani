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

const { validateBooking, newReference } = require('../src/pujaBookingRoutes');
const CATALOG = require('../src/pujaCatalog.json');

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log('  PASS ', name); } else { fail++; console.log('  FAIL ', name); } };
const TODAY = '2026-12-12';
const v = (b) => validateBooking(b, { today: TODAY });

const home = {
  pujaSlug: 'griha-pravesh-puja', package: 'standard', samagri: true, mode: 'home',
  preferredDate: '2026-12-20', timeSlot: 'morning', language: 'Hindi', customerName: 'Ravi Kumar',
  citySlug: 'jaipur', addressLine: 'Flat 204, Tower B', locality: 'Malviya Nagar', pincode: '302017',
};

// Positive controls
let r = v(home);
ok(r.row && !r.error, 'a complete home booking is accepted');
const gp = CATALOG.pujas.find((p) => p.slug === 'griha-pravesh-puja');
ok(r.row.quoted_from === gp.packages.standard.price + gp.packages.standard.samagri, 'price comes from the catalogue, with samagri added');
ok(r.row.city_name === 'Jaipur' && r.row.state === 'Rajasthan', 'city and state come from the catalogue');
ok(v({ ...home, quotedFrom: 1, price: 1 }).row.quoted_from === r.row.quoted_from, 'a client-sent price is ignored');
ok(v({ ...home, samagri: false }).row.quoted_from === gp.packages.standard.price, 'without samagri quotes the base price');
ok(v({ ...home, preferredDate: null, panditDecides: true }).row.pandit_decides === true, '"Pandit Ji decides" needs no date');
ok(v({ ...home, preferredDate: TODAY }).row, 'today is an allowed date');
ok(v({ ...home, citySlug: null, cityName: 'Kota', state: 'Rajasthan' }).row.city_name === 'Kota', 'an unlisted city is accepted with a state');
const online = { ...home, mode: 'online', countrySlug: 'usa', cityName: 'New Jersey', citySlug: null, addressLine: null, locality: null, pincode: null };
r = v(online);
ok(r.row && r.row.country_slug === 'usa' && r.row.address_line === undefined, 'an online booking needs no address');
ok(v({ ...home, pujaSlug: 'other', otherPuja: 'Durga Saptashati Path', package: null }).row.puja_slug === 'other', '"Other puja" is accepted when named');
ok(v({ ...home, language: 'Klingon' }).row.language === 'Hindi', 'an unknown language falls back to Hindi');
ok(v({ ...home, timeSlot: 'midnight' }).row.time_slot === 'any', 'an unknown slot falls back to any');
ok(v({ ...home, notes: 'x'.repeat(2000) }).row.notes.length === 600, 'notes are capped');

// Refusals
ok(v({ ...home, pujaSlug: 'made-up' }).error?.field === 'puja', 'an unknown puja is refused');
ok(v({ ...home, package: 'gold' }).error?.field === 'package', 'an unknown package is refused');
ok(v({ ...home, mode: 'teleport' }).error?.field === 'mode', 'an unknown mode is refused');
ok(v({ ...home, preferredDate: '2026-12-01' }).error?.field === 'date', 'a past date is refused');
ok(v({ ...home, preferredDate: null }).error?.field === 'date', 'no date and no "Pandit decides" is refused');
ok(v({ ...home, preferredDate: 'tomorrow' }).error?.field === 'date', 'a malformed date is refused');
ok(v({ ...home, customerName: ' ' }).error?.field === 'name', 'a blank name is refused');
ok(v({ ...home, pincode: '012345' }).error?.field === 'pincode', 'a pincode starting with 0 is refused');
ok(v({ ...home, pincode: '30201' }).error?.field === 'pincode', 'a 5-digit pincode is refused');
ok(v({ ...home, locality: '' }).error?.field === 'locality', 'a missing locality is refused');
ok(v({ ...home, addressLine: '' }).error?.field === 'house', 'a missing house number is refused');
ok(v({ ...home, citySlug: null, cityName: 'Kota', state: '' }).error?.field === 'state', 'an unlisted city without a state is refused');
ok(v({ ...online, countrySlug: 'atlantis' }).error?.field === 'country', 'an unknown country is refused');
ok(v({ ...online, cityName: '' }).error?.field === 'abroadCity', 'online without a city is refused');
ok(v({ ...home, pujaSlug: 'other', otherPuja: 'ab' }).error?.field === 'otherPuja', '"Other puja" without a name is refused');
ok(v(null).error, 'an empty body is refused');

// Reference
const refs = new Set(Array.from({ length: 2000 }, newReference));
ok([...refs].every((x) => /^PJ-[A-HJ-NP-Z2-9]{6}$/.test(x)), 'references are PJ- plus 6 unambiguous characters');
ok(refs.size > 1990, 'references do not repeat');

// Catalogue sanity: what the website generated is what the server validates.
ok(CATALOG.pujas.length >= 10 && CATALOG.cities.length >= 10, 'the catalogue is populated');
ok(CATALOG.pujas.every((p) => ['basic', 'standard', 'premium'].every((k) => p.packages[k] && p.packages[k].price > 0)), 'every puja has three priced packages');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
