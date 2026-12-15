import { api, ApiError } from './api.js?v=118';
import { esc } from './ui.js?v=118';
import { isSignedIn, onAuthChange } from './session.js?v=118';
import { requireSignIn } from './auth.js?v=118';
import { track } from './analytics.js?v=118';

/**
 * free-call.html: the free intro call, on the website.
 *
 * It is the SAME offer the app gives: the same pool of astrologers, the same
 * eligibility rules, the same one-per-number limit. Nothing is decided here;
 * the backend's instantGate decides everything and this page only shows its
 * answer. The call itself runs on call.html with ?free=1, through
 * /api/free-call/instant/ring, which marks the request is_free so the session
 * is never billed.
 *
 *   signed out -> /api/free-call/instant/preview  (faces only, no ring possible)
 *   signed in  -> /api/free-call/instant/astrologers (the real, gated list)
 */

const el = (id) => document.getElementById(id);
const REFRESH_MS = 15000;

let minutes = 7;
let refreshTimer = null;

export async function initFreeCallPage() {
  const params = new URLSearchParams(location.search);
  const from = (params.get('from') || '').replace(/[^a-z0-9_]/gi, '').slice(0, 40) || null;
  onAuthChange(() => load());
  track('free_call_page_viewed', { signed_in: isSignedIn(), from });
  await load();
  // Arrived from a "get your free call" button: sign-up is the first step, so
  // open it at once rather than making them find it. The list behind it shows
  // who they will be talking to; closing the popup leaves them on that list.
  if (params.get('start') === '1' && !isSignedIn()) {
    await requireSignIn({ reason: `Sign up with your mobile number to get your free ${minutes}-minute call.` });
  }
  // Busy flags change minute to minute; keep the list honest while it is open.
  refreshTimer = setInterval(() => { if (document.visibilityState === 'visible') load({ quiet: true }); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load({ quiet: true }); });
  // Back from the call screen restores this page from the browser's cache, with
  // the busy flags it had then. Re-ask the server.
  window.addEventListener('pageshow', (e) => { if (e.persisted) load({ quiet: true }); });
}

async function load({ quiet = false } = {}) {
  const grid = el('aw-free-grid');
  if (!quiet) grid.innerHTML = '<div class="aw-chat-sys">Loading astrologers…</div>';

  const signedIn = isSignedIn();
  let res;
  try {
    res = await api.get(signedIn ? '/api/free-call/instant/astrologers' : '/api/free-call/instant/preview', { auth: signedIn });
  } catch (err) {
    const body = err instanceof ApiError ? err.body : null;
    return showRefusal(body?.code, body?.message);
  }

  if (Number(res?.durationMinutes) > 0) setMinutes(Number(res.durationMinutes));

  // A campaign customer is offered one astrologer chosen for them.
  const list = res?.chosen ? [res.chosen] : (Array.isArray(res?.astrologers) ? res.astrologers : []);
  hideNote();

  if (res?.chosenOffline) {
    return showNote('Your astrologer is offline right now', 'Please come back a little later for your free call.', false);
  }
  if (!list.length) {
    grid.innerHTML = '';
    return showNote('No free-call astrologer is online right now', 'Please check back in a little while. This page updates by itself, so you can keep it open.', false);
  }
  if (signedIn && res?.attemptsLeft === 0) {
    return showNote('You have tried a few astrologers already', 'Please come back in a little while for your free call.', false);
  }

  if (list.every((a) => a.isBusy)) {
    showNote('Everyone is busy right now', 'All our free-call astrologers are with other customers. One will be free soon, this page updates by itself.', false);
  }
  grid.innerHTML = list.map(card).join('');
  grid.querySelectorAll('[data-free-call]').forEach((btn) => {
    btn.addEventListener('click', () => start(list.find((a) => String(a.id) === btn.dataset.freeCall)));
  });
}

