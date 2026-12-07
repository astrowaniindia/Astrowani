// ============================================================================
// Astrowani astro-engine.js: pure calculation functions, no DOM, no network.
//
// Everything in the "SUN-SIGN LEVEL" + "PANCHANG" sections below uses standard,
// published astronomical formulas (Meeus low-precision solar/lunar longitude,
// the NOAA/Meeus sunrise equation, the classic Ascendant formula from spherical
// trigonometry). These are genuinely computed, not canned text: but low-precision
// lunar/solar series are accurate to roughly 0.1-0.3 degrees, which is enough for
// a same-day tithi/nakshatra/rashi reading but NOT a substitute for a professional
// ephemeris when the real value sits within minutes of a boundary. Every page that
// uses these shows a disclaimer saying so.
//
// Numerology / name-based "calculators" (Love, Flames, Friendship, Name
// Compatibility, Lucky Vehicle Number, Lo Shu Grid) are classic deterministic
// formulas used for entertainment across the astrology-site genre: same inputs
// always give the same output, nothing random.
// ============================================================================

const ASTRO_ZODIAC = [
  { name: 'Aries',       symbol: '♈', from: [3, 21], to: [4, 19], element: 'Fire',  lord: 'Mars' },
  { name: 'Taurus',      symbol: '♉', from: [4, 20], to: [5, 20], element: 'Earth', lord: 'Venus' },
  { name: 'Gemini',      symbol: '♊', from: [5, 21], to: [6, 20], element: 'Air',   lord: 'Mercury' },
  { name: 'Cancer',      symbol: '♋', from: [6, 21], to: [7, 22], element: 'Water', lord: 'Moon' },
  { name: 'Leo',         symbol: '♌', from: [7, 23], to: [8, 22], element: 'Fire',  lord: 'Sun' },
  { name: 'Virgo',       symbol: '♍', from: [8, 23], to: [9, 22], element: 'Earth', lord: 'Mercury' },
  { name: 'Libra',       symbol: '♎', from: [9, 23], to: [10, 22], element: 'Air',   lord: 'Venus' },
  { name: 'Scorpio',     symbol: '♏', from: [10, 23], to: [11, 21], element: 'Water', lord: 'Mars' },
  { name: 'Sagittarius', symbol: '♐', from: [11, 22], to: [12, 21], element: 'Fire',  lord: 'Jupiter' },
  { name: 'Capricorn',   symbol: '♑', from: [12, 22], to: [1, 19], element: 'Earth', lord: 'Saturn' },
  { name: 'Aquarius',    symbol: '♒', from: [1, 20], to: [2, 18], element: 'Air',   lord: 'Saturn' },
  { name: 'Pisces',      symbol: '♓', from: [2, 19], to: [3, 20], element: 'Water', lord: 'Jupiter' },
];
const ASTRO_RASHI_NAMES = ['Mesha (Aries)', 'Vrishabha (Taurus)', 'Mithuna (Gemini)', 'Karka (Cancer)', 'Simha (Leo)', 'Kanya (Virgo)', 'Tula (Libra)', 'Vrischika (Scorpio)', 'Dhanu (Sagittarius)', 'Makara (Capricorn)', 'Kumbha (Aquarius)', 'Meena (Pisces)'];
const ASTRO_NAKSHATRAS = ['Ashwini', 'Bharani', 'Krittika', 'Rohini', 'Mrigashira', 'Ardra', 'Punarvasu', 'Pushya', 'Ashlesha', 'Magha', 'Purva Phalguni', 'Uttara Phalguni', 'Hasta', 'Chitra', 'Swati', 'Vishakha', 'Anuradha', 'Jyeshtha', 'Mula', 'Purva Ashadha', 'Uttara Ashadha', 'Shravana', 'Dhanishta', 'Shatabhisha', 'Purva Bhadrapada', 'Uttara Bhadrapada', 'Revati'];
const ASTRO_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ASTRO_WEEKDAY_LORDS = ['Sun (Ravi)', 'Moon (Chandra)', 'Mars (Mangal)', 'Mercury (Budh)', 'Jupiter (Guru)', 'Venus (Shukra)', 'Saturn (Shani)'];

function astroSunSign(month, day) {
  for (const z of ASTRO_ZODIAC) {
    const [fm, fd] = z.from, [tm, td] = z.to;
    if (fm === tm) { if (month === fm && day >= fd && day <= td) return z; }
    else if ((month === fm && day >= fd) || (month === tm && day <= td)) return z;
  }
  return ASTRO_ZODIAC[0];
}

// ---------- numerology ----------
function astroDigitSum(n) { let s = String(Math.abs(n)).split('').reduce((a, c) => a + (+c), 0); return s; }
function astroReduceToSingle(n, keepMaster = true) {
  while (n > 9) {
    if (keepMaster && (n === 11 || n === 22 || n === 33)) return n;
    n = astroDigitSum(n);
  }
  return n;
}
function astroLifePathNumber(dobStr) {
  const d = new Date(dobStr);
  if (isNaN(d)) return null;
  const digits = `${d.getDate()}${d.getMonth() + 1}${d.getFullYear()}`;
  const sum = digits.split('').reduce((a, c) => a + (+c), 0);
  return astroReduceToSingle(sum);
}
const ASTRO_LIFE_PATH_MEANINGS = {
  1: 'A natural leader: independent, driven and happiest carving your own path.',
  2: 'Diplomatic and intuitive: you thrive on partnership, balance and harmony.',
  3: 'Expressive and creative: communication and joy are your signature gifts.',
  4: 'Grounded and disciplined: you build things that last through steady effort.',
  5: 'Freedom-loving and adaptable: change and new experience keep you alive.',
  6: 'Nurturing and responsible: home, family and service matter most to you.',
  7: 'Introspective and analytical: you seek truth beneath the surface of things.',
  8: 'Ambitious and resourceful: material success and authority come naturally.',
  9: 'Compassionate and idealistic: you are here to give back more than you take.',
  11: 'Master Number 11: an intuitive visionary, here to inspire others.',
  22: 'Master Number 22: the master builder, able to turn big dreams into reality.',
  33: 'Master Number 33: the master teacher, guided by selfless compassion.',
};

