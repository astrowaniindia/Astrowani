import { api, ApiError } from './api.js?v=126';
import { isSignedIn, getUser, getToken, signIn, onAuthChange } from './session.js?v=126';
import { createOverlay, esc } from './ui.js?v=126';
import { track, firstVisit, adClick } from './analytics.js?v=126';
import { CATALOG } from './puja-catalog.js?v=126';
import { T, fmtDate } from './i18n.js?v=126';
import { notifyMe } from './puja-notify.js?v=126';

/**
 * Puja booking, as on 99pandit.com (owner, 2026-12-12): "Book now" on a puja page
 * opens a three-step popup over the page.
 *
 *   1 Your details      mobile number verified with an OTP right here (no second
 *                       popup), name, the language Pandit Ji should speak
 *   2 Puja details      puja, with or without samagri, date or "Pandit Ji decides",
 *                       time of day, notes
 *   3 Address           where Pandit Ji comes (or, online, country and city), a
 *                       short summary, and Confirm
 *   then "Request sent" with the booking number and what happens next.
 *
 * The owner made booking the ONE exception to the site's rule that popups are for
 * sign-in only. book-puja.html renders the same form inline, so a link opened in a
 * new tab, or a page without the popup wiring (aw/puja-ui.js), still books.
 *
 * NO PACKAGES AND NO PRICES. They were invented and removed (2026-12-12). Nothing
 * is paid here: POST /api/puja/bookings stores a request, our team calls back to
 * agree the price, and the customer pays after the puja.
 *
 * ONE ACCOUNT (owner, 2026-12-13): verifying the number signs into the same Astrowani
 * customer account as the app. A signed-in customer picks from the address book that
 * account already has (GET /api/addresses, the one Wani Shop uses), and a new address
 * typed here is saved to it once the booking is sent, so nobody types it twice.
 *
 * Every visible string goes through T() (aw/i18n.js), so on a /hi/ page the whole
 * flow is Hindi; the Hindi is in aw/puja-hindi-strings.json.
 */

const DRAFT_KEY = 'aw_puja_draft';
const STEPS = ['Your details', 'Puja details', 'Address'];
const pujaBySlug = (s) => CATALOG.pujas.find((p) => p.slug === s);
const cityBySlug = (s) => CATALOG.cities.find((c) => c.slug === s);
const countryBySlug = (s) => CATALOG.countries.find((c) => c.slug === s);
const RESEND_SECONDS = 30;
// Only places marked live take bookings (owner, 2026-12-13: Jaipur only for now). Anywhere
// else the address step shows "coming soon" and a Notify me button instead of Confirm; the
// server refuses the booking too (pujaBookingRoutes validateBooking).
const LIVE_CITIES = CATALOG.cities.filter((c) => c.live);
const ONLINE_OPEN = CATALOG.countries.some((c) => c.live);

function todayIso() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

/** The choices a Book link carries: ?puja=&city=&country=&mode=&samagri= */
export function intentFromUrl(search) {
  const q = new URLSearchParams(search);
  const out = {};
  if (q.get('puja') && (pujaBySlug(q.get('puja')) || q.get('puja') === 'other')) out.puja = q.get('puja');
  if (['with', 'without'].includes(q.get('samagri'))) out.samagri = q.get('samagri');
  if (cityBySlug(q.get('city'))) { out.city = q.get('city'); out.mode = 'home'; }
  if (countryBySlug(q.get('country'))) { out.country = q.get('country'); out.mode = 'online'; }
  if (q.get('mode') === 'online' || q.get('mode') === 'home') out.mode = q.get('mode');
  return out;
}

function initialDraft(intent) {
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || '{}'); } catch (_) {}
  // A Book link is a fresh intent: it wins over an old draft, but keeps what the
  // person already typed about themselves and their address.
  const hasIntent = Object.keys(intent).length > 0;
  const keep = hasIntent
    ? Object.fromEntries(['name', 'language', 'addrId', 'city', 'house', 'locality', 'landmark', 'pincode', 'state', 'otherCity', 'country', 'abroadCity'].filter((k) => saved[k]).map((k) => [k, saved[k]]))
    : saved;
  const user = getUser() || {};
  return {
    name: user.name || '',
    language: 'Hindi',
    puja: '',
    otherPuja: '',
    samagri: 'with',
    mode: 'home',
    date: '',
    panditDecides: false,
    slot: 'morning',
    notes: '',
    state: '',
    city: '',
    otherCity: '',
    locality: '',
    house: '',
    landmark: '',
    pincode: '',
    country: '',
    abroadCity: '',
    agree: false,
    ...keep,
    ...intent,
    step: hasIntent ? 0 : Math.min(saved.step || 0, 2),
  };
}

