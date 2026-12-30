import CATALOG from './catalog.json';

export { CATALOG };
export const pujaBySlug = (slug) => CATALOG.pujas.find((p) => p.slug === slug);
export const cityBySlug = (slug) => CATALOG.cities.find((c) => c.slug === slug);
export const countryBySlug = (slug) => CATALOG.countries.find((c) => c.slug === slug);
export const LIVE_CITIES = CATALOG.cities.filter((c) => c.live);
export const ONLINE_OPEN = CATALOG.countries.some((c) => c.live);
export const slotLabel = (key) => (CATALOG.slots.find((s) => s.key === key) || {}).label || '';

export function pujaTitle(b) {
  const p = pujaBySlug(b.puja_slug || b.pujaSlug);
  return p ? p.name : (b.other_puja || b.otherPuja || 'Puja');
}

export function hoursText(h) {
  if (!Array.isArray(h)) return '';
  const f = (n) => (Number.isInteger(n) ? String(n) : String(n));
  return h[0] === h[1] ? `${f(h[0])} hours` : `${f(h[0])} to ${f(h[1])} hours`;
}

/** Today as yyyy-mm-dd in the phone's own time zone. */
export function todayIso() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

export function fmtDate(iso, opts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', opts);
}

/** The next `n` days as yyyy-mm-dd, starting today. */
export function nextDays(n) {
  const out = [];
  const base = new Date();
  for (let i = 0; i < n; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push(iso);
  }
  return out;
}

// What each booking state means for the customer: the same words as the website.
export const STATUS = {
  requested: { label: 'Request received', hint: 'Our team will call you shortly.', tone: 'orange' },
  assigned: { label: 'Pandit assigned', hint: 'Your pandit will confirm the date and price.', tone: 'blue' },
  confirmed: { label: 'Confirmed', hint: 'Your puja is fixed. Pay Pandit Ji after the puja.', tone: 'green' },
  completed: { label: 'Completed', hint: 'We hope the puja went well.', tone: 'gray' },
  cancelled: { label: 'Cancelled', hint: '', tone: 'red' },
};
export const ORDER = ['requested', 'assigned', 'confirmed', 'completed'];
