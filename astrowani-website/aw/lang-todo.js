#!/usr/bin/env node
/**
 * Translation worklist for the website's languages (aw/languages.js).
 *
 *   node aw/lang-todo.js stats                     coverage of every language
 *   node aw/lang-todo.js next <lang> [chars]       print the next batch to translate
 *   node aw/lang-todo.js merge <lang> <file>       merge a translated batch
 *
 * THE SOURCE LIST IS aw/hindi-strings.json. Every English string the website
 * shows is already a key there (the Hindi pages build at 100%), so its keys are
 * exactly what each other language needs. A string's ID is its position in that
 * file, so IDs stay stable while the work goes on across many sessions.
 *
 * ORDER. Strings on the busiest pages first (home, consult, astrologers, the
 * navigation and footer), then the service pages, legal pages, horoscopes,
 * calculators and the 78 compatibility pages. A page is built once 90% of its
 * strings are translated (aw/make-lang-pages.js), so this order is what makes
 * the most-visited pages appear first.
 *
 * A BATCH is printed as `id|English` lines. The translation file is the same
 * shape, `id|translation`, one per line: no JSON escaping to get wrong. Merge
 * refuses the whole file if an id is unknown or a line is empty, and warns when
 * a number or the brand name in the English is missing from the translation.
 */
const fs = require('fs');
const path = require('path');
const { LANGS, byCode } = require('./languages');
const gen = require('./make-lang-pages.js');

const AW = __dirname;
const source = JSON.parse(fs.readFileSync(path.join(AW, 'hindi-strings.json'), 'utf8'));
const KEYS = Object.keys(source).filter((k) => k !== '_README');
const ID = new Map(KEYS.map((k, i) => [k, i]));

function loadLang(code) {
  const lang = byCode(code);
  if (!lang || code === 'hi') throw new Error(`not a target language: ${code}`);
  const file = path.join(AW, lang.strings);
  const dict = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {
    _README: `English -> ${lang.english} for the /${code}/ pages. aw/make-lang-pages.js looks each visible string up here by its EXACT English text. Work through it with aw/lang-todo.js. Keys mirror aw/hindi-strings.json.`,
  };
  return { lang, file, dict };
}

/** Every key, in the order it should be translated. */
function ordered(lang) {
  const seen = new Set();
  const out = [];
  const add = (k) => { if (ID.has(k) && !seen.has(k)) { seen.add(k); out.push(k); } };
  const pages = gen.pagesFor(lang);
  const inMarkup = new Set();
  const perPage = pages.map((p) => [p, gen.pageStrings(p)]);
  for (const [, ss] of perPage) ss.forEach((s) => inMarkup.add(s));
  // 1. the homepage, 2. strings only ever injected at runtime (nav, footer,
  // chips: on EVERY page), 3. every other page in the generator's own order.
  perPage[0][1].forEach(add);
  KEYS.filter((k) => !inMarkup.has(k) && k.length <= gen.RUNTIME_STRING_MAX).forEach(add);
  for (const [, ss] of perPage) ss.forEach(add);
  // 4. whatever is left (strings of the server-rendered blog pages, etc.).
  KEYS.forEach(add);
  return out;
}

const [cmd, code, arg] = process.argv.slice(2);

if (cmd === 'stats' || !cmd) {
  for (const lang of LANGS.filter((l) => l.code !== 'hi')) {
    const { dict } = loadLang(lang.code);
    const done = KEYS.filter((k) => dict[k]).length;
    const chars = KEYS.filter((k) => !dict[k]).reduce((a, k) => a + k.length, 0);
    console.log(`${lang.code} ${lang.english.padEnd(10)} ${String(done).padStart(4)}/${KEYS.length} strings  (${chars} English chars left)`);
  }
} else if (cmd === 'next') {
  const { lang, file, dict } = loadLang(code);
  // Strings with nothing to translate (zodiac glyphs, arrows, the brand name on
  // its own) are copied as they are, so they never come up in a batch.
  let auto = 0;
  for (const k of KEYS) {
    if (dict[k]) continue;
    const bare = k.replace(/&(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, '').replace(/Astrowani/g, '');
    if (!/[A-Za-z]/.test(bare)) { dict[k] = k; auto++; }
  }
  if (auto) {
    const out = { _README: dict._README };
    for (const k of KEYS) if (dict[k]) out[k] = dict[k];
    fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
    console.error(`# auto-filled ${auto} symbol-only strings`);
  }
  const budget = Number(arg) || 6000;
  let used = 0;
  const lines = [];
  for (const k of ordered(lang)) {
    if (dict[k]) continue;
    if (lines.length && used + k.length > budget) break;
    lines.push(`${ID.get(k)}|${k}`);
    used += k.length;
  }
  console.log(lines.join('\n'));
  console.error(`# ${lines.length} strings, ${used} chars, for ${lang.english}`);
} else if (cmd === 'merge') {
  const { lang, file, dict } = loadLang(code);
  const lines = fs.readFileSync(arg, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const add = {};
  const errors = [];
  const warnings = [];
  for (const line of lines) {
    const m = line.match(/^(\d+)\|(.*)$/);
    if (!m) { errors.push(`bad line: ${line.slice(0, 60)}`); continue; }
    const en = KEYS[Number(m[1])];
    let tr = m[2].trim();
    if (!en) { errors.push(`unknown id ${m[1]}`); continue; }
    if (!tr) { errors.push(`empty translation for ${m[1]}`); continue; }
    // The pages are HTML: a bare & or < in the text would be markup.
    tr = tr.replace(/&(?!(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    for (const n of en.match(/\d+/g) || []) if (!tr.includes(n)) warnings.push(`${m[1]}: number ${n} missing`);
    if (/Astrowani/.test(en) && !/Astrowani/.test(tr)) warnings.push(`${m[1]}: "Astrowani" missing`);
    add[en] = tr;
  }
  if (errors.length) { console.error(errors.join('\n')); console.error('NOTHING MERGED'); process.exit(1); }
  Object.assign(dict, add);
  // Written in the source file's key order, so diffs stay readable.
  const out = { _README: dict._README };
  for (const k of KEYS) if (dict[k]) out[k] = dict[k];
  fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`merged ${Object.keys(add).length} into ${path.basename(file)}; ${Object.keys(out).length - 1}/${KEYS.length} done`);
  if (warnings.length) console.log(`warnings:\n  ${warnings.join('\n  ')}`);
} else {
  console.error('usage: lang-todo.js stats | next <lang> [chars] | merge <lang> <file>');
  process.exit(1);
}
