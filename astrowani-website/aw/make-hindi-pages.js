#!/usr/bin/env node
// Kept so existing instructions and habits still work: builds Hindi only.
// The real generator is aw/make-lang-pages.js, which handles every language.
process.argv.push('--lang', 'hi');
require('./make-lang-pages.js').main();
