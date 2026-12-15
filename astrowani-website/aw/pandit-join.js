// "Join as a Pandit" (pandit-registration.html, built by aw/puja-pages.js). One page:
// the pandit fills everything in, checks their number and sends it. Backend:
// astrowani-backend/src/panditApplications.js.
//
// The mobile box is also the OTP box (owner, 2026-12-15): "Get OTP" turns the same
// input into a 6-digit code field, and the code checks itself once all six digits are
// in. No popup, no second page. A pandit who is already signed in sees their number as
// verified, and an application they already sent is filled back in.

import { api, ApiError } from './api.js?v=111';
import { isSignedIn, getUser, signIn, onAuthChange } from './session.js?v=111';
import { track } from './analytics.js?v=111';
import { T } from './i18n.js?v=111';
import { searchPujas } from './puja-search.js?v=111';

const RESEND_SECONDS = 30;
const PHOTO_EDGE = 1000;

export function initPanditJoin(form) {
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
  photoInput.addEventListener('change', async () => {
    const file = photoInput.files && photoInput.files[0];
    if (!file) return;
    fieldError('photo', '');
    try {
      photoData = await shrink(file);
      photoImg.src = photoData;
      photoImg.hidden = false;
      photoLabel.textContent = T('Change photo');
    } catch (_) {
      photoData = null;
      fieldError('photo', T('That file is not a photo we can open. Please choose another.'));
    }
    photoInput.value = '';
  });

  // ── pujas: search, select all, count ──────────────────────────────────────
  const search = $('[data-pjj-search]');
  const count = $('[data-pjj-count]');
  const picked = $('[data-pjj-picked]');
  const none = $('[data-pjj-none]');
  // Every puja chip as the search sees it: its slug, its name, and its Hindi name.
  // The search forgives misspelt English and Hindi (aw/puja-search.js, the same one the
  // booking pages and the app use), because pandits type the way they speak (owner,
  // 2026-12-15: "with grammatical errors, in Hindi also").
  const chips = $$('.pjj-chip[data-pjj-text]').map((chip) => {
    const input = chip.querySelector('input');
    return { chip, input, slug: input.value, name: chip.querySelector('span').textContent.trim(), text: chip.dataset.pjjText };
  });
  // The chosen pujas, always in view above the list, so a pandit can keep searching and
  // see (and undo) everything picked so far.
  function updateCount() {
    const on = chips.filter((c) => c.input.checked);
    count.textContent = on.length === 1 ? T('1 puja chosen') : on.length ? T('{n} pujas chosen', { n: on.length }) : T('No pujas chosen yet.');
    picked.hidden = !on.length;
    picked.innerHTML = '';
    for (const c of on) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pjj-picked-item';
      b.dataset.slug = c.slug;
      b.textContent = `${c.name} ×`;
      b.setAttribute('aria-label', T('Remove {name}', { name: c.name }));
      picked.append(b);
    }
  }
  picked.addEventListener('click', (e) => {
    const b = e.target.closest('[data-slug]');
    const c = b && chips.find((x) => x.slug === b.dataset.slug);
    if (!c) return;
    c.input.checked = false;
    updateCount();
  });
  form.addEventListener('change', (e) => { if (e.target.name === 'pujas') updateCount(); });
  search.addEventListener('input', () => {
    const q = search.value.trim();
    // Best match first inside each group (CSS order), non-matches hidden.
    const rank = new Map();
    if (q) searchPujas(chips, q, (c) => c.text).forEach((c, i) => rank.set(c, i));
    for (const c of chips) {
      const hit = !q || rank.has(c);
      c.chip.hidden = !hit;
      c.chip.style.order = q && hit ? String(rank.get(c)) : '';
    }
    let any = false;
    for (const g of $$('.pjj-group')) {
      const shown = [...g.querySelectorAll('.pjj-chip')].some((c) => !c.hidden);
      g.hidden = !shown;
      if (shown) any = true;
    }
    none.hidden = !q || any;
  });
  form.addEventListener('click', (e) => {
    const all = e.target.closest('[data-act="all"]');
    if (!all) return;
    const boxes = [...form.querySelectorAll(`.pjj-group[data-group="${all.dataset.group}"] input[name="pujas"]`)].filter((b) => !b.closest('.pjj-chip').hidden);
    const on = boxes.some((b) => !b.checked);
    boxes.forEach((b) => { b.checked = on; });
    updateCount();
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
      fullName: text('fullName'), gothra: text('gothra'), jaati: text('jaati'),
      experienceYears: text('experienceYears'), languages: values('languages'),
      cities: values('cities'), otherCities: text('otherCities'), onlineOk: $('[name="onlineOk"]').checked,
      pujas: values('pujas'), otherPujas: text('otherPujas'), about: text('about'),
    };
  }

  // The same checks the server makes, so most mistakes show before anything is sent.
  function check(v) {
    if (mode !== 'verified') return ['phone', mode === 'otp' ? T('Please enter the OTP sent to your number.') : T('Please verify your mobile number first.')];
    if (v.fullName.length < 2) return ['fullName', T('Please enter your full name.')];
    if (!photoData && !hasSavedPhoto) return ['photo', T('Please add a clear photo of yourself.')];
    if (v.gothra.length < 2) return ['gothra', T('Please enter your gothra.')];
    if (v.jaati.length < 2) return ['jaati', T('Please enter your jaati.')];
    if (!v.languages.length) return ['languages', T('Choose at least one language you perform pujas in.')];
    if (!v.cities.length && !v.otherCities && !v.onlineOk) return ['cities', T('Choose at least one city you can go to, or online puja.')];
    if (!v.pujas.length && !v.otherPujas) return ['pujas', T('Choose the pujas you can perform.')];
    return null;
  }

  function fill(a) {
    const set = (name, v) => { const el = $(`[name="${name}"]`); if (el && v != null) el.value = v; };
    set('fullName', a.full_name); set('gothra', a.gothra); set('jaati', a.jaati);
    set('experienceYears', a.experience_years); set('otherCities', a.other_cities);
    set('otherPujas', a.other_pujas); set('about', a.about);
    $('[name="onlineOk"]').checked = !!a.online_ok;
    for (const [name, list] of [['languages', a.languages], ['cities', a.cities], ['pujas', a.pujas]]) {
      const on = new Set(list || []);
      $$(`[name="${name}"]`).forEach((b) => { b.checked = on.has(b.value); });
    }
    if (a.photoUrl) { photoImg.src = a.photoUrl; photoImg.hidden = false; photoLabel.textContent = T('Change photo'); hasSavedPhoto = true; }
    updateCount();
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
        cities: v.cities.length, pujas: v.pujas.length, languages: v.languages.length,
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

// A phone photo is often 4-8 MB. Shrink it here so the upload is small and quick.
async function shrink(file) {
  if (!/^image\//.test(file.type)) throw new Error('not an image');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, PHOTO_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}
