#!/usr/bin/env node
/**
 * Write the SEO head block into every page.
 *
 *   node aw/apply-seo.js            # apply
 *   node aw/apply-seo.js --check    # report what would change, write nothing
 *
 * ============================================================================
 * THE DOMAIN LIVES IN ONE PLACE: SITE_BASE, below.
 *
 * The site is served from a test path today and moves to its real domain at
 * launch. Every canonical, every og:url and every JSON-LD @id is built from
 * SITE_BASE, so the move is: change that one line, re-run this script, commit.
 * Nothing else in any of the 24 pages hard-codes a domain.
 *
 * That is the whole reason this is a script and not 24 hand-edited <head>
 * blocks. A canonical tag pointing at the wrong host is worse than no canonical
 * at all: it tells Google the real page lives somewhere else.
 * ============================================================================
 *
 * WHAT IT WRITES, and why each one is here (audited 2026-10-29, see
 * `MD files/SEO-Audit-new-website-2026-10-29.md`):
 *
 *   canonical: there was none on any page, and / and /index.html both
 *                  return 200, so Google had to guess which to index.
 *   description: 22 of 24 pages had none.
 *   og:* / twitter:*: none anywhere, so every WhatsApp share was a bare link.
 *   robots: only on the four pages that must NOT be indexed.
 *   theme-color, icons, manifest: none existed.
 *
 * IDEMPOTENT. Everything goes between SEO:START / SEO:END markers and is
 * replaced wholesale on each run, so running it twice changes nothing and
 * running it after editing this file updates every page.
 *
 * DESCRIPTIONS ARE INTERIM. They were written from each page's own H1 and lead
 * paragraph so they are accurate, but they are not keyword-researched. When the
 * keyword list arrives, edit them HERE and re-run: never in the HTML, or the
 * next run overwrites them.
 */

const { fitTitle } = require('./seo-title');
const { publicPath, isLegalPage } = require('./legal-paths');
const { cleanHref, cleanHtmlLinks } = require('./clean-urls');
const { LANGS, langOf, stripLang, byCode } = require('./languages');
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// CHANGE THIS ONE LINE AT LAUNCH, then re-run. No trailing slash.
const SITE_BASE = 'https://astrowani.com';
// ---------------------------------------------------------------------------

const SITE_NAME = 'Astrowani';
const LOCALE = 'en_IN';
const THEME = '#592A19';
const OG_DEFAULT = 'assets/og-default.jpg';

const ROOT = path.join(__dirname, '..');

/**
 * The public URL of a page file. index.html is the bare directory; the legal
 * pages answer at their old WordPress addresses (aw/legal-paths.js), which is
 * what their canonical, og:url, hreflang and JSON-LD must name: a canonical
 * pointing at /privacy-policy.html would tell Google the address the apps and
 * the store consoles use is a duplicate.
 */
function pageUrl(rel) {
  if (rel === 'index.html') return `${SITE_BASE}/`;
  if (langOf(rel) && stripLang(rel) === 'index.html') return `${SITE_BASE}/${langOf(rel)}/`;
  return `${SITE_BASE}/${publicPath(rel)}`;
}

/**
 * `desc` is the meta description. `noindex` keeps a page out of search while
 * still letting crawlers follow its links. `type` is og:type.
 *
 * NOINDEX, and why each one:
 *   wallet.html        per-user, behind a login, different for every visitor.
 *   chat.html/call.html  these are the LIVE CONSULTATION SCREENS, not landing
 *                      pages: their entire content is "Connecting… / Mute /
 *                      End". robots.txt used to claim the opposite and the
 *                      sitemap submitted them, so Google could serve a page
 *                      reading "Connecting…" for "chat with an astrologer".
 *                      The real landing page is consult.html.
 *   concept-hero.html  a leftover design experiment, reachable but unlinked.
 */