function astroLoShuGrid(dobStr) {
  const d = new Date(dobStr);
  if (isNaN(d)) return null;
  const digits = `${d.getDate()}${d.getMonth() + 1}${d.getFullYear()}`.split('').map(Number).filter((n) => n > 0);
  const counts = {};
  digits.forEach((n) => { counts[n] = (counts[n] || 0) + 1; });
  // classic Lo Shu 3x3 magic-square position for each digit 1-9
  const positions = { 4: [0, 0], 9: [0, 1], 2: [0, 2], 3: [1, 0], 5: [1, 1], 7: [1, 2], 8: [2, 0], 1: [2, 1], 6: [2, 2] };
  const grid = [['', '', ''], ['', '', ''], ['', '', '']];
  for (let n = 1; n <= 9; n++) {
    const [r, c] = positions[n];
    if (counts[n]) grid[r][c] = String(n).repeat(counts[n]);
  }
  const missing = [];
  for (let n = 1; n <= 9; n++) if (!counts[n]) missing.push(n);
  return { grid, counts, missing };
}

// Chaldean numerology letter values (a classic alternative to Pythagorean, commonly
// used for name-compatibility style calculators).
const ASTRO_CHALDEAN = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 8, g: 3, h: 5, i: 1, j: 1, k: 2, l: 3, m: 4, n: 5, o: 7, p: 8, q: 1, r: 2, s: 3, t: 4, u: 6, v: 6, w: 6, x: 5, y: 1, z: 7 };
function astroNameNumber(name) {
  const sum = (name || '').toLowerCase().replace(/[^a-z]/g, '').split('').reduce((a, c) => a + (ASTRO_CHALDEAN[c] || 0), 0);
  return { raw: sum, reduced: astroReduceToSingle(sum) };
}

// ---------- name-pair "calculators" (deterministic, for entertainment, each a different classic formula) ----------
function astroLoveScore(name1, name2) {
  // classic "L-O-V-E" letter-counting percentage calculator
  const combined = ((name1 || '') + (name2 || '')).toLowerCase();
  const counts = { l: 0, o: 0, v: 0, e: 0 };
  for (const ch of combined) if (ch in counts) counts[ch]++;
  let a = String(counts.l) + String(counts.o), b = String(counts.v) + String(counts.e);
  // classic reduction loop used by the well-known FLAMES/LOVE calculators
  while (a.length > 2 || b.length > 2) {
    let next = '';
    const combo = a + b;
    for (let i = 0; i < combo.length - 1; i++) next += (+combo[i] + +combo[i + 1]) % 10;
    const half = Math.ceil(next.length / 2);
    a = next.slice(0, half); b = next.slice(half);
  }
  let pct = +(a + b);
  if (isNaN(pct) || pct > 100) pct = (astroNameNumber(name1).raw + astroNameNumber(name2).raw) % 101;
  pct = Math.max(1, Math.min(99, pct));
  return pct;
}
function astroFlames(name1, name2) {
  // the classic F-L-A-M-E-S elimination game
  const clean = (s) => (s || '').toLowerCase().replace(/[^a-z]/g, '').split('');
  let a = clean(name1), b = clean(name2);
  a.forEach((ch) => { const i = b.indexOf(ch); if (i > -1) { b.splice(i, 1); a[a.indexOf(ch)] = null; } });
  const common = a.filter((c) => c === null).length;
  let count = (clean(name1).length + clean(name2).length) - common * 2;
  if (count < 1) count = 1;
  const letters = ['F', 'L', 'A', 'M', 'E', 'S'];
  const labels = { F: 'Friends', L: 'Love', A: 'Affection', M: 'Marriage', E: 'Enemies', S: 'Siblings' };
  let pool = letters.slice();
  let idx = 0;
  while (pool.length > 1) {
    idx = (idx + count - 1) % pool.length;
    pool.splice(idx, 1);
    if (pool.length === 0) break;
  }
  const result = pool[0] || 'F';
  return { letter: result, label: labels[result] };
}
function astroFriendshipScore(name1, name2) {
  // a different deterministic hash so it never mirrors the love-score formula
  const s1 = astroNameNumber(name1).raw, s2 = astroNameNumber(name2).raw;
  const combined = (name1 || '').length * 7 + (name2 || '').length * 13 + s1 * 3 + s2 * 5;
  let pct = (combined * 17) % 100;
  pct = pct < 15 ? pct + 40 : pct; // keep friendship scores from reading as uniformly harsh
  return Math.max(1, Math.min(100, pct));
}
function astroNameCompatibility(name1, name2) {
  // Chaldean name-number harmony: distinct from the love/friendship formulas above
  const n1 = astroNameNumber(name1).reduced, n2 = astroNameNumber(name2).reduced;
  const diff = Math.abs(n1 - n2);
  const harmonyTable = [100, 88, 70, 55, 42, 65, 78, 90, 60]; // indexed by diff 0-8
  const pct = harmonyTable[Math.min(diff, 8)];
  return { n1, n2, pct };
}
function astroLuckyVehicleNumbers(dobStr) {
  const lp = astroLifePathNumber(dobStr);
  if (!lp) return null;
  const friendly = { 1: [1, 2, 9], 2: [2, 7, 9], 3: [3, 6, 9], 4: [4, 5, 8], 5: [4, 5, 6], 6: [3, 5, 6], 7: [2, 7, 9], 8: [4, 8, 9], 9: [1, 3, 9], 11: [1, 2, 9], 22: [4, 8, 9], 33: [3, 6, 9] };
  return { lifePath: lp, digits: friendly[lp] || [lp] };
}

// ---------- moon phase (astronomical, synodic month approximation) ----------
function astroJulianDay(date) {
  return date.getTime() / 86400000 + 2440587.5;
}
function astroMoonPhase(date) {
  const jd = astroJulianDay(date);
  const knownNewMoonJD = 2451550.1; // 2000-01-06 18:14 UTC, a known new moon
  const synodicMonth = 29.530588861;
  let days = (jd - knownNewMoonJD) % synodicMonth;
  if (days < 0) days += synodicMonth;
  const illum = (1 - Math.cos((2 * Math.PI * days) / synodicMonth)) / 2;
  const phases = [
    { max: 1.84566, name: 'New Moon', icon: '🌑' },
    { max: 5.53699, name: 'Waxing Crescent', icon: '🌒' },
    { max: 9.22831, name: 'First Quarter', icon: '🌓' },
    { max: 12.91963, name: 'Waxing Gibbous', icon: '🌔' },
    { max: 16.61096, name: 'Full Moon', icon: '🌕' },
    { max: 20.30228, name: 'Waning Gibbous', icon: '🌖' },
    { max: 23.99361, name: 'Last Quarter', icon: '🌗' },
    { max: 27.68493, name: 'Waning Crescent', icon: '🌘' },
    { max: synodicMonth + 1, name: 'New Moon', icon: '🌑' },
  ];
  const phase = phases.find((p) => days <= p.max);
  return { days: days.toFixed(1), illumination: Math.round(illum * 100), name: phase.name, icon: phase.icon };
}

