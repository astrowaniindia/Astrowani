/**
 * Hindi for text that scripts draw at runtime: the sign-in popup (aw/auth.js)
 * and the puja booking scripts (aw/puja-booking.js, aw/my-pujas.js).
 *
 * aw/make-hindi-pages.js translates static markup only. Text a script builds
 * after load reaches a /hi/ page in English, and script.js's runtime pass can
 * only swap a WHOLE text node, so a sentence with a value spliced into it
 * ("Standard package", "from ₹5,100") never matches anything.
 *
 * So these scripts ask T() for every string, with values as {placeholders}.
 * The Hindi lives in aw/ui-hindi-strings.json (the popup) and
 * aw/puja-hindi-strings.json (puja copy), and reaches the page through <lang>/_strings.js (window.ASTROWANI_LANG_STRINGS),
 * which aw/make-lang-pages.js writes from the same dictionary. On an English page
 * that table is absent, so T() returns the English unchanged.
 */

export const HI = document.documentElement.lang === 'hi';

export function T(en, vars) {
  // Any translated page (/hi/, /ta/ ...) carries its own table; English has none.
  const dict = typeof window !== 'undefined' ? window.ASTROWANI_LANG_STRINGS : null;
  let s = (dict && dict[en]) || en;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}

/** A date in the page's language: "Sat, 12 December 2026" or "शनि, 12 दिसंबर 2026". */
export function fmtDate(iso, opts) {
  return new Date(iso + 'T00:00').toLocaleDateString(HI ? 'hi-IN' : 'en-IN', opts);
}