const PAGES = {
  'index.html': {
    title: 'Talk to Verified Astrologers Online | Astrowani',
    desc: "Chat, call or video with India's verified astrologers for love, career, marriage and family guidance: in your own language, available around the clock.",
  },
  'astrologer-registration.html': {
    title: 'Astrologer Registration: Join Astrowani',
    desc: 'Are you an astrologer? Register on Astrowani through the Astrowani Astrologer app on Google Play, complete your profile and start taking consultations.',
  },
  'about.html': {
    title: 'About Astrowani: Verified Astrologers Online',
    desc: 'Learn about Astrowani consultations, astrologer profiles, learning resources and support. Review how to choose a service and where to find our policies.',
  },
  'astrologers.html': {
    title: 'Ask an Astrologer: Verified Astrologers | Astrowani',
    desc: 'Browse every verified astrologer on Astrowani. Each one is reviewed before they can take consultations: filter by what you need help with.',
  },
  'blog.html': {
    title: 'Astrology Blog: Kundli, Doshas & Remedies | Astrowani',
    desc: 'Astrology articles from the Astrowani team: doshas, remedies, muhurats and everyday guidance, explained plainly and without scare tactics.',
  },
  'blog-post.html': {
    // aw/blog.js overwrites title, description, canonical and og:* per article
    // once the slug loads. This is only the fallback a crawler sees first.
    desc: 'Astrology articles from the Astrowani team: doshas, remedies, muhurats and everyday guidance, explained plainly.',
    type: 'article',
  },
  'book-call.html': {
    title: 'Talk to an Astrologer by Phone or Chat | Astrowani',
    desc: 'Book a consultation with a verified astrologer. Choose who you want to speak to, pick chat, call or video, and connect from the Astrowani app.',
  },
  'calculators.html': {
    title: 'Free Astrology Calculators & Kundli Tools | Astrowani',
    desc: "Free astrology calculators: instant, real calculations for the ones that don't need a full birth chart, and an honest note on the ones that do.",
  },
  'consult.html': {
    title: 'Astrology Consultation Online: Chat, Call or Video',
    desc: 'Chat, call or video with a verified astrologer on Astrowani. Pick someone available right now and start a one-to-one consultation.',
  },
  'courses.html': {
    title: 'Astrology Course Enquiries: Learning Options | Astrowani',
    desc: "Enquire about astrology, numerology and tarot learning options. Ask Astrowani about availability, instructors, syllabus, fees and schedules before enrolling.",
  },
  'free-services.html': {
    title: 'Free Kundli, Horoscope & Matching Tools | Astrowani',
    desc: 'Free astrology services on Astrowani: kundli, kundali matching and more. Try the quick versions free here, or get the full reading in the app.',
  },
  'horoscope.html': {
    title: 'Free Daily Horoscope by Zodiac Sign | Astrowani',
    desc: 'Daily, weekly, monthly and yearly horoscope for every zodiac sign: written for real life, not vague predictions.',
  },
  'marriage.html': {
    title: 'Online Kundli Matching for Marriage | Astrowani',
    desc: 'Kundali matching for marriage: traditional Ashtakoot Guna Milan, read and explained by a real astrologer rather than reduced to a compatibility score.',
  },
  'panchang.html': {
    title: "Today's Panchang & Online Muhurat | Astrowani",
    desc: "Today's Panchang: tithi, nakshatra, yoga, karana and the day's auspicious and inauspicious timings, updated every day.",
  },
  'delete-account.html': {
    desc: 'How to delete your Astrowani account and what happens to your data afterwards, for both the customer app and the astrologer app.',
  },
  'privacy-policy.html': {
    desc: 'How Astrowani collects, uses and protects your personal data, who it is shared with, and the choices you have over it.',
  },
  'terms-and-conditions.html': {
    desc: "The terms governing your use of Astrowani's apps, website and consultations, including payments, refunds and acceptable conduct.",
  },
  'refund-cancellation.html': {
    desc: "Astrowani's refund and cancellation policy for consultations, wallet recharges and Wani Shop orders, and how to raise a request.",
  },
  'safety-guidelines.html': {
    desc: 'Safety guidelines for everyone on Astrowani: what is expected, what is not allowed, and how to report a problem with a consultation.',
  },
  'child-safety.html': {
    title: 'Child Safety Standards and Reporting | Astrowani',
    desc: "Astrowani's child safety standards and zero-tolerance policy on child sexual abuse and exploitation, with reporting contacts.",
  },
  'report-vulnerability.html': {
    desc: 'Report a security vulnerability in Astrowani responsibly: what to send, where to send it, and what to expect back from us.',
  },
  // A 404 page must never be indexed, and must still let a crawler follow its
  // links out. The HTML alone is not the fix: nginx has to SERVE it with a 404
  // status. Today any missing URL returns 200, which is what makes every typo an
  // indexable page. See the audit, section 1.3.
  '404.html': { desc: 'That page is not here. Find astrologers, horoscopes and consultations on Astrowani.', noindex: true },
  'wallet.html': { desc: 'Your Astrowani wallet.', noindex: true },
  'chat.html': { desc: 'Astrowani consultation.', noindex: true },
  'call.html': { desc: 'Astrowani consultation.', noindex: true },
  'free-call.html': { desc: 'Your first call with a verified Astrowani astrologer is free: 7 minutes, in your browser, no app and no payment.', noindex: true },
  'concept-hero.html': { desc: 'Astrowani design concept.', noindex: true },
};

