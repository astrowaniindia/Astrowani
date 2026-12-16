/**
 * CLEAN PAGE ADDRESSES (owner, 2026-12-17): astrowani.com/book-pandit, never
 * /book-pandit.html. One rule, used by every build script that writes a page.
 *
 * The pages are still stored as .html files. nginx (vps-deployment/nginx/
 * astrowani-site.conf) serves /book-pandit from book-pandit.html and 301s the
 * old .html address to the clean one, so every link already out there (ads,
 * WhatsApp shares, Search Console, the apps) keeps working. This module makes
 * the site's OWN links name the clean address, so a click never costs a
 * redirect and Google is never pointed at an address that only redirects.
 *
 * What is NOT rewritten, on purpose:
 *   - the legal pages: they answer at their old WordPress folders
 *     (/privacy-policy/, aw/legal-paths.js); apply-legal-links.js writes those.
 *   - blog-post.html: the backend 301s its ?slug= / ?id= forms to /blog/<slug>.
 *   - stories/*.html: AMP Web Stories, plain files with their own addresses.
 *   - 404.html: served by nginx at whatever address was missing.
 *   - anything on another host, mailto:, tel:, javascript:, a bare #anchor.
 *
 * Idempotent: a clean link stays as it is, so running it twice changes nothing.
 */
const { LEGAL_PATHS } = require('./legal-paths');

const LEGAL = new Set(Object.keys(LEGAL_PATHS));
const KEEP = new Set(['blog-post.html', '404.html']);
const OUR_HOST = /^https?:\/\/(?:www\.)?astrowani\.com(?=\/|$)/i;

/** One href -> its clean form (or itself when it is not one of ours). */
function cleanHref(href) {
  if (typeof href !== 'string' || !href) return href;
  let host = '';
  let rest = href;
  const m = href.match(OUR_HOST);
  if (m) { host = m[0]; rest = href.slice(host.length); }
  else if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)) return href; // another host or scheme
  const cut = rest.search(/[?#]/);
  const pathPart = cut < 0 ? rest : rest.slice(0, cut);
  const tail = cut < 0 ? '' : rest.slice(cut);
  if (!/\.html$/i.test(pathPart)) return href;
  const segs = pathPart.split('/');
  const file = segs[segs.length - 1];
  if (LEGAL.has(file) || KEEP.has(file)) return href;
  if (segs.includes('stories') || segs.includes('aw')) return href;
  let clean;
  if (file === 'index.html') {
    clean = pathPart.slice(0, -'index.html'.length);
    // "index.html" alone becomes "./" (the folder this page is in); "" would be
    // this very page, which is not the same place on /hi/vastu.
    if (clean === '') clean = './';
  } else {
    clean = pathPart.slice(0, -'.html'.length);
  }
  return host + clean + tail;
}

/** Every href="..." in a page. Only the attribute value changes. */
function cleanHtmlLinks(html) {
  return html.replace(/(\shref=)(["'])([^"']*)\2/gi, (all, attr, q, value) => {
    const next = cleanHref(value);
    return next === value ? all : `${attr}${q}${next}${q}`;
  });
}

/** 'book-pandit.html' -> 'book-pandit'. The page name a clean href names. */
function pageFileForClean(name) {
  return /\.html$/i.test(name) ? name : `${name}.html`;
}

module.exports = { cleanHref, cleanHtmlLinks, pageFileForClean };
