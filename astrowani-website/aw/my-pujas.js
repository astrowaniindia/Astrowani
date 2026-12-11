import { api, ApiError } from './api.js?v=89';
import { requireSignIn } from './auth.js?v=89';
import { isSignedIn, onAuthChange } from './session.js?v=89';
import { toast, esc, confirmDialog } from './ui.js?v=89';
import { CATALOG } from './puja-catalog.js?v=89';
import { T, fmtDate } from './puja-i18n.js?v=89';

/**
 * my-pujas.html: every puja the signed-in customer has requested, newest first,
 * with where each one stands. A request still waiting for our team's call can
 * be cancelled here; after that the customer talks to the team or the pandit.
 */

const STATUS = {
  requested: ['Request received', 'Our team will call you shortly.', 'pj-st-wait'],
  assigned: ['Pandit assigned', 'Your pandit will confirm the date and price.', 'pj-st-go'],
  confirmed: ['Confirmed', 'Your puja is fixed. Pay Pandit Ji after the puja.', 'pj-st-ok'],
  completed: ['Completed', 'We hope the puja went well.', 'pj-st-done'],
  cancelled: ['Cancelled', '', 'pj-st-off'],
};
const ORDER = ['requested', 'assigned', 'confirmed', 'completed'];

function pujaName(b) {
  const p = CATALOG.pujas.find((x) => x.slug === b.puja_slug);
  return p ? T(p.name) : (b.other_puja || T('Puja'));
}

function card(b) {
  const [label, hint, cls] = (STATUS[b.status] || STATUS.requested).map((s, i) => (i < 2 && s ? T(s) : s));
  const when = b.pandit_decides
    ? T('Muhurat to be suggested by Pandit Ji')
    : fmtDate(b.preferred_date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const where = b.mode === 'online' ? `${T('Online')} · ${b.city_name || ''}` : [b.locality, b.city_name && T(b.city_name)].filter(Boolean).join(', ');
  const idx = ORDER.indexOf(b.status);
  const track = b.status === 'cancelled' ? '' : `<ol class="pj-track">${ORDER.map((s, i) => `<li class="${i <= idx ? 'is-done' : ''}">${T(STATUS[s][0])}</li>`).join('')}</ol>`;
  const pandit = b.pandit_name ? `<div class="pj-mine-row"><span>${T('Pandit')}</span><b>${esc(b.pandit_name)}</b></div>` : '';
  return `<article class="aw-card pj-mine">
    <div class="pj-mine-head">
      <div><div class="pj-mine-title">${esc(pujaName(b))}</div><div class="pj-mine-ref">${T('Booking {ref}', { ref: esc(b.reference) })}</div></div>
      <span class="pj-status ${cls}">${label}</span>
    </div>
    ${track}
    <div class="pj-mine-row"><span>${T('When')}</span><b>${esc(when)}</b></div>
    <div class="pj-mine-row"><span>${T('Where')}</span><b>${esc(where)}</b></div>
    ${pandit}
    ${hint ? `<p class="pj-mine-hint">${esc(hint)}</p>` : ''}
    ${b.status === 'requested' ? `<button type="button" class="aw-btn aw-btn-ghost" data-cancel="${esc(b.id)}">${T('Cancel request')}</button>` : ''}
  </article>`;
}

export function initMyPujas(root) {
  if (!root) return;

  async function load() {
    if (!isSignedIn()) {
      root.innerHTML = `<div class="aw-card" style="max-width:520px; margin:0 auto; text-align:center;">
        <h2 class="aw-card-title">${T('Sign in to see your bookings')}</h2>
        <p class="aw-card-text">${T('Your puja bookings are kept with your mobile number.')}</p>
        <button type="button" class="aw-btn aw-btn-gold aw-btn-block" data-act="signin">${T('Sign in')}</button>
      </div>`;
      return;
    }
    try {
      const res = await api.get('/api/puja/bookings');
      const list = res.bookings || [];
      root.innerHTML = list.length
        ? `<div class="pj-mine-top"><a class="aw-btn aw-btn-gold" href="book-pandit.html">${T('Book another puja')}</a></div>${list.map(card).join('')}`
        : `<div class="aw-card" style="text-align:center;">
            <h2 class="aw-card-title">${T('No bookings yet')}</h2>
            <p class="aw-card-text">${T('When you request a pandit, the booking appears here.')}</p>
            <a class="aw-btn aw-btn-gold" href="book-pandit.html">${T('Book a pandit')}</a>
          </div>`;
    } catch (e) {
      root.innerHTML = `<p class="aw-error">${esc(e instanceof ApiError ? e.message : T('Could not load your bookings.'))}</p>`;
    }
  }

  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="signin"]')) {
      if (await requireSignIn({ reason: T('Sign in to see your puja bookings.') })) load();
      return;
    }
    const btn = e.target.closest('[data-cancel]');
    if (!btn) return;
    const ok = await confirmDialog({ title: T('Cancel this request?'), message: T('Our team will not call you about this puja.'), confirmLabel: T('Cancel request'), cancelLabel: T('Keep it') });
    if (!ok) return;
    btn.disabled = true;
    try {
      await api.post(`/api/puja/bookings/${encodeURIComponent(btn.dataset.cancel)}/cancel`, {});
      toast(T('Request cancelled.'));
      load();
    } catch (err) {
      btn.disabled = false;
      toast(err instanceof ApiError ? err.message : T('Could not cancel. Please try again.'), { kind: 'error' });
    }
  });

  onAuthChange(() => load());
  load();
}
