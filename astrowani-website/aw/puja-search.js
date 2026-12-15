// Puja search that forgives the way people actually type (owner, 2026-12-14: "people
// search in many different ways ... even if they made a spelling mistake").
//
// Four things make it forgiving:
//   1. Sound-alike spelling: "pooja" = "puja", "laxmi" = "lakshmi", "vaastu" = "vastu",
//      "gruh" = "griha". Each word is reduced to a rough sound key before comparing.
//   2. Typos: a word may be off by one or two letters ("satynarayan", "rudrabhisek").
//   3. Half-typed words: "mrity" finds Mahamrityunjay, "grih" finds Griha Pravesh.
//   4. Everyday words: "house warming", "shadi", "baby name", "hanuman", "diwali" find
//      the puja they are about, through ALIASES below.
//   5. Hindi typed with mistakes (owner, 2026-12-15, for pandits choosing their pujas):
//      ण/न, श/ष/स, व/ब, short and long vowels, ृ for ्र (गृह = ग्रह), न्द for ंद,
//      a dropped nukta or bindu all count as the same word. See hindiKey().
// Joined or split words also match: "grihapravesh", "sundar kand", "rudra abhishek".
//
// Pure: no React, no app imports, so scripts/testPujaSearch.js runs it in Node.
// The screen passes each puja's own text (names in every language, category).

// Words that say nothing about WHICH puja: ignored in a query.
const STOP_WORDS = [
  'puja', 'pooja', 'pujan', 'poojan', 'path', 'paath', 'jaap', 'jap', 'ki', 'ka', 'ke', 'ko', 'for', 'the', 'a', 'an',
  'of', 'and', 'karna', 'karni', 'karwana', 'karwani', 'karvana', 'book', 'booking', 'pandit', 'pandith', 'panditji', 'ji',
  'online', 'near', 'me', 'at', 'home', 'ghar', 'pe', 'par', 'mein', 'in', 'my', 'want', 'need', 'puja.',
  'पूजा', 'पूजन', 'पाठ', 'जाप', 'जप', 'की', 'का', 'के', 'को', 'पंडित', 'जी', 'करना', 'करवाना',
];
const STOP = new Set(STOP_WORDS);
// Filled in below, once sound() exists: a misspelt "पुजा" or "pujja" is still a filler word.
const STOP_KEYS = new Set();
const isStop = (w) => STOP.has(w) || STOP_KEYS.has(sound(w));

