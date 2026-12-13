// Small shared pieces for the puja screens.

// One icon per catalogue category (MaterialCommunityIcons names).
export const CATEGORY_ICON = {
  home: 'home-heart',
  festival: 'flower',
  shiva: 'om',
  hanuman: 'star-four-points',
  dosha: 'orbit',
  sanskar: 'account-heart',
};

export const isHindi = (language) => language === 'Hindi';

/** The puja's name in the app's language (Hindi has its own; others use English). */
export function pujaName(puja, language) {
  if (!puja) return '';
  return isHindi(language) && puja.hi ? puja.hi : puja.name;
}

/** "2 to 4 hours" from [2, 4]. */
export function hoursText(hours, t) {
  if (!Array.isArray(hours) || hours.length < 2) return '';
  const [a, b] = hours;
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

export function prettyDate(iso, language) {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleDateString(isHindi(language) ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  } catch (_) {
    return iso;
  }
}
