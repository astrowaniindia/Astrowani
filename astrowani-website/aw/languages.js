/**
 * THE WEBSITE'S TRANSLATED LANGUAGES. One list, read by every build script.
 *
 * English is the source language and lives at the site root. Each language
 * here gets its own directory (/hi/, /ta/, ...) of pages generated from the
 * English ones by aw/make-lang-pages.js, using that language's dictionary.
 * The same six languages the customer app offers (LanguageContext.js).
 *
 *   code      directory name and <html lang>
 *   hreflang  what search engines are told
 *   ogLocale  og:locale
 *   native    the name shown in the language menu
 *   strings   the English -> language dictionary in aw/
 *   dynamic   true only for Hindi: the backend also renders blog articles,
 *             astrologer pages and Web Stories in it. The newer languages have
 *             STATIC pages only, so blog.html / blog-post.html are not built
 *             for them (those addresses are served by the backend in EN/HI).
 *
 * Who reads this: aw/make-lang-pages.js, aw/apply-seo.js,
 * aw/apply-legal-links.js, aw/version-images.js, aw/legal-paths.js. script.js
 * runs in the browser and keeps its own copy (SITE_LANGS) - keep them equal.
 * nginx and astrowani-backend/src/blogSitemap.js spell the codes out by hand.
 */
const LANGS = [
  { code: 'hi', hreflang: 'hi-IN', ogLocale: 'hi_IN', native: 'हिन्दी', english: 'Hindi', strings: 'hindi-strings.json', dynamic: true },
  { code: 'ta', hreflang: 'ta-IN', ogLocale: 'ta_IN', native: 'தமிழ்', english: 'Tamil', strings: 'strings-ta.json', dynamic: false },
  { code: 'te', hreflang: 'te-IN', ogLocale: 'te_IN', native: 'తెలుగు', english: 'Telugu', strings: 'strings-te.json', dynamic: false },
  { code: 'kn', hreflang: 'kn-IN', ogLocale: 'kn_IN', native: 'ಕನ್ನಡ', english: 'Kannada', strings: 'strings-kn.json', dynamic: false },
  { code: 'ml', hreflang: 'ml-IN', ogLocale: 'ml_IN', native: 'മലയാളം', english: 'Malayalam', strings: 'strings-ml.json', dynamic: false },
];

const CODES = LANGS.map((l) => l.code);

/** 'ta/vastu.html' -> 'ta'; 'vastu.html' -> null. */
function langOf(rel) {
  const m = String(rel).match(/^([a-z]{2})\//);
  return m && CODES.includes(m[1]) ? m[1] : null;
}

/** 'ta/vastu.html' -> 'vastu.html'. */
function stripLang(rel) {
  const l = langOf(rel);
  return l ? String(rel).slice(l.length + 1) : String(rel);
}

const byCode = (code) => LANGS.find((l) => l.code === code) || null;

module.exports = { LANGS, CODES, langOf, stripLang, byCode };