// Everyday words people use for each puja, beyond its own names.
export const ALIASES = {
  'griha-pravesh-puja': 'griha pravesh grihapravesh gruh pravesh grah pravesh house warming housewarming new house new home new flat flat entry home entry गृह प्रवेश गृहप्रवेश',
  'satyanarayan-puja': 'satyanarayan satyanarayana satya narayan katha vrat purnima vishnu narayan सत्यनारायण सत्यनारायन कथा',
  'rudrabhishek-puja': 'rudrabhishek rudra abhishek rudrabhishekam shiv shiva shivling mahadev bholenath sawan shravan रुद्राभिषेक रुद्र अभिषेक शिव अभिषेक',
  'sunderkand-path': 'sunderkand sundarkand sundar kand ramcharitmanas सुंदरकांड सुन्दरकाण्ड',
  'mahamrityunjay-jaap': 'mahamrityunjay mahamrityunjaya maha mrityunjay mrityunjay health protection shiv mantra महामृत्युंजय मृत्युंजय',
  'navgrah-shanti-puja': 'navgrah navagraha nav grah navgraha grah shanti graha shanti planets grah dosh नवग्रह ग्रह शांति',
  'kaal-sarp-dosh-puja': 'kaal sarp kalsarp kaalsarp kal sarp sarp dosh snake naag nag rahu ketu कालसर्प काल सर्प',
  'mangal-dosh-puja': 'mangal dosh manglik mangalik kuja dosh mars मांगलिक मंगलिक मंगल दोष',
  'vivah-puja': 'vivah vivaah marriage wedding shadi shaadi byah biyah lagan phere pheras शादी विवाह ब्याह लगन फेरे',
  'mundan-sanskar': 'mundan mundan sanskar first haircut hair cutting baby haircut chudakarana मुंडन',
  'namkaran-sanskar': 'namkaran naamkaran naming ceremony baby name naming child name नामकरण',
  'ganesh-puja': 'ganesh ganesha ganpati ganapati vinayak vinayaka new beginning गणपति गणेश विनायक',
  'lakshmi-puja': 'lakshmi laxmi lakshmi mahalakshmi wealth लक्ष्मी लछमी महालक्ष्मी',
  'vastu-shanti-puja': 'vastu vaastu vastu shanti vastu dosh renovation वास्तु',
  // The further pujas (aw/puja-more.js) are found by their names; these are the words
  // people use that are not in any name.
  'hanuman-puja': 'hanuman hanumanji bajrang bali bajrangbali mahavir हनुमान बजरंगबली',
  'shani-puja': 'shani shanidev shani dev sade sati sadesati saturn शनि शनिदेव साढ़ेसाती',
  'diwali-puja': 'diwali deepawali deepavali',
  'office-opening-puja': 'office opening shop opening new shop new office factory opening dukan',
  'vehicle-puja': 'vehicle vahan vaahan car bike scooter gaadi gadi new car',
  'upanayan-sanskar': 'upanayan upanayanam janeu janoi jenau yagnopavit yajnopavit thread ceremony sacred thread munj जनेऊ जनेउ यज्ञोपवीत उपनयन',
  'pind-daan': 'pind daan pinddaan pinda gaya पिंडदान पिंड दान',
  'teharavi-puja': 'tehravi terahvi terahvin terhvi 13th day thirteenth day',
  'antim-sanskar': 'antim sanskar cremation last rites funeral dah sanskar',
  'chandi-homa': 'chandi path chandi paath',
  'sudarshana-homa': 'sudarshan',
  'kuber-puja': 'kuber kubera',
  'bhoomi-puja': 'bhumi bhoomi pujan foundation stone groundbreaking plot भूमि पूजन भूमिपूजन',
  'krishna-janmashtami-puja': 'janmashtami janmastami gokulashtami krishna laddu gopal',
  'pitru-paksha-shradh': 'pitru paksha pitri paksh shraadh shradh',
  'pitru-dosh-nivaran-puja': 'पितृ दोष पित्र दोष पितृदोष',
  'vat-savitri-puja': 'vat savitri bargad banyan',
};

// A rough sound key for a Hindi word, so the usual typing slips meet (2026-12-15).
const INDEP = { 'अ': '', 'आ': 'ा', 'इ': 'ि', 'ई': 'ि', 'उ': 'ु', 'ऊ': 'ु', 'ए': 'े', 'ऐ': 'ै', 'ओ': 'ो', 'औ': 'ौ' };
function hindiKey(w) {
  let k = w.normalize('NFC')
    .replace(/\u093C/g, '') // nukta: ड़ = ड, ज़ = ज
    .replace(/[\u0919\u091E\u0923\u0928\u092E]\u094D(?=[\u0915-\u0939])/g, 'ं') // न्द = ंद
    .replace(/\u0901/g, 'ं').replace(/\u0903/g, '') // chandrabindu = bindu; drop visarga
    .replace(/ऋ/g, 'र').replace(/\u0943/g, '\u094Dर') // गृह = ग्रह, पितृ = पित्र
    .replace(/क्[षशस]/g, 'छ') // लक्ष्मी = लक्समी = लछमी
    .replace(/ई/g, 'इ').replace(/ऊ/g, 'उ').replace(/\u0940/g, '\u093F').replace(/\u0942/g, '\u0941') // long = short vowel
    .replace(/[शष]/g, 'स').replace(/ण/g, 'न').replace(/व/g, 'ब')
    .replace(/\u094D/g, ''); // halant
  // A vowel letter inside a word is its vowel sign: "रुद्र अभिषेक" joined = रुद्राभिषेक.
  k = k.charAt(0) + k.slice(1).replace(/[अआइईउऊएऐओऔ]/g, (v) => INDEP[v]);
  return k.replace(/(.)\1+/g, '$1');
}

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // Latin accents only; Indic vowel signs stay
    .replace(/[^a-z0-9ऀ-ൿ]+/g, ' ')
    .trim();
}

