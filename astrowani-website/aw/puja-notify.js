/**
 * "Notify me when it opens" on the coming-soon pages (aw/puja-pages.js comingSoonMain),
 * and the same button inside the booking form for a place that is not open yet.
 *
 * A tap signs the customer in if needed (the usual OTP popup), then saves them in
 * puja_waitlist for that place: POST /api/puja/waitlist. Saving twice is fine. A signed-in
 * visitor who already asked sees "Done" straight away (GET /api/puja/waitlist/me).
 */
import { api } from './api.js?v=134';
import { requireSignIn } from './auth.js?v=134';
import { isSignedIn } from './session.js?v=134';
import { toast } from './ui.js?v=134';
import { T } from './i18n.js?v=134';
import { track } from './analytics.js?v=134';

function markDone(btn) {
  const box = btn.closest('.pj-cs-hero, .pjb-soon');
  const done = box && box.querySelector('[data-pj-notify-done]');
  if (done) { btn.hidden = true; done.hidden = false; return; }
  // A "Coming soon · Notify me" button on a full city page (aw/puja-pages.js closeBooking):
  // the page has several, so each one says it is done in place, and stays put.
  btn.textContent = T('Done. We will tell you the day it opens.');
  btn.disabled = true;
  btn.classList.add('is-done');
}

/** Save the customer for one place. Resolves true when saved. */
export async function notifyMe({ kind, place, placeName, puja }) {
  const ok = await requireSignIn({ reason: 'Sign in with your mobile number and we will tell you the day it opens.' });
  if (!ok) return false;
  try {
    await api.post('/api/puja/waitlist', { kind, place, placeName, puja: puja || null });
    track('puja_waitlist_joined', { kind, place, puja: puja || 'none' });
    return true;
  } catch (err) {
    toast(err && err.message ? err.message : T('Could not save that. Please try again.'), { kind: 'error' });
    return false;
  }
}

export function wireNotify(root = document) {
  const btns = [...root.querySelectorAll('[data-pj-notify]')];
  if (!btns.length) return;
  btns.forEach((btn) => btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    const d = btn.dataset;
    const saved = await notifyMe({ kind: d.kind, place: d.place, placeName: d.placeName, puja: d.puja });
    btn.disabled = false;
    if (saved) document.querySelectorAll(`[data-pj-notify][data-kind="${d.kind}"][data-place="${d.place}"]`).forEach(markDone);
  }));
  // Already on the list for this place? Say so instead of asking again.
  if (isSignedIn()) {
    api.get('/api/puja/waitlist/me').then((r) => {
      const have = new Set((r.places || []).map((x) => `${x.place_kind}:${x.place_slug}`));
      btns.forEach((b) => { if (have.has(`${b.dataset.kind}:${b.dataset.place}`) && b.dataset.place !== 'other') markDone(b); });
    }).catch(() => {});
  }
}

if (document.querySelector('.pj-cs-hero, .pj-soon-btn')) wireNotify();