// The six service landing pages own their own title and description in
// aw/service-pages.js, next to the copy they describe. Folding them in here
// rather than repeating them is the point: two files claiming different titles
// for one page is exactly the drift this script exists to prevent.
for (const sp of require('./service-pages.js').PAGES) {
  PAGES[sp.file] = { title: sp.title, desc: sp.desc };
}

// The twelve calculator pages, same reasoning: their copy lives in
// aw/calculator-pages-content.js.
for (const cp of require('./calculator-pages-content.js').PAGES) {
  PAGES[cp.file] = { title: cp.title, desc: cp.desc };
}

// The 78 zodiac compatibility pages and their hub: aw/compatibility-pages-content.js.
{
  const cp = require('./compatibility-pages-content.js');
  for (const p of cp.PAIRS) PAGES[p.file] = { title: p.title, desc: p.desc };
  PAGES['compatibility.html'] = { title: cp.SHARED.hub.title, desc: cp.SHARED.hub.desc };
}

// The anonymised data report: aw/report-page.js. noindex until the owner
// approves publishing it (APPROVED in that file).
{
  const rp = require('./report-page.js');
  PAGES[rp.FILE] = { title: rp.TITLE[0], desc: rp.DESC, noindex: !rp.APPROVED };
}

// Book a Pandit (aw/puja-pages.js): the hub, puja, city, puja-in-city and
// country pages, plus the two booking screens. A city or country page is
// noindex until that city is switched live in aw/puja-content.js.
for (const pp of require('./puja-pages.js').PAGES) {
  PAGES[pp.file] = { title: pp.title, desc: pp.desc, noindex: !!pp.noindex };
}

// The twelve sign horoscope pages: aw/horoscope-pages-content.js.
for (const hp of require('./horoscope-pages-content.js').SIGNS) {
  PAGES[hp.file] = { title: hp.title, desc: hp.desc };
}

// ── The translated pages (/hi/, /ta/, /te/, /kn/, /ml/) ─────────────────────
//
// Every file under a language directory gets an entry mirroring its English
// one, so it is never the "page with no entry" this script exits over. Its
// TITLE AND DESCRIPTION COME FROM THE PAGE ITSELF, which aw/make-lang-pages.js
// has already written in that language: copying the English ones here would
// give a translated page an English title, the most visible thing in a search
// result.
const LANG_DIRS = LANGS.filter((l) => fs.existsSync(path.join(ROOT, l.code)));
for (const lang of LANG_DIRS) {
  for (const f of fs.readdirSync(path.join(ROOT, lang.code)).filter((x) => x.endsWith('.html'))) {
    // noindex IS mirrored: a page kept out of search in English must be kept
    // out in every language. (Before 2026-11-16 hi/404.html was indexable.)
    PAGES[`${lang.code}/${f}`] = { lang: lang.code, desc: null, noindex: !!(PAGES[f] && PAGES[f].noindex) };
  }
}
/** Every language the site actually has pages in, English first. */
const SITE_LANG_CODES = ['en', ...LANG_DIRS.map((l) => l.code)];

const START = '<!-- SEO:START: generated by aw/apply-seo.js. Do not edit here; edit that file and re-run. -->';
const END = '<!-- SEO:END -->';

/**
 * sameAs IS READ FROM script.js, NOT COPIED HERE.
 *
 * `ASTROWANI_SOCIAL_LINKS` in script.js is what the footer actually renders,
 * and it mirrors SOCIAL_LINKS in the customer app (src/config/api.js). A third
 * hand-maintained copy in this file would drift, and a sameAs pointing at an
 * account the site does not link to is worse than none: it tells Google two
 * entities are the same when nobody has checked that they are. So this parses
 * the real list and FAILS LOUDLY if it cannot find it, rather than silently
 * emitting an Organization with no profiles.
 *
 * (An earlier version of this comment said the site had no social profiles at
 * all. That was wrong: it greps the HTML for href=, and these icons are
 * injected by JS, so they are invisible to that check.)
 *
 * The address is likewise absent rather than guessed: LocalBusiness/PostalAddress
 * would be the stronger schema, but it needs ASTROWANIINDIA's registered address,
 * and publishing the wrong one is worse than publishing none.
 */
