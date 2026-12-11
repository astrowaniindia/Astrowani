import { api, ApiError } from './api.js?v=86';
import { requireSignIn } from './auth.js?v=86';
import { isSignedIn, getUser, onAuthChange } from './session.js?v=86';
import { toast, esc } from './ui.js?v=86';
import { track } from './analytics.js?v=86';
import { CATALOG } from './puja-catalog.js?v=86';

/**
 * book-puja.html: the doorstep booking, as a real page with four steps.
 *
 *   1 Your details   sign in with mobile OTP (the site's one popup), name, language
 *   2 Puja details   puja, package, samagri, at home / online, date or "Pandit Ji decides", slot
 *   3 Address        where the pandit comes (or, online, the country and city)
 *   4 Review         summary, "pay after the puja", confirm
 *   then the confirmation screen with the booking number and what happens next.
 *
 * It is a page and not a popup on purpose: popups on this site are for sign-in
 * only (owner's rule). Sign-in is the one step that opens the existing popup
 * (aw/auth.js), so the booking belongs to the same customer account as the app.
 *
 * NOTHING IS PAID HERE. POST /api/puja/bookings stores a request; our team calls
 * back to confirm the pandit and the final price, and the customer pays the
 * pandit after the puja. The "from" prices are shown as a starting point only.
 *
 * The URL carries the choices made on the puja/city pages
 * (?puja=&package=&city=&country=&mode=&samagri=), and the draft is kept in
 * sessionStorage so a reload or a sign-in never loses what was typed.
 */

const DRAFT_KEY = 'aw_puja_draft';
const STEPS = ['Your details', 'Puja details', 'Address', 'Review'];
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const pujaBySlug = (s) => CATALOG.pujas.find((p) => p.slug === s);
const cityBySlug = (s) => CATALOG.cities.find((c) => c.slug === s);
const countryBySlug = (s) => CATALOG.countries.find((c) => c.slug === s);

function todayIso() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function initialDraft() {
  const q = new URLSearchParams(location.search);
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || '{}'); } catch (_) {}
  // A link from a puja/city page is a fresh intent: it wins over an old draft.
  const fromUrl = {};
  if (q.get('puja') && (pujaBySlug(q.get('puja')) || q.get('puja') === 'other')) fromUrl.puja = q.get('puja');
  if (['basic', 'standard', 'premium'].includes(q.get('package'))) fromUrl.package = q.get('package');
  if (['with', 'without'].includes(q.get('samagri'))) fromUrl.samagri = q.get('samagri');
  if (cityBySlug(q.get('city'))) { fromUrl.city = q.get('city'); fromUrl.mode = 'home'; }
  if (countryBySlug(q.get('country'))) { fromUrl.country = q.get('country'); fromUrl.mode = 'online'; }
  if (q.get('mode') === 'online' || q.get('mode') === 'home') fromUrl.mode = q.get('mode');
  const hasIntent = Object.keys(fromUrl).length > 0;
  const base = hasIntent ? {} : saved;
  const user = getUser() || {};
  return {
    step: 0,
    name: user.name || '',
    language: 'Hindi',
    puja: '',
    otherPuja: '',
    package: 'standard',
    samagri: 'without',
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
    ...base,
    ...fromUrl,
    step: hasIntent ? 0 : (base.step || 0),
  };
}

