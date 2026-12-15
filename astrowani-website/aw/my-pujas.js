import { api, ApiError } from './api.js?v=114';
import { requireSignIn } from './auth.js?v=114';
import { isSignedIn, onAuthChange } from './session.js?v=114';
import { esc, toast } from './ui.js?v=114';
import { CATALOG } from './puja-catalog.js?v=114';
import { T, fmtDate } from './i18n.js?v=114';
import { track } from './analytics.js?v=114';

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
    ${proofBlock(b)}
    ${b.status === 'completed' ? rateBlock(b) : ''}
  </article>`;
}

// Photos and video of the puja, once our team shares them (backend src/pujaFeedback.js).
// The links are signed and expire in an hour; reloading the page gets fresh ones.
function proofBlock(b) {
  const items = b.proof || [];
  if (!items.length) return '';
  return `<div class="pj-proof">
    <h3 class="pj-proof-title">${T('Photos of your puja')}</h3>
    <div class="pj-proof-grid">${items.map((x) => (x.kind === 'video'
      ? `<video class="pj-proof-item" src="${esc(x.url)}" controls preload="metadata" playsinline></video>`
      : `<a class="pj-proof-item" href="${esc(x.url)}" target="_blank" rel="noopener"><img src="${esc(x.url)}" alt="${T('Photo of your puja')}" loading="lazy"></a>`)).join('')}</div>
  </div>`;
}

const stars = (n) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);

// Rate a completed puja (1 to 5 stars and a few words). Real reviews only: the server
// accepts one only for the customer's own completed booking. Rating again updates it.
function rateBlock(b) {
  const r = b.review;
  if (r && !editing.has(b.id)) {
    return `<div class="pj-rate pj-rate-done">
      <div><span class="pj-rate-label">${T('Your rating')}</span> <span class="pj-stars" aria-label="${r.rating} / 5">${stars(r.rating)}</span></div>
      ${r.comment ? `<p class="pj-rate-comment">${esc(r.comment)}</p>` : ''}
      <button type="button" class="pjb-link" data-rate-edit="${esc(b.id)}">${T('Change')}</button>
    </div>`;
  }
  const cur = picked.get(b.id) || (r ? r.rating : 0);
  return `<form class="pj-rate" data-rate="${esc(b.id)}">
    <span class="pj-rate-label">${T('How was your puja?')}</span>
    <div class="pj-star-pick" role="radiogroup" aria-label="${T('Rating')}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" role="radio" aria-checked="${n === cur}" aria-label="${n}" class="${n <= cur ? 'is-on' : ''}" data-star="${n}">★</button>`).join('')}</div>
    <textarea name="comment" maxlength="600" rows="2" placeholder="${T('A few words about the puja and Pandit Ji (optional)')}">${esc(r && r.comment ? r.comment : '')}</textarea>
    <button type="submit" class="aw-btn aw-btn-gold">${T('Submit rating')}</button>
  </form>`;
}
const picked = new Map();
const editing = new Set();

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
      lastList = list;
      track('my_pujas_viewed', { bookings: list.length, with_photos: list.filter((b) => (b.proof || []).length).length, to_rate: list.filter((b) => b.status === 'completed' && !b.review).length, surface: 'website' });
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

  let lastList = [];
  const rerender = () => { root.querySelectorAll('article.pj-mine').forEach((el, i) => { if (lastList[i]) el.outerHTML = card(lastList[i]); }); };

  root.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-rate]');
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.rate;
    const rating = picked.get(id) || (lastList.find((b) => b.id === id)?.review?.rating) || 0;
    if (!rating) { toast(T('Please choose 1 to 5 stars.'), { kind: 'error' }); return; }
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      const res = await api.post(`/api/puja/bookings/${id}/review`, { rating, comment: form.comment.value });
      const b = lastList.find((x) => x.id === id);
      if (b) b.review = res.review;
      editing.delete(id);
      picked.delete(id);
      track('puja_rated', { rating, with_comment: !!form.comment.value.trim(), changed: !!(b && b.review && editing.has(id)), surface: 'website' });
      toast(T('Thank you for rating your puja.'));
      rerender();
    } catch (err) {
      btn.disabled = false;
      toast(err instanceof ApiError ? err.message : T('Could not save that. Please try again.'), { kind: 'error' });
    }
  });

  // Photos the team shared: opening one counts as seeing the proof (puja_proof_opened).
  root.addEventListener('play', (e) => { if (e.target.matches && e.target.matches('video.pj-proof-item')) track('puja_proof_opened', { kind: 'video', surface: 'website' }); }, true);

  root.addEventListener('click', async (e) => {
    if (e.target.closest('a.pj-proof-item')) track('puja_proof_opened', { kind: 'photo', surface: 'website' });
    if (e.target.closest('.pj-ref-actions a[href^="https://wa.me"]')) { track('puja_referral_share', { channel: 'whatsapp', surface: 'website' }); return; }
    const star = e.target.closest('[data-star]');
    if (star) {
      const form = star.closest('form[data-rate]');
      const n = Number(star.dataset.star);
      picked.set(form.dataset.rate, n);
      form.querySelectorAll('[data-star]').forEach((x) => { const on = Number(x.dataset.star) <= n; x.classList.toggle('is-on', on); x.setAttribute('aria-checked', String(Number(x.dataset.star) === n)); });
      return;
    }
    const edit = e.target.closest('[data-rate-edit]');
    if (edit) { editing.add(edit.dataset.rateEdit); rerender(); return; }
    if (e.target.closest('[data-act="signin"]')) {
      if (await requireSignIn({ reason: T('Sign in to see your puja bookings.') })) load();
      return;
    }
    const ref = e.target.closest('[data-ref]');
    if (!ref) return;
    const link = ref.dataset.link;
    track('puja_referral_share', { channel: ref.dataset.ref === 'share' ? 'system' : 'copy', surface: 'website' });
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
