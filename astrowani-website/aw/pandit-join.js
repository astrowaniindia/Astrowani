// "Join as a Pandit" (pandit-registration.html, built by aw/puja-pages.js). One page:
// the pandit fills everything in, checks their number and sends it. Backend:
// astrowani-backend/src/panditApplications.js.
//
// The mobile box is also the OTP box (owner, 2026-12-15): "Get OTP" turns the same
// input into a 6-digit code field, and the code checks itself once all six digits are
// in. No popup, no second page. A pandit who is already signed in sees their number as
// verified, and an application they already sent is filled back in.

import { api, ApiError } from './api.js?v=134';
import { isSignedIn, getUser, signIn, onAuthChange } from './session.js?v=134';
import { track } from './analytics.js?v=134';
import { T } from './i18n.js?v=134';
import { editPhoto, loadSource } from './photo-editor.js?v=134';

const RESEND_SECONDS = 30;

export function initPanditJoin(form) {
  // The brown header fills the first screen (aw.css .pj-header). Measure where it starts,
  // as aw/puja-ui.js does on the other puja pages, or the guessed 120px leaves a strip of
  // cream under it (owner, 2026-12-16).
  const hero = document.querySelector('.pj-header');
  if (hero) {
    const fit = () => { const nav = document.getElementById('site-nav'); hero.style.setProperty('--pj-nav-h', `${nav ? Math.round(nav.getBoundingClientRect().height) : 0}px`); hero.style.setProperty('--pj-hero-top', `${Math.round(hero.getBoundingClientRect().top + window.scrollY)}px`); };
    fit();
    window.addEventListener('resize', fit, { passive: true });
  }
  if (!form) return;
  const $ = (sel) => form.querySelector(sel);
  const $$ = (sel) => [...form.querySelectorAll(sel)];

  const box = $('[data-pjj-phone]');
  const input = box.querySelector('input');
  const btn = box.querySelector('[data-act="otp"]');
  const cc = $('[data-pjj-cc]');
  const hint = $('[data-pjj-phone-hint]');
  const hintText = hint.textContent;
  const statusBox = $('[data-pjj-status]');
  const submit = $('[data-pjj-submit]');
  const errBox = $('[data-pjj-err]');

  let mode = 'phone'; // phone | otp | verified
  let phone = '';
  let resendAt = 0;
  let timer = null;
  let busy = false;
  let photoData = null;
  let hasSavedPhoto = false;
  let locked = false;
  let started = false;

  const begin = () => {
    if (started) return;
    started = true;
    track('pandit_join_started', {});
  };
  form.addEventListener('input', begin, { once: true });
  track('pandit_join_viewed', { signed_in: isSignedIn() });

  // ── the phone / OTP box ───────────────────────────────────────────────────
  function setHint(text, isErr) {
    hint.textContent = text;
    hint.className = isErr ? 'pjb-err' : 'pjb-hint';
    box.closest('.pjb-field').classList.toggle('has-err', !!isErr);
  }

  function showVerified() {
    mode = 'verified';
    clearInterval(timer);
    const u = getUser() || {};
    phone = String(u.phoneNumber || phone).replace(/\D/g, '').slice(-10);
    cc.textContent = '+91';
    input.value = phone;
    input.readOnly = true;
    input.removeAttribute('autocomplete');
    btn.textContent = `✓ ${T('Verified')}`;
    btn.disabled = true;
    btn.classList.add('pjj-ok');
    setHint(T('Your number is verified.'));
  }

  function showPhone() {
    mode = 'phone';
    clearInterval(timer);
    cc.textContent = '+91';
    input.readOnly = false;
    input.maxLength = 10;
    input.value = phone;
    input.placeholder = '98765 43210';
    input.setAttribute('autocomplete', 'tel');
    input.classList.remove('pjj-code');
    btn.textContent = T('Get OTP');
    btn.disabled = false;
    btn.classList.remove('pjj-ok');
    setHint(hintText);
  }

  function showOtp() {
    mode = 'otp';
    cc.textContent = 'OTP';
    input.readOnly = false;
    input.value = '';
    input.maxLength = 6;
    input.placeholder = '------';
    input.setAttribute('autocomplete', 'one-time-code');
    input.classList.add('pjj-code');
    btn.textContent = T('Verify');
    btn.disabled = false;
    hint.innerHTML = '';
    hint.className = 'pjb-hint';
    box.closest('.pjb-field').classList.remove('has-err');
    const sent = document.createElement('span');
    sent.textContent = `${T('Sent to {phone}', { phone: `+91 ${phone}` })} · `;
    const change = document.createElement('button');
    change.type = 'button';
    change.className = 'pjb-link';
    change.textContent = T('change number');
    change.addEventListener('click', () => { showPhone(); input.focus(); });
    const resend = document.createElement('button');
    resend.type = 'button';
    resend.className = 'pjb-link pjj-resend';
    resend.addEventListener('click', () => sendOtp());
    hint.append(sent, change, document.createTextNode(' · '), resend);
    const tick = () => {
      const left = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
      resend.disabled = left > 0;
      resend.textContent = left > 0 ? T('Resend OTP in {s}s', { s: left }) : T('Resend OTP');
      if (!left) clearInterval(timer);
    };
    clearInterval(timer);
    tick();
    timer = setInterval(tick, 1000);
    input.focus();
  }

  async function sendOtp() {
    if (busy) return;
    const digits = (mode === 'phone' ? input.value : phone).replace(/\D/g, '').slice(-10);
    if (digits.length !== 10) { setHint(T('Please enter a valid 10-digit mobile number.'), true); input.focus(); return; }
    phone = digits;
    busy = true;
    btn.disabled = true;
    btn.textContent = T('Sending…');
    try {
      await api.post('/api/users/mobile-otp-request', { phoneNumber: digits }, { auth: false });
      track('login_otp_sent', { surface: 'pandit_join' });
      resendAt = Date.now() + RESEND_SECONDS * 1000;
      busy = false;
      showOtp();
    } catch (e) {
      busy = false;
      if (mode === 'phone') showPhone();
      else { btn.disabled = false; btn.textContent = T('Verify'); }
      track('login_failed', { stage: 'otp_request', surface: 'pandit_join' });
      setHint(e instanceof ApiError ? e.message : T('Could not send the OTP. Please try again.'), true);
    }
  }

  async function verifyOtp() {
    if (busy) return;
    const code = input.value.replace(/\D/g, '');
    if (code.length !== 6) { setHint(T('Please enter the 6-digit OTP.'), true); return; }
    busy = true;
    btn.disabled = true;
    input.readOnly = true;
    try {
      const body = { phoneNumber: phone, otp: code };
      const name = $('[name="fullName"]').value.trim();
      if (name) body.name = name;
      const res = await api.post('/api/users/mobile-otp-verify', body, { auth: false });
      if (!res?.token) throw new ApiError(res?.message || T('Could not verify that OTP.'));
      track(res.isNewAccount ? 'signup_completed' : 'login_completed', { surface: 'pandit_join' });
      busy = false;
      signIn(res.token, { id: res.user?.id, phoneNumber: res.user?.phoneNumber || phone, name: name || res.user?.name || '' });
      showVerified();
      loadMine();
    } catch (e) {
      busy = false;
      btn.disabled = false;
      input.readOnly = false;
      input.value = '';
      track('login_failed', { stage: 'otp_verify', surface: 'pandit_join' });
      showOtp();
      setHint(e instanceof ApiError ? e.message : T('Could not verify that OTP.'), true);
    }
  }

  btn.addEventListener('click', () => (mode === 'phone' ? sendOtp() : mode === 'otp' ? verifyOtp() : null));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (mode === 'phone') sendOtp(); else if (mode === 'otp') verifyOtp();
  });
  input.addEventListener('input', () => {
    if (mode === 'otp') {
      input.value = input.value.replace(/\D/g, '').slice(0, 6);
      if (input.value.length === 6) verifyOtp();
    } else if (mode === 'phone') {
      input.value = input.value.replace(/\D/g, '').slice(0, 10);
    }
  });

  // ── photo ─────────────────────────────────────────────────────────────────
  const photoInput = $('[name="photo"]');
  const photoImg = $('[data-pjj-photo]');
  const photoLabel = $('[data-pjj-photo-label]');
  const photoEdit = $('[data-pjj-photo-edit]');
  // The original the pandit chose, kept so "Edit photo" can crop it again from scratch
  // rather than re-cropping an already cropped picture.
  let photoSource = null;
  async function openEditor() {
    const result = await editPhoto(photoSource);
    if (!result) return false;
    photoData = result;
    photoImg.src = result;
    photoImg.hidden = false;
    photoEdit.hidden = false;
    photoLabel.textContent = T('Change photo');
    return true;
  }
  // Choosing a photo opens the editor straight away: crop is a must (owner, 2026-12-16).
  photoInput.addEventListener('change', async () => {
    const file = photoInput.files && photoInput.files[0];
    photoInput.value = '';
    if (!file) return;
    fieldError('photo', '');
    let src;
    try {
      if (!/^image\//.test(file.type)) throw new Error('not an image');
      src = await loadSource(file);
    } catch (_) {
      fieldError('photo', T('That file is not a photo we can open. Please choose another.'));
      return;
    }
    const before = photoSource;
    photoSource = src;
    if (!(await openEditor())) photoSource = before;
  });
  photoEdit.addEventListener('click', async () => {
    fieldError('photo', '');
    if (!photoSource) {
      // The photo saved with an earlier application, read back from our storage.
      try { photoSource = await loadSource(photoImg.src); } catch (_) {
        fieldError('photo', T('This photo cannot be edited here. Please choose it again with Change photo.'));
        return;
      }
    }
    openEditor();
  });

  // ── other places: search any city, town or village, add as many as needed ──
  // Owner, 2026-12-15: the chips are only the major cities, so a pandit in Jodhpur
  // must be able to add Jodhpur, and more than one place. Same lookup as the app's
  // birth place (Open-Meteo geocoding: no key, no billing; Google Places was denied
  // there for want of billing). Stored as one text field, places joined by "; ".
  const PLACE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
  const MAX_PLACES = 25;
  const placesBox = $('[data-pjj-places]');
  const placeQ = $('[data-pjj-place-q]');
  const placeList = $('[data-pjj-place-list]');
  const placesInput = $('[name="otherCities"]');
  let places = [];
  let placeTimer = 0;
  let placeSeq = 0;
  function renderPlaces() {
    placesInput.value = places.join('; ');
    placesBox.hidden = !places.length;
    placesBox.innerHTML = '';
    places.forEach((p, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pjj-picked-item';
      b.dataset.i = String(i);
      b.textContent = `${p} ×`;
      b.setAttribute('aria-label', T('Remove {name}', { name: p }));
      placesBox.append(b);
    });
  }
  function addPlace(label) {
    const p = String(label || '').replace(/[;\s]+/g, ' ').trim().slice(0, 60);
    if (!p) return;
    if (places.length >= MAX_PLACES) { toastPlace(T('You can add up to {n} places.', { n: MAX_PLACES })); return; }
    if (!places.some((x) => x.toLowerCase() === p.toLowerCase())) places.push(p);
    renderPlaces();
    placeQ.value = '';
    closePlaceList();
    placeQ.focus();
  }
  function toastPlace(msg) {
    placeList.innerHTML = '';
    const li = document.createElement('li');
    li.className = 'pjj-place-note';
    li.textContent = msg;
    placeList.append(li);
    placeList.hidden = false;
  }
  function closePlaceList() { placeList.hidden = true; placeList.innerHTML = ''; }
  function showPlaces(q, results) {
    placeList.innerHTML = '';
    for (const label of results) {
      const li = document.createElement('li');
      li.className = 'pjj-place-opt';
      li.setAttribute('role', 'option');
      li.dataset.label = label;
      li.textContent = label;
      placeList.append(li);
    }
    // The lookup misses small villages: whatever was typed can always be added as it is.
    const typed = document.createElement('li');
    typed.className = 'pjj-place-opt pjj-place-typed';
    typed.setAttribute('role', 'option');
    typed.dataset.label = q;
    typed.textContent = T('Add "{place}" as typed', { place: q });
    placeList.append(typed);
    placeList.hidden = false;
  }
  async function lookUp(q) {
    const seq = ++placeSeq;
    let results = [];
    try {
      const res = await fetch(`${PLACE_URL}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`);
      const json = res.ok ? await res.json() : {};
      const rows = Array.isArray(json.results) ? json.results : [];
      rows.sort((a, b) => (b.country_code === 'IN') - (a.country_code === 'IN'));
      results = [...new Set(rows.map((r) => [r.name, r.admin1, r.country_code === 'IN' ? '' : r.country].filter(Boolean).join(', ')))];
    } catch { /* offline: the typed option below still works */ }
    if (seq !== placeSeq || placeQ.value.trim() !== q) return;
    showPlaces(q, results);
  }
  placeQ.addEventListener('input', () => {
    clearTimeout(placeTimer);
    const q = placeQ.value.trim();
    if (q.length < 2) { closePlaceList(); return; }
    placeTimer = setTimeout(() => lookUp(q), 300);
  });
  placeQ.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = placeList.hidden ? null : placeList.querySelector('.pjj-place-opt');
      addPlace(first ? first.dataset.label : placeQ.value);
    } else if (e.key === 'Escape') closePlaceList();
  });
  placeList.addEventListener('mousedown', (e) => e.preventDefault());
  placeList.addEventListener('click', (e) => {
    const opt = e.target.closest('.pjj-place-opt');
    if (opt) addPlace(opt.dataset.label);
  });
  placeQ.addEventListener('blur', () => setTimeout(closePlaceList, 150));
  placesBox.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    places.splice(Number(b.dataset.i), 1);
    renderPlaces();
  });

  // ── errors ────────────────────────────────────────────────────────────────
  function fieldError(field, message) {
    const wrap = form.querySelector(`[data-field="${field}"]`);
    if (!wrap) return null;
    wrap.classList.toggle('has-err', !!message);
    let el = wrap.querySelector(':scope > .pjb-err[data-own]');
    if (!message) { if (el) el.remove(); return wrap; }
    if (!el) { el = document.createElement('span'); el.className = 'pjb-err'; el.dataset.own = '1'; wrap.append(el); }
    el.textContent = message;
    return wrap;
  }
  function clearErrors() {
    $$('.pjb-err[data-own]').forEach((el) => el.remove());
    $$('[data-field].has-err').forEach((el) => el.classList.remove('has-err'));
    errBox.hidden = true;
  }
  function showError(field, message) {
    const wrap = field === 'phone' ? (setHint(message, true), box.closest('.pjb-field')) : fieldError(field, message);
    errBox.textContent = message;
    errBox.hidden = false;
    (wrap || errBox).scrollIntoView({ behavior: 'smooth', block: 'center' });
    track('pandit_join_error', { field: field || 'form' });
  }

  // ── read and fill the form ────────────────────────────────────────────────
  const values = (name) => $$(`[name="${name}"]:checked`).map((b) => b.value);
  const text = (name) => $(`[name="${name}"]`).value.trim();

  function collect() {
    return {
      fullName: text('fullName'), gothra: text('gothra'), jaati: text('jaati'), currentCity: text('currentCity'),
      experienceYears: text('experienceYears'), languages: values('languages'),
      cities: values('cities'), otherCities: text('otherCities'), onlineOk: $('[name="onlineOk"]').checked,
      about: text('about'),
    };
  }

  // The same checks the server makes, so most mistakes show before anything is sent.
  function check(v) {
    if (mode !== 'verified') return ['phone', mode === 'otp' ? T('Please enter the OTP sent to your number.') : T('Please verify your mobile number first.')];
    if (v.fullName.length < 2) return ['fullName', T('Please enter your full name.')];
    if (!photoData && !hasSavedPhoto) return ['photo', T('Please add a clear photo of yourself.')];
    if (v.jaati.length < 2) return ['jaati', T('Please enter your jaati.')];
    if (v.gothra.length < 2) return ['gothra', T('Please enter your gothra.')];
    if (v.currentCity.length < 2) return ['currentCity', T('Please tell us where you live now.')];
    if (!v.languages.length) return ['languages', T('Choose at least one language you perform pujas in.')];
    if (!v.cities.length && !v.otherCities && !v.onlineOk) return ['cities', T('Choose at least one city you can go to, or online puja.')];
    return null;
  }

  function fill(a) {
    const set = (name, v) => { const el = $(`[name="${name}"]`); if (el && v != null) el.value = v; };
    set('fullName', a.full_name); set('gothra', a.gothra); set('jaati', a.jaati);
    set('currentCity', a.current_city); set('experienceYears', a.experience_years); set('otherCities', a.other_cities);
    set('about', a.about);
    places = String(a.other_cities || '').split(';').map((p) => p.trim()).filter(Boolean);
    renderPlaces();
    $('[name="onlineOk"]').checked = !!a.online_ok;
    for (const [name, list] of [['languages', a.languages], ['cities', a.cities]]) {
      const on = new Set(list || []);
      $$(`[name="${name}"]`).forEach((b) => { b.checked = on.has(b.value); });
    }
    if (a.photoUrl) { photoImg.src = a.photoUrl; photoImg.hidden = false; photoLabel.textContent = T('Change photo'); photoEdit.hidden = false; hasSavedPhoto = true; }
  }

  function showStatus(a) {
    const words = {
      new: T('We have your application. Our team will call you soon. You can still change it below and send it again.'),
      contacted: T('Our team has been in touch about your application.'),
      approved: T('Welcome! Your application is approved. Our team will call you about your first puja.'),
      rejected: T('Thank you for applying. We cannot take your application forward right now.'),
    };
    statusBox.textContent = words[a.status] || '';
    statusBox.hidden = !statusBox.textContent;
    statusBox.dataset.state = a.status;
    locked = a.status !== 'new';
    for (const el of form.elements) if (el !== input && el !== btn) el.disabled = locked;
    submit.hidden = locked;
    if (!locked) submit.textContent = T('Update my application');
  }

  async function loadMine() {
    if (!isSignedIn()) return;
    try {
      const res = await api.get('/api/pandit/applications/me');
      if (res?.application) { fill(res.application); showStatus(res.application); }
    } catch (_) { /* nothing saved yet, or offline: the empty form still works */ }
  }

  // ── send ──────────────────────────────────────────────────────────────────
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || locked) return;
    clearErrors();
    const v = collect();
    const bad = check(v);
    if (bad) { showError(bad[0], bad[1]); return; }
    busy = true;
    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = T('Sending…');
    try {
      const body = { ...v };
      if (photoData) body.photo = photoData;
      const res = await api.post('/api/pandit/applications', body);
      track('pandit_join_submitted', {
        cities: v.cities.length, languages: v.languages.length,
        online: v.onlineOk, updated: hasSavedPhoto,
      });
      photoData = null;
      hasSavedPhoto = true;
      showStatus({ status: res?.application?.status || 'new' });
      statusBox.textContent = T('Thank you! Your application has been sent. Our team will call you on +91 {phone}.', { phone });
      statusBox.hidden = false;
      statusBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      const field = err instanceof ApiError && err.body && err.body.field;
      showError(field || null, err instanceof ApiError ? err.message : T('Could not send your application. Please try again.'));
      track('pandit_join_failed', { field: field || 'server' });
    } finally {
      busy = false;
      submit.disabled = false;
      if (submit.textContent === T('Sending…')) submit.textContent = label;
    }
  });

  // ── start ─────────────────────────────────────────────────────────────────
  if (isSignedIn()) { showVerified(); loadMine(); } else showPhone();
  onAuthChange(() => { if (isSignedIn() && mode !== 'verified') { showVerified(); loadMine(); } });
}