/** Open the booking popup over the current page. */
export function openPujaBooking(intent = {}) {
  const overlay = createOverlay({ className: 'pjb-overlay', dismissible: false });
  mount(overlay.body, { intent, close: overlay.close });
  return overlay;
}

/** book-puja.html: the same form, inline, from the URL's choices. */
export function initBooking(root) {
  if (!root) return;
  mount(root, { intent: intentFromUrl(location.search), close: null });
}

function mount(host, { intent, close }) {
  const popup = !!close;
  let d = initialDraft(intent);
  let errors = {};
  let busy = false;
  let done = null; // the booking, once sent
  const notified = new Set(); // places this visitor tapped "Notify me" for, in this form
  // OTP state for step 1, when not signed in.
  let otp = { phase: 'phone', phone: '', resendAt: 0, error: '' };
  let timer = null;
  // The account's saved addresses: null until loaded (or when signed out).
  let addresses = null;

  const save = () => { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (_) {} };
  const set = (patch) => { d = { ...d, ...patch }; save(); };
  const unsubscribe = onAuthChange(() => { loadAddresses(); if (!busy) render(); });

  // A saved address fills the form's fields, so validation and the request are
  // exactly the same as for a typed one. Its city is matched to the catalogue by
  // name; anything else becomes "Other city".
  function applyAddress(a) {
    const c = CATALOG.cities.find((x) => x.name.toLowerCase() === String(a.city || '').trim().toLowerCase());
    set({
      addrId: a.id, city: c ? c.slug : 'other', otherCity: c ? '' : (a.city || ''), state: c ? c.state : (a.state || ''),
      house: a.house_flat || '', locality: a.street_area || '', landmark: a.landmark || '', pincode: a.pincode || '',
    });
  }

  async function loadAddresses() {
    if (!isSignedIn()) { addresses = null; return; }
    try { addresses = (await api.get('/api/addresses')).data || []; } catch (_) { addresses = []; }
    // First time on this booking: start from the default address, unless something
    // was already typed (a draft carried over from before).
    if (d.addrId == null && addresses.length && !d.house) applyAddress(addresses.find((a) => a.is_default) || addresses[0]);
    if (!busy && !done) render();
  }

  // After a successful booking: keep a newly typed home address on the account.
  // Best effort, never blocks the booking. Skipped when it is one of the saved
  // ones already, or the same house and pincode as one.
  async function rememberAddress() {
    if (d.mode !== 'home' || !isSignedIn()) return;
    const list = addresses || [];
    if (list.some((a) => a.id === d.addrId)) return;
    const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (list.some((a) => norm(a.house_flat) === norm(d.house) && String(a.pincode) === d.pincode)) return;
    const c = cityBySlug(d.city);
    try {
      await api.post('/api/addresses', {
        label: 'home', full_name: d.name, phone: (getUser() || {}).phoneNumber || '',
        house_flat: d.house, street_area: d.locality, landmark: d.landmark || null,
        city: c ? c.name : d.otherCity, state: c ? c.state : d.state, pincode: d.pincode,
      });
    } catch (_) { /* the booking already went through */ }
  }
  const onKey = (e) => { if (e.key === 'Escape') shut(); };
  if (popup) document.addEventListener('keydown', onKey);

  track('puja_booking_opened', { puja: d.puja || 'none', city: d.city || '', mode: d.mode, step: d.step + 1, surface: popup ? 'popup' : 'page' });
  // The three steps by name, for the admin's drop-off chart (Puja Analytics, Website).
  const STEP_NAMES = ['details', 'puja', 'address'];
  let lastStepTracked = -1;
  function trackStep() {
    if (d.step === lastStepTracked) return;
    lastStepTracked = d.step;
    track('puja_booking_step', { step: d.step + 1, step_name: STEP_NAMES[d.step], puja: d.puja || 'none', mode: d.mode, surface: popup ? 'popup' : 'page' });
  }
  trackStep();

  function shut() {
    if (!done) track('puja_booking_closed', { step: d.step + 1, step_name: STEP_NAMES[d.step], puja: d.puja || 'none', mode: d.mode, surface: popup ? 'popup' : 'page' });
    clearInterval(timer);
    document.removeEventListener('keydown', onKey);
    if (typeof unsubscribe === 'function') unsubscribe();
    close?.();
  }

  // ── small builders ────────────────────────────────────────────────────────
  const err = (k) => (errors[k] ? `<span class="pjb-err">${esc(errors[k])}</span>` : '');
  const field = (label, inner, k, hint = '') => `<label class="pjb-field${errors[k] ? ' has-err' : ''}"><span class="pjb-label">${label}</span>${inner}${hint ? `<span class="pjb-hint">${hint}</span>` : ''}${err(k)}</label>`;
  const input = (k, attrs = '') => `<input class="pjb-input" name="${k}" value="${esc(d[k] || '')}" ${attrs}>`;
  const select = (k, opts) => `<select class="pjb-input" name="${k}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(d[k]) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const seg = (k, opts) => `<div class="pjb-seg" role="radiogroup">${opts.map(([v, t, sub]) => `<label class="pjb-seg-opt ${d[k] === v ? 'is-on' : ''}"><input type="radio" name="${k}" value="${v}" ${d[k] === v ? 'checked' : ''}><b>${t}</b>${sub ? `<span>${sub}</span>` : ''}</label>`).join('')}</div>`;

  function pujaName() {
    const p = pujaBySlug(d.puja);
    return p ? T(p.name) : d.puja === 'other' && d.otherPuja ? d.otherPuja : '';
  }

  function head() {
    const name = pujaName();
    return `<header class="pjb-head">
      <div>
        <div class="pjb-kicker">${T('Book a Pandit')}</div>
        <div class="pjb-title">${name ? esc(name) : T('Choose your puja')}</div>
      </div>
      ${popup ? `<button type="button" class="pjb-close" data-act="close" aria-label="${T('Close')}">&times;</button>` : ''}
    </header>`;
  }

  function modeTabs() {
    const open = d.mode === 'online'
      ? (ONLINE_OPEN ? '' : T('Online puja is coming soon. You can still tell us you want it, on the last step.'))
      : (LIVE_CITIES.length ? T('Pandit at home is open in {cities}. Other cities are coming soon.', { cities: LIVE_CITIES.map((c) => T(c.name)).join(', ') }) : '');
    return `<div class="pjb-tabs" role="tablist">
      ${[['home', T('Pandit at home')], ['online', T('Online puja')]].map(([v, t]) => `<button type="button" role="tab" class="pjb-tab ${d.mode === v ? 'is-on' : ''}" aria-selected="${d.mode === v}" data-mode="${v}">${t}</button>`).join('')}
    </div>${open ? `<p class="pjb-open-note">${open}</p>` : ''}`;
  }

  // Is the chosen place one that takes bookings? null while no city is chosen yet.
  function placeOpen() {
    if (d.mode === 'online') {
      const k = countryBySlug(d.country);
      return !!(k && k.live);
    }
    if (!d.city) return null;
    const c = cityBySlug(d.city);
    return !!(c && c.live);
  }

  // Where the visitor is, as the waitlist wants it.
  function soonPlace() {
    if (d.mode === 'online') {
      const k = countryBySlug(d.country);
      return { kind: 'country', place: k ? k.slug : (d.country === 'india' ? 'india' : 'other'), placeName: k ? k.name : (d.country === 'india' ? 'India (online)' : (d.abroadCity || '')) };
    }
    const c = cityBySlug(d.city);
    return { kind: 'city', place: c ? c.slug : 'other', placeName: c ? c.name : (d.otherCity || '') };
  }

  function soonBox() {
    const p = soonPlace();
    const name = p.place === 'other' ? (p.placeName || T('your city')) : T(p.placeName);
    const key = `${p.kind}:${p.place}:${p.placeName}`;
    const title = d.mode === 'online' ? T('Online puja is coming soon') : T('Coming soon to {city}', { city: name });
    const open = LIVE_CITIES.map((c) => T(c.name)).join(', ');
    return `<div class="pjb-soon">
      <span class="pjb-soon-badge">${T('Coming soon')}</span>
      <h3>${esc(title)}</h3>
      <p>${d.mode === 'online' ? T('We are preparing live online pujas with pandits in India. Tap below and we will tell you the day it opens.') : T('We are bringing verified pandits to {city}. Tap below and we will tell you the day bookings open there.', { city: esc(name) })}</p>
      ${open && d.mode !== 'online' ? `<p class="pjb-soon-small">${T('Pandit at home is open in {cities} today.', { cities: esc(open) })}</p>` : ''}
      ${notified.has(key)
        ? `<p class="pjb-soon-done">${T('Done. We will tell you as soon as it opens.')}</p>`
        : `<button type="button" class="pjb-btn pjb-btn-gold" data-act="notify">${T('Notify me when it opens')}</button>`}
      ${errors.notify ? `<p class="pjb-err">${esc(errors.notify)}</p>` : ''}
    </div>`;
  }

  function stepper() {
    return `<ol class="pjb-steps" aria-label="${T('Booking steps')}">${STEPS.map((s, i) => `
      <li class="${i < d.step ? 'is-done' : ''} ${i === d.step ? 'is-current' : ''}" ${i === d.step ? 'aria-current="step"' : ''}>
        <span class="pjb-dot">${i < d.step ? '✓' : i + 1}</span><span class="pjb-step-label">${T(i === 2 && d.mode === 'online' ? 'Where you are' : s)}</span>
      </li>`).join('')}</ol>`;
  }

  // ── step 1: your details, with the OTP inline ──────────────────────────────
  function phoneBlock() {
    if (isSignedIn()) {
      const u = getUser() || {};
      return `<div class="pjb-field"><span class="pjb-label">${T('Mobile number')}</span>
        <div class="pjb-verified"><span>+91 ${esc(u.phoneNumber || '')}</span><b>✓ ${T('Verified')}</b></div></div>`;
    }
    if (otp.phase === 'phone') {
      return `<div class="pjb-field${otp.error ? ' has-err' : ''}"><span class="pjb-label">${T('Mobile number')}</span>
        <div class="pjb-phone">
          <span class="pjb-cc">+91</span>
          <input class="pjb-input" name="phone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="10" placeholder="98765 43210" value="${esc(otp.phone)}">
          <button type="button" class="pjb-otp-btn" data-act="send-otp" ${busy ? 'disabled' : ''}>${busy ? T('Sending…') : T('Get OTP')}</button>
        </div>
        ${otp.error ? `<span class="pjb-err">${esc(otp.error)}</span>` : `<span class="pjb-hint">${T('Our team calls you on this number about the puja.')}</span>`}</div>`;
    }
    const left = Math.max(0, Math.ceil((otp.resendAt - Date.now()) / 1000));
    return `<div class="pjb-field${otp.error ? ' has-err' : ''}"><span class="pjb-label">${T('Enter the OTP')}</span>
      <div class="pjb-otp-sent">${T('Sent to {phone}', { phone: `+91 ${esc(otp.phone)}` })} · <button type="button" class="pjb-link" data-act="change-phone">${T('change')}</button></div>
      <input class="pjb-input pjb-otp" name="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="------">
      ${otp.error ? `<span class="pjb-err">${esc(otp.error)}</span>` : ''}
      <button type="button" class="pjb-link pjb-resend" data-act="resend" ${left > 0 ? 'disabled' : ''}>${left > 0 ? T('Resend OTP in {s}s', { s: left }) : T('Resend OTP')}</button></div>`;
  }

  function stepDetails() {
    return `${phoneBlock()}
      ${field(T('Your name'), input('name', `autocomplete="name" placeholder="${T('Full name')}" maxlength="80"`), 'name')}
      ${field(T('Pandit Ji should speak'), select('language', CATALOG.languages.map((l) => [l, T(l)])), 'language')}`;
  }

  // ── step 2: puja details ──────────────────────────────────────────────────
  function stepPuja() {
    return `${field(T('Which puja?'), select('puja', [['', T('Choose a puja')], ...CATALOG.pujas.map((x) => [x.slug, T(x.name)]), ['other', T('Other puja (describe it below)')]]), 'puja')}
      ${d.puja === 'other' ? field(T('Name of the puja'), input('otherPuja', `placeholder="${T('e.g. Durga Saptashati Path')}" maxlength="80"`), 'otherPuja') : ''}
      <div class="pjb-field"><span class="pjb-label">${T('Samagri (puja materials)')}</span>${seg('samagri', [['with', T('With samagri'), T('Pandit Ji brings it')], ['without', T('Without samagri'), T('I will arrange it')]])}</div>
      <div class="pjb-field${errors.date ? ' has-err' : ''}"><span class="pjb-label">${T('Puja date')}</span>
        <input class="pjb-input" type="date" name="date" min="${todayIso()}" value="${esc(d.date)}" ${d.panditDecides ? 'disabled' : ''}>
        <label class="pjb-check"><input type="checkbox" name="panditDecides" ${d.panditDecides ? 'checked' : ''}><span>${T('Let Pandit Ji decide the muhurat (auspicious date and time)')}</span></label>
        ${err('date')}</div>
      ${field(T('Time of day'), select('slot', CATALOG.slots.map((s) => [s.key, T(s.label)])), 'slot')}
      ${field(T('Anything Pandit Ji should know? (optional)'), `<textarea class="pjb-input" name="notes" rows="2" maxlength="600" placeholder="${T('Your community or tradition, number of people, gotra, a nearby landmark…')}">${esc(d.notes)}</textarea>`, 'notes')}`;
  }

  // ── step 3: address, summary, confirm ─────────────────────────────────────
  function summary() {
    const when = d.panditDecides ? T('Pandit Ji will suggest the muhurat') : (d.date ? fmtDate(d.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '');
    const slot = T(CATALOG.slots.find((s) => s.key === d.slot)?.label || '');
    const rows = [
      [T('Puja'), `${pujaName()} · ${d.samagri === 'with' ? T('with samagri') : T('without samagri')}`, 1],
      [T('When'), `${when} · ${slot}`, 1],
      [T('Name'), `${d.name} · ${T(d.language)}`, 0],
    ];
    return `<dl class="pjb-summary">${rows.map(([k, v, step]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd><button type="button" class="pjb-link" data-goto="${step}">${T('Edit')}</button></div>`).join('')}</dl>`;
  }

  const ADDRESS_FIELDS = ['city', 'otherCity', 'state', 'house', 'locality', 'pincode'];
  const savedPicked = () => !!(addresses && addresses.some((a) => a.id === d.addrId));
  // The typed fields show for a new address, and also when a saved one is missing
  // something the booking needs, so the customer can see and fill the gap.
  const showAddressFields = () => !savedPicked() || ADDRESS_FIELDS.some((k) => errors[k]);

  function savedAddresses() {
    if (!addresses || !addresses.length) return '';
    const opt = (id, title, sub) => `<label class="pjb-addr ${d.addrId === id ? 'is-on' : ''}"><input type="radio" name="addrId" value="${esc(id)}" ${d.addrId === id ? 'checked' : ''}><span><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span></label>`;
    return `<div class="pjb-field"><span class="pjb-label">${T('Where should Pandit Ji come?')}</span>
      <div class="pjb-addrs">${addresses.map((a) => opt(a.id, esc(a.house_flat || ''), esc([a.street_area, a.city, a.pincode].filter(Boolean).join(', ')))).join('')}
      ${opt('new', T('Add a new address'), T('It will be saved to your account'))}</div></div>`;
  }

  function stepAddress() {
    if (placeOpen() === false) {
      const chooser = d.mode === 'online'
        ? `${field(T('Country'), select('country', [['india', T('India')], ...CATALOG.countries.map((c) => [c.slug, T(c.name)]), ['other', T('Other country')]]), 'country')}`
        : `${savedAddresses()}${showAddressFields() ? `${field(T('City'), select('city', [['', T('Choose your city')], ...CATALOG.cities.map((c) => [c.slug, `${T(c.name)}, ${T(c.state)}${c.live ? '' : ` (${T('coming soon')})`}`]), ['other', T('Other city')]]), 'city')}
        ${d.city === 'other' ? field(T('City name'), input('otherCity', 'maxlength="60"'), 'otherCity') : ''}` : ''}`;
      return `${chooser}${soonBox()}`;
    }
    const place = d.mode === 'online'
      ? `<p class="pjb-note">${T('For an online puja the pandit joins a video call. We only need to know your country and city to schedule it in your time.')}</p>
        <div class="pjb-two">
          ${field(T('Country'), select('country', [['india', T('India')], ...CATALOG.countries.map((c) => [c.slug, T(c.name)]), ['other', T('Other country')]]), 'country')}
          ${field(T('City'), input('abroadCity', `placeholder="${T('e.g. New Jersey')}" maxlength="80"`), 'abroadCity')}
        </div>`
      : `${savedAddresses()}${showAddressFields() ? `${field(T('City'), select('city', [['', T('Choose your city')], ...CATALOG.cities.map((c) => [c.slug, `${T(c.name)}, ${T(c.state)}${c.live ? '' : ` (${T('coming soon')})`}`]), ['other', T('Other city')]]), 'city')}
        ${d.city === 'other' ? `<div class="pjb-two">${field(T('City name'), input('otherCity', 'maxlength="60"'), 'otherCity')}${field(T('State'), input('state', 'maxlength="60"'), 'state')}</div>` : ''}
        ${field(T('House / flat no., floor, building'), input('house', `autocomplete="address-line1" maxlength="120" placeholder="${T('e.g. Flat 204, Tower B, Shanti Residency')}"`), 'house')}
        <div class="pjb-two">
          ${field(T('Area / locality'), input('locality', `autocomplete="address-line2" maxlength="120" placeholder="${T('e.g. Malviya Nagar')}"`), 'locality')}
          ${field(T('Pincode'), input('pincode', `inputmode="numeric" maxlength="6" autocomplete="postal-code" placeholder="${T('6 digits')}"`), 'pincode')}
        </div>
        ${field(T('Landmark (optional)'), input('landmark', `maxlength="120" placeholder="${T('e.g. near the Shiv temple')}"`), 'landmark')}` : ''}`;
    return `${place}
      ${summary()}
      <label class="pjb-check ${errors.agree ? 'has-err' : ''}"><input type="checkbox" name="agree" ${d.agree ? 'checked' : ''}><span>${T('I agree that Astrowani may call me on my number about this booking, and to the {terms}.', { terms: `<a href="https://astrowani.com/term_conditions/" target="_blank" rel="noopener">${T('Terms')}</a>` })}</span></label>
      ${err('agree')}
      ${errors.form ? `<p class="pjb-err pjb-form-err">${esc(errors.form)}</p>` : ''}`;
  }

  function trust() {
    return `<ul class="pjb-trust">
      <li>${T('Nothing to pay now')}</li><li>${T('Verified pandits')}</li><li>${T('Pay after the puja')}</li>
    </ul>`;
  }

  function doneView() {
    const steps = [
      [T('Request received'), T('Just now'), true],
      [T('Our team calls you'), T('Usually within 30 to 40 minutes, 8 am to 9 pm'), false],
      [T('Pandit assigned and confirmed'), T('Name, date and final price agreed with you'), false],
      [T('Puja performed'), T('Pay Pandit Ji after the puja'), false],
    ];
    return `${head()}
      <div class="pjb-body pjb-done">
        <div class="pjb-tick" aria-hidden="true">✓</div>
        <h2 class="pjb-done-title">${T('Your request has been sent')}</h2>
        <p class="pjb-done-ref">${T('booking number')} <b>${esc(done.reference)}</b></p>
        <ol class="pjb-timeline">${steps.map(([t, s, ok]) => `<li class="${ok ? 'is-done' : ''}"><b>${t}</b><span>${s}</span></li>`).join('')}</ol>
        <p class="pjb-note">${T('Nothing has been charged. Keep your phone nearby: our team will call you on {phone}.', { phone: `+91 ${esc((getUser() || {}).phoneNumber || '')}` })}</p>
      </div>
      <footer class="pjb-foot">
        <a class="pjb-btn pjb-btn-ghost" href="my-pujas.html">${T('See my bookings')}</a>
        ${popup ? `<button type="button" class="pjb-btn pjb-btn-gold" data-act="close">${T('Done')}</button>` : `<a class="pjb-btn pjb-btn-gold" href="book-pandit.html">${T('Book another puja')}</a>`}
      </footer>`;
  }

  function render() {
    if (done) { host.innerHTML = `<div class="pjb${popup ? ' pjb-popup' : ''}">${doneView()}</div>`; return; }
    const body = [stepDetails, stepPuja, stepAddress][d.step]();
    const next = d.step === 2 ? (busy ? T('Sending…') : T('Confirm booking')) : T('Continue');
    host.innerHTML = `<div class="pjb${popup ? ' pjb-popup' : ''}">
      ${head()}
      ${modeTabs()}
      ${stepper()}
      <div class="pjb-body">${body}</div>
      <footer class="pjb-foot">
        ${d.step > 0 ? `<button type="button" class="pjb-btn pjb-btn-ghost" data-act="back">${T('Back')}</button>` : '<span></span>'}
        ${d.step === 2 && placeOpen() === false ? '<span></span>' : `<button type="button" class="pjb-btn pjb-btn-gold" data-act="next" ${busy ? 'disabled' : ''}>${next}</button>`}
      </footer>
      ${trust()}
    </div>`;
  }

  // ── behaviour ─────────────────────────────────────────────────────────────
  function readForm() {
    const patch = {};
    host.querySelectorAll('input[name], select[name], textarea[name]').forEach((el) => {
      if (el.name === 'phone' || el.name === 'otp') return;
      if (el.type === 'radio') { if (el.checked) patch[el.name] = el.value; }
      else if (el.type === 'checkbox') patch[el.name] = el.checked;
      else if (!el.disabled) patch[el.name] = el.value.trim();
    });
    set(patch);
  }

  const focusFirst = (sel) => requestAnimationFrame(() => host.querySelector(sel)?.focus());

  function startResendTimer() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (!host.isConnected) return clearInterval(timer);
      const btn = host.querySelector('[data-act="resend"]');
      if (!btn) return;
      const left = Math.max(0, Math.ceil((otp.resendAt - Date.now()) / 1000));
      btn.disabled = left > 0;
      btn.textContent = left > 0 ? T('Resend OTP in {s}s', { s: left }) : T('Resend OTP');
      if (!left) clearInterval(timer);
    }, 1000);
  }

  async function sendOtp() {
    if (busy) return;
    readForm();
    const digits = String(host.querySelector('input[name="phone"]')?.value || otp.phone).replace(/\D/g, '').slice(-10);
    otp.phone = digits;
    if (digits.length !== 10) { otp.error = T('Please enter a valid 10-digit mobile number.'); render(); return; }
    otp.error = '';
    busy = true; render();
    try {
      await api.post('/api/users/mobile-otp-request', { phoneNumber: digits }, { auth: false });
      track('login_otp_sent', { surface: 'puja_booking' });
      busy = false;
      otp = { ...otp, phase: 'otp', resendAt: Date.now() + RESEND_SECONDS * 1000 };
      render();
      startResendTimer();
      focusFirst('input[name="otp"]');
    } catch (e) {
      busy = false;
      otp.error = e instanceof ApiError ? e.message : T('Could not send the OTP. Please try again.');
      track('login_failed', { stage: 'otp_request', surface: 'puja_booking' });
      render();
    }
  }

  let continueAfterVerify = false;

  async function verifyOtp(code) {
    if (busy) return;
    readForm();
    busy = true;
    const box = host.querySelector('input[name="otp"]');
    if (box) box.disabled = true;
    try {
      const body = { phoneNumber: otp.phone, otp: code };
      if (d.name) body.name = d.name;
      const res = await api.post('/api/users/mobile-otp-verify', body, { auth: false });
      if (!res?.token) throw new ApiError(res?.message || T('Could not sign you in.'));
      track(res.isNewAccount ? 'signup_completed' : 'login_completed', { surface: 'puja_booking' });
      busy = false;
      clearInterval(timer);
      otp = { phase: 'phone', phone: '', resendAt: 0, error: '' };
      if (!d.name && res.user?.name) set({ name: res.user.name });
      // signIn fires onAuthChange, which re-renders with the verified number.
      signIn(res.token, { id: res.user?.id, phoneNumber: res.user?.phoneNumber || body.phoneNumber, name: d.name || res.user?.name || '' });
      render();
      if (continueAfterVerify) { continueAfterVerify = false; host.querySelector('[data-act="next"]')?.click(); return; }
      if (!d.name) focusFirst('input[name="name"]');
    } catch (e) {
      busy = false;
      continueAfterVerify = false;
      otp.error = e instanceof ApiError ? e.message : T('Could not verify that OTP.');
      track('login_failed', { stage: 'otp_verify', surface: 'puja_booking' });
      render();
      focusFirst('input[name="otp"]');
    }
  }

  function validate(step) {
    const e = {};
    if (step === 0) {
      if (!isSignedIn()) e.phone = otp.phase === 'otp' ? T('Please enter the OTP you received.') : T('Please verify your mobile number.');
      if (!d.name || d.name.length < 2) e.name = T('Please enter your name.');
    } else if (step === 1) {
      if (!d.puja) e.puja = T('Please choose a puja.');
      if (d.puja === 'other' && d.otherPuja.length < 3) e.otherPuja = T('Please tell us which puja.');
      if (!d.panditDecides) {
        if (!d.date) e.date = T('Choose a date, or let Pandit Ji decide.');
        else if (d.date < todayIso()) e.date = T('That date has passed.');
      }
    } else if (step === 2) {
      if (d.mode === 'online') {
        if (!d.abroadCity) e.abroadCity = T('Please enter your city.');
      } else {
        if (!d.city) e.city = T('Please choose your city.');
        if (d.city === 'other' && !d.otherCity) e.otherCity = T('Please enter the city.');
        if (d.city === 'other' && !d.state) e.state = T('Please enter the state.');
        if (!d.house) e.house = T('Please enter the house or flat number.');
        if (!d.locality) e.locality = T('Please enter the area or locality.');
        if (!/^[1-9][0-9]{5}$/.test(d.pincode)) e.pincode = T('Please enter a 6-digit pincode.');
      }
      if (!d.agree) e.agree = T('Please tick to continue.');
    }
    return e;
  }

  // A friend's share link, remembered by script.js for 30 days. The server checks
  // whether it qualifies (a NEW customer's first booking); nothing is shown here.
  function referralCode() {
    try {
      const r = JSON.parse(localStorage.getItem('aw_ref') || 'null');
      return r && r.code && Date.now() - r.at < 30 * 86400000 ? r.code : null;
    } catch (_) { return null; }
  }

  function payload() {
    const c = cityBySlug(d.city);
    return {
      referralCode: referralCode(),
      // Where this customer first came from (aw/analytics.js firstVisit), saved on the booking.
      ...firstVisit(),
      // The latest Google Ads click, so a completed puja can be reported back to Google.
      ...adClick(),
      pujaSlug: d.puja,
      otherPuja: d.puja === 'other' ? d.otherPuja : null,
      samagri: d.samagri === 'with',
      mode: d.mode,
      preferredDate: d.panditDecides ? null : d.date,
      panditDecides: !!d.panditDecides,
      timeSlot: d.slot,
      language: d.language,
      customerName: d.name,
      notes: d.notes || null,
      citySlug: d.mode === 'home' && c ? c.slug : null,
      cityName: d.mode === 'home' ? (c ? c.name : d.otherCity) : d.abroadCity,
      state: d.mode === 'home' ? (c ? c.state : d.state) : null,
      countrySlug: d.mode === 'online' ? (d.country || 'india') : 'india',
      addressLine: d.mode === 'home' ? d.house : null,
      locality: d.mode === 'home' ? d.locality : null,
      landmark: d.mode === 'home' ? (d.landmark || null) : null,
      pincode: d.mode === 'home' ? d.pincode : null,
    };
  }

  // A brand-new account has no name yet; the booking's name is the obvious one.
  async function saveNameIfNew() {
    const u = getUser() || {};
    if (u.name || !d.name) return;
    try { await api.put('/api/users/profile', { name: d.name }); } catch (_) { /* the booking still goes through */ }
    signIn(getToken(), { ...u, name: d.name });
  }

  async function submit() {
    busy = true; errors = {}; render();
    try {
      await saveNameIfNew();
      const res = await api.post('/api/puja/bookings', payload());
      await rememberAddress();
      track('puja_booking_requested', { booking_ref: res && res.booking && res.booking.reference, puja: d.puja, samagri: d.samagri, mode: d.mode, city: d.city || d.country, surface: popup ? 'popup' : 'page' });
      try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {}
      busy = false;
      done = res.booking;
      render();
    } catch (e) {
      busy = false;
      track('puja_booking_failed', { code: (e && e.code) || (e instanceof ApiError ? 'api' : 'network'), step: 3, puja: d.puja || 'none', mode: d.mode, surface: popup ? 'popup' : 'page' });
      errors = { form: e instanceof ApiError ? e.message : T('Could not send your request. Please try again.') };
      render();
    }
  }

  function goto(step) {
    readForm();
    errors = {};
    set({ step });
    trackStep();
    render();
    host.querySelector('.pjb-body')?.scrollTo?.({ top: 0 });
    if (!popup) host.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  host.addEventListener('change', (e) => {
    const n = e.target.name;
    if (!n || n === 'phone' || n === 'otp') return;
    readForm();
    if (n === 'addrId') {
      const a = (addresses || []).find((x) => x.id === e.target.value);
      if (a) applyAddress(a);
      else set({ addrId: 'new', city: '', otherCity: '', state: '', house: '', locality: '', landmark: '', pincode: '' });
      ADDRESS_FIELDS.forEach((k) => delete errors[k]);
      render();
      return;
    }
    if (['puja', 'samagri', 'panditDecides', 'date', 'city', 'country'].includes(n)) {
      delete errors[n === 'panditDecides' ? 'date' : n];
      render();
    } else if (n === 'agree' && errors.agree && e.target.checked) {
      delete errors.agree;
      render();
    }
  });

  host.addEventListener('input', (e) => {
    if (e.target.name !== 'otp') return;
    const code = e.target.value.replace(/\D/g, '');
    if (code.length === 6) verifyOtp(code);
  });

  host.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.name === 'phone') { e.preventDefault(); sendOtp(); }
  });

  host.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act], [data-goto], [data-mode]');
    if (!t || t.disabled) return;
    if (t.dataset.goto != null) { goto(Number(t.dataset.goto)); return; }
    if (t.dataset.mode) { readForm(); set({ mode: t.dataset.mode }); render(); return; }
    const act = t.dataset.act;
    if (act === 'close') shut();
    else if (act === 'send-otp') sendOtp();
    else if (act === 'resend') { otp.phase = 'phone'; sendOtp(); }
    else if (act === 'change-phone') { otp = { ...otp, phase: 'phone', error: '' }; clearInterval(timer); render(); focusFirst('input[name="phone"]'); }
    else if (act === 'back') goto(d.step - 1);
    else if (act === 'notify') {
      readForm();
      const p = soonPlace();
      if (p.place === 'other' && (!p.placeName || p.placeName.length < 2)) { errors.notify = T('Please tell us your city.'); render(); return; }
      delete errors.notify;
      t.disabled = true;
      notifyMe({ ...p, puja: d.puja && d.puja !== 'other' ? d.puja : null }).then((ok) => {
        if (ok) { notified.add(`${p.kind}:${p.place}:${p.placeName}`); track('puja_booking_waitlist', { place: p.place, mode: d.mode }); }
        render();
      });
    }
    else if (act === 'next') {
      // Continue pressed while the OTP is still being checked: carry on as soon as
      // it is, instead of swallowing the tap (it used to need a second Continue).
      if (busy) { if (d.step === 0) continueAfterVerify = true; return; }
      readForm();
      errors = validate(d.step);
      if (Object.keys(errors).length) {
        track('puja_booking_error', { step: d.step + 1, step_name: STEP_NAMES[d.step], fields: Object.keys(errors).sort().join(',').slice(0, 100), surface: popup ? 'popup' : 'page' });
        if (errors.phone) otp.error = errors.phone;
        render();
        host.querySelector('.has-err')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (d.step === 2) { submit(); return; }
      goto(d.step + 1);
    }
  });

  // A draft saved past step 1 by someone who has since signed out starts again
  // at step 1, which is where the number is verified.
  if (d.step > 0 && !isSignedIn()) set({ step: 0 });
  render();
  loadAddresses();
  if (d.step === 0 && !isSignedIn()) focusFirst('input[name="phone"]');
}