// ---------- low-precision solar & lunar ecliptic longitude (Meeus-style, good to ~0.1-0.3 deg) ----------
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
function astroCenturiesSinceJ2000(jd) { return (jd - 2451545.0) / 36525; }

function astroSunLongitude(jd) {
  const T = astroCenturiesSinceJ2000(jd);
  const L0 = (280.46646 + 36000.76983 * T + 0.0003032 * T * T) % 360;
  const M = (357.52911 + 35999.05029 * T - 0.0001537 * T * T) % 360;
  const Mr = M * D2R;
  const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mr)
    + (0.019993 - 0.000101 * T) * Math.sin(2 * Mr)
    + 0.000289 * Math.sin(3 * Mr);
  let trueLong = (L0 + C) % 360;
  const omega = 125.04 - 1934.136 * T;
  const apparent = trueLong - 0.00569 - 0.00478 * Math.sin(omega * D2R);
  return ((apparent % 360) + 360) % 360;
}

function astroMoonLongitude(jd) {
  const T = astroCenturiesSinceJ2000(jd);
  const Lp = 218.3164591 + 481267.88134236 * T - 0.0013268 * T * T;
  const D = (297.8502042 + 445267.1115168 * T - 0.0016300 * T * T) * D2R;
  const M = (357.5291092 + 35999.0502909 * T - 0.0001536 * T * T) * D2R;
  const Mp = (134.9634114 + 477198.8676313 * T + 0.0089970 * T * T) * D2R;
  const F = (93.2720993 + 483202.0175273 * T - 0.0034029 * T * T) * D2R;
  let sumL = 6288774 * Math.sin(Mp) + 1274027 * Math.sin(2 * D - Mp) + 658314 * Math.sin(2 * D)
    + 213618 * Math.sin(2 * Mp) - 185116 * Math.sin(M) - 114332 * Math.sin(2 * F)
    + 58793 * Math.sin(2 * D - 2 * Mp) + 57066 * Math.sin(2 * D - M - Mp) + 53322 * Math.sin(2 * D + Mp)
    + 45758 * Math.sin(2 * D - M) - 40923 * Math.sin(M - Mp) - 34720 * Math.sin(D)
    - 30383 * Math.sin(M + Mp) + 15327 * Math.sin(2 * D - 2 * F) - 12528 * Math.sin(Mp + 2 * F)
    + 10980 * Math.sin(Mp - 2 * F);
  const trueLong = Lp + sumL / 1000000;
  return ((trueLong % 360) + 360) % 360;
}

// Lahiri ayanamsa, linear approximation around J2000 (~23.85 deg in 2000, drifting ~0.01397 deg/yr)
function astroLahiriAyanamsa(year) { return 23.856 + (year - 2000) * 0.013972; }

function astroSiderealLongitude(tropicalLong, year) {
  let s = tropicalLong - astroLahiriAyanamsa(year);
  return ((s % 360) + 360) % 360;
}

function astroTithi(date) {
  const jd = astroJulianDay(date);
  const sunLong = astroSunLongitude(jd), moonLong = astroMoonLongitude(jd);
  let diff = moonLong - sunLong; diff = ((diff % 360) + 360) % 360;
  const index = Math.floor(diff / 12); // 0-29
  const paksha = index < 15 ? 'Shukla Paksha (waxing)' : 'Krishna Paksha (waning)';
  const names = ['Pratipada', 'Dwitiya', 'Tritiya', 'Chaturthi', 'Panchami', 'Shashthi', 'Saptami', 'Ashtami', 'Navami', 'Dashami', 'Ekadashi', 'Dwadashi', 'Trayodashi', 'Chaturdashi'];
  const nameIdx = index % 15;
  const name = nameIdx === 14 ? (index < 15 ? 'Purnima (Full Moon)' : 'Amavasya (New Moon)') : names[nameIdx];
  return { index, name, paksha, diffDeg: diff };
}

function astroKarana(diffDeg) {
  const num = Math.floor(diffDeg / 6); // 0-59
  const movable = ['Bava', 'Balava', 'Kaulava', 'Taitila', 'Garaja', 'Vanija', 'Vishti (Bhadra)'];
  if (num === 0) return 'Kimstughna';
  if (num === 57) return 'Shakuni';
  if (num === 58) return 'Chatushpada';
  if (num === 59) return 'Naga';
  return movable[(num - 1) % 7];
}

function astroNakshatra(date, year) {
  const jd = astroJulianDay(date);
  const sidereal = astroSiderealLongitude(astroMoonLongitude(jd), year);
  const span = 360 / 27;
  const idx = Math.floor(sidereal / span);
  const pada = Math.floor((sidereal % span) / (span / 4)) + 1;
  return { name: ASTRO_NAKSHATRAS[idx], pada, index: idx };
}

function astroRashi(longitudeTropical, year) {
  const sidereal = astroSiderealLongitude(longitudeTropical, year);
  const idx = Math.floor(sidereal / 30);
  return { name: ASTRO_RASHI_NAMES[idx], index: idx };
}