/** The social profile URLs the footer really links to, from script.js. */
function socialProfiles() {
  const fs2 = require('fs');
  const src = fs2.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const start = src.indexOf('const ASTROWANI_SOCIAL_LINKS');
  if (start < 0) throw new Error('ASTROWANI_SOCIAL_LINKS not found in script.js: sameAs would be wrong');
  const end = src.indexOf('];', start);
  const urls = [...src.slice(start, end).matchAll(/url:\s*'([^']+)'/g)].map((m) => m[1]);
  if (!urls.length) throw new Error('no urls parsed from ASTROWANI_SOCIAL_LINKS');
  return urls;
}

function orgGraph() {
  return {
    '@type': 'Organization',
    '@id': `${SITE_BASE}/#organization`,
    name: SITE_NAME,
    url: `${SITE_BASE}/`,
    logo: {
      '@type': 'ImageObject',
      '@id': `${SITE_BASE}/#logo`,
      url: `${SITE_BASE}/assets/logo.png`,
      width: 1024,
      height: 1024,
    },
    description: "Astrowani connects people with verified Indian astrologers for live one-to-one chat, voice and video consultations.",
    sameAs: socialProfiles(),
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: 'support@astrowani.com',
      areaServed: 'IN',
      availableLanguage: SITE_LANG_CODES,
    },
  };
}

/**
 * FAQPage, built by READING THE PAGE'S OWN VISIBLE FAQ BLOCK.
 *
 * This is not a convenience. Google's structured-data policy requires the
 * question and answer in the markup to be the ones a visitor actually sees;
 * schema carrying FAQs that are not on the page is a manual-action risk, not a
 * clever shortcut. Parsing what is rendered makes the two impossible to
 * diverge: edit the HTML and the schema follows, with no second list to
 * forget.
 *
 * Two shapes exist on this site and both are handled:
 *   homepage       <button class="faq-q">Q</button> … <div class="faq-a">A</div>
 *   service pages  <h3>Q</h3> followed by <p>A</p>, inside the FAQ band
 *
 * Returns null when a page has no FAQ block, which is correct: most do not.
 */
