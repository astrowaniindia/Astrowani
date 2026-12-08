#!/usr/bin/env node
/**
 * Point every link to a legal page at its OLD WORDPRESS ADDRESS.
 *
 *   node aw/apply-legal-links.js           # apply
 *   node aw/apply-legal-links.js --check   # report, write nothing (exit 1 if anything would change)
 *
 * The footer on every page links privacy-policy.html, terms-and-conditions.html
 * and so on. Those pages now answer at /privacy-policy/, /term_conditions/ …
 * (aw/legal-paths.js says why), and the .html form 301s there: so a link left
 * at the .html name costs every click a redirect, and Google reads an internal
 * link to a redirect as a weaker signal for the page it lands on.
 *
 * Links are ROOT-ABSOLUTE: "/privacy-policy/" on an English page,
 * "/hi/privacy-policy/" on a Hindi one (/ta/, /te/, /kn/, /ml/ likewise). They were relative ("privacy-policy/")
 * until 2026-12-08 and leaned on the page's <base href>; a crawler that ignores
 * <base> resolved them against the page's own folder, so from a legal page
 * (served one folder deep) or an /astrologers/<slug> profile it asked for
 * /astrologers/refund_cancellation/term_conditions/... and kept going, one
 * folder per click (seen in PostHog as endless 0-second bounces). A
 * root-absolute link means the same thing whatever the base, so the spiral
 * cannot start. A #fragment or ?query on the link is kept.
 *
 * Rewritten: href="<file>.html…" (the bare file name) and the old relative
 * href="<legal>/…". Absolute URLs are left alone: the ones inside the SEO block
 * belong to apply-seo.js, which rewrites that block wholesale anyway.
 * make-lang-pages.js maps "/<legal>/" to "/<lang>/<legal>/" when it copies a page.
 *
 * RUN ORDER: before make-lang-pages.js (the translated pages are copied from these)
 * and before apply-seo.js. Idempotent: a second run changes nothing.
 */
const fs = require('fs');
const path = require('path');
const { LEGAL_PATHS } = require('./legal-paths');

const ROOT = path.join(__dirname, '..');
const check = process.argv.includes('--check');

const files = [
  ...fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')),
  ...require('./languages').CODES.filter((c) => fs.existsSync(path.join(ROOT, c)))
    .flatMap((c) => fs.readdirSync(path.join(ROOT, c)).filter((f) => f.endsWith('.html')).map((f) => `${c}/${f}`)),
];

const names = Object.keys(LEGAL_PATHS).map((f) => f.replace(/[.]/g, '\\.')).join('|');
const re = new RegExp(`href="(${names})([?#][^"]*)?"`, 'g');
// The relative public form ("privacy-policy/") this script used to write.
const byPublic = Object.fromEntries(Object.entries(LEGAL_PATHS).map(([f, pub]) => [pub, f]));
const pubNames = Object.keys(byPublic).map((x) => x.replace(/[.]/g, '\\.')).join('|');
const reRel = new RegExp(`href="(${pubNames})([?#][^"]*)?"`, 'g');

let changed = 0;
let links = 0;
for (const rel of files) {
  const p = path.join(ROOT, rel);
  const before = fs.readFileSync(p, 'utf8');
  // A translated page links to its own language's copy: /hi/, /ta/, ...
  const prefix = rel.includes('/') ? `/${rel.split('/')[0]}/` : '/';
  const after = before
    .replace(re, (_, file, rest = '') => {
      links++;
      return `href="${prefix}${LEGAL_PATHS[file]}${rest}"`;
    })
    .replace(reRel, (_, pub, rest = '') => {
      links++;
      return `href="${prefix}${pub}${rest}"`;
    });
  if (after !== before) {
    changed++;
    if (!check) fs.writeFileSync(p, after);
  }
}
console.log(`${check ? 'would change' : 'changed'}: ${changed} page(s), ${links} link(s)`);
if (check && changed) process.exit(1);