// ---------- sunrise / sunset (Meeus / NOAA-style sunrise equation) ----------
function astroSunriseSunset(date, lat, lon, tzOffsetHours) {
  const jd = astroJulianDay(new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0)));
  const T = astroCenturiesSinceJ2000(jd);
  const L0 = (280.46646 + 36000.76983 * T) % 360;
  const sunLong = astroSunLongitude(jd);
  const epsilon = (23.4393 - 0.0130 * T) * D2R;
  const lambda = sunLong * D2R;
  const decl = Math.asin(Math.sin(epsilon) * Math.sin(lambda));
  const alpha = Math.atan2(Math.cos(epsilon) * Math.sin(lambda), Math.cos(lambda)) * R2D;
  let eot = 4 * (L0 - 0.0057183 - (((alpha % 360) + 360) % 360));
  eot = ((eot + 720) % 1440) - 720; // normalize into roughly [-20, 20] minutes
  const solarNoon = 12 - lon / 15 + tzOffsetHours - eot / 60;
  const latR = lat * D2R;
  const cosH = (Math.sin(-0.833 * D2R) - Math.sin(latR) * Math.sin(decl)) / (Math.cos(latR) * Math.cos(decl));
  const clamped = Math.max(-1, Math.min(1, cosH));
  const H = Math.acos(clamped) * R2D;
  const sunrise = solarNoon - H / 15;
  const sunset = solarNoon + H / 15;
  return { sunrise, sunset, solarNoon, declDeg: decl * R2D };
}
function astroHoursToClock(h) {
  h = ((h % 24) + 24) % 24;
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  const mm2 = mm === 60 ? 0 : mm;
  const hh2 = mm === 60 ? hh + 1 : hh;
  const period = hh2 >= 12 ? 'PM' : 'AM';
  let h12 = hh2 % 12; if (h12 === 0) h12 = 12;
  return `${h12}:${String(mm2).padStart(2, '0')} ${period}`;
}

// ---------- Rahu Kaal, Hora, Choghadiya, Shubh Muhurat (rule-based on sunrise/sunset + weekday) ----------
const ASTRO_RAHU_SEGMENT = [7, 1, 6, 4, 5, 3, 2]; // Sun..Sat, 0-indexed 8th-of-day segment
function astroRahuKaal(date, sunrise, sunset) {
  const dow = date.getDay();
  const seg = (sunset - sunrise) / 8;
  const start = sunrise + ASTRO_RAHU_SEGMENT[dow] * seg;
  return { start, end: start + seg };
}

const ASTRO_HORA_TABLE = {
  0: ['Sun', 'Venus', 'Mercury', 'Moon', 'Saturn', 'Jupiter', 'Mars'],
  1: ['Moon', 'Saturn', 'Jupiter', 'Mars', 'Sun', 'Venus', 'Mercury'],
  2: ['Mars', 'Sun', 'Venus', 'Mercury', 'Moon', 'Saturn', 'Jupiter'],
  3: ['Mercury', 'Moon', 'Saturn', 'Jupiter', 'Mars', 'Sun', 'Venus'],
  4: ['Jupiter', 'Mars', 'Sun', 'Venus', 'Mercury', 'Moon', 'Saturn'],
  5: ['Venus', 'Mercury', 'Moon', 'Saturn', 'Jupiter', 'Mars', 'Sun'],
  6: ['Saturn', 'Jupiter', 'Mars', 'Sun', 'Venus', 'Mercury', 'Moon'],
};
function astroHoraSequence(date, sunrise, sunset) {
  const dow = date.getDay();
  const order = ASTRO_HORA_TABLE[dow];
  const dayLen = (sunset - sunrise) / 12;
  const nightLen = (24 - (sunset - sunrise)) / 12;
  const horas = [];
  for (let i = 0; i < 12; i++) horas.push({ lord: order[i % 7], start: sunrise + i * dayLen, end: sunrise + (i + 1) * dayLen, period: 'Day' });
  for (let i = 0; i < 12; i++) horas.push({ lord: order[(12 + i) % 7], start: sunset + i * nightLen, end: sunset + (i + 1) * nightLen, period: 'Night' });
  return horas;
}

const ASTRO_CHOGHADIYA_ORDER = ['Udveg', 'Chal', 'Labh', 'Amrit', 'Kaal', 'Shubh', 'Rog'];
const ASTRO_CHOGHADIYA_QUALITY = { Udveg: 'Inauspicious', Chal: 'Neutral (good for travel)', Labh: 'Auspicious (good for gains)', Amrit: 'Most auspicious', Kaal: 'Inauspicious', Shubh: 'Auspicious', Rog: 'Inauspicious' };
const ASTRO_CHOGHADIYA_DAY_START = [0, 3, 6, 2, 5, 1, 4]; // Sun..Sat, index into ASTRO_CHOGHADIYA_ORDER
const ASTRO_CHOGHADIYA_NIGHT_START = [5, 1, 4, 0, 3, 6, 2];
function astroChoghadiyaSequence(date, sunrise, sunset) {
  const dow = date.getDay();
  const dayLen = (sunset - sunrise) / 8;
  const nightLen = (24 - (sunset - sunrise)) / 8;
  const day = [];
  for (let i = 0; i < 8; i++) {
    const name = ASTRO_CHOGHADIYA_ORDER[(ASTRO_CHOGHADIYA_DAY_START[dow] + i) % 7];
    day.push({ name, quality: ASTRO_CHOGHADIYA_QUALITY[name], start: sunrise + i * dayLen, end: sunrise + (i + 1) * dayLen });
  }
  const night = [];
  for (let i = 0; i < 8; i++) {
    const name = ASTRO_CHOGHADIYA_ORDER[(ASTRO_CHOGHADIYA_NIGHT_START[dow] + i) % 7];
    night.push({ name, quality: ASTRO_CHOGHADIYA_QUALITY[name], start: sunset + i * nightLen, end: sunset + (i + 1) * nightLen });
  }
  return { day, night };
}

function astroShubhMuhurat(sunrise, sunset) {
  const muhuratLen = (sunset - sunrise) / 15;
  const solarNoon = (sunrise + sunset) / 2;
  return { start: solarNoon - muhuratLen / 2, end: solarNoon + muhuratLen / 2 };
}