export function initBooking(root) {
  if (!root) return;
  let d = initialDraft();
  let busy = false;
  let errors = {};

  const save = () => { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (_) {} };
  const set = (patch) => { d = { ...d, ...patch }; save(); };

  track('puja_booking_opened', { puja: d.puja || 'none', city: d.city || '', mode: d.mode });

  function stepper() {
    return `<ol class="pj-stepper" aria-label="Booking steps">${STEPS.map((s, i) => `
      <li class="${i < d.step ? 'is-done' : ''} ${i === d.step ? 'is-current' : ''}" ${i === d.step ? 'aria-current="step"' : ''}>
        <span class="pj-stepper-dot">${i < d.step ? '✓' : i + 1}</span><span class="pj-stepper-label">${s}</span>
      </li>`).join('')}</ol>`;
  }

  const err = (k) => (errors[k] ? `<span class="pj-field-err">${esc(errors[k])}</span>` : '');
  const field = (label, inner, k, hint = '') => `<label class="aw-field${errors[k] ? ' has-err' : ''}"><span class="aw-field-label">${label}</span>${inner}${hint ? `<span class="pj-hint">${hint}</span>` : ''}${err(k)}</label>`;
  const input = (k, attrs = '') => `<input class="pj-input" name="${k}" value="${esc(d[k] || '')}" ${attrs}>`;
  const select = (k, opts) => `<select class="pj-input" name="${k}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(d[k]) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;

  function summaryBox() {
    const p = pujaBySlug(d.puja);
    if (!p) return '';
    const pk = p.packages[d.package];
    const price = pk.price + (d.samagri === 'with' ? pk.samagri : 0);
    return `<aside class="pj-summary aw-card">
      <div class="pj-side-title">Your puja</div>
      <div class="pj-summary-name">${esc(p.name)}</div>
      <div class="pj-summary-row"><span>${esc(CATALOG.tiers.find((t) => t.key === d.package).name)} package</span><span>from ${inr(price)}</span></div>
      <div class="pj-summary-row"><span>Samagri</span><span>${d.samagri === 'with' ? 'Included' : 'Not included'}</span></div>
      <div class="pj-summary-row"><span>${pk.pandits} ${pk.pandits === 1 ? 'pandit' : 'pandits'}</span><span>about ${pk.hours} h</span></div>
      <p class="pj-summary-note">Pay after the puja. The final price is confirmed on the call.</p>
    </aside>`;
  }

  function stepDetails() {
    if (!isSignedIn()) {
      return `<div class="aw-card pj-step-card">
        <h2 class="aw-card-title">Continue with your mobile number</h2>
        <p class="aw-card-text">We use your number to call you back about this puja. It is the same Astrowani account you use in the app.</p>
        <button type="button" class="aw-btn aw-btn-gold aw-btn-block" data-act="signin">Continue with mobile number</button>
        <p class="aw-fineprint">You will receive a one-time password by SMS.</p>
      </div>`;
    }
    const u = getUser() || {};
    return `<div class="aw-card pj-step-card">
      <h2 class="aw-card-title">Your details</h2>
      <div class="pj-signed">Signed in as <b>+91 ${esc(u.phoneNumber || '')}</b></div>
      ${field('Your name', input('name', 'autocomplete="name" placeholder="Full name" maxlength="80"'), 'name')}
      ${field('Pandit Ji should speak', select('language', CATALOG.languages.map((l) => [l, l])), 'language', 'We assign a pandit who performs the puja in this language.')}
    </div>`;
  }

  function stepPuja() {
    const p = pujaBySlug(d.puja);
    const pkgs = p ? CATALOG.tiers.map((t) => {
      const pk = p.packages[t.key];
      const price = pk.price + (d.samagri === 'with' ? pk.samagri : 0);
      return `<label class="pj-radio-card ${d.package === t.key ? 'is-on' : ''}">
        <input type="radio" name="package" value="${t.key}" ${d.package === t.key ? 'checked' : ''}>
        <span class="pj-radio-title">${t.name}</span>
        <span class="pj-radio-price">from ${inr(price)}</span>
        <span class="pj-radio-sub">${pk.pandits} ${pk.pandits === 1 ? 'pandit' : 'pandits'} · about ${pk.hours} h</span>
      </label>`;
    }).join('') : '';
    const radios = (k, opts) => `<div class="pj-seg">${opts.map(([v, t]) => `<label class="pj-seg-opt ${d[k] === v ? 'is-on' : ''}"><input type="radio" name="${k}" value="${v}" ${d[k] === v ? 'checked' : ''}>${t}</label>`).join('')}</div>`;
    return `<div class="aw-card pj-step-card">
      <h2 class="aw-card-title">Puja details</h2>
      ${field('Which puja?', select('puja', [['', 'Choose a puja'], ...CATALOG.pujas.map((x) => [x.slug, x.name]), ['other', 'Other puja (describe it below)']]), 'puja')}
      ${d.puja === 'other' ? field('Name of the puja', input('otherPuja', 'placeholder="e.g. Durga Saptashati Path" maxlength="80"'), 'otherPuja') : ''}
      ${p ? `<div class="aw-field"><span class="aw-field-label">Package</span><div class="pj-radio-cards">${pkgs}</div></div>` : ''}
      <div class="aw-field"><span class="aw-field-label">Samagri (puja materials)</span>${radios('samagri', [['without', 'I will arrange it'], ['with', 'Pandit Ji brings it']])}</div>
      <div class="aw-field"><span class="aw-field-label">Where</span>${radios('mode', [['home', 'At my home'], ['online', 'Online (video call)']])}</div>
      <div class="pj-two">
        ${field('Preferred date', `<input class="pj-input" type="date" name="date" min="${todayIso()}" value="${esc(d.date)}" ${d.panditDecides ? 'disabled' : ''}>`, 'date')}
        ${field('Time of day', select('slot', CATALOG.slots.map((s) => [s.key, s.label])), 'slot')}
      </div>
      <label class="pj-check"><input type="checkbox" name="panditDecides" ${d.panditDecides ? 'checked' : ''}><span>Let Pandit Ji decide the muhurat (auspicious date and time)</span></label>
      ${field('Anything Pandit Ji should know? (optional)', `<textarea class="pj-input" name="notes" rows="3" maxlength="600" placeholder="Your community or tradition, number of people, gotra, a nearby landmark…">${esc(d.notes)}</textarea>`, 'notes')}
    </div>`;
  }

  function stepAddress() {
    if (d.mode === 'online') {
      return `<div class="aw-card pj-step-card">
        <h2 class="aw-card-title">Where are you?</h2>
        <p class="aw-card-text">For an online puja the pandit joins a video call. We only need to know your country and city to schedule it in your time.</p>
        ${field('Country', select('country', [['india', 'India'], ...CATALOG.countries.map((c) => [c.slug, c.name]), ['other', 'Other country']]), 'country')}
        ${field('City', input('abroadCity', 'placeholder="e.g. New Jersey" maxlength="80"'), 'abroadCity')}
      </div>`;
    }
    const cities = [['', 'Choose your city'], ...CATALOG.cities.map((c) => [c.slug, `${c.name}, ${c.state}`]), ['other', 'Other city']];
    return `<div class="aw-card pj-step-card">
      <h2 class="aw-card-title">Puja address</h2>
      <p class="aw-card-text">Where should Pandit Ji come? Only our team and the assigned pandit see this.</p>
      ${field('City', select('city', cities), 'city')}
      ${d.city === 'other' ? `<div class="pj-two">${field('City name', input('otherCity', 'maxlength="60"'), 'otherCity')}${field('State', input('state', 'maxlength="60"'), 'state')}</div>` : ''}
      ${field('House / flat no., floor, building', input('house', 'autocomplete="address-line1" maxlength="120" placeholder="e.g. Flat 204, Tower B, Shanti Residency"'), 'house')}
      ${field('Area / locality', input('locality', 'autocomplete="address-line2" maxlength="120" placeholder="e.g. Malviya Nagar"'), 'locality')}
      <div class="pj-two">
        ${field('Landmark (optional)', input('landmark', 'maxlength="120" placeholder="e.g. near the Shiv temple"'), 'landmark')}
        ${field('Pincode', input('pincode', 'inputmode="numeric" maxlength="6" autocomplete="postal-code" placeholder="6 digits"'), 'pincode')}
      </div>
    </div>`;
  }

  function placeText() {
    if (d.mode === 'online') {
      const c = d.country === 'india' ? 'India' : (countryBySlug(d.country)?.name || 'Other country');
      return `Online video call · ${esc(d.abroadCity)}, ${esc(c)}`;
    }
    const c = cityBySlug(d.city);
    const cityName = c ? `${c.name}, ${c.state}` : `${d.otherCity}, ${d.state}`;
    return [d.house, d.locality, d.landmark, cityName, d.pincode].filter(Boolean).map(esc).join(', ');
  }

  function stepReview() {
    const p = pujaBySlug(d.puja);
    const pujaName = p ? p.name : `Other: ${d.otherPuja}`;
    const when = d.panditDecides ? 'Pandit Ji will suggest the muhurat' : new Date(d.date + 'T00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
    const slot = CATALOG.slots.find((s) => s.key === d.slot)?.label || '';
    const rows = [
      ['Puja', pujaName, 1],
      ...(p ? [['Package', `${CATALOG.tiers.find((t) => t.key === d.package).name}, ${d.samagri === 'with' ? 'with samagri' : 'without samagri'}`, 1]] : []),
      ['When', `${when} · ${slot}`, 1],
      ['Where', placeText(), 2],
      ['Language', d.language, 0],
      ['Name', d.name, 0],
      ...(d.notes ? [['Notes', d.notes, 1]] : []),
    ];
    return `<div class="aw-card pj-step-card">
      <h2 class="aw-card-title">Check and confirm</h2>
      <dl class="pj-review">${rows.map(([k, v, step]) => `<div class="pj-review-row"><dt>${k}</dt><dd>${k === 'Where' ? v : esc(v)}</dd><button type="button" class="pj-edit" data-goto="${step}">Edit</button></div>`).join('')}</dl>
      <div class="pj-pay-note"><b>Zero upfront payment.</b> Our team will call you to confirm the pandit and the final price. You pay Pandit Ji after the puja is complete.</div>
      <label class="pj-check ${errors.agree ? 'has-err' : ''}"><input type="checkbox" name="agree" ${d.agree ? 'checked' : ''}><span>I agree that Astrowani may call me on my number about this booking, and to the <a href="https://astrowani.com/term_conditions/" target="_blank" rel="noopener">Terms</a>.</span></label>
      ${err('agree')}
      ${errors.form ? `<p class="aw-error">${esc(errors.form)}</p>` : ''}
    </div>`;
  }

  function render() {
    const body = [stepDetails, stepPuja, stepAddress, stepReview][d.step]();
    const canBack = d.step > 0;
    const nextLabel = d.step === 3 ? (busy ? 'Sending…' : 'Confirm booking') : 'Continue';
    const showNext = d.step !== 0 || isSignedIn();
    root.innerHTML = `${stepper()}
      <div class="pj-book-grid">
        <div>
          ${body}
          <div class="pj-nav">
            ${canBack ? '<button type="button" class="aw-btn aw-btn-ghost" data-act="back">Back</button>' : '<span></span>'}
            ${showNext ? `<button type="button" class="aw-btn aw-btn-gold" data-act="next" ${busy ? 'disabled' : ''}>${nextLabel}</button>` : ''}
          </div>
        </div>
        ${summaryBox()}
      </div>`;
  }

  function readForm() {
    const patch = {};
    root.querySelectorAll('input[name], select[name], textarea[name]').forEach((el) => {
      if (el.type === 'radio') { if (el.checked) patch[el.name] = el.value; }
      else if (el.type === 'checkbox') patch[el.name] = el.checked;
      else if (!el.disabled) patch[el.name] = el.value.trim();
    });
    set(patch);
  }

  function validate(step) {
    const e = {};
    if (step === 0) {
      if (!d.name || d.name.length < 2) e.name = 'Please enter your name.';
    } else if (step === 1) {
      if (!d.puja) e.puja = 'Please choose a puja.';
      if (d.puja === 'other' && d.otherPuja.length < 3) e.otherPuja = 'Please tell us which puja.';
      if (!d.panditDecides) {
        if (!d.date) e.date = 'Choose a date, or let Pandit Ji decide.';
        else if (d.date < todayIso()) e.date = 'That date has passed.';
      }
    } else if (step === 2) {
      if (d.mode === 'online') {
        if (!d.abroadCity) e.abroadCity = 'Please enter your city.';
      } else {
        if (!d.city) e.city = 'Please choose your city.';
        if (d.city === 'other' && !d.otherCity) e.otherCity = 'Please enter the city.';
        if (d.city === 'other' && !d.state) e.state = 'Please enter the state.';
        if (!d.house) e.house = 'Please enter the house or flat number.';
        if (!d.locality) e.locality = 'Please enter the area or locality.';
        if (!/^[1-9][0-9]{5}$/.test(d.pincode)) e.pincode = 'Please enter a 6-digit pincode.';
      }
    } else if (step === 3) {
      if (!d.agree) e.agree = 'Please tick to continue.';
    }
    return e;
  }

  function payload() {
    const c = cityBySlug(d.city);
    return {
      pujaSlug: d.puja,
      otherPuja: d.puja === 'other' ? d.otherPuja : null,
      package: d.puja === 'other' ? null : d.package,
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
      countrySlug: d.mode === 'online' ? d.country : 'india',
      addressLine: d.mode === 'home' ? d.house : null,
      locality: d.mode === 'home' ? d.locality : null,
      landmark: d.mode === 'home' ? (d.landmark || null) : null,
      pincode: d.mode === 'home' ? d.pincode : null,
    };
  }

  async function submit() {
    busy = true;
    errors = {};
    render();
    try {
      const res = await api.post('/api/puja/bookings', payload());
      track('puja_booking_requested', { puja: d.puja, package: d.package, mode: d.mode, city: d.city || d.country });
      try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {}
      showConfirmed(res.booking);
    } catch (e) {
      busy = false;
      errors = { form: e instanceof ApiError ? e.message : 'Could not send your request. Please try again.' };
      render();
    }
  }

  function showConfirmed(b) {
    const p = pujaBySlug(b.puja_slug);
    const name = p ? p.name : (b.other_puja || 'Puja');
    const steps = [
      ['Request received', 'Just now', true],
      ['Our team calls you', 'Usually within 30 to 40 minutes, 8 am to 9 pm', false],
      ['Pandit assigned and confirmed', 'Name, date and final price agreed with you', false],
      ['Puja performed', 'Pay Pandit Ji after the puja', false],
    ];
    root.innerHTML = `<div class="pj-done aw-card">
      <div class="pj-done-tick" aria-hidden="true">✓</div>
      <h2 class="aw-card-title">Your request has been sent</h2>
      <p class="aw-card-text">${esc(name)} · booking number <b>${esc(b.reference)}</b></p>
      <ol class="pj-timeline">${steps.map(([t, s, done]) => `<li class="${done ? 'is-done' : ''}"><b>${t}</b><span>${s}</span></li>`).join('')}</ol>
      <div class="pj-pay-note">Nothing has been charged. Keep your phone nearby: our team will call you on +91 ${esc((getUser() || {}).phoneNumber || '')}.</div>
      <div class="pj-done-actions">
        <a class="aw-btn aw-btn-gold" href="my-pujas.html">See my bookings</a>
        <a class="aw-btn aw-btn-ghost" href="book-pandit.html">Book another puja</a>
      </div>
    </div>`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  root.addEventListener('change', (e) => {
    if (!e.target.name) return;
    readForm();
    // These change what the step shows (packages, prices, address fields).
    if (['puja', 'samagri', 'mode', 'panditDecides', 'city', 'package', 'country'].includes(e.target.name)) {
      if (errors[e.target.name]) delete errors[e.target.name];
      render();
    } else if (e.target.name === 'agree' && errors.agree && e.target.checked) {
      delete errors.agree;
      render();
    }
  });

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act], [data-goto]');
    if (!t) return;
    if (t.dataset.goto != null) {
      readForm();
      errors = {};
      set({ step: Number(t.dataset.goto) });
      render();
      root.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const act = t.dataset.act;
    if (act === 'signin') {
      const ok = await requireSignIn({ reason: 'Sign in so our team can call you back about your puja.' });
      if (ok) {
        if (!d.name) set({ name: (getUser() || {}).name || '' });
        render();
      }
    } else if (act === 'back') {
      readForm();
      errors = {};
      set({ step: d.step - 1 });
      render();
    } else if (act === 'next') {
      if (busy) return;
      readForm();
      errors = validate(d.step);
      if (Object.keys(errors).length) {
        render();
        root.querySelector('.has-err')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (d.step === 3) { submit(); return; }
      set({ step: d.step + 1 });
      render();
      root.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  onAuthChange(({ token }) => {
    if (!token && d.step > 0) { set({ step: 0 }); toast('You were signed out. Please sign in again.'); }
    render();
  });

  render();
}
