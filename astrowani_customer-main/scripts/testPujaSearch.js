// Checks the puja search (src/screens/Puja/pujaSearch.js) against the many ways people
// actually type a puja's name: misspellings, half words, Hinglish and Hindi.
// Run: node scripts/testPujaSearch.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(file) {
  // The app code is ES modules; turn the two exports into plain assignments to run it here.
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    .replace(/export const (\w+)/g, 'const $1 = exports.$1')
    .replace(/export function (\w+)/g, 'exports.$1 = function $1')
    .replace(/export default /, 'exports.default = ');
  const exports = {};
  vm.runInNewContext(src, { exports });
  return exports;
}

const { searchPujas } = load('src/screens/Puja/pujaSearch.js');
const fb = load('src/screens/Puja/pujaCatalogFallback.js').default;
const pujas = fb.pujas;
const textFor = (p) => [p.name, p.hi, p.category].filter(Boolean).join(' ');

const cases = [
  ['griha pravesh', 'griha-pravesh-puja'], ['grih parvesh', 'griha-pravesh-puja'], ['gruhapravesh', 'griha-pravesh-puja'],
  ['grah pravesh pooja', 'griha-pravesh-puja'], ['house warming', 'griha-pravesh-puja'], ['new home', 'griha-pravesh-puja'],
  ['grih', 'griha-pravesh-puja'], ['गृह प्रवेश', 'griha-pravesh-puja'],
  ['satyanarayan', 'satyanarayan-puja'], ['satynarayan', 'satyanarayan-puja'], ['satya narayan katha', 'satyanarayan-puja'],
  ['satyanarain', 'satyanarayan-puja'], ['सत्यनारायण', 'satyanarayan-puja'],
  ['rudrabhishek', 'rudrabhishek-puja'], ['rudrabhisek', 'rudrabhishek-puja'], ['rudra abhishek', 'rudrabhishek-puja'],
  ['rudrabishek', 'rudrabhishek-puja'], ['shiv puja', 'rudrabhishek-puja'],
  ['sunderkand', 'sunderkand-path'], ['sundarkand', 'sunderkand-path'], ['sunder khand', 'sunderkand-path'], ['bajrangbali', 'hanuman-puja'],
  ['mahamrityunjay', 'mahamrityunjay-jaap'], ['maha mrityunjaya jaap', 'mahamrityunjay-jaap'], ['mrityunjay', 'mahamrityunjay-jaap'],
  ['mahamritunjay', 'mahamrityunjay-jaap'], ['mrity', 'mahamrityunjay-jaap'],
  ['navgrah', 'navgrah-shanti-puja'], ['navagraha shanti', 'navgrah-shanti-puja'], ['nav grah', 'navgrah-shanti-puja'], ['shani', 'shani-puja'],
  ['kaal sarp', 'kaal-sarp-dosh-puja'], ['kalsarp dosh', 'kaal-sarp-dosh-puja'], ['kal sarp', 'kaal-sarp-dosh-puja'],
  ['mangal dosh', 'mangal-dosh-puja'], ['manglik', 'mangal-dosh-puja'], ['mangalik dosh', 'mangal-dosh-puja'],
  ['vivah', 'vivah-puja'], ['shadi', 'vivah-puja'], ['shaadi', 'vivah-puja'], ['marriage', 'vivah-puja'], ['wedding puja', 'vivah-puja'], ['mariage', 'vivah-puja'],
  ['mundan', 'mundan-sanskar'], ['first haircut', 'mundan-sanskar'], ['mundun', 'mundan-sanskar'],
  ['namkaran', 'namkaran-sanskar'], ['naamkaran', 'namkaran-sanskar'], ['baby name', 'namkaran-sanskar'], ['namkarn', 'namkaran-sanskar'],
  ['ganesh', 'ganesh-puja'], ['ganpati', 'ganesh-puja'], ['ganapathi', 'ganesh-puja'], ['vinayak', 'ganesh-puja'], ['ganesha pooja', 'ganesh-puja'],
  ['lakshmi', 'lakshmi-puja'], ['laxmi', 'lakshmi-puja'], ['laxmi pooja', 'lakshmi-puja'], ['diwali', 'diwali-puja'], ['lakshmii', 'lakshmi-puja'],
  ['vastu', 'vastu-shanti-puja'], ['vaastu shanti', 'vastu-shanti-puja'], ['vastu dosh', 'vastu-shanti-puja'], ['vasthu', 'vastu-shanti-puja'],
  // The further pujas (aw/puja-more.js).
  ['hanuman', 'hanuman-puja'], ['shani pooja', 'shani-puja'], ['sade sati', 'shani-puja'],
  ['tulsi vivah', 'tulsi-vivah'], ['tulasi vivha', 'tulsi-vivah'], ['pind dan', 'pind-daan'], ['pinddaan', 'pind-daan'],
  ['janmastami', 'krishna-janmashtami-puja'], ['ganesh chaturthi', 'ganesh-chaturthi-puja'], ['ganesh visarjan', 'ganesh-visarjan-puja'],
  ['durga saptsati', 'durga-saptashati-path'], ['rohini nakshtra', 'rohini-nakshatra-shanti-homa'], ['navratri', 'navratri-puja'],
  ['vishwakarma', 'vishwakarma-puja'], ['car puja', 'vehicle-puja'], ['new bike', 'vehicle-puja'], ['janeu', 'upanayan-sanskar'],
  ['marriage anniversary', 'marriage-anniversary-puja'], ['office opening', 'office-opening-puja'], ['bhumi pujan', 'bhoomi-puja'],
  ['narayan nagbali', 'narayan-nagbali-puja'], ['tehravi', 'teharavi-puja'], ['vat savitri', 'vat-savitri-puja'], ['kuber', 'kuber-puja'],
];

let fail = 0;
for (const [q, want] of cases) {
  const got = searchPujas(pujas, q, textFor).map((p) => p.slug);
  if (got[0] !== want) { fail++; console.log(`FAIL "${q}" -> ${got.slice(0, 3).join(', ') || '(nothing)'}  wanted ${want}`); }
}
// Nonsense must not match, and an empty query must return everything.
for (const q of ['xyzzy', 'qwerty', 'bitcoin']) {
  const got = searchPujas(pujas, q, textFor);
  if (got.length) { fail++; console.log(`FAIL "${q}" should find nothing, got ${got.map((p) => p.slug).join(', ')}`); }
}
if (searchPujas(pujas, '', textFor).length !== pujas.length) { fail++; console.log('FAIL empty query should list all'); }
if (searchPujas(pujas, 'pooja', textFor).length !== pujas.length) { fail++; console.log('FAIL "pooja" alone should list all'); }
const total = cases.length + 5;
console.log(`${total - fail}/${total} passed`);
process.exit(fail ? 1 : 0);