function faqGraph(file, html) {
  const strip = (s) => s
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const pairs = [];

  // Shape 1: the accordion.
  const qs = [...html.matchAll(/<button[^>]*class="[^"]*faq-q[^"]*"[^>]*>([\s\S]*?)<\/button>/gi)];
  const as = [...html.matchAll(/<div[^>]*class="[^"]*faq-a[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)];
  if (qs.length && qs.length === as.length) {
    for (let i = 0; i < qs.length; i++) pairs.push([strip(qs[i][1]), strip(as[i][1])]);
  }

  // Shape 2: h3 + p inside the generated FAQ band.
  if (!pairs.length) {
    for (const m of html.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>\s*<p[^>]*>([\s\S]*?)<\/p>/gi)) {
      const q = strip(m[1]);
      const a = strip(m[2]);
      // A heading that is not a question, or an empty answer, is not an FAQ.
      if (q.endsWith('?') && a.length > 20) pairs.push([q, a]);
    }
  }

  const usable = pairs.filter(([q, a]) => q && a);
  if (usable.length < 2) return null;

  return {
    '@type': 'FAQPage',
    '@id': `${pageUrl(file)}#faq`,
    mainEntity: usable.map(([q, a]) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
}

function siteGraph() {
  return {
    '@type': 'WebSite',
    '@id': `${SITE_BASE}/#website`,
    url: `${SITE_BASE}/`,
    name: SITE_NAME,
    // One WebSite entity, shared by every language through its fixed @id: so it
    // lists them all. Saying only 'en-IN' here while serving /hi/ describes the
    // site wrongly on every translated page.
    inLanguage: SITE_LANG_CODES.map((c) => (c === 'en' ? 'en-IN' : byCode(c).hreflang)),
    publisher: { '@id': `${SITE_BASE}/#organization` },
  };
}

/**
 * Build BreadcrumbList from the trail the page ALREADY SHOWS, rather than from a
 * hand-kept list here. Every inner page renders
 *   <div class="crumb"><a href="index.html">Home</a> · Marriage</div>
 * and Google requires the structured trail to match the visible one: inventing
 * a different trail is a structured-data violation, not a clever shortcut. If a
 * page has no visible crumb it gets no BreadcrumbList, which is correct.
 */
function crumbGraph(file, html) {
  if (file === 'index.html') return null;
  const m = html.match(/<div class="crumb"[^>]*>([\s\S]*?)<\/div>/i);
  if (!m) return null;
  // Keep each crumb's own href where it has one. "Legal" on the policy pages is
  // a LABEL, not a page: it has no link because no such page exists. Giving it
  // the current page's URL would put two list items on the same URL, which
  // Google can reject the whole rich result over. An entry with no href simply
  // gets no `item`, which is also what the spec says to do for the final crumb.
  const inner = m[1];
  const marked = inner.replace(
    /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_, href, text) => `\u0001${href}\u0002${text.replace(/<[^>]+>/g, '')}\u0001`,
  );
  const parts = marked
    .replace(/<[^>]+>/g, '')
    .split(/\s*(?:·|›|»)\s*/)
    .map((raw) => {
      const t = raw.trim();
      const link = t.match(/^\u0001([^\u0002]*)\u0002([\s\S]*)\u0001$/);
      return link
        ? { name: link[2].trim(), href: link[1].trim() }
        : { name: t.replace(/[\u0001\u0002]/g, '').trim(), href: null };
    })
    .filter((p) => p.name);
  if (parts.length < 2) return null;

  return {
    '@type': 'BreadcrumbList',
    '@id': `${pageUrl(file)}#breadcrumb`,
    itemListElement: parts.map((p, i) => {
      const node = { '@type': 'ListItem', position: i + 1, name: p.name };
      if (p.href) {
        node.item = cleanHref(new URL(p.href, `${SITE_BASE}/${file}`).href);
        if (node.item === `${SITE_BASE}/index.html`) node.item = `${SITE_BASE}/`;
      }
      return node;
    }),
  };
}

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The page title. `cfg.title` wins where it is set, otherwise the page keeps the
 * one already in its HTML.
 *
 * TITLES ARE KEYWORD-LED, not section-led. Eleven of them used to read
 * "<Section>: Astrowani" and were under 30 characters against a usable ~60,
 * which spends the strongest on-page signal on the brand name. They now lead
 * with the phrase a person actually types, from the keyword list supplied
 * 2026-10-29, and keep the brand as a suffix.
 */
function rawTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return SITE_NAME;
  return m[1].replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

/**
 * Google shows about 60 characters of a title and rewrites longer ones. When a
 * title only runs over because of the " | Astrowani" suffix, the suffix goes and
 * the searched-for words stay. (SEO audit 2026-11-16: 22 static pages, mostly the
 * calculators and their Hindi twins, were 61-69 characters.)
 */

function titleOf(html, cfg) {
  return fitTitle(cfg && cfg.title ? cfg.title : rawTitle(html));
}

/** The lead paragraph of a translated page, trimmed to a usable meta description. */
function leadDesc(html) {
  // The first REAL paragraph: a page can open with a placeholder that script
  // fills in later (Panchang's date line is "…" in the HTML), and a description
  // of "…" is worse than none. So anything under 40 characters is skipped.
  const text = (p) => p.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const header = (html.match(/<div class="page-header"[\s\S]*?<\/div>/i) || [''])[0];
  const paras = [...header.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi), ...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => text(m[1]));
  let t = paras.find((p) => p.length >= 40) || '';
  if (!t) return 'Astrowani';
  if (t.length > 160) t = `${t.slice(0, 157).replace(/\s+\S*$/, '')}…`;
  return t || 'Astrowani';
}

