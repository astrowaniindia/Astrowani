import { api, ApiError } from './api.js?v=94';
import { requireSignIn } from './auth.js?v=94';
import { isSignedIn, onAuthChange } from './session.js?v=94';
import { esc, toast } from './ui.js?v=94';
import { CATALOG } from './puja-catalog.js?v=94';
import { T, fmtDate } from './i18n.js?v=94';

/**
 * my-pujas.html: every puja the signed-in customer has requested, newest first,
 * with where each one stands. Read-only: a customer CANNOT cancel a puja here
 * (owner's rule, 2026-12-13). Only our team changes a booking, from the admin.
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
  </article>`;
}

// Puja referrals (backend src/pujaReferrals.js): the customer's own code and link,
// and the friends who booked with it. Owner's rules: a physical gift from the team,
// earned only when a NEW customer's puja is COMPLETED.
const REF_STATUS = {
  pending: ['Booked, puja not done yet', 'pj-st-wait'],
  earned: ['Puja done, your gift is being prepared', 'pj-st-go'],
  gift_sent: ['Gift sent', 'pj-st-ok'],
  void: ['Booking cancelled', 'pj-st-off'],
};

function shareText(link) {
  return T('I book pujas with verified pandits on Astrowani: nothing to pay online, you pay Pandit Ji after the puja. Book yours here: {link}', { link });
}

function referCard(r) {
  if (!r || !r.code) return '';
  const list = (r.referrals || []).map((x) => {
    const [label, cls] = REF_STATUS[x.status] || REF_STATUS.pending;
    return `<li class="pj-ref-item"><span>${esc(x.friend || T('A friend'))}</span><span class="pj-status ${cls}">${T(label)}</span></li>`;
  }).join('');
  const wa = 'https://wa.me/?text=' + encodeURIComponent(shareText(r.link));
  return `<section class="aw-card pj-ref">
    <h2 class="pj-ref-title">${T('Share Astrowani, get a gift')}</h2>
    <p class="pj-ref-text">${T('When a friend who is new to Astrowani books a puja with your link and the puja is completed, we send you a gift from Astrowani.')}</p>
    <div class="pj-ref-code"><span>${T('Your code')}</span><b>${esc(r.code)}</b></div>
    <div class="pj-ref-actions">
      <a class="aw-btn aw-btn-gold" href="${esc(wa)}" target="_blank" rel="noopener">${T('Share on WhatsApp')}</a>
      <button type="button" class="aw-btn aw-btn-ghost" data-ref="copy" data-link="${esc(r.link)}">${T('Copy link')}</button>
      ${typeof navigator !== 'undefined' && navigator.share ? `<button type="button" class="aw-btn aw-btn-ghost" data-ref="share" data-link="${esc(r.link)}">${T('Share')}</button>` : ''}
    </div>
    ${list ? `<h3 class="pj-ref-sub">${T('Friends who booked with your link')}</h3><ul class="pj-ref-list">${list}</ul>` : ''}
  </section>`;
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
      // The referral card must never take the bookings down with it.
      const [res, refer] = await Promise.all([
        api.get('/api/puja/bookings'),
        api.get('/api/puja/referrals/me').catch(() => null),
      ]);
      const list = res.bookings || [];
      root.innerHTML = referCard(refer) + (list.length
        ? `<div class="pj-mine-top"><a class="aw-btn aw-btn-gold" href="book-pandit.html">${T('Book another puja')}</a></div>${list.map(card).join('')}`
        : `<div class="aw-card" style="text-align:center;">
            <h2 class="aw-card-title">${T('No bookings yet')}</h2>
            <p class="aw-card-text">${T('When you request a pandit, the booking appears here.')}</p>
            <a class="aw-btn aw-btn-gold" href="book-pandit.html">${T('Book a pandit')}</a>
          </div>`);
    } catch (e) {
      root.innerHTML = `<p class="aw-error">${esc(e instanceof ApiError ? e.message : T('Could not load your bookings.'))}</p>`;
    }
  }

  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="signin"]')) {
      if (await requireSignIn({ reason: T('Sign in to see your puja bookings.') })) load();
      return;
    }
    const ref = e.target.closest('[data-ref]');
    if (!ref) return;
    const link = ref.dataset.link;
    if (ref.dataset.ref === 'share') {
      try { await navigator.share({ title: 'Astrowani', text: shareText(link) }); } catch (_) { /* closed */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      toast(T('Link copied'));
    } catch (_) {
      window.prompt(T('Copy your link'), link);
    }
  });

  onAuthChange(() => load());
  load();
}
