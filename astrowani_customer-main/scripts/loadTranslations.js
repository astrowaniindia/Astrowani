// Loads an app's UI dictionaries in plain Node, without Babel or React Native.
//
// LanguageContext.js is an ES module with JSX, so it cannot be require()d. Instead
// this cuts the `const translations = { ... }` literal out of the source (with a
// scanner that skips strings and comments, so a brace inside a string cannot cut
// it short), resolves the `Tamil: ta, ...` references against ./locales/*.js, and
// evaluates the result. Used by checkTranslations.js and checkSharedChatImageFiles.js.
//
// usage: require('./loadTranslations')(appRoot) -> { English: {...}, Hindi: {...}, Tamil: {...}, ... }
const fs = require('fs');
const path = require('path');

/** Index of the brace closing the one at `open`, skipping strings and comments. */
function matchBrace(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  throw new Error('unbalanced braces');
}

/** The first object literal after `marker` in `src`, evaluated with `scope` in scope. */
function evalObjectAfter(src, marker, scope = {}) {
  const at = src.indexOf(marker);
  if (at < 0) throw new Error(`marker not found: ${marker}`);
  const open = src.indexOf('{', at);
  const literal = src.slice(open, matchBrace(src, open) + 1);
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(scope), `return (${literal});`)(...Object.values(scope));
}

function loadLocale(file) {
  const src = fs.readFileSync(file, 'utf8');
  const decl = src.match(/const \w+ = \{/);
  if (!decl) throw new Error(`${file}: expected "const xx = {"`);
  return evalObjectAfter(src, decl[0]);
}

module.exports = function loadTranslations(appRoot) {
  const ctxDir = path.join(appRoot, 'src', 'context');
  const scope = {};
  for (const code of ['ta', 'te', 'kn', 'ml']) {
    scope[code] = loadLocale(path.join(ctxDir, 'locales', `${code}.js`));
  }
  const src = fs.readFileSync(path.join(ctxDir, 'LanguageContext.js'), 'utf8');
  return evalObjectAfter(src, 'const translations = ', scope);
};
module.exports.evalObjectAfter = evalObjectAfter;
module.exports.LANGUAGE_IDS = ['English', 'Hindi', 'Tamil', 'Telugu', 'Kannada', 'Malayalam'];
