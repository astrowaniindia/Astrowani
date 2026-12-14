// Small shared pieces for the puja screens.
//
// Every visible word of a puja (its name, category, description, vidhi, FAQs) comes in
// all six app languages from pujaDetails.js, generated from the website's catalogue plus
// scripts/puja-content-i18n/*.json. Anything missing falls back to English.
import { localeFor } from '../../context/LanguageContext';
import PUJA_DETAILS, { CATEGORY_NAMES } from './pujaDetails';

// The website's colours: maroon (COLORS.AstroMaroon), gold and cream.
export const GOLD = '#f2c46d';
export const CREAM = '#fdf6ec';

// One icon per catalogue category (MaterialCommunityIcons names).
export const CATEGORY_ICON = {
  home: 'home-heart',
  festival: 'flower',
  shiva: 'om',
  hanuman: 'star-four-points',
  dosha: 'orbit',
  sanskar: 'account-heart',
  homa: 'fire',
  devi: 'flower-tulip',
  nakshatra: 'star-shooting',
  pitru: 'candle',
  business: 'store',
};

export const isHindi = (language) => language === 'Hindi';

/** A { en, hi, ta, te, kn, ml } text in the app's language, else English. */
export function pick(texts, language) {
  if (!texts) return '';
  return texts[localeFor(language)] || texts.en || '';
}

/** The puja's name in the app's language. */
export function pujaName(puja, language) {
  if (!puja) return '';
  const names = PUJA_DETAILS[puja.slug]?.name;
  if (names) return pick(names, language);
  return isHindi(language) && puja.hi ? puja.hi : puja.name;
}

/**
 * The second name under the title, as on the website's cards: the Sanskrit/Hindi
 * name for an English reader, the English name for everybody else.
 */
export function pujaAltName(puja, language) {
  if (!puja) return '';
  const alt = localeFor(language) === 'en' ? puja.hi : puja.name;
  return alt && alt !== pujaName(puja, language) ? alt : '';
}

/** The one-line description of a puja. */
export const pujaShort = (slug, language) => pick(PUJA_DETAILS[slug]?.short, language);

export const categoryName = (key, language) => pick(CATEGORY_NAMES[key], language);

/** Everything a search box should match for a puja, in every language. */
export function searchText(puja) {
  const d = PUJA_DETAILS[puja.slug] || {};
  return [puja.name, puja.hi, ...Object.values(d.name || {}), d.short?.en, ...Object.values(CATEGORY_NAMES[puja.category] || {})]
    .filter(Boolean).join(' ').toLowerCase();
}

/** "2 to 4 hours" from [2, 4]. */
export function hoursText(hours, t) {
  if (!Array.isArray(hours) || hours.length < 2) return '';
  const [a, b] = hours;
  // Multi-day anushthans (a Maha Rudra, a Sahasra Chandi) read in days, as on the website.
  if (a >= 24 && a % 24 === 0 && b % 24 === 0) {
    return a === b ? t('puja.daysOne', { h: a / 24 }) : t('puja.daysRange', { a: a / 24, b: b / 24 });
  }
  return a === b
    ? t('puja.hoursOne', { h: a })
    : t('puja.hoursRange', { a, b });
}

export function todayIst() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' from a Date, in the phone's local calendar. */
export function isoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const dateLocale = (language) => `${localeFor(language)}-IN`;

export function prettyDate(iso, language) {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleDateString(dateLocale(language), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  } catch (_) {
    return iso;
  }
}

export function monthYear(iso, language) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleDateString(dateLocale(language), { month: 'short', year: 'numeric' });
  } catch (_) {
    return '';
  }
}