// ---------- Ascendant / Rising sign: real spherical-trig formula (no planetary ephemeris needed) ----------
function astroAscendant(date, timeStr, lat, lon, tzOffsetHours) {
  const [hh, mm] = (timeStr || '12:00').split(':').map(Number);
  // The birth time is a wall-clock time in `tzOffsetHours`, so build it with
  // Date.UTC and THEN apply the offset. This used `new Date(y, m, d, hh, mm)`,
  // which reads the time in the BROWSER's zone and is already UTC-adjusted:
  // subtracting the offset again put every Indian visitor's chart 5.5 hours
  // early (fixed 2026-11-16; it was only right for a browser set to UTC).
  const utcMs = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), hh || 0, mm || 0, 0) - tzOffsetHours * 3600000;
  const utcDate = new Date(utcMs);
  const jd = astroJulianDay(utcDate);
  const T = astroCenturiesSinceJ2000(jd);
  // Greenwich Mean Sidereal Time (deg)
  let gmst = 280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - (T * T * T) / 38710000;
  gmst = ((gmst % 360) + 360) % 360;
  const lst = ((gmst + lon) % 360 + 360) % 360; // local sidereal time in degrees
  const epsilon = (23.4393 - 0.0130 * T) * D2R;
  const ramc = lst * D2R;
  const latR = lat * D2R;
  // ASC = atan2(cos RAMC, -(sin RAMC cos ε + tan φ sin ε)). Both signs were
  // flipped here, which is the same angle plus 180°: the DESCENDANT. Checked
  // after the fix: at sunrise and sunset in Delhi the result sits within ~1° of
  // the Sun and of the point opposite it, as it must.
  const y = Math.cos(ramc);
  const x = -(Math.sin(ramc) * Math.cos(epsilon) + Math.tan(latR) * Math.sin(epsilon));
  let asc = Math.atan2(y, x) * R2D;
  asc = ((asc % 360) + 360) % 360;
  const sidereal = astroSiderealLongitude(asc, date.getFullYear());
  const signIdxTropical = Math.floor(asc / 30);
  const signIdxSidereal = Math.floor(sidereal / 30);
  return { tropicalDeg: asc, tropicalSign: ASTRO_ZODIAC[signIdxTropical].name, siderealDeg: sidereal, siderealSign: ASTRO_RASHI_NAMES[signIdxSidereal] };
}

