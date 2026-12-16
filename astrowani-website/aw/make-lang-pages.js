#!/usr/bin/env node
/**
 * Generate the translated pages: /hi/, /ta/, /te/, /kn/, /ml/ (aw/languages.js).
 *
 *   node aw/make-lang-pages.js                # every language that has a dictionary
 *   node aw/make-lang-pages.js --lang ta      # one language (repeatable)
 *   node aw/make-lang-pages.js --check        # report, write nothing
 *   node aw/make-lang-pages.js --missing      # list untranslated strings, per page
 *
 * Until 2026-12-07 this was aw/make-hindi-pages.js and built Hindi only; that
 * name still works and runs Hindi alone. Everything below about Hindi applies
 * to every language: each has its own dictionary (aw/<strings>.json, keyed by
 * the EXACT English text) and its own directory.
 *
 * ============================================================================
 * WHY THIS EXISTS, AND WHY THE EXISTING TOGGLE WAS NOT ENOUGH.
 *
 * The old language button swapped `textContent` in place through
 * ASTROWANI_I18N_DICT. The URL never changed, so what Google fetched was
 * English: the translation only appeared after a click a crawler never makes,
 * and there was no hreflang. Measured 2026-10-29: that dictionary reached ~5%
 * of the visible text. A page generated from it would be 95% English, which is
 * worse than no page at all: Google sees a near-duplicate of the English one.
 *
 * So every translation is written, not derived.
 * ============================================================================
 *
 * HOW A PAGE IS BUILT. The English page is the source of truth for STRUCTURE;
 * only text is replaced. A layout change to marriage.html reaches every
 * language's marriage.html on the next run with no second edit.
 *
 * PATHS. Everything on these pages is relative, so a page one directory deeper
 * needs `../` on assets, stylesheets and scripts: but NOT on links to other
 * pages that exist in the same language: /ta/vastu.html linking to
 * `marriage.html` correctly resolves to /ta/marriage.html.
 *
 * A PAGE WITH TOO LITTLE TRANSLATION IS NOT BUILT. A half-translated page is the
 * one outcome worth avoiding, so `--missing` reports what is outstanding and the
 * build skips anything below MIN_COVERAGE rather than shipping a mixed page.
 * A page that was built before and has now dropped below it is DELETED, so a
 * stale copy can never outlive its English original's wording.
 */

const fs = require('fs');
const path = require('path');
const { cleanHtmlLinks } = require('./clean-urls');

const { LANGS } = require('./languages');
const { LEGAL_PATHS } = require('./legal-paths');
const LEGAL_ABS_RE = new RegExp(
  `href="/(${Object.values(LEGAL_PATHS).map((p) => p.replace(/[.]/g, '\\.')).join('|')})([?#][^"]*)?"`, 'g');

const ROOT = path.join(__dirname, '..');

const argv = process.argv.slice(2);
const check = argv.includes('--check');
const listMissing = argv.includes('--missing');
const onlyLangs = argv.flatMap((a, i) => (a === '--lang' && argv[i + 1] ? [argv[i + 1]] : []));

/**
 * Pages that get a translated version. Everything else stays English-only.
 * blog.html and blog-post.html are rendered by the backend (nginx proxies
 * them), which speaks English and Hindi only: so they are built for a
 * language only when its `dynamic` flag is set.
 */
