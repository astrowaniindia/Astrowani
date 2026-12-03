// Screen titles are written in English where the navigators are declared
// (routes/Navigation.js). This turns one into the app's language using the
// `navTitle.<slug>` keys in LanguageContext, so the 40-odd titles don't each need
// their own lookup. A title with no translation (the brand name, a new screen)
// is shown exactly as written.

// 'Katha & Gyan' -> 'katha-gyan'
const slug = s => String(s).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Titles whose English is misspelled in Navigation.js.
const ALIAS = {'kundali-deatils': 'kundali-details'};

export function navTitle(english, t) {
  if (!english || typeof english !== 'string') return english;
  const s = slug(english);
  const key = `navTitle.${ALIAS[s] || s}`;
  const v = t(key);
  return v === key ? english : v;
}

export default navTitle;