// A rough sound key for a Latin word, so common Hindi-in-English spellings meet.
function sound(w) {
  if (/[\u0900-\u097F]/.test(w)) return hindiKey(w);
  if (!/^[a-z0-9]+$/.test(w)) return w; // other scripts: compare as typed
  let k = w
    .replace(/ksh/g, 'ks').replace(/x/g, 'ks')
    .replace(/([bcdgjkpt])h/g, '$1')
    .replace(/sh/g, 's').replace(/ph/g, 'f')
    .replace(/w/g, 'v').replace(/z/g, 'j').replace(/q/g, 'k').replace(/ck/g, 'k')
    .replace(/ee|ii|y/g, 'i').replace(/oo|uu|ou/g, 'u').replace(/aa/g, 'a')
    .replace(/ru/g, 'ri')
    .replace(/(.)\1+/g, '$1');
  if (k.length > 3) k = k.replace(/[aiu]$/, ''); // "puja" / "pooja" / "puj"
  return k;
}

// Optimal string alignment distance (a swap of two letters counts once), stopping early.
function dist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j];
    prev = cur;
    if (rowMin > max) return max + 1;
  }
  return prev[b.length];
}

STOP_WORDS.forEach((w) => STOP_KEYS.add(sound(w)));

const allowed = (n) => (n <= 3 ? 0 : n <= 5 ? 1 : n <= 8 ? 2 : 3);

// The words of a puja, each with its sound key, plus each pair joined ("griha"+"pravesh").
function docKeys(text) {
  const words = norm(text).split(' ').filter((w) => w && !isStop(w));
  const keys = new Set(words.map(sound));
  for (let i = 0; i + 1 < words.length; i++) keys.add(sound(words[i] + words[i + 1]));
  return [...keys].filter(Boolean);
}

function tokenScore(q, keys) {
  let best = 0;
  for (const k of keys) {
    let s = 0;
    if (k === q) s = 3;
    else if (k.startsWith(q)) s = q.length >= 2 ? 2.5 : 1; // even one letter narrows the list
    else if (q.length >= 4 && q.startsWith(k) && k.length >= 4) s = 2;
    else if (q.length >= 4 && k.includes(q)) s = 1.5;
    else {
      const m = allowed(q.length);
      if (m) {
        const d = dist(q, k, m);
        if (d <= m) s = 2 - 0.5 * d;
        else if (k.length > q.length) {
          const dp = dist(q, k.slice(0, q.length), m); // a half-typed word with a typo
          if (dp <= m) s = 1.5 - 0.4 * dp;
        }
      }
    }
    if (s > best) best = s;
    if (best === 3) break;
  }
  return best;
}

/**
 * The pujas matching `query`, best first. An empty query (or only words like "puja")
 * returns every puja in its original order.
 * @param {Array} pujas
 * @param {string} query
 * @param {(p) => string} textFor  the puja's own words (names in every language etc.)
 */
export function searchPujas(pujas, query, textFor) {
  const words = norm(query).split(' ').filter((w) => w && !isStop(w));
  const list = pujas || [];
  if (!words.length) return list;
  const qTokens = words.map(sound);
  // "griha pravesh" typed as two words also tries them joined, and the reverse.
  const joined = words.length > 1 ? sound(words.join('')) : null;

  const scored = list.map((p, i) => {
    const keys = docKeys(`${textFor ? textFor(p) : ''} ${ALIASES[p.slug] || ''}`);
    const per = qTokens.map((q) => tokenScore(q, keys));
    const hit = per.filter((x) => x > 0).length;
    let score = per.reduce((a, b) => a + b, 0) / qTokens.length;
    if (joined) score = Math.max(score, tokenScore(joined, keys));
    // Every word should find something; one miss is allowed in a long query.
    const enough = hit === qTokens.length || (qTokens.length >= 3 && hit >= qTokens.length - 1) || (joined && tokenScore(joined, keys) > 0);
    // With 181 pujas several share a word ("shani" is in three). The one whose own name IS
    // what was typed comes first: "shani" opens Shani Puja, not the Shani Preeti Homa.
    const own = norm(p.name).split(' ').filter((w) => w && !isStop(w)).map(sound);
    if (enough && own.length === qTokens.length && own.every((k, j) => k === qTokens[j])) score += 0.5;
    return { p, i, score: enough ? score : 0 };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.p);
}
