import { api, ApiError } from './api.js?v=130';
import { requireSignIn } from './auth.js?v=130';
import { isSignedIn, getUser, getToken, signIn, signOut, onAuthChange } from './session.js?v=130';
import { toast, esc, confirmDialog } from './ui.js?v=130';
import { T } from './i18n.js?v=130';

/**
 * account.html: the customer's own Astrowani account on the website (owner,
 * 2026-12-13). The SAME account as the app: one customers row, found from the
 * verified number, so a profile saved here is the profile the app shows, and the
 * address book is the one Wani Shop and puja booking use.
 *
 *   Profile         GET / PUT /api/users/profile (the app's own endpoints)
 *   Saved addresses GET / POST / PUT / DELETE /api/addresses
 *   Shortcuts       my puja bookings, wallet, booking a pandit, consultations
 *
 * A real page, not a popup (the site's rule: popups are for signing in and puja
 * booking only). Every visible string goes through T(), Hindi in
 * aw/ui-hindi-strings.json.
 */

const GENDERS = [['', 'Select'], ['male', 'Male'], ['female', 'Female'], ['other', 'Other']];
const MARITAL = [['', 'Select'], ['married', 'Married'], ['unmarried', 'Unmarried']];
const LABELS = [['home', 'Home'], ['work', 'Work'], ['other', 'Other']];

