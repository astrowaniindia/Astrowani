/**
 * The 167 further pujas (owner, 2026-12-15: "add all 168"; the 168th folder, "Online
 * E-Puja Service", is a service, not a puja). Their content lives in aw/puja-more/*.js,
 * one short entry each with its Hindi beside the English. This file turns those entries
 * into the same shape as PUJAS in aw/puja-content.js, which appends them, so every
 * generator downstream (the puja pages, both catalogues, the app's pujaDetails.js) sees
 * one list.
 *
 * Every entry here carries `more: true`. aw/puja-pages.js uses it to give these pujas a
 * page in LIVE cities only: 167 pujas x 19 not-yet-live cities would be ~3,200 noindex
 * "coming soon" pages, twice over with Hindi, saying nothing a single city page does not.
 *
 *   node aw/puja-more.js --sync-hindi   writes their Hindi into aw/puja-hindi-strings.json
 *                                       (existing keys win; idempotent)
 *   node aw/puja-more.js --check        exits 1 if that would change anything
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'puja-more');
const RAW = fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).sort()
  .flatMap((f) => require(path.join(DIR, f)));

const PUJAS = RAW.map((r) => ({
  slug: r.s,
  name: r.n,
  hi: r.hi,
  category: r.c,
  short: r.sh[0],
  about: [r.ab[0]],
  vidhi: r.v.map((x) => x[0]),
  includes: r.i.map((x) => x[0]),
  hours: r.h,
  faqs: r.f.map((x) => [x[0], x[2]]),
  more: true,
}));

// Names of the new categories in each language. Hindi goes to the dictionary; the
// other four go to the app (astrowani_customer-main/scripts/syncPujaDetails.js).
const CATEGORIES = {
  homa: ['Homa & Havan', 'होम और हवन', 'ஹோமம்', 'హోమాలు', 'ಹೋಮಗಳು', 'ഹോമങ്ങൾ'],
  devi: ['Devi Puja', 'देवी पूजा', 'தேவி பூஜை', 'దేవీ పూజ', 'ದೇವಿ ಪೂಜೆ', 'ദേവി പൂജ'],
  nakshatra: ['Nakshatra Shanti', 'नक्षत्र शांति', 'நட்சத்திர சாந்தி', 'నక్షత్ర శాంతి', 'ನಕ್ಷತ್ರ ಶಾಂತಿ', 'നക്ഷത്ര ശാന്തി'],
  pitru: ['Shradh & Pitru', 'श्राद्ध और पितृ', 'சிரார்த்தம்', 'శ్రాద్ధం', 'ಶ್ರಾದ್ಧ', 'ശ്രാദ്ധം'],
  business: ['Business & Wealth', 'व्यापार और धन', 'வியாபாரம்', 'వ్యాపారం', 'ವ್ಯಾಪಾರ', 'വ്യാപാരം'],
};

// [en, hi] for everything a puja page prints from an entry.
// The pages print text HTML-escaped, and the dictionary is keyed by what is in the markup,
// so a string with a quote or an ampersand goes in escaped (as "Home &amp; Vastu" does).
const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const LEAD = [' Performed with the full vidhi at your home by a verified pandit.', ' सत्यापित पंडित द्वारा आपके घर पर पूरी विधि से संपन्न।'];
function hindiPairs() {
  const out = [];
  for (const r of RAW) {
    out.push([r.n, r.hi], r.sh, r.ab, ...r.v, ...r.i);
    out.push([r.sh[0] + LEAD[0], r.sh[1] + LEAD[1]]); // the header lead on its page
    for (const f of r.f) out.push([f[0], f[1]], [f[2], f[3]]);
  }
  for (const v of Object.values(CATEGORIES)) out.push([v[0], v[1]]);
  return out.map(([en, hi]) => [escHtml(en), escHtml(hi)]);
}

module.exports = { PUJAS, RAW, CATEGORIES, hindiPairs };

if (require.main === module) {
  const check = process.argv.includes('--check');
  const FILE = path.join(__dirname, 'puja-hindi-strings.json');
  const text = fs.readFileSync(FILE, 'utf8');
  const dict = JSON.parse(text);
  const C = require('./puja-content.js');
  const core = C.PUJAS.filter((p) => !p.more);

  // The page templates ("X: book a pandit", "X in Jaipur: questions", the photo alts...)
  // are learnt from the 14 hand-translated pujas: a key that contains a core puja's name,
  // whose Hindi contains its Hindi name, is a template if it reads the same for at least
  // two of them once the names are taken out. Content sentences differ per puja and drop out.
  // Strings this file wrote on an earlier run are left out, or a sentence of new copy that
  // happens to name two core pujas would be learnt as a template.
  const own = new Set(hindiPairs().map((x) => x[0]));
  const ours = (en) => own.has(en) || RAW.some((r) => en.includes(r.n));
  const seen = new Map();
  for (const p of core) {
    for (const [en, hi] of Object.entries(dict)) {
      if (ours(en) || !en.includes(p.name) || !hi.includes(p.hi)) continue;
      const key = en.split(p.name).join('\u0000') + '\u0001' + hi.split(p.hi).join('\u0000');
      seen.set(key, (seen.get(key) || 0) + 1);
    }
  }
  const templates = [...seen].filter(([, n]) => n >= 2).map(([k]) => k.split('\u0001'));

  const add = {};
  const put = (en, hi) => { if (!(en in dict) && !(en in add)) add[en] = hi; };
  for (const [en, hi] of hindiPairs()) put(en, hi);
  for (const r of RAW) for (const [en, hi] of templates) put(en.split('\u0000').join(r.n), hi.split('\u0000').join(r.hi));
  // Durations aw/puja-pages.js prints (hoursText / durationText).
  const { durationParts } = require('./puja-pages.js');
  for (const r of RAW) {
    const [en, hi] = durationParts(r.h);
    put(`About ${en}`, `लगभग ${hi}`);
    put(`Takes about ${en}`, `लगभग ${hi} लगते हैं`);
  }

  const n = Object.keys(add).length;
  console.log(`${check ? 'would add' : 'added'} ${n} Hindi string(s) from ${RAW.length} pujas (${templates.length} page templates learnt)`);
  if (check) process.exit(n ? 1 : 0);
  if (!n) process.exit(0);
  // The file is CRLF with no final newline; keep it that way so the diff is only the new lines.
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const out = JSON.stringify({ ...dict, ...add }, null, 2).split('\n').join(eol);
  fs.writeFileSync(FILE, text.endsWith('\n') ? out + eol : out);
}