function card(a) {
  const langs = (a.languages || []).slice(0, 3).join(', ');
  const rating = Number(a.rating) > 0 ? `★ ${Number(a.rating).toFixed(1)}${a.totalReviews ? ` (${a.totalReviews})` : ''}` : 'New';
  const busy = !!a.isBusy;
  return `<div class="aw-free-card${busy ? ' is-busy' : ''}">
    <img class="aw-free-photo" src="${esc(a.image || 'assets/logo-240.jpg')}" alt="${esc(a.name)}" width="88" height="88" loading="lazy">
    <div class="aw-free-name">${esc(a.name)}</div>
    <div class="aw-free-meta">${a.experience ? `${esc(a.experience)} yrs exp · ` : ''}${esc(rating)}</div>
    ${langs ? `<div class="aw-free-meta">${esc(langs)}</div>` : ''}
    <button type="button" class="aw-btn ${busy ? 'aw-btn-ghost' : 'aw-btn-gold'} aw-btn-block" data-free-call="${esc(a.id)}" ${busy ? 'disabled' : ''}>
      ${busy ? 'Busy' : 'Call free'}
    </button>
  </div>`;
}

async function start(astro) {
  if (!astro || astro.isBusy) return;
  track('free_call_tap', { astrologer_id: astro.id, signed_in: isSignedIn() });

  if (!isSignedIn()) {
    const ok = await requireSignIn({ reason: `Sign in to start your free ${minutes}-minute call.` });
    if (!ok) return;
    // Signing in can change the answer (an existing customer is not eligible),
    // so re-ask the server before ringing anybody.
    await load();
    if (!el('aw-free-grid').querySelector(`[data-free-call="${cssEscape(astro.id)}"]:not([disabled])`)) return;
  }

  try {
    sessionStorage.setItem('aw_free_astro', JSON.stringify({ id: astro.id, name: astro.name, image: astro.image }));
  } catch (_) {}
  window.location.href = `call.html?astrologer=${encodeURIComponent(astro.id)}&free=1&mins=${minutes}`;
}

function showRefusal(code, message) {
  el('aw-free-grid').innerHTML = '';
  const paid = ' You can still talk to any of our astrologers, paid per minute from your wallet.';
  switch (code) {
    case 'ALREADY_USED':
      return showNote('You have used your free call', 'Each mobile number gets one free call.' + paid, true);
    case 'NOT_ELIGIBLE':
      return showNote('The free call is for new customers', (message || 'This offer is for new customers only.') + paid, true);
    case 'OFFER_CLOSED':
    case 'NOT_INSTANT':
    case 'PLATFORM_DISABLED':
      return showNote('Free calls are paused right now', 'Please check back soon.' + paid, true);
    case 'UNAUTHORIZED':
      return showNote('Please sign in again', 'Your session has ended.', false);
    default:
      return showNote('Could not load the astrologers', message || 'Please try again in a moment.', false);
  }
}

function showNote(title, text, withAstrologers) {
  const note = el('aw-free-note');
  note.hidden = false;
  note.innerHTML = `<h3 class="aw-card-title">${esc(title)}</h3>
    <p class="aw-card-text">${esc(text)}</p>
    ${withAstrologers ? '<a class="aw-btn aw-btn-gold" href="astrologers.html">See all astrologers</a>' : ''}`;
  if (withAstrologers) el('aw-free-grid').innerHTML = '';
}

function hideNote() {
  const note = el('aw-free-note');
  if (note) note.hidden = true;
}

function setMinutes(m) {
  minutes = Math.round(m);
  const lead = el('aw-free-lead');
  if (lead) lead.textContent = `Talk to a verified astrologer for ${minutes} minutes, free, right here in your browser. No app, no payment.`;
  const small = el('aw-free-small');
  if (small) small.textContent = `One free call per mobile number, for new customers. The call ends by itself after ${minutes} minutes and nothing is charged.`;
}

function cssEscape(v) {
  return (window.CSS && CSS.escape) ? CSS.escape(String(v)) : String(v).replace(/"/g, '\\"');
}

export const _test = { card, showRefusal, refreshTimer: () => refreshTimer };
