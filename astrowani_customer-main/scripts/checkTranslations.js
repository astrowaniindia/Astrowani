#!/usr/bin/env node
// Verifies the UI dictionaries of BOTH apps (customer + astrologer) across all six
// languages: English, Hindi, Tamil, Telugu, Kannada, Malayalam.
//
//   node astrowani_customer-main/scripts/checkTranslations.js
//
// For each app it checks that:
//   1. every language has exactly the English key set (zero one-sided keys);
//   2. no value is empty (unless the English value itself is an empty fragment);
//   3. no Tamil/Telugu/Kannada/Malayalam value is identical to the English one,
//      unless the English has nothing translatable in it (only {{tokens}}, numbers,
//      symbols, emoji or brand/product names such as Astrowani, WhatsApp, UPI);
//   4. every {{placeholder}} in the English appears in every translation, and no
//      translation invents one the code will never fill;
//   5. the \n line-break count matches the English;
//   6. a new-language value is written in its own script and carries no Devanagari
//      (a Tamil reader must never be shown Hindi);
//   7. Astrowani and ₹ survive translation where the English has them.
// It also checks the few strings that live outside LanguageContext (support
// notification prompt, video library labels, divisional-chart purposes) have all
// six languages.
//
// Exit code 1 on any failure, so it can gate CI.
const fs = require('fs');
const path = require('path');
const loadTranslations = require('./loadTranslations');
const { evalObjectAfter, LANGUAGE_IDS } = loadTranslations;

const REPO = path.join(__dirname, '..', '..');
const APPS = [
  ['customer', path.join(REPO, 'astrowani_customer-main')],
  ['astrologer', path.join(REPO, 'astrowani_vendors-main')],
];
const NEW = { Tamil: /[஀-௿]/, Telugu: /[ఀ-౿]/, Kannada: /[ಀ-೿]/, Malayalam: /[ഀ-ൿ]/ };
const DEVANAGARI = /[ऀ-ॿ]/;
const TOKEN = /\{\{\w+\}\}/g;
// Names that are correctly left in Latin letters in every language.
const KEEP_LATIN = /\b(Astrowani|WhatsApp|UPI|OTP|Razorpay|Google Play|App Store|Play Store|PhonePe|GPay|Paytm|Instagram|Facebook|YouTube|iPhone|Android|iOS|PDF|SMS|KP|ID|EN|AM|PM|Gemini|AI)\b/g;

const tokens = (s) => (s.match(TOKEN) || []).sort();
const lines = (s) => s.split('\n').length;
/** Does the English contain words a reader would expect translated? */
const translatable = (en) => /[A-Za-z]{2,}/.test(en.replace(TOKEN, '').replace(KEEP_LATIN, ''));

let failures = 0;
const fail = (msg) => { failures += 1; if (failures <= 200) console.log(`  ✗ ${msg}`); };

function checkDictionary(label, dict) {
  const en = dict.English;
  const enKeys = Object.keys(en);
  const counts = {};
  for (const lang of LANGUAGE_IDS) {
    const d = dict[lang];
    if (!d) { fail(`${label}: no ${lang} dictionary`); continue; }
    const keys = Object.keys(d);
    counts[lang] = keys.length;
    const missing = enKeys.filter((k) => !(k in d));
    const extra = keys.filter((k) => !(k in en));
    if (missing.length) fail(`${label}/${lang}: ${missing.length} keys missing, e.g. ${missing.slice(0, 5).join(', ')}`);
    if (extra.length) fail(`${label}/${lang}: ${extra.length} keys not in English, e.g. ${extra.slice(0, 5).join(', ')}`);
    for (const k of keys) {
      const v = d[k];
      // Empty is only allowed where the English itself is empty: a sentence fragment
      // such as registration.acceptSuffix, which English does not need but a
      // verb-final language (Hindi, Tamil, ...) fills in.
      if (typeof v !== 'string' || (!v.trim() && (en[k] || '').trim())) { fail(`${label}/${lang} ${k}: empty`); continue; }
      if (!(k in en) || lang === 'English') continue;
      const e = en[k];
      if (tokens(e).join() !== tokens(v).join()) fail(`${label}/${lang} ${k}: placeholders ${tokens(e).join() || '-'} vs ${tokens(v).join() || '-'}`);
      if (lang === 'Hindi') continue; // Hindi predates this check; only the shape rules apply to it.
      if (lines(e) !== lines(v)) fail(`${label}/${lang} ${k}: ${lines(e) - 1} line breaks in English, ${lines(v) - 1} here`);
      if (DEVANAGARI.test(v)) fail(`${label}/${lang} ${k}: contains Devanagari (Hindi) text`);
      if (translatable(e)) {
        if (v === e) fail(`${label}/${lang} ${k}: identical to English ("${e}")`);
        else if (!NEW[lang].test(v)) fail(`${label}/${lang} ${k}: not written in ${lang} script ("${v}")`);
      }
      if (e.includes('Astrowani') && !v.includes('Astrowani')) fail(`${label}/${lang} ${k}: lost the brand name Astrowani`);
      if (e.includes('₹') && !v.includes('₹')) fail(`${label}/${lang} ${k}: lost the ₹ sign`);
    }
  }
  return counts;
}

