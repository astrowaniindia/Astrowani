// Private, read-only D1 context. The caller checks sendProfile before calling.
// No report purchase, wallet operation or raw birth data in the model prompt.
const { createHash } = require('node:crypto');

const FOCUS = {
  chart: [],
  love: [5, 7, 'Venus'],
  marriage: [7, 'Venus', 'Jupiter'],
  job: [6, 10, 'Saturn', 'Sun'],
  family_general: [2, 4, 'Moon'],
  business_money: [2, 7, 10, 11, 'Mercury'],
};
const PLANETS = 'Ascendant Sun Moon Mars Mercury Jupiter Venus Saturn Rahu Ketu'.split(' ');
const SIGNS = 'Aries Taurus Gemini Cancer Leo Virgo Libra Scorpio Sagittarius Capricorn Aquarius Pisces'.split(' ');
const cache = new Map();
let retryAfter = 0;
const pad = value => String(value).padStart(2, '0');
const normal = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/gu, '').trim().toLowerCase();

function parseBirth(customer) {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(customer?.dob);
  const time = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/.exec(customer?.time_of_birth);
  const place = String(customer?.place_of_birth || '').split(',').map(s => s.trim());
  if (!date || !time || +time[1] > 23 || place.length > 3 ||
      place.some(s => !/^[\p{L}\p{M} .’'-]{2,70}$/u.test(s))) return;
  const [, year, month, day] = date;
  const local = Date.UTC(+year, month - 1, +day, +time[1], +time[2]);
  if (+year < 1900 || local > Date.now() || new Date(local).toISOString().slice(0, 10) !== date[0]) return;
  return { local, place, date: [day, month, year].join('/'), time: pad(time[1]) + ':' + time[2] };
}

// Resolve local wall time at birth, declining both skipped and ambiguous DST hours.
function birthOffset(local, timeZone) {
  if (!timeZone) return;
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  });
  const wall = instant => {
    const p = Object.fromEntries(fmt.formatToParts(instant).map(x => [x.type, x.value]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  const offsets = new Set([local - 86400000, local + 86400000].map(t => wall(t) - t));
  const matches = [...offsets].filter(ms => wall(local - ms) === local);
  if (matches.length === 1) return matches[0] / 3600000;
}

async function readJson(url, signal, headers) {
  const res = await fetch(url, { headers, signal, redirect: 'error' });
  // On quota exhaustion don't retry for every new customer. Cached readings
  // are still usable during this process-local cooldown.
  if (res.status === 429) retryAfter = Date.now() + 60000;
  if (!res.ok) throw new Error('Chart provider unavailable');
  return res.json();
}

async function resolveCity([city, region, country], signal) {
  // Saved profiles contain text only. Send only the city name to the same
  // geocoder as PlaceAutocomplete, disambiguating state/country locally.
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
  url.search = new URLSearchParams({ name: city, count: '50', language: 'en', format: 'json' });
  const { results } = await readJson(url, signal);
  const matches = (results || []).filter(r =>
    normal(r.name) === normal(city) && /^PPL/.test(r.feature_code) &&
    (!region || normal(region) === normal(r.admin1) || (!country && normal(region) === normal(r.country))) &&
    (!country || normal(country) === normal(r.country)) &&
    Number.isFinite(r.latitude) && Math.abs(r.latitude) <= 90 &&
    Number.isFinite(r.longitude) && Math.abs(r.longitude) <= 180);
  if (matches.length === 1) return matches[0];
}

// planet-details uses numeric keys alongside unrelated text and lucky items.
// Allow-list each field before crossing into model context.
function placements(data) {
  const rows = Array.isArray(data?.planets) ? data.planets :
    Object.entries(data || {}).filter(([k]) => /^\d+$/.test(k)).map(([, p]) => p);
  const facts = [];
  for (const row of rows) {
    const name = normal(row?.full_name || row?.name || row?.planet);
    const planet = PLANETS.find(p => p.toLowerCase() === name);
    if (!planet) continue;
    const sign = SIGNS.find(s => normal(row.zodiac || row.sign || row.rashi) === s.toLowerCase());
    const house = /^[1-9]$|^1[0-2]$/.test(row.house) ? Number(row.house) : undefined;
    if (!sign && !house) continue;
    if (facts.some(p => p.planet === planet)) return [];
    facts.push({ planet, sign, house });
  }
  return facts;
}

async function load(birth, key) {
  // Unlike a paid report this path needs one call, a shared cancellation
  // deadline including geocoding, and no provider error bodies in logs.
  const signal = AbortSignal.timeout(2000);
  const city = await resolveCity(birth.place, signal);
  if (!city) return [];
  const tz = birthOffset(birth.local, city.timezone);
  if (!Number.isFinite(tz)) return [];
  const url = new URL('/api/horoscope/planet-details', process.env.JYOTISHAM_API_BASE_URL || 'https://api.jyotishamastroapi.com');
  if (url.protocol !== 'https:') return [];
  url.search = new URLSearchParams({
    date: birth.date, time: birth.time, latitude: city.latitude, longitude: city.longitude, tz, lang: 'en',
  });
  const body = await readJson(url, signal, { key });
  return body.status === 200 ? placements(body.response) : [];
}

async function getKundliContext({ customer, topic, secondsLeft }) {
  const key = process.env.JYOTISHAM_API_KEY;
  if (!key || process.env.FREE_CHAT_KUNDLI === 'false' || !Object.hasOwn(FOCUS, topic)) return '';
  const birth = parseBirth(customer);
  if (!birth) return '';
  const id = createHash('sha256').update(JSON.stringify([customer.id, birth])).digest('hex');
  const now = Date.now();
  for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
  let entry = cache.get(id);
  if (!entry) {
    if (now < retryAfter || (secondsLeft != null && secondsLeft < 10)) return '';
    if (cache.size >= 512) cache.delete(cache.keys().next().value);
    entry = { expires: now + 15 * 60000, facts: load(birth, key).catch(() => []) };
    cache.set(id, entry);
  }
  const facts = await entry.facts;
  if (!facts.length) entry.expires = Math.min(entry.expires, now + 60000);
  const focus = FOCUS[topic];
  const selected = facts.filter(p => !focus.length || focus.includes(p.house) || focus.includes(p.planet));
  if (!selected.length) return '';
  return 'Customer natal D1 placements from Jyotisham: ' + JSON.stringify(selected) +
    '. Use at most one relevant placement for a traditional interpretation, unless asked for several. ' +
    'No dasha, transits, partner chart or timing supplied. Never infer another person’s actions or promise outcomes.';
}

module.exports = { getKundliContext };
