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

// Misspelt Hindi and English, as pandits type them on the "Join as a Pandit" form
// (owner, 2026-12-15). The wanted puja must be in the first three results: that form
// shows every match, so it only has to be near the top, not first.
const nearTop = [
  ['सत्यनारायन', 'satyanarayan-puja'], ['सतयनारायण', 'satyanarayan-puja'], ['सत्यनारायण कथा', 'satyanarayan-puja'],
  ['ग्रह प्रवेश', 'griha-pravesh-puja'], ['ग्रहप्रवेश', 'griha-pravesh-puja'], ['गृहप्रवेस', 'griha-pravesh-puja'],
  ['गृह परवेश', 'griha-pravesh-puja'], ['रुद्राभिषेक', 'rudrabhishek-puja'], ['रूद्राभिषेक', 'rudrabhishek-puja'],
  ['रुद्राभिसेक', 'rudrabhishek-puja'], ['रुद्र अभिषेक', 'rudrabhishek-puja'], ['महामृत्युंजय', 'mahamrityunjay-jaap'],
  ['महामृत्युंजय जाप', 'mahamrityunjay-jaap'], ['महा मृतयुंजय', 'mahamrityunjay-jaap'], ['मृत्युन्जय', 'mahamrityunjay-jaap'],
  ['सुंदरकांड', 'sunderkand-path'], ['सुन्दरकाण्ड', 'sunderkand-path'], ['सुंदर कांड', 'sunderkand-path'],
  ['नवग्रह शांति', 'navgrah-shanti-puja'], ['नवगृह शान्ति', 'navgrah-shanti-puja'], ['काल सर्प', 'kaal-sarp-dosh-puja'],
  ['कालसर्प दोष', 'kaal-sarp-dosh-puja'], ['काल सरप', 'kaal-sarp-dosh-puja'], ['मंगल दोष', 'mangal-dosh-puja'],
  ['मांगलिक', 'mangal-dosh-puja'], ['विवाह', 'vivah-puja'], ['बिवाह', 'vivah-puja'],
  ['शादी', 'vivah-puja'], ['मुंडन', 'mundan-sanskar'], ['मुण्डन', 'mundan-sanskar'],
  ['नामकरण', 'namkaran-sanskar'], ['नामकरन', 'namkaran-sanskar'], ['गणेश', 'ganesh-puja'],
  ['गनेश', 'ganesh-puja'], ['गणपति', 'ganesh-puja'], ['लक्ष्मी', 'lakshmi-puja'],
  ['लछमी', 'lakshmi-puja'], ['लक्समी', 'lakshmi-puja'], ['वास्तु शांति', 'vastu-shanti-puja'],
  ['वास्तू', 'vastu-shanti-puja'], ['बास्तु', 'vastu-shanti-puja'], ['भूमि पूजन', 'bhoomi-puja'],
  ['भूमी पूजन', 'bhoomi-puja'], ['हनुमान', 'hanuman-puja'], ['शनि', 'shani-puja'],
  ['सनि', 'shani-puja'], ['शनी पूजा', 'shani-puja'], ['दुर्गा सप्तशती', 'durga-saptashati-path'],
  ['दुरगा सप्तसती', 'durga-saptashati-path'], ['पितृ दोष', 'pitru-dosh-nivaran-puja'], ['पित्र दोष', 'pitru-dosh-nivaran-puja'],
  ['पिंड दान', 'pind-daan'], ['जनेऊ', 'upanayan-sanskar'], ['अखंड रामायण', 'akhand-ramayan-path'],
  ['satyanarayn', 'satyanarayan-puja'], ['sathyanarayan', 'satyanarayan-puja'], ['grahpravesh', 'griha-pravesh-puja'],
  ['griha parvesh', 'griha-pravesh-puja'], ['rudhrabhishek', 'rudrabhishek-puja'], ['maha mritunjay', 'mahamrityunjay-jaap'],
  ['sundrkand', 'sunderkand-path'], ['navgrha', 'navgrah-shanti-puja'], ['kalsrap', 'kaal-sarp-dosh-puja'],
  ['mangl dosh', 'mangal-dosh-puja'], ['vivha', 'vivah-puja'], ['mundn', 'mundan-sanskar'],
  ['namkarn', 'namkaran-sanskar'], ['ganes', 'ganesh-puja'], ['laxmee', 'lakshmi-puja'],
  ['vastu santi', 'vastu-shanti-puja'], ['bhumi poojan', 'bhoomi-puja'], ['hanuman chalisa', 'hanuman-chalisa-path'],
  ['durga saptshati', 'durga-saptashati-path'], ['pitra dosh', 'pitru-dosh-nivaran-puja'], ['pind dan', 'pind-daan'],
  ['akhand ramayn', 'akhand-ramayan-path'], ['navratri pooja', 'navratri-puja'], ['shani dev', 'shani-puja'],
  ['rahu ketu', 'rahu-ketu-puja'], ['kaal bhairav', 'kaal-bhairav-homa'], ['sat', 'satyanarayan-puja'],
  ['gri', 'griha-pravesh-puja'], ['rud', 'rudrabhishek-puja'], ['सत्य', 'satyanarayan-puja'],
  ['गृ', 'griha-pravesh-puja'], ['रुद्र', 'rudrabhishek-puja'],
];

let fail = 0;
for (const [q, want] of cases) {
  const got = searchPujas(pujas, q, textFor).map((p) => p.slug);
  if (got[0] !== want) { fail++; console.log(`FAIL "${q}" -> ${got.slice(0, 3).join(', ') || '(nothing)'}  wanted ${want}`); }
}
for (const [q, want] of nearTop) {
  const got = searchPujas(pujas, q, textFor).map((p) => p.slug);
  if (!got.slice(0, 3).includes(want)) { fail++; console.log(`FAIL "${q}" -> ${got.slice(0, 3).join(', ') || '(nothing)'}  wanted ${want} in the top 3`); }
}
// Nonsense must not match, and an empty query must return everything.
for (const q of ['xyzzy', 'qwerty', 'bitcoin']) {
  const got = searchPujas(pujas, q, textFor);
  if (got.length) { fail++; console.log(`FAIL "${q}" should find nothing, got ${got.map((p) => p.slug).join(', ')}`); }
}
if (searchPujas(pujas, '', textFor).length !== pujas.length) { fail++; console.log('FAIL empty query should list all'); }
if (searchPujas(pujas, 'pooja', textFor).length !== pujas.length) { fail++; console.log('FAIL "pooja" alone should list all'); }
const total = cases.length + nearTop.length + 5;
console.log(`${total - fail}/${total} passed`);
process.exit(fail ? 1 : 0);
