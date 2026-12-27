// The app uses ESM, the test runner uses CommonJS. Load these standalone
// utilities on Node 18+ without temp paths or changing the app package type.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

module.exports = (file) => {
  const source = readFileSync(join(__dirname, '..', 'src', 'utils', file));
  return import('data:text/javascript;base64,' + source.toString('base64'));
};
