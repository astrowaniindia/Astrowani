/**
 * Hindi for the text the puja booking scripts draw at runtime
 * (aw/puja-booking.js, aw/my-pujas.js).
 *
 * aw/make-hindi-pages.js translates static markup only. Text a script builds
 * after load reaches a /hi/ page in English, and script.js's runtime pass can
 * only swap a WHOLE text node, so a sentence with a value spliced into it
 * ("Standard package", "from ₹5,100") never matches anything.
 *
 * So these scripts ask T() for every string, with values as {placeholders}.
 * The Hindi lives in aw/puja-hindi-strings.json like the rest of the puja copy,
 * and reaches the page through hi/_strings.js (window.ASTROWANI_HI_STRINGS),
 * which make-hindi-pages.js writes from the same dictionary. On an English page
 * that table is absent, so T() returns the English unchanged.
 */

export const HI = document.documentElement.lang === 'hi';

export function T(en, vars) {
  const dict = HI ? window.ASTROWANI_HI_STRINGS : null;
  let s = (dict && dict[en]) || en;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}

/** A date in the page's language: "Sat, 12 December 2026" or "शनि, 12 दिसंबर 2026". */
export function fmtDate(iso, opts) {
  return new Date(iso + 'T00:00').toLocaleDateString(HI ? 'hi-IN' : 'en-IN', opts);
}
