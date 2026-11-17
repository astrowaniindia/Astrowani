#!/usr/bin/env node
// Offline checks for src/contactLeakDetector.js (pure: no network, no DB, no keys).
//
//   node scripts/testContactLeakDetector.js
//
// Every "stays unmasked" case is paired with positive controls that real contact details
// are still masked AND flagged -- a detector that matched nothing would otherwise pass
// every false-positive check.

const { analyze, maskContacts, findPhones } = require('../src/contactLeakDetector');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; return; }
  fail += 1;
  console.log(`FAIL  ${name}${detail ? `  -> ${detail}` : ''}`);
}

// ---------------------------------------------------------------- false positives
// Ordinary English / Hinglish words that start like a platform name. Before the fix,
// "installing", "instantly" and "snapshot" were starred and flagged as handles.
const CLEAN = [
  'I am installing the app',
  'please install it again',
  'instant reply chahiye',
  'he replied instantly',
  'the installation failed',
  'Instagrammable photo nahi hai',
  'old telegraph office',
  'take a snapshot of the chart',
  'snapping fingers',
  'this is an important factor',
  'signal strength is weak here',
  'signal weak hai, call cut gaya',
  'the signals are mixed',
  'fbi movie dekhi',
  'ignore that message',
  'Tgif, aaj friday hai',
  'fbook ka matlab',
  'Rahu in the 7th house, Shani dasha 2027 tak',
  'my birth date is 15 08 1995 10 30',
  'meet at 5pm @ temple',
];
for (const s of CLEAN) {
  const m = maskContacts(s);
  check(`unmasked: "${s}"`, m.text === s && m.masked === false, m.text);
  const a = analyze(s);
  check(`not a handle: "${s}"`, !a.kinds.includes('handle'), JSON.stringify(a));
}
// These must not even be FLAGGED (session_flags rows come from analyze()).
for (const s of ['I am installing the app', 'he replied instantly', 'take a snapshot of the chart', 'signal strength is weak here', 'old telegraph office']) {
  check(`not flagged at all: "${s}"`, analyze(s).flagged === false, JSON.stringify(analyze(s)));
}

// A channel NAME is still a low-severity mention, never masked.
{
  const s = 'insta id hai kya?';
  const a = analyze(s);
  check('"insta id hai kya?" is not a handle', !a.kinds.includes('handle'), JSON.stringify(a));
  check('"insta id hai kya?" is left unmasked', maskContacts(s).text === s, maskContacts(s).text);
  const t = 'telegram pe aa jao';
  check('"telegram pe aa jao" flagged LOW as a channel', analyze(t).severity === 'low' && analyze(t).kinds.includes('channel'), JSON.stringify(analyze(t)));
  check('"telegram pe aa jao" left unmasked', maskContacts(t).text === t);
}

// ---------------------------------------------------------------- positive controls
const HANDLES = [
  ['insta: guru_ji', 'guru_ji'],
  ['my insta id guru_ji', 'guru_ji'],
  ['my insta id is guru_ji', 'guru_ji'],
  ['instagram handle - astro.guru', 'astro.guru'],
  ['ig username: guruji99', 'guruji99'],
  ['telegram @guru_ji', 'guru_ji'],
  ['snapchat = guru.ji', 'guru.ji'],
  ['fb id ramesh.kumar', 'ramesh.kumar'],
  ['message me @guru_ji on telegram', 'guru_ji'],
  ['follow @astro_guru', 'astro_guru'],
];
for (const [s, secret] of HANDLES) {
  const m = maskContacts(s);
  check(`handle masked: "${s}"`, m.masked && !m.text.includes(secret), m.text);
  const a = analyze(s);
  check(`handle flagged HIGH: "${s}"`, a.severity === 'high' && a.kinds.includes('handle'), JSON.stringify(a));
}

const DETAILS = [
  ['call me on 98765 43210', 'phone', '98765'],
  ['+91 98765 43210', 'phone', '43210'],
  ['०९८७६५४३२१०', 'phone', '९८७६'],
  ['nine eight seven six five four three two one zero', 'phone', 'nine'],
  ['nau aath saat chhe paanch chaar teen do ek shunya', 'phone', 'aath'],
  ['double nine eight seven six five four three two one', 'phone', 'double'],
  ['mail guru.ji@gmail.com', 'email', 'gmail'],
  ['pay to guruji@ybl', 'upi', 'guruji'],
  ['join https://t.me/guruji', 'link', 'guruji'],
  ['wa.me/919876543210', 'link', '9876'],
];
for (const [s, kind, secret] of DETAILS) {
  const m = maskContacts(s);
  check(`${kind} masked: "${s}"`, m.masked && !m.text.includes(secret), m.text);
  const a = analyze(s);
  check(`${kind} flagged: "${s}"`, a.severity === 'high' && a.kinds.includes(kind), JSON.stringify(a));
}

// Birth details must stay a non-phone (12 digits in a row).
check('birth details are not a phone', findPhones('15 08 1995 10 30').length === 0);
// An email is not ALSO counted as a bare @handle.
check('email not double-reported as a handle', !analyze('mail guru.ji@gmail.com').kinds.includes('handle'), JSON.stringify(analyze('mail guru.ji@gmail.com')));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