function block(file, cfg, html) {
  // index.html canonicalises to the bare directory, so / and /index.html agree
  // on one address rather than competing.
  const url = pageUrl(file);
  const lang = cfg.lang ? byCode(cfg.lang) : null;
  const up = lang ? '../' : '';
  // Every version of this page that actually EXISTS, English included. An
  // hreflang pointing at a 404 is worse than no hreflang: Google drops the
  // whole annotation for the set.
  const base = stripLang(file);
  const enUrl = pageUrl(base);
  const versions = LANG_DIRS
    .filter((l) => fs.existsSync(path.join(ROOT, l.code, base)))
    .map((l) => [l.hreflang, pageUrl(`${l.code}/${base}`)]);
  const title = titleOf(html, cfg);
  // A Hindi page has no hand-written description: its English one was stripped
  // with the rest of the SEO block, and copying the English text here would put
  // English under a Hindi title in the search result. Its own lead paragraph is
  // already Hindi and already says what the page is for, so that is used.
  const desc = cfg.desc || (lang ? leadDesc(html) : cfg.desc);
  const img = `${SITE_BASE}/${cfg.ogImage || OG_DEFAULT}`;
  const lines = [
    START,
    `<link rel="canonical" href="${url}">`,
    `<meta name="description" content="${esc(desc)}">`,
  ];
  if (cfg.noindex) lines.push('<meta name="robots" content="noindex, follow">');
  lines.push(
    `<meta name="theme-color" content="${THEME}">`,
    `<meta property="og:type" content="${cfg.type || 'website'}">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    `<meta property="og:locale" content="${lang ? lang.ogLocale : LOCALE}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${img}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(desc)}">`,
    `<meta name="twitter:image" content="${img}">`,
    `<link rel="icon" href="${up}assets/favicon-32.png?v=round" sizes="32x32">`,
    `<link rel="icon" href="${up}assets/favicon-16.png?v=round" sizes="16x16">`,
    `<link rel="apple-touch-icon" href="${up}assets/apple-touch-icon.png">`,
    `<link rel="manifest" href="${up}site.webmanifest">`,
  );

  // hreflang. BOTH versions must carry the FULL set including a self-reference,
  // or Google treats the annotation as unconfirmed and ignores it. x-default
  // points at English, which is what someone with no Hindi preference should get.
  if (versions.length) {
    lines.push(`<link rel="alternate" hreflang="en-IN" href="${enUrl}">`);
    for (const [hl, u] of versions) lines.push(`<link rel="alternate" hreflang="${hl}" href="${u}">`);
    lines.push(`<link rel="alternate" hreflang="x-default" href="${enUrl}">`);
    lines.push(langPrefScript());
  }

  // Structured data. One @graph rather than several separate blocks, so the
  // nodes can reference each other by @id: WebSite -> Organization, and the
  // breadcrumb alongside. There was none of this anywhere before.
  //
  // NOT emitted on the noindex pages: structured data for a page that must not
  // be indexed is pure noise.
  //
  // blog-post.html is also skipped, because aw/blog.js writes a real Article
  // graph for the loaded slug. Two Article-ish graphs on one page is worse than
  // one, and the per-article one is the accurate one.
  if (!cfg.noindex && file !== 'blog-post.html') {
    const graph = [orgGraph(), siteGraph()];
    const crumb = crumbGraph(file, html);
    if (crumb) graph.push(crumb);
    const faq = faqGraph(file, html);
    if (faq) graph.push(faq);
    lines.push(
      '<script type="application/ld+json">',
      JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }),
      '</script>',
    );
  }

  lines.push(END);
  return lines.join('\n');
}

/**
 * REMEMBER THE CHOSEN LANGUAGE. A visitor who picked a language in a menu
 * (script.js awSwitchLang saves it as localStorage 'aw-lang-pref') is sent to
 * that language's version of any page they open later, by this script.
 *
 * - It sits right after the hreflang links because those ARE the list of
 *   versions that exist: no link for a language, no redirect, so it can never
 *   lead to a 404. It runs in <head>, before anything paints: no flash.
 * - Only a choice made in a menu counts. Arriving on /ta/ from Google sets
 *   nothing, and crawlers have no storage, so search results are untouched.
 * - location.replace keeps the back button sane; the path is taken from the
 *   link and the query and #hash are kept.
 * - ?lang=keep opens a page as it is, for checking a specific version.
 */
function langPrefScript() {
  const map = Object.fromEntries(SITE_LANG_CODES.map((c) => [c, c === 'en' ? 'en-IN' : byCode(c).hreflang]));
  return `<script>try{var p=localStorage.getItem('aw-lang-pref'),c=(document.documentElement.lang||'en').slice(0,2).toLowerCase(),h=${JSON.stringify(map)}[p],l;`
    + `if(h&&p!==c&&!/[?&]lang=keep\\b/.test(location.search)&&(l=document.querySelector('link[rel="alternate"][hreflang="'+h+'"]'))){`
    + `var u=new URL(l.href);if(u.pathname!==location.pathname)location.replace(u.pathname+location.search+location.hash)}}catch(e){}</script>`;
}

const check = process.argv.includes('--check');
let changed = 0, skipped = [];

for (const [file, cfg] of Object.entries(PAGES)) {
  const p = path.join(ROOT, file);
  if (!fs.existsSync(p)) { skipped.push(file); continue; }
  const original = fs.readFileSync(p, 'utf8');
  let html = original;

  // Rewrite the <title> itself where PAGES sets one. Done BEFORE the block is
  // built so og:title and twitter:title pick up the same string: three places
  // claiming different titles for one page is its own problem.
  // fitTitle can shorten a Hindi title too, which has no cfg.title of its own.
  const fitted = titleOf(html, cfg);
  if (cfg.title || fitted !== rawTitle(html)) {
    const want = `<title>${fitted.replace(/&/g, '&amp;')}</title>`;
    if (/<title[^>]*>[\s\S]*?<\/title>/i.test(html)) {
      html = html.replace(/<title[^>]*>[\s\S]*?<\/title>/i, want);
    }
  }

  // The <base> for a page served at a folder-style address (aw/legal-paths.js).
  // It must be the FIRST thing in <head>: a stylesheet link parsed before it
  // would already have been resolved against the folder and fetched from the
  // wrong place. Removed from every other page, which is also what stops
  // make-lang-pages.js copying an English page's "/" base into /hi/.
  {
    const rel = file;
    // 404.html too: nginx shows it at whatever address was missing, at any depth.
    const served = isLegalPage(rel) || stripLang(rel) === '404.html';
    const dir = new URL(SITE_BASE).pathname.replace(/\/+$/, '');
    const want = served ? `<base href="${dir}/${langOf(rel) ? `${langOf(rel)}/` : ''}" data-aw-base>` : '';
    html = html.replace(/[ \t]*<base [^>]*data-aw-base>\r?\n?/i, '');
    if (want) {
      const nl = html.includes('\r\n') ? '\r\n' : '\n';
      html = html.replace(/<head>\r?\n?/i, `<head>${nl}${want}${nl}`);
    }
  }

  // Match the file's own line endings. git checks these files out with CRLF on
  // Windows, and a block written with LF makes every page differ on every run:
  // a 24-line diff per page, forever, for no actual change. Caught 2026-10-29
  // when a title-only edit reported 21 pages changed instead of 12.
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const fresh = block(file, cfg, html).split('\n').join(eol);

  const re = new RegExp(`${START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END}`);
  let next;
  if (re.test(html)) {
    next = html.replace(re, fresh);
  } else {
    // First run: drop it in straight after </title>, which every page has.
    if (!/<\/title>/i.test(html)) { skipped.push(`${file} (no <title>)`); continue; }
    next = html.replace(/<\/title>/i, `</title>\n${fresh}`);
    // The old 522 KB favicon line is superseded by the icons in the block.
    next = next.replace(/\n?<link rel="icon" href="assets\/logo\.png">/i, '');
  }

  // The generated block owns the description; remove legacy tags outside it.
  const blockStart = next.indexOf(START);
  const blockEnd = next.indexOf(END) + END.length;
  const stripDescription = (s) => s.replace(/<meta\b[^>]*name=["']description["'][^>]*>\r?\n?/gi, '');
  next = stripDescription(next.slice(0, blockStart)) + next.slice(blockStart, blockEnd) + stripDescription(next.slice(blockEnd));

  // Every page's own links name the clean address (aw/clean-urls.js). This is
  // the pass that reaches the hand-written pages, which no generator rebuilds.
  next = cleanHtmlLinks(next);

  if (next !== original) {
    changed++;
    if (!check) fs.writeFileSync(p, next);
    console.log(`${check ? 'would update' : 'updated'}  ${file}`);
  }
}

const missing = Object.keys(PAGES).filter((f) => !fs.existsSync(path.join(ROOT, f)));
const unlisted = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html') && !PAGES[f]);

console.log(`\n${check ? 'would change' : 'changed'}: ${changed} page(s)`);
if (missing.length) console.log('listed here but not on disk:', missing.join(', '));
// A page on disk with no entry here silently gets no canonical and no
// description: exactly the state this script exists to end. Fail loudly.
if (unlisted.length) {
  console.error('\nERROR: these pages exist but are not in PAGES, so they got nothing:');
  unlisted.forEach((f) => console.error('   ' + f));
  process.exit(1);
}
if (skipped.length) console.log('skipped:', skipped.join(', '));
console.log(`SITE_BASE = ${SITE_BASE}`);