const SERVER_RENDERED = new Set(['blog.html', 'blog-post.html']);
const PAGES = [
  'index.html', 'consult.html', 'astrologers.html', 'book-call.html',
  'kundli-reading.html', 'marriage.html', 'tarot-reading.html', 'numerology.html',
  'career-astrology.html', 'vastu.html', 'lal-kitab.html', 'palmistry.html', 'what-india-asks-an-astrologer.html',
  'horoscope.html', 'panchang.html', 'calculators.html', 'free-services.html',
  'courses.html', 'about.html', 'astrologer-registration.html', 'blog.html', 'blog-post.html',
  'privacy-policy.html', 'terms-and-conditions.html', 'refund-cancellation.html',
  'safety-guidelines.html', 'child-safety.html', 'delete-account.html',
  'report-vulnerability.html', '404.html',
  // The twelve sign horoscope pages (aw/horoscope-pages.js): the Hindi
  // versions are the "rashifal" pages.
  'aries-horoscope.html',
  'taurus-horoscope.html',
  'gemini-horoscope.html',
  'cancer-horoscope.html',
  'leo-horoscope.html',
  'virgo-horoscope.html',
  'libra-horoscope.html',
  'scorpio-horoscope.html',
  'sagittarius-horoscope.html',
  'capricorn-horoscope.html',
  'aquarius-horoscope.html',
  'pisces-horoscope.html',
  // The 78 zodiac compatibility pages and their hub (aw/compatibility-pages.js).
  'compatibility.html',
  ...require('./compatibility-pages-content.js').PAIRS.map((p) => p.file),
  // The twelve calculator pages (aw/calculator-pages.js).
  'love-calculator.html',
  'flames-calculator.html',
  'friendship-calculator.html',
  'name-compatibility-calculator.html',
  'numerology-calculator.html',
  'lo-shu-grid-calculator.html',
  'sun-sign-calculator.html',
  'moon-phase-calculator.html',
  'lucky-vehicle-number-calculator.html',
  'rising-sign-calculator.html',
  'rashi-calculator.html',
  'nakshatra-calculator.html',
  // Book a Pandit (aw/puja-pages.js): the hub, the puja pages, the booking pages and
  // Join as a Pandit. City and country pages are left out while they are noindex
  // (live: false): their city-specific copy has no translation yet. Puja copy is
  // translated for Hindi only (aw/puja-hindi-strings.json), so in the other
  // languages these fall below MIN_COVERAGE and are skipped, which is intended.
  ...require('./puja-pages.js').PAGES
    .filter((p) => !p.noindex || p.file === 'book-puja.html' || p.file === 'my-pujas.html' || p.file === 'account.html')
    .map((p) => p.file),
];

/**
 * A page is only written once this much of its text is translated. Below it the
 * page would be visibly half-English, which reads as broken and gives Google a
 * near-duplicate of the English page.
 */
const MIN_COVERAGE = 0.9;

/**
 * A backstop on the runtime table, not its main filter. Nothing script.js
 * injects is longer than this; a dictionary entry that long is article prose
 * that reached the runtime table by mistake.
 */
const RUNTIME_STRING_MAX = 400;

/**
 * Anything this short is a label, a button or a chip, so it ships whether or
 * not it also appears in some page's static markup.
 */
const RUNTIME_LABEL_MAX = 60;

// Tags whose contents are never text to translate.
const SKIP_TAGS = new Set(['script', 'style', 'svg', 'code', 'pre']);

// Attributes that hold human-readable text.
const TEXT_ATTRS = ['alt', 'title', 'placeholder', 'aria-label'];

/**
 * Split HTML into tags and text, tracking which element we are inside so the
 * contents of <script>, <style> and <svg> are never touched. Deliberately not a
 * parser: these pages are generated and consistent, and a parser would reformat
 * the markup it round-trips, producing a diff on every run.
 */
function walk(html, onText, onTag) {
  const re = /<\/?([a-zA-Z][\w-]*)\b[^>]*>|<!--[\s\S]*?-->/g;
  let last = 0;
  let skipDepth = 0;
  let m;
  const out = [];
  while ((m = re.exec(html)) !== null) {
    const text = html.slice(last, m.index);
    out.push(skipDepth === 0 ? onText(text) : text);
    const tag = m[0];
    const name = (m[1] || '').toLowerCase();
    if (m[1]) {
      if (tag.startsWith('</')) {
        if (SKIP_TAGS.has(name) && skipDepth > 0) skipDepth--;
      } else if (SKIP_TAGS.has(name) && !tag.endsWith('/>')) {
        skipDepth++;
      }
    }
    out.push(skipDepth === 0 || SKIP_TAGS.has(name) ? onTag(tag) : tag);
    last = re.lastIndex;
  }
  out.push(skipDepth === 0 ? onText(html.slice(last)) : html.slice(last));
  return out.join('');
}

