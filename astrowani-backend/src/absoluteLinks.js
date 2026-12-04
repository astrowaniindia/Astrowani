'use strict';

/**
 * Turn every relative <a href> in a server-rendered page into a full address.
 *
 * WHY (2026-12-04, SEO Guru issue I-008). The article and astrologer-profile
 * pages are served one folder deep (/blog/<slug>, /hi/blog/<slug>,
 * /astrologers/<slug>) from shells whose links are written relative to the site
 * root, and a <base href> points them back. Browsers and Googlebot honour <base>.
 * Many crawlers and scrapers do NOT: they resolve "safety-guidelines/" against
 * the page's own folder, land on /hi/blog/safety-guidelines/ (a 404 that carries
 * the same relative footer), and keep going — which is how analytics showed
 * landing pages like /hi/blog/safety-guidelines/term_conditions/astrologer-registration.html.
 * Writing the links out in full ends the chain for every client, whatever it
 * does with <base>. The <base> tag stays for the page's own CSS, scripts and the
 * links script.js builds at runtime.
 *
 * Only <a href> is rewritten, and only values that are genuinely relative:
 * full URLs, root paths, "//host", "#fragment", mailto:, tel:, javascript: and
 * data: are left exactly as they are. Anything new URL() cannot resolve is left
 * alone too, so this can never break a link that worked.
 */
const KEEP = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;

function absolutizeLinks(html, baseUrl) {
  if (!html || !baseUrl) return html;
  return html.replace(/(<a\b[^>]*?\shref=)(["'])([^"']*)\2/gi, (whole, pre, q, href) => {
    const value = href.trim();
    if (!value || KEEP.test(value)) return whole;
    try {
      return `${pre}${q}${new URL(value.replace(/&amp;/g, '&'), baseUrl).href.replace(/&/g, '&amp;')}${q}`;
    } catch (_) {
      return whole;
    }
  });
}

module.exports = { absolutizeLinks };
