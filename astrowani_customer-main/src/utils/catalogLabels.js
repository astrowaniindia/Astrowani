// Labels for data that comes from the server in English: category names (which are
// also an astrologer's specialty) and the languages an astrologer speaks.
//
// The translations live in LanguageContext under `category.<slug>` and
// `spokenLang.<word>`. Anything we have no translation for is shown exactly as the
// server sent it, so a new category or language added in admin still reads correctly.
//
// Hindi keeps one extra source: a category's admin-written Hindi name (`name_hi`, sent
// as `item.hindi.name`) wins over the bundled one, so admin edits keep working.

// 'Love Relationship' -> 'love-relationship'
const slug = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '-');

// t() returns the key itself when it has no entry, so compare against the key.
const lookup = (t, key, fallback) => {
  const v = t(key);
  return v === key ? fallback : v;
};

/** Display name for an English category / specialty name. */
export function categoryName(name, language, t, adminHindi) {
  if (!name) return '';
  if (language === 'English') return name;
  if (language === 'Hindi' && adminHindi) return adminHindi;
  return lookup(t, `category.${slug(name)}`, name);
}

/** Display name for a category row from GET /api/categories. */
export function categoryLabel(item, language, t) {
  return categoryName(item?.name, language, t, item?.hindi?.name);
}

/** First specialty of an astrologer, translated; `fallback` when they have none. */
export function specialtyLabel(astrologer, language, t, fallback = 'Vedic Astrology') {
  return categoryName(astrologer?.specialties?.[0]?.name || fallback, language, t);
}

/**
 * The languages an astrologer speaks, translated and joined with ", ".
 *
 * The data is free text typed at sign-up, so one entry can hold several languages
 * ("Hindi English") in any case. Each word is translated on its own, and repeats are
 * dropped so "English" + "Hindi English" reads "English, Hindi". With no languages
 * at all, `fallback` (a list of English words) is shown instead.
 */
export function spokenLanguages(list, language, t, fallback = ['Hindi']) {
  const given = Array.isArray(list) ? list : list ? [list] : [];
  const raw = given.some((e) => String(e || '').trim()) ? given : fallback;
  const seen = new Set();
  const out = [];
  raw.forEach((entry) => {
    String(entry || '').split(/[\s,/&]+/).forEach((word) => {
      const w = word.trim();
      if (!w) return;
      const k = w.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      const english = w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      out.push(language === 'English' ? english : lookup(t, `spokenLang.${k}`, english));
    });
  });
  return out.join(', ');
}

/**
 * "Exp: 8 years". Translated in Hindi only; every other language keeps the
 * English wording (owner's choice, 2026-12-03), so the number reads the same
 * on every card.
 */
export function experienceLabel(years, language, t) {
  const count = years || '0';
  if (language === 'Hindi') return t('common.expYears', {count});
  return `Exp: ${count} years`;
}