/** Is this worth translating, or is it punctuation, a number, or whitespace? */
function translatable(s) {
  const t = s.trim();
  if (t.length < 2) return false;
  if (!/[A-Za-z]/.test(t)) return false;            // no Latin letters: nothing to translate
  if (t.startsWith('<!')) return false;             // <!doctype html> is not prose
  if (/^[\d\s.,:;!?()₹%+-]+$/.test(t)) return false; // numbers and punctuation
  return true;
}

/** Collect every translatable string on a page, in order, deduplicated. */
function collect(html) {
  const found = new Set();
  walk(
    html,
    (text) => {
      const t = text.trim();
      if (translatable(t)) found.add(t);
      return text;
    },
    (tag) => {
      for (const a of TEXT_ATTRS) {
        const m = tag.match(new RegExp(`\\b${a}="([^"]*)"`, 'i'));
        if (m && translatable(m[1])) found.add(m[1].trim());
      }
      return tag;
    },
  );
  return [...found];
}

/**
 * Rewrite relative paths for a page that now sits one directory deeper, and
 * point every page link at the version that will actually exist.
 *
 * `translated` is the set of pages this run will write, NOT what is on disk.
 * Asking the filesystem makes the output depend on build ORDER and on what a
 * previous run happened to leave behind: astrologers.html is built before
 * kundli-reading.html, so on a clean checkout it would link to the English
 * kundli page, and a page could never link to the Hindi version of ITSELF
 * because its own file is written after this runs. Both were measured.
 */