// ---------- deterministic horoscope reading generator ----------
// Not pulled from a live content API (the app's own daily-horoscope feed isn't public):
// instead a seeded template generator: the same sign + the same day always produces the
// same reading, and it visibly changes sign-to-sign and day-to-day, without pretending to
// be real-time astrological computation the way the tithi/nakshatra tools above are.
function astroSeededRandom(seed) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  return function () { h += 0x6D2B79F5; let t = Math.imul(h ^ (h >>> 15), 1 | h); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const ASTRO_HOROSCOPE_FRAGMENTS = {
  love: ['a conversation brings you closer to someone who matters', 'patience with a loved one pays off quietly', 'single? a new connection could cross your path', 'an old bond deserves a kind word today', 'romance takes a backseat to self-care, and that is fine'],
  career: ['a pending task finally moves forward', 'a colleague notices your effort: use it', 'this is a good window to pitch a new idea', 'avoid rushing a decision at work today', 'steady, unglamorous effort is what pays off now'],
  money: ['an unexpected expense asks for discipline', 'a good day to review your savings plan', 'avoid lending money on impulse', 'a small gain arrives from an old source', 'budget before you spend on anything big'],
  health: ['your energy runs higher than usual, use it well', 'rest matters more than pushing through today', 'a short walk clears your head better than screen time', 'stay hydrated and keep meals simple', 'stress shows up physically, notice it early'],
  general: ['the stars favour a slower, more deliberate pace', 'trust your instincts over outside opinions today', 'something you have been avoiding is easier than it looks', 'a small shift in routine brings surprising clarity', 'today rewards patience more than ambition'],
};
function astroDayKey(date, period) {
  const y = date.getFullYear();
  if (period === 'yearly') return `${y}`;
  if (period === 'monthly') return `${y}-${date.getMonth() + 1}`;
  if (period === 'weekly') {
    const onejan = new Date(y, 0, 1);
    const week = Math.ceil(((date - onejan) / 86400000 + onejan.getDay() + 1) / 7);
    return `${y}-W${week}`;
  }
  return `${y}-${date.getMonth() + 1}-${date.getDate()}`;
}
// The same phrases in Hindi, INDEX FOR INDEX with the English above: the
// reading picks an index once and reads both lists with it, so a sign on a
// given date says the same thing in both languages. Keep the two in step.
const ASTRO_HOROSCOPE_FRAGMENTS_HI = {
  love: ['कोई बातचीत आपको किसी ख़ास व्यक्ति के करीब लाती है', 'किसी प्रियजन के साथ धैर्य चुपचाप फल देता है', 'अकेले हैं? कोई नया रिश्ता आपकी राह में आ सकता है', 'किसी पुराने रिश्ते को आज एक प्यार भरे शब्द की ज़रूरत है', 'रोमांस से अधिक अपनी देखभाल ज़रूरी है, और यह ठीक है'],
  career: ['कोई अटका हुआ काम आख़िरकार आगे बढ़ता है', 'कोई सहकर्मी आपकी मेहनत पर ध्यान देता है: इसका लाभ उठाएं', 'नया विचार रखने का यह अच्छा समय है', 'आज काम से जुड़ा कोई निर्णय जल्दबाज़ी में न लें', 'अभी लगातार, बिना दिखावे की मेहनत ही फल देती है'],
  money: ['कोई अचानक खर्च अनुशासन की मांग करता है', 'अपनी बचत योजना की समीक्षा के लिए अच्छा दिन है', 'आवेश में आकर पैसे उधार न दें', 'किसी पुराने स्रोत से छोटा लाभ मिलता है', 'कोई बड़ा खर्च करने से पहले बजट बना लें'],
  health: ['आपकी ऊर्जा सामान्य से अधिक है, इसका अच्छा उपयोग करें', 'आज खुद पर ज़ोर डालने से अधिक आराम ज़रूरी है', 'स्क्रीन से अधिक एक छोटी सैर आपका मन साफ़ करती है', 'पर्याप्त पानी पिएं और भोजन सादा रखें', 'तनाव शरीर पर दिखता है, इसे जल्दी पहचानें'],
  general: ['सितारे धीमी और सोची-समझी गति के पक्ष में हैं', 'आज दूसरों की राय से अधिक अपने अंतर्मन पर भरोसा करें', 'जिस काम को आप टाल रहे थे, वह दिखने से आसान है', 'दिनचर्या में छोटा-सा बदलाव अप्रत्याशित स्पष्टता लाता है', 'आज महत्वाकांक्षा से अधिक धैर्य का फल मिलता है'],
};
// The same phrases in Tamil, Telugu, Kannada and Malayalam: INDEX FOR INDEX
// with the English, exactly like the Hindi above. `join` builds the sentence
// from the five fragments in that language's own word order.
const ASTRO_HOROSCOPE_FRAGMENTS_L = {
  ta: {
    love: ['ஒரு உரையாடல் உங்களுக்கு முக்கியமான ஒருவருடன் நெருக்கத்தைக் கொண்டுவரும்', 'அன்புக்குரியவரிடம் காட்டும் பொறுமை அமைதியாகப் பலன் தரும்', 'தனியாக இருக்கிறீர்களா? ஒரு புதிய உறவு உங்கள் வழியில் வரலாம்', 'ஒரு பழைய உறவுக்கு இன்று ஒரு அன்பான வார்த்தை தேவை', 'காதலை விட உங்களைக் கவனித்துக்கொள்வது முக்கியம், அது சரிதான்'],
    career: ['நிலுவையில் இருந்த ஒரு வேலை இறுதியாக முன்னேறும்', 'ஒரு சக ஊழியர் உங்கள் உழைப்பைக் கவனிப்பார்: அதைப் பயன்படுத்துங்கள்', 'புதிய யோசனையை முன்வைக்க இது நல்ல நேரம்', 'இன்று வேலையில் எந்த முடிவையும் அவசரப்பட்டு எடுக்காதீர்கள்', 'இப்போது பலன் தருவது ஆடம்பரமில்லாத, நிலையான உழைப்புதான்'],
    money: ['எதிர்பாராத ஒரு செலவு கட்டுப்பாட்டைக் கேட்கும்', 'உங்கள் சேமிப்புத் திட்டத்தை மறுபரிசீலனை செய்ய நல்ல நாள்', 'உணர்ச்சிவசப்பட்டு பணம் கடன் கொடுக்காதீர்கள்', 'ஒரு பழைய வழியிலிருந்து சிறிய லாபம் வரும்', 'பெரிய செலவு செய்வதற்கு முன் பட்ஜெட் போடுங்கள்'],
    health: ['உங்கள் ஆற்றல் வழக்கத்தை விட அதிகமாக உள்ளது, அதை நன்றாகப் பயன்படுத்துங்கள்', 'இன்று உங்களை வருத்திக்கொள்வதை விட ஓய்வு முக்கியம்', 'திரையை விட ஒரு சிறு நடை உங்கள் மனதைத் தெளிவாக்கும்', 'போதுமான தண்ணீர் குடியுங்கள், உணவை எளிமையாக வைத்திருங்கள்', 'மன அழுத்தம் உடலில் தெரியும், அதை முன்கூட்டியே கவனியுங்கள்'],
    general: ['நட்சத்திரங்கள் மெதுவான, சிந்தித்த வேகத்தை ஆதரிக்கின்றன', 'இன்று பிறர் கருத்தை விட உங்கள் உள்ளுணர்வை நம்புங்கள்', 'நீங்கள் தவிர்த்து வந்த ஒன்று தோன்றுவதை விட எளிதானது', 'அன்றாட வழக்கத்தில் ஒரு சிறிய மாற்றம் எதிர்பாராத தெளிவைத் தரும்', 'இன்று லட்சியத்தை விட பொறுமைக்கே அதிக பலன்'],
    join: (f) => `${f('general')}. காதலில், ${f('love')}. வேலையில், ${f('career')}. பண விஷயத்தில், ${f('money')}. ஆரோக்கியத்திற்கு, ${f('health')}.`,
  },
  te: {
    love: ['ఒక సంభాషణ మీకు ముఖ్యమైన వ్యక్తికి దగ్గర చేస్తుంది', 'ప్రియమైనవారితో ఓర్పు నిశ్శబ్దంగా ఫలితమిస్తుంది', 'ఒంటరిగా ఉన్నారా? కొత్త బంధం మీ దారిలోకి రావచ్చు', 'ఒక పాత బంధానికి ఈ రోజు ఒక మంచి మాట అవసరం', 'ప్రేమ కంటే మీ సంరక్షణే ముఖ్యం, అది సరైనదే'],
    career: ['పెండింగ్‌లో ఉన్న పని చివరకు ముందుకు సాగుతుంది', 'ఒక సహోద్యోగి మీ కృషిని గమనిస్తారు: దాన్ని ఉపయోగించుకోండి', 'కొత్త ఆలోచనను ప్రతిపాదించడానికి ఇది మంచి సమయం', 'ఈ రోజు పనిలో ఏ నిర్ణయాన్నీ తొందరపడి తీసుకోకండి', 'ఇప్పుడు ఫలితమిచ్చేది ఆడంబరం లేని, స్థిరమైన కృషే'],
    money: ['అనుకోని ఖర్చు క్రమశిక్షణను కోరుతుంది', 'మీ పొదుపు ప్రణాళికను సమీక్షించడానికి మంచి రోజు', 'ఆవేశంలో డబ్బు అప్పుగా ఇవ్వకండి', 'పాత మార్గం నుంచి చిన్న లాభం వస్తుంది', 'పెద్ద ఖర్చు చేసే ముందు బడ్జెట్ వేసుకోండి'],
    health: ['మీ శక్తి సాధారణం కంటే ఎక్కువగా ఉంది, దాన్ని బాగా వాడుకోండి', 'ఈ రోజు శ్రమించడం కంటే విశ్రాంతి ముఖ్యం', 'స్క్రీన్ కంటే చిన్న నడక మీ మనసును తేలిక చేస్తుంది', 'తగినంత నీళ్లు తాగండి, భోజనం సాదాగా ఉంచండి', 'ఒత్తిడి శరీరంపై కనిపిస్తుంది, దాన్ని ముందే గుర్తించండి'],
    general: ['నక్షత్రాలు నెమ్మదైన, ఆలోచనాత్మక వేగానికి అనుకూలంగా ఉన్నాయి', 'ఈ రోజు ఇతరుల అభిప్రాయాల కంటే మీ అంతరాత్మను నమ్మండి', 'మీరు తప్పించుకుంటున్న పని కనిపించేంత కష్టం కాదు', 'దినచర్యలో చిన్న మార్పు అనుకోని స్పష్టతనిస్తుంది', 'ఈ రోజు ఆశయం కంటే ఓర్పుకే ఎక్కువ ఫలితం'],
    join: (f) => `${f('general')}. ప్రేమలో, ${f('love')}. పనిలో, ${f('career')}. డబ్బు విషయంలో, ${f('money')}. ఆరోగ్యానికి, ${f('health')}.`,
  },
  kn: {
    love: ['ಒಂದು ಮಾತುಕತೆ ನಿಮಗೆ ಮುಖ್ಯವಾದ ವ್ಯಕ್ತಿಗೆ ಹತ್ತಿರವಾಗಿಸುತ್ತದೆ', 'ಪ್ರೀತಿಪಾತ್ರರೊಂದಿಗಿನ ತಾಳ್ಮೆ ಮೌನವಾಗಿ ಫಲ ನೀಡುತ್ತದೆ', 'ಒಂಟಿಯಾಗಿದ್ದೀರಾ? ಹೊಸ ಸಂಬಂಧ ನಿಮ್ಮ ದಾರಿಗೆ ಬರಬಹುದು', 'ಹಳೆಯ ಸಂಬಂಧಕ್ಕೆ ಇಂದು ಒಂದು ಪ್ರೀತಿಯ ಮಾತು ಬೇಕು', 'ಪ್ರಣಯಕ್ಕಿಂತ ನಿಮ್ಮ ಆರೈಕೆ ಮುಖ್ಯ, ಅದು ಸರಿಯೇ'],
    career: ['ಬಾಕಿ ಇದ್ದ ಕೆಲಸ ಕೊನೆಗೂ ಮುಂದೆ ಸಾಗುತ್ತದೆ', 'ಸಹೋದ್ಯೋಗಿಯೊಬ್ಬರು ನಿಮ್ಮ ಶ್ರಮವನ್ನು ಗಮನಿಸುತ್ತಾರೆ: ಅದನ್ನು ಬಳಸಿಕೊಳ್ಳಿ', 'ಹೊಸ ಆಲೋಚನೆಯನ್ನು ಮುಂದಿಡಲು ಇದು ಒಳ್ಳೆಯ ಸಮಯ', 'ಇಂದು ಕೆಲಸದಲ್ಲಿ ಯಾವುದೇ ನಿರ್ಧಾರವನ್ನು ಆತುರದಲ್ಲಿ ತೆಗೆದುಕೊಳ್ಳಬೇಡಿ', 'ಈಗ ಫಲ ನೀಡುವುದು ಆಡಂಬರವಿಲ್ಲದ, ಸ್ಥಿರ ಶ್ರಮ'],
    money: ['ಅನಿರೀಕ್ಷಿತ ಖರ್ಚು ಶಿಸ್ತನ್ನು ಕೇಳುತ್ತದೆ', 'ನಿಮ್ಮ ಉಳಿತಾಯ ಯೋಜನೆಯನ್ನು ಪರಿಶೀಲಿಸಲು ಒಳ್ಳೆಯ ದಿನ', 'ಆವೇಶದಲ್ಲಿ ಹಣವನ್ನು ಸಾಲ ಕೊಡಬೇಡಿ', 'ಹಳೆಯ ಮೂಲದಿಂದ ಸಣ್ಣ ಲಾಭ ಬರುತ್ತದೆ', 'ದೊಡ್ಡ ಖರ್ಚು ಮಾಡುವ ಮೊದಲು ಬಜೆಟ್ ಮಾಡಿ'],
    health: ['ನಿಮ್ಮ ಶಕ್ತಿ ಸಾಮಾನ್ಯಕ್ಕಿಂತ ಹೆಚ್ಚಿದೆ, ಅದನ್ನು ಚೆನ್ನಾಗಿ ಬಳಸಿ', 'ಇಂದು ಒತ್ತಡ ಹಾಕಿಕೊಳ್ಳುವುದಕ್ಕಿಂತ ವಿಶ್ರಾಂತಿ ಮುಖ್ಯ', 'ಪರದೆಗಿಂತ ಒಂದು ಸಣ್ಣ ನಡಿಗೆ ನಿಮ್ಮ ಮನಸ್ಸನ್ನು ಹಗುರಾಗಿಸುತ್ತದೆ', 'ಸಾಕಷ್ಟು ನೀರು ಕುಡಿಯಿರಿ, ಊಟವನ್ನು ಸರಳವಾಗಿಡಿ', 'ಒತ್ತಡ ದೇಹದ ಮೇಲೆ ಕಾಣುತ್ತದೆ, ಅದನ್ನು ಬೇಗ ಗುರುತಿಸಿ'],
    general: ['ನಕ್ಷತ್ರಗಳು ನಿಧಾನವಾದ, ಯೋಚಿಸಿದ ವೇಗಕ್ಕೆ ಅನುಕೂಲವಾಗಿವೆ', 'ಇಂದು ಇತರರ ಅಭಿಪ್ರಾಯಕ್ಕಿಂತ ನಿಮ್ಮ ಅಂತಃಪ್ರಜ್ಞೆಯನ್ನು ನಂಬಿ', 'ನೀವು ತಪ್ಪಿಸುತ್ತಿದ್ದ ಕೆಲಸ ಕಾಣುವಷ್ಟು ಕಷ್ಟವಲ್ಲ', 'ದಿನಚರಿಯಲ್ಲಿ ಸಣ್ಣ ಬದಲಾವಣೆ ಅನಿರೀಕ್ಷಿತ ಸ್ಪಷ್ಟತೆ ತರುತ್ತದೆ', 'ಇಂದು ಮಹತ್ವಾಕಾಂಕ್ಷೆಗಿಂತ ತಾಳ್ಮೆಗೆ ಹೆಚ್ಚು ಫಲ'],
    join: (f) => `${f('general')}. ಪ್ರೀತಿಯಲ್ಲಿ, ${f('love')}. ಕೆಲಸದಲ್ಲಿ, ${f('career')}. ಹಣದ ವಿಷಯದಲ್ಲಿ, ${f('money')}. ಆರೋಗ್ಯಕ್ಕಾಗಿ, ${f('health')}.`,
  },
  ml: {
    love: ['ഒരു സംഭാഷണം നിങ്ങൾക്ക് പ്രധാനപ്പെട്ട ഒരാളിലേക്ക് അടുപ്പിക്കും', 'പ്രിയപ്പെട്ടവരോടുള്ള ക്ഷമ നിശ്ശബ്ദമായി ഫലം തരും', 'ഒറ്റയ്ക്കാണോ? ഒരു പുതിയ ബന്ധം നിങ്ങളുടെ വഴിയിൽ വന്നേക്കാം', 'ഒരു പഴയ ബന്ധത്തിന് ഇന്ന് ഒരു സ്നേഹവാക്ക് വേണം', 'പ്രണയത്തേക്കാൾ സ്വയം പരിചരണമാണ് പ്രധാനം, അത് ശരിയാണ്'],
    career: ['തീർപ്പാകാതെ കിടന്ന ഒരു ജോലി ഒടുവിൽ മുന്നോട്ട് നീങ്ങും', 'ഒരു സഹപ്രവർത്തകൻ നിങ്ങളുടെ പ്രയത്നം ശ്രദ്ധിക്കും: അത് പ്രയോജനപ്പെടുത്തൂ', 'പുതിയ ആശയം അവതരിപ്പിക്കാൻ ഇത് നല്ല സമയമാണ്', 'ഇന്ന് ജോലിയിൽ ഒരു തീരുമാനവും തിടുക്കത്തിൽ എടുക്കരുത്', 'ഇപ്പോൾ ഫലം തരുന്നത് ആഡംബരമില്ലാത്ത, സ്ഥിരമായ പ്രയത്നമാണ്'],
    money: ['അപ്രതീക്ഷിതമായ ഒരു ചെലവ് അച്ചടക്കം ആവശ്യപ്പെടും', 'നിങ്ങളുടെ സമ്പാദ്യ പദ്ധതി പുനഃപരിശോധിക്കാൻ നല്ല ദിവസം', 'ആവേശത്തിൽ പണം കടം കൊടുക്കരുത്', 'ഒരു പഴയ വഴിയിൽ നിന്ന് ചെറിയ നേട്ടം വരും', 'വലിയ ചെലവ് ചെയ്യും മുമ്പ് ബജറ്റ് തയ്യാറാക്കൂ'],
    health: ['നിങ്ങളുടെ ഊർജം പതിവിലും കൂടുതലാണ്, അത് നന്നായി ഉപയോഗിക്കൂ', 'ഇന്ന് സ്വയം ബുദ്ധിമുട്ടിക്കുന്നതിനേക്കാൾ വിശ്രമമാണ് പ്രധാനം', 'സ്ക്രീനിനേക്കാൾ ഒരു ചെറിയ നടത്തം മനസ്സിനെ തെളിയിക്കും', 'ആവശ്യത്തിന് വെള്ളം കുടിക്കൂ, ഭക്ഷണം ലളിതമാക്കൂ', 'സമ്മർദം ശരീരത്തിൽ കാണും, അത് നേരത്തെ ശ്രദ്ധിക്കൂ'],
    general: ['നക്ഷത്രങ്ങൾ സാവധാനത്തിലുള്ള, ആലോചിച്ചുള്ള വേഗതയെ അനുകൂലിക്കുന്നു', 'ഇന്ന് മറ്റുള്ളവരുടെ അഭിപ്രായത്തേക്കാൾ നിങ്ങളുടെ ഉൾവിളിയെ വിശ്വസിക്കൂ', 'നിങ്ങൾ ഒഴിവാക്കിക്കൊണ്ടിരുന്ന കാര്യം തോന്നുന്നത്ര പ്രയാസമല്ല', 'ദിനചര്യയിലെ ഒരു ചെറിയ മാറ്റം അപ്രതീക്ഷിത വ്യക്തത നൽകും', 'ഇന്ന് അഭിലാഷത്തേക്കാൾ ക്ഷമയ്ക്കാണ് കൂടുതൽ ഫലം'],
    join: (f) => `${f('general')}. പ്രണയത്തിൽ, ${f('love')}. ജോലിയിൽ, ${f('career')}. പണകാര്യത്തിൽ, ${f('money')}. ആരോഗ്യത്തിന്, ${f('health')}.`,
  },
};
function astroHoroscopeReading(signName, date, period, lang) {
  const key = `${signName}|${astroDayKey(date, period)}|${period}`;
  const rnd = astroSeededRandom(key);
  // The draw order (meters, then general, love, career, money, health) is what
  // makes a reading stable for a sign and date: do not reorder it.
  const meters = {
    love: Math.floor(40 + rnd() * 55),
    career: Math.floor(40 + rnd() * 55),
    health: Math.floor(40 + rnd() * 55),
    money: Math.floor(40 + rnd() * 55),
  };
  const idx = {};
  for (const k of ['general', 'love', 'career', 'money', 'health']) idx[k] = Math.floor(rnd() * ASTRO_HOROSCOPE_FRAGMENTS[k].length);
  if (lang === 'hi') {
    const f = (k) => ASTRO_HOROSCOPE_FRAGMENTS_HI[k][idx[k]];
    // `parts` is each fragment on its own, for the Web Stories (one slide each;
    // aw/horoscope-stories.js). `sentence` is unchanged.
    const parts = { general: f('general'), love: f('love'), career: f('career'), money: f('money'), health: f('health') };
    return { parts, sentence: `${f('general')}। प्रेम में, ${f('love')}। काम में, ${f('career')}। धन के मामले में, ${f('money')}। स्वास्थ्य के लिए, ${f('health')}।`, meters };
  }
  if (ASTRO_HOROSCOPE_FRAGMENTS_L[lang]) {
    const L = ASTRO_HOROSCOPE_FRAGMENTS_L[lang];
    const f = (k) => L[k][idx[k]];
    const parts = { general: f('general'), love: f('love'), career: f('career'), money: f('money'), health: f('health') };
    return { parts, sentence: L.join(f), meters };
  }
  const f = (k) => ASTRO_HOROSCOPE_FRAGMENTS[k][idx[k]];
  const sentence = `${f('general').replace(/^./, (c) => c.toUpperCase())}. In love, ${f('love')}. At work, ${f('career')}. On money, ${f('money')}. For health, ${f('health')}.`;
  const parts = { general: f('general'), love: f('love'), career: f('career'), money: f('money'), health: f('health') };
  return { sentence, meters, parts };
}

const ASTRO_CITIES = [
  { name: 'New Delhi', lat: 28.6139, lon: 77.2090 },
  { name: 'Mumbai', lat: 19.0760, lon: 72.8777 },
  { name: 'Kolkata', lat: 22.5726, lon: 88.3639 },
  { name: 'Chennai', lat: 13.0827, lon: 80.2707 },
  { name: 'Bengaluru', lat: 12.9716, lon: 77.5946 },
  { name: 'Hyderabad', lat: 17.3850, lon: 78.4867 },
  { name: 'Jaipur', lat: 26.9124, lon: 75.7873 },
  { name: 'Lucknow', lat: 26.8467, lon: 80.9462 },
  { name: 'Ahmedabad', lat: 23.0225, lon: 72.5714 },
  { name: 'Pune', lat: 18.5204, lon: 73.8567 },
  { name: 'Haridwar', lat: 29.9457, lon: 78.1642 },
  { name: 'Rishikesh', lat: 30.0869, lon: 78.2676 },
];