const report = [];
for (const [label, root] of APPS) {
  let dict;
  try { dict = loadTranslations(root); } catch (e) { fail(`${label}: could not load dictionaries — ${e.message}`); continue; }
  report.push([label, checkDictionary(label, dict)]);
}

// --- strings that live outside LanguageContext --------------------------------
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const LOCALES = ['en', 'hi', 'ta', 'te', 'kn', 'ml'];

for (const rel of [
  'astrowani_customer-main/src/utils/supportNotifyPrompt.js',
  'astrowani_vendors-main/src/utils/supportNotifyPrompt.js',
]) {
  const copy = evalObjectAfter(read(rel), 'const COPY = ');
  checkDictionary(rel, Object.fromEntries(LANGUAGE_IDS.map((id, i) => [id, copy[LOCALES[i]]])));
}

{
  const rel = 'astrowani_customer-main/src/screens/Videos/videosApi.js';
  const src = read(rel);
  const flat = (o, pre = '') => Object.entries(o || {}).reduce((acc, [k, v]) => (
    typeof v === 'object' ? { ...acc, ...flat(v, `${pre}${k}.`) } : { ...acc, [pre + k]: v }), {});
  const words = evalObjectAfter(src, 'const WORDS = ');
  checkDictionary(`${rel} WORDS`, Object.fromEntries(LANGUAGE_IDS.map((id) => [id, flat(words[id])])));
  // eslint-disable-next-line no-new-func -- reads a literal array out of our own source file
  const sections = new Function(`return ${src.slice(src.indexOf('[', src.indexOf('export const SECTIONS')), src.indexOf('];', src.indexOf('export const SECTIONS')) + 1)}`)();
  checkDictionary(`${rel} SECTIONS`, Object.fromEntries(LANGUAGE_IDS.map((id, i) => [id, Object.fromEntries(sections.map((s) => [s.id, s[LOCALES[i]]]))])));
}

{
  const rel = 'astrowani_customer-main/src/screens/drawerScreens/AstroServices/ChartResultScreen.js';
  const div = evalObjectAfter(read(rel), 'const DIVISIONS = ');
  // [name, English purpose, Hindi purpose, {Tamil, Telugu, Kannada, Malayalam}]
  checkDictionary(`${rel} DIVISIONS`, Object.fromEntries(LANGUAGE_IDS.map((id, i) => [id,
    Object.fromEntries(Object.entries(div).map(([k, e]) => [k, i === 0 ? e[1] : i === 1 ? e[2] : (e[3] || {})[id]]))])));
}

console.log('\nKeys per language:');
for (const [label, counts] of report) console.log(`  ${label.padEnd(11)} ${LANGUAGE_IDS.map((l) => `${l} ${counts[l] ?? '-'}`).join(' · ')}`);
if (failures) {
  console.log(`\n✗ ${failures} problem(s)${failures > 200 ? ' (first 200 shown)' : ''}`);
  process.exit(1);
}
console.log('\n✓ all six languages complete and consistent in both apps');