function reroot(html, translated, lang) {
  // Blog articles and Web Stories are rendered by the backend in English and
  // Hindi only. On a language without them, a relative `stories/...` would
  // resolve to /ta/stories/... and 404: send it to the English one instead.
  if (lang && !lang.dynamic) html = html.replace(/href="((?:stories|blog)\/)/g, 'href="../$1');
  return html
    // Legal links are root-absolute (aw/apply-legal-links.js says why), so the
    // folder rewrites below cannot reach them: send them to this language's copy.
    .replace(LEGAL_ABS_RE, (_, pub, rest = '') => `href="/${lang.code}/${pub}${rest}"`)
    // Page links, in the clean form (book-pandit, ./ for the home page) or the
    // old .html one. A page that exists in this language stays relative; any
    // other climbs to the English copy. Only names that ARE pages are touched.
    .replace(/href="(\.\/|[\w-]+(?:\.html)?)([?#][^"]*)?"/g, (tag, name, suffix = '') => {
      const file = name === './' ? 'index.html' : (name.endsWith('.html') ? name : `${name}.html`);
      if (!fs.existsSync(path.join(ROOT, file))) return tag;
      if (translated.has(file)) return `href="${name}${suffix}"`;
      return `href="../${name === './' ? '' : name}${suffix}"`;
    })
    .replace(/(["'(])(assets\/)/g, '$1../$2')
    // A srcset holds SEVERAL urls, and only the first one is preceded by a
    // quote: the rest follow a comma. Without this the Hindi pages pointed at
    // /hi/assets/... for every variant after the first, which 404s and silently
    // falls back to the full-size original.
    .replace(/(,\s*)(assets\/)/g, '$1../$2')
    .replace(/(["'(])(aw\/)/g, '$1../$2')
    // An inline <script type="module"> must import with './aw/...' (a bare 'aw/...'
    // is not a valid module specifier), and the rule above cannot see past the './'.
    // Without this the translated booking pages imported /hi/aw/... and stayed on Loading.
    .replace(/(["'])\.\/(aw\/)/g, '$1../$2')
    .replace(/(["'])(style\.css)/g, '$1../$2')
    .replace(/(["'])(script\.js)/g, '$1../$2')
    .replace(/(["'])(astrologers-data\.js)/g, '$1../$2')
    .replace(/(["'])(astro-engine\.js)/g, '$1../$2')
    .replace(/(["'])(site\.webmanifest)/g, '$1../$2');
}

function buildPage(html, dict) {
  let translated = 0;
  let total = 0;
  const out = walk(
    html,
    (text) => {
      const t = text.trim();
      if (!translatable(t)) return text;
      total++;
      const hi = dict[t];
      if (!hi) return text;
      translated++;
      return text.replace(t, hi);
    },
    (tag) => {
      let next = tag;
      for (const a of TEXT_ATTRS) {
        const re = new RegExp(`(\\b${a}=")([^"]*)(")`, 'i');
        const m = next.match(re);
        if (!m || !translatable(m[2])) continue;
        total++;
        const hi = dict[m[2].trim()];
        if (!hi) continue;
        translated++;
        next = next.replace(re, `$1${hi.replace(/"/g, '&quot;')}$3`);
      }
      return next;
    },
  );
  return { html: out, translated, total };
}

// ── run ─────────────────────────────────────────────────────────────────────

const { fitTitle } = require('./seo-title');

// Puja copy (aw/puja-hindi-strings.json) and the sign-in popup text
// (aw/ui-hindi-strings.json) have their own Hindi dictionaries. They only fill
// gaps: the main dictionary wins a clash. Keys that came from the puja one are
// remembered for the runtime filter below.
const pujaKeysByLang = new Map();
let pujaRuntimeLabels = null;
// The catalogue labels the puja scripts draw at runtime (puja, city, state, country,
// language and time-slot names) and every string literal in those scripts. Every
// other puja string already in a page's markup is translated there.
function pujaRuntime() {
  if (pujaRuntimeLabels) return pujaRuntimeLabels;
  const c = require('./puja-pages.js').catalog();
  pujaRuntimeLabels = new Set([
    ...c.pujas.map((x) => x.name), ...c.languages,
    ...c.slots.map((x) => x.label), ...c.countries.map((x) => x.name),
    ...c.cities.flatMap((x) => [x.name, x.state]),
    ...['puja-booking.js', 'puja-notify.js', 'my-pujas.js', 'account-page.js', 'pandit-join.js', '../script.js'].flatMap((file) =>
      [...fs.readFileSync(path.join(__dirname, file), 'utf8').matchAll(/'((?:[^'\\\n]|\\.)+)'|"((?:[^"\\\n]|\\.)+)"/g)].map((m) => m[1] || m[2])),
  ]);
  return pujaRuntimeLabels;
}
function addHindiExtras(lang, dict) {
  if (lang.code !== 'hi') return;
  const keys = new Set();
  for (const name of ['ui-hindi-strings.json', 'puja-hindi-strings.json']) {
    const file = path.join(__dirname, name);
    if (!fs.existsSync(file)) continue;
    for (const [en, tr] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
      if (en === '_README' || !tr || dict[en]) continue;
      dict[en] = tr;
      if (name === 'puja-hindi-strings.json') keys.add(en);
    }
  }
  pujaKeysByLang.set(lang.code, keys);
}

function loadDict(lang) {
  const file = path.join(__dirname, lang.strings);
  const dict = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  if (!dict) return null;
  delete dict._README;
  addHindiExtras(lang, dict);
  // apply-seo.js and the generators drop " | Astrowani" from a title that would
  // run past 60 characters (seo-title.js). The dictionary is keyed on the full
  // English title, so give each shortened title the same translation, or the
  // translated page would keep an English <title>.
  for (const [en, tr] of Object.entries(dict)) {
    if (!tr) { delete dict[en]; continue; }
    const short = fitTitle(en);
    if (short !== en && !dict[short]) dict[short] = fitTitle(tr);
  }
  return dict;
}

function buildLanguage(lang) {
  const dict = loadDict(lang);
  if (!dict) { console.log(`\n[${lang.code}] no aw/${lang.strings}: skipped`); return { built: 0, skipped: 0, missing: 0 }; }
  const DIR = path.join(ROOT, lang.code);
  const pages = PAGES.filter((p) => lang.dynamic || !SERVER_RENDERED.has(p));
  console.log(`\n[${lang.code}] ${lang.english}`);

  let built = 0;
  let skipped = 0;
  const missingAll = new Map();

  /**
   * PASS 1: decide which pages qualify, before writing any of them. The link
   * rewrite in pass 2 needs the whole set up front; see reroot().
   */
  const sources = new Map();
  const translated = new Set();
  for (const page of pages) {
    const src = path.join(ROOT, page);
    if (!fs.existsSync(src)) { console.log(`  (no ${page})`); continue; }
    // BAKED blocks (aw/bake-horoscopes.js) hold today's generated reading. They
    // are emptied here so a baked ENGLISH sentence is never copied into a
    // translated page or counted as untranslated; the bake step fills them.
    const html = fs.readFileSync(src, 'utf8').replace(/(<!-- BAKED:START -->)[\s\S]*?(<!-- BAKED:END -->)/g, '$1$2');
    const strings = collect(html);
    const missing = strings.filter((s) => !dict[s]);
    const coverage = strings.length ? (strings.length - missing.length) / strings.length : 1;
    sources.set(page, { html, missing, strings, coverage });
    if (coverage >= MIN_COVERAGE) translated.add(page);
  }

  if (!check && !listMissing && translated.size && !fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });

  // PASS 2: build.
  for (const [page, info] of sources) {
    const { html, missing, strings, coverage } = info;

    if (listMissing) {
      if (missing.length) missingAll.set(page, missing);
      continue;
    }

    const dest = path.join(DIR, page);
    if (!translated.has(page)) {
      skipped++;
      // A page built earlier whose English has since changed past the threshold
      // must not linger: it would be served, linked and put in the sitemap.
      if (fs.existsSync(dest) && !check) fs.unlinkSync(dest);
      continue;
    }

    const built1 = buildPage(html, dict);
    let out = reroot(built1.html, translated, lang);
    // Links created at runtime (nav dropdowns, cards, chips) cannot be rewritten
    // here, so script.js needs the set of pages that exist in this language. It
    // is emitted rather than hardcoded: a hardcoded copy goes stale the moment
    // another page is translated, and the staleness is silent.
    // …and a <script src> for the strings script.js INJECTS after load (nav
    // dropdowns, footer columns, category chips, calculator notes). Those never
    // pass through this generator, so without them the navigation on a fully
    // translated page is still English.
    //
    // It is one shared file per language, not inlined, and it holds only the
    // strings that can arrive at runtime. Measured for Hindi: inlining the whole
    // dictionary under a 70-char cap put 58 KB into EVERY page. A shared file is
    // fetched once and cached.
    out = out.replace(/<head>/i, () =>
      `<head>\n<script>window.ASTROWANI_LANG_PAGES=${JSON.stringify([...translated])};<\/script>`
      + `\n<script src="_strings.js"><\/script>`);
    // The page's own SEO block is written by apply-seo.js on the next run:
    // strip the English one so it cannot be left behind.
    out = out.replace(/<!-- SEO:START[\s\S]*?<!-- SEO:END -->\r?\n?/, '');
    // BOTH attributes. `lang` is what Google and screen readers read;
    // `data-lang` is what script.js reads.
    out = out.replace(/<html([^>]*)\blang="[^"]*"/i, `<html$1lang="${lang.code}" data-lang="${lang.code}"`);

    out = cleanHtmlLinks(out);
    if (!check) fs.writeFileSync(dest, out);
    built++;
  }
  // Pages of this language left over from an older page list.
  if (!check && !listMissing && fs.existsSync(DIR)) {
    for (const f of fs.readdirSync(DIR)) {
      if (f.endsWith('.html') && !translated.has(f)) fs.unlinkSync(path.join(DIR, f));
    }
  }

  // The strings script.js can only deliver at runtime. Written once, beside the
  // pages that load it.
  if (!check && !listMissing && built) {
    const inMarkup = new Set();
    for (const { strings } of sources.values()) for (const t of strings) inMarkup.add(t);
    // TWO rules, and the second alone is not enough. "Not in any page's markup"
    // looks like the exact definition of runtime-only, and it drops the whole
    // nav: "Services", "Login", "Free Kundli" are nav labels AND headings
    // somewhere. So: everything short (labels, buttons, chips), plus anything
    // that appears in no markup at all whatever its length.
    const runtime = Object.fromEntries(Object.entries(dict).filter(
      ([en, tr]) => tr && en.length <= RUNTIME_STRING_MAX
        && (en.length <= RUNTIME_LABEL_MAX || !inMarkup.has(en))
        // Puja copy already in a page's markup is translated there; only its catalogue
        // labels are needed again by the puja scripts. Without this the file grew by
        // 59 KB, mostly FAQ questions no script ever draws.
        && (!(pujaKeysByLang.get(lang.code) || new Set()).has(en) || !inMarkup.has(en) || pujaRuntime().has(en)),
    ));
    const body = `// GENERATED by aw/make-lang-pages.js: do not edit.\n`
      + `window.ASTROWANI_LANG_STRINGS=${JSON.stringify(runtime)};\n`;
    fs.writeFileSync(path.join(DIR, '_strings.js'), body);
    console.log(`  wrote  ${lang.code}/_strings.js: ${Object.keys(runtime).length} runtime strings, ${Math.round(body.length / 1024)} KB`);
  }

  let nMissing = 0;
  if (listMissing) {
    for (const [page, list] of missingAll) {
      console.log(`\n── ${lang.code}/${page}  (${list.length} missing) ──`);
      for (const s of list) { console.log(`  ${JSON.stringify(s)}`); nMissing++; }
    }
    console.log(`\n[${lang.code}] ${nMissing} untranslated string(s) across ${missingAll.size} page(s).`);
  } else {
    const below = [...sources].filter(([p]) => !translated.has(p))
      .map(([p, i]) => `${p} ${Math.round(i.coverage * 100)}%`);
    console.log(`  ${check ? 'would build' : 'built'} ${built} page(s), skipped ${skipped} below ${Math.round(MIN_COVERAGE * 100)}% coverage.`);
    if (below.length && below.length <= 12) console.log(`  skipped: ${below.join(', ')}`);
  }
  return { built, skipped, missing: nMissing };
}

function main() {
  let anyBuilt = 0;
  for (const lang of LANGS) {
    if (onlyLangs.length && !onlyLangs.includes(lang.code)) continue;
    anyBuilt += buildLanguage(lang).built;
  }
  if (!check && !listMissing && anyBuilt) console.log('\nNOW RUN: node aw/apply-seo.js   (the translated pages have no SEO block yet)');
}

/**
 * The page list and string collector, for aw/lang-todo.js: the translation
 * worklist must be built from EXACTLY the strings this generator looks up.
 */
function pagesFor(lang) {
  return PAGES.filter((p) => lang.dynamic || !SERVER_RENDERED.has(p));
}
function pageStrings(page) {
  const html = fs.readFileSync(path.join(ROOT, page), 'utf8').replace(/(<!-- BAKED:START -->)[\s\S]*?(<!-- BAKED:END -->)/g, '$1$2');
  return collect(html);
}
module.exports = { main, pagesFor, pageStrings, MIN_COVERAGE, RUNTIME_STRING_MAX };

if (require.main === module) main();
