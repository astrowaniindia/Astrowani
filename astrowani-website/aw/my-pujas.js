import { api, ApiError } from './api.js?v=88';
import { requireSignIn } from './auth.js?v=88';
import { isSignedIn, onAuthChange } from './session.js?v=88';
import { toast, esc, confirmDialog } from './ui.js?v=88';
import { CATALOG } from './puja-catalog.js?v=88';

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
  return CATALOG.pujas.find((p) => p.slug === b.puja_slug)?.name || b.other_puja || 'Puja';
}

function card(b) {
  const [label, hint, cls] = STATUS[b.status] || STATUS.requested;
  const when = b.pandit_decides
    ? 'Muhurat to be suggested by Pandit Ji'
    : new Date(b.preferred_date + 'T00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const where = b.mode === 'online' ? `Online · ${b.city_name || ''}` : [b.locality, b.city_name].filter(Boolean).join(', ');
  const idx = ORDER.indexOf(b.status);
  const track = b.status === 'cancelled' ? '' : `<ol class="pj-track">${ORDER.map((s, i) => `<li class="${i <= idx ? 'is-done' : ''}">${STATUS[s][0]}</li>`).join('')}</ol>`;
  const pandit = b.pandit_name ? `<div class="pj-mine-row"><span>Pandit</span><b>${esc(b.pandit_name)}</b></div>` : '';
  return `<article class="aw-card pj-mine">
    <div class="pj-mine-head">
      <div><div class="pj-mine-title">${esc(pujaName(b))}</div><div class="pj-mine-ref">Booking ${esc(b.reference)}</div></div>
      <span class="pj-status ${cls}">${label}</span>
    </div>
    ${track}
    <div class="pj-mine-row"><span>When</span><b>${esc(when)}</b></div>
    <div class="pj-mine-row"><span>Where</span><b>${esc(where)}</b></div>
    ${pandit}
    ${hint ? `<p class="pj-mine-hint">${esc(hint)}</p>` : ''}
    ${b.status === 'requested' ? `<button type="button" class="aw-btn aw-btn-ghost" data-cancel="${esc(b.id)}">Cancel request</button>` : ''}
  </article>`;
}

export function initMyPujas(root) {
  if (!root) return;

  async function load() {
    if (!isSignedIn()) {
      root.innerHTML = `<div class="aw-card" style="max-width:520px; margin:0 auto; text-align:center;">
        <h2 class="aw-card-title">Sign in to see your bookings</h2>
        <p class="aw-card-text">Your puja bookings are kept with your mobile number.</p>
        <button type="button" class="aw-btn aw-btn-gold aw-btn-block" data-act="signin">Sign in</button>
      </div>`;
      return;
    }
    try {
      const res = await api.get('/api/puja/bookings');
      const list = res.bookings || [];
      root.innerHTML = list.length
        ? `<div class="pj-mine-top"><a class="aw-btn aw-btn-gold" href="book-pandit.html">Book another puja</a></div>${list.map(card).join('')}`
        : `<div class="aw-card" style="text-align:center;">
            <h2 class="aw-card-title">No bookings yet</h2>
            <p class="aw-card-text">When you request a pandit, the booking appears here.</p>
            <a class="aw-btn aw-btn-gold" href="book-pandit.html">Book a pandit</a>
          </div>`;
    } catch (e) {
      root.innerHTML = `<p class="aw-error">${esc(e instanceof ApiError ? e.message : 'Could not load your bookings.')}</p>`;
    }
  }

  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="signin"]')) {
      if (await requireSignIn({ reason: 'Sign in to see your puja bookings.' })) load();
      return;
    }
    const btn = e.target.closest('[data-cancel]');
    if (!btn) return;
    const ok = await confirmDialog({ title: 'Cancel this request?', message: 'Our team will not call you about this puja.', confirmLabel: 'Cancel request', cancelLabel: 'Keep it' });
    if (!ok) return;
    btn.disabled = true;
    try {
      await api.post(`/api/puja/bookings/${encodeURIComponent(btn.dataset.cancel)}/cancel`, {});
      toast('Request cancelled.');
      load();
    } catch (err) {
      btn.disabled = false;
      toast(err instanceof ApiError ? err.message : 'Could not cancel. Please try again.', { kind: 'error' });
    }
  });

  onAuthChange(() => load());
  load();
}