export function initAccount(root) {
  if (!root) return;
  let profile = null;
  let addresses = [];
  let editing = null; // address id being edited, 'new', or null
  let busy = false;

  const field = (label, inner, wide = false) => `<label class="acc-field${wide ? ' acc-wide' : ''}"><span>${label}</span>${inner}</label>`;
  const input = (name, value, attrs = '') => `<input class="pjb-input" name="${name}" value="${esc(value || '')}" ${attrs}>`;
  const select = (name, value, opts) => `<select class="pjb-input" name="${name}">${opts.map(([v, t]) => `<option value="${v}" ${String(value || '') === v ? 'selected' : ''}>${T(t)}</option>`).join('')}</select>`;

  function signedOutView() {
    return `<div class="aw-card acc-signin">
      <h2 class="aw-card-title">${T('Sign in to your account')}</h2>
      <p class="aw-card-text">${T('Use the same mobile number as the Astrowani app. Your profile, addresses and bookings are kept with it.')}</p>
      <button type="button" class="aw-btn aw-btn-gold aw-btn-block" data-act="signin">${T('Sign in')}</button>
    </div>`;
  }

  function headCard() {
    const name = profile && profile.name && profile.name !== 'User' ? profile.name : '';
    const phone = (profile && profile.phone) || (getUser() || {}).phoneNumber || '';
    const initial = (name || 'A').trim().charAt(0).toUpperCase();
    return `<div class="aw-card acc-head">
      <div class="acc-avatar" aria-hidden="true">${esc(initial)}</div>
      <div class="acc-who"><div class="acc-name">${esc(name || T('Your account'))}</div><div class="acc-phone">+91 ${esc(phone)}</div></div>
      <button type="button" class="aw-btn aw-btn-ghost" data-act="signout">${T('Sign out')}</button>
    </div>
    <nav class="acc-links" aria-label="${T('Your account')}">
      <a href="my-pujas.html"><b>${T('My puja bookings')}</b><span>${T('Requests and their status')}</span></a>
      <a href="wallet.html"><b>${T('Wallet')}</b><span>${T('Balance and recharge')}</span></a>
      <a href="book-pandit.html"><b>${T('Book a pandit')}</b><span>${T('Puja at home or online')}</span></a>
      <a href="consult.html"><b>${T('Talk to an astrologer')}</b><span>${T('Chat, call or video')}</span></a>
    </nav>`;
  }

  function profileCard() {
    const p = profile || {};
    const name = p.name === 'User' ? '' : p.name;
    return `<section class="aw-card acc-sec">
      <h2 class="acc-title">${T('Profile')}</h2>
      <p class="acc-sub">${T('Astrologers use your birth details for your readings. The app shows the same profile.')}</p>
      <form class="acc-grid" data-form="profile">
        ${field(T('Name'), input('name', name, 'maxlength="80" autocomplete="name" required'))}
        ${field(T('Email (optional)'), input('email', p.email, 'type="email" maxlength="120" autocomplete="email"'))}
        ${field(T('Gender'), select('gender', p.gender, GENDERS))}
        ${field(T('Marital status'), select('maritalStatus', p.maritalStatus, MARITAL))}
        ${field(T('Date of birth'), input('dob', p.dob ? String(p.dob).slice(0, 10) : '', 'type="date"'))}
        ${field(T('Time of birth'), input('timeOfBirth', p.timeOfBirth ? String(p.timeOfBirth).slice(0, 5) : '', 'type="time"'))}
        ${field(T('Place of birth'), input('placeOfBirth', p.placeOfBirth, `maxlength="80" placeholder="${T('e.g. Jaipur')}"`), true)}
        <div class="acc-actions acc-wide"><button type="submit" class="aw-btn aw-btn-gold" ${busy ? 'disabled' : ''}>${T('Save profile')}</button></div>
      </form>
    </section>`;
  }

  function addressForm(a = {}) {
    const user = getUser() || {};
    const pName = profile && profile.name !== 'User' ? profile.name : '';
    return `<form class="acc-grid acc-addr-form" data-form="address" data-id="${esc(a.id || 'new')}">
      ${field(T('Save as'), select('label', a.label || 'home', LABELS))}
      ${field(T('Full name'), input('full_name', a.full_name || pName, 'maxlength="80" required'))}
      ${field(T('Phone'), input('phone', a.phone || user.phoneNumber, 'inputmode="numeric" maxlength="10" required'))}
      ${field(T('House / flat no., floor, building'), input('house_flat', a.house_flat, 'maxlength="120" required'))}
      ${field(T('Area / locality'), input('street_area', a.street_area, 'maxlength="120"'))}
      ${field(T('Landmark (optional)'), input('landmark', a.landmark, 'maxlength="120"'))}
      ${field(T('City'), input('city', a.city, 'maxlength="60" required'))}
      ${field(T('State'), input('state', a.state, 'maxlength="60"'))}
      ${field(T('Pincode'), input('pincode', a.pincode, 'inputmode="numeric" maxlength="6" required'))}
      <div class="acc-actions acc-wide">
        <button type="submit" class="aw-btn aw-btn-gold" ${busy ? 'disabled' : ''}>${T('Save address')}</button>
        <button type="button" class="aw-btn aw-btn-ghost" data-act="cancel-edit">${T('Cancel')}</button>
      </div>
    </form>`;
  }

  function addressCard() {
    const rows = addresses.map((a) => editing === a.id ? `<div class="acc-addr">${addressForm(a)}</div>` : `<div class="acc-addr">
      <div class="acc-addr-main">
        <div class="acc-addr-top"><b>${T((LABELS.find(([v]) => v === a.label) || LABELS[0])[1])}</b>${a.is_default ? `<span class="acc-badge">${T('Default')}</span>` : ''}</div>
        <div>${esc([a.house_flat, a.street_area, a.landmark].filter(Boolean).join(', '))}</div>
        <div>${esc([a.city, a.state, a.pincode].filter(Boolean).join(', '))}</div>
        <div class="acc-muted">${esc(a.full_name || '')}${a.phone ? ` · ${esc(a.phone)}` : ''}</div>
      </div>
      <div class="acc-addr-acts">
        <button type="button" class="pjb-link" data-edit="${esc(a.id)}">${T('Edit')}</button>
        ${a.is_default ? '' : `<button type="button" class="pjb-link" data-default="${esc(a.id)}">${T('Make default')}</button>`}
        <button type="button" class="pjb-link acc-danger" data-delete="${esc(a.id)}">${T('Delete')}</button>
      </div>
    </div>`).join('');
    return `<section class="aw-card acc-sec">
      <h2 class="acc-title">${T('Saved addresses')}</h2>
      <p class="acc-sub">${T('Used for puja bookings and Wani Shop orders, so you do not type them again.')}</p>
      ${rows || (editing === 'new' ? '' : `<p class="acc-muted">${T('No saved addresses yet.')}</p>`)}
      ${editing === 'new' ? `<div class="acc-addr">${addressForm()}</div>` : `<button type="button" class="aw-btn aw-btn-ghost" data-act="add-address">${T('+ Add an address')}</button>`}
    </section>`;
  }

  function render() {
    if (!isSignedIn()) { root.innerHTML = signedOutView(); return; }
    if (!profile) { root.innerHTML = `<p class="pj-p">${T('Loading…')}</p>`; return; }
    root.innerHTML = `${headCard()}${profileCard()}${addressCard()}`;
  }

  async function load() {
    profile = null;
    render();
    if (!isSignedIn()) return;
    try {
      const [p, a] = await Promise.all([api.get('/api/users/profile'), api.get('/api/addresses').catch(() => ({ data: [] }))]);
      profile = p.data || {};
      addresses = a.data || [];
    } catch (e) {
      root.innerHTML = `<p class="aw-error">${esc(e instanceof ApiError ? e.message : T('Could not load your account. Please try again.'))}</p>`;
      return;
    }
    render();
  }

  async function loadAddresses() {
    try { addresses = (await api.get('/api/addresses')).data || []; } catch (_) { /* keep what is shown */ }
  }

  const formData = (form) => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v).trim()]));

  async function saveProfile(form) {
    const f = formData(form);
    if (f.name.length < 2) { toast(T('Please enter your name.'), { kind: 'error' }); return; }
    busy = true;
    try {
      const res = await api.put('/api/users/profile', {
        name: f.name, email: f.email, gender: f.gender, maritalStatus: f.maritalStatus,
        dob: f.dob, timeOfBirth: f.timeOfBirth, placeOfBirth: f.placeOfBirth,
      });
      profile = res.data || profile;
      // The menu shows the first name; keep the stored session in step.
      signIn(getToken(), { ...(getUser() || {}), name: f.name });
      toast(T('Profile saved.'));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : T('Could not save. Please try again.'), { kind: 'error' });
    }
    busy = false;
    render();
  }

  async function saveAddress(form) {
    const f = formData(form);
    if (!/^[1-9][0-9]{5}$/.test(f.pincode)) { toast(T('Please enter a 6-digit pincode.'), { kind: 'error' }); return; }
    if (!/^[0-9]{10}$/.test(f.phone.replace(/\D/g, '').slice(-10))) { toast(T('Please enter a 10-digit phone number.'), { kind: 'error' }); return; }
    const id = form.dataset.id;
    busy = true;
    try {
      if (id === 'new') await api.post('/api/addresses', f);
      else await api.put(`/api/addresses/${encodeURIComponent(id)}`, f);
      await loadAddresses();
      editing = null;
      toast(T('Address saved.'));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : T('Could not save. Please try again.'), { kind: 'error' });
    }
    busy = false;
    render();
  }

  root.addEventListener('submit', (e) => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    if (busy) return;
    if (form.dataset.form === 'profile') saveProfile(form);
    else saveAddress(form);
  });

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act], [data-edit], [data-default], [data-delete]');
    if (!t || busy) return;
    if (t.dataset.act === 'signin') { if (await requireSignIn({ reason: T('Sign in to see your account.') })) load(); return; }
    if (t.dataset.act === 'signout') {
      if (await confirmDialog({ title: T('Sign out?'), message: T('You can sign in again with your mobile number.'), confirmLabel: T('Sign out'), cancelLabel: T('Cancel') })) signOut();
      return;
    }
    if (t.dataset.act === 'add-address') { editing = 'new'; render(); root.querySelector('.acc-addr-form input[name="house_flat"]')?.focus(); return; }
    if (t.dataset.act === 'cancel-edit') { editing = null; render(); return; }
    if (t.dataset.edit) { editing = t.dataset.edit; render(); return; }
    const a = addresses.find((x) => x.id === (t.dataset.default || t.dataset.delete));
    if (!a) return;
    busy = true;
    try {
      if (t.dataset.default) {
        // PUT validates the whole address, so send it back as it is, plus the flag.
        await api.put(`/api/addresses/${encodeURIComponent(a.id)}`, { ...a, is_default: true });
        toast(T('Default address changed.'));
      } else if (await confirmDialog({ title: T('Delete this address?'), message: [a.house_flat, a.city].filter(Boolean).join(', '), confirmLabel: T('Delete'), cancelLabel: T('Keep it') })) {
        await api.delete(`/api/addresses/${encodeURIComponent(a.id)}`);
        toast(T('Address deleted.'));
      }
      await loadAddresses();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : T('Could not save. Please try again.'), { kind: 'error' });
    }
    busy = false;
    render();
  });

  onAuthChange(() => load());
  load();
}
