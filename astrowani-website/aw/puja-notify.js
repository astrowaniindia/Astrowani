/**
 * "Notify me when it opens" on the coming-soon pages (aw/puja-pages.js comingSoonMain),
 * and the same button inside the booking form for a place that is not open yet.
 *
 * A tap signs the customer in if needed (the usual OTP popup), then saves them in
 * puja_waitlist for that place: POST /api/puja/waitlist. Saving twice is fine. A signed-in
 * visitor who already asked sees "Done" straight away (GET /api/puja/waitlist/me).
 */
import { api } from './api.js?v=100';
import { requireSignIn } from './auth.js?v=100';
import { isSignedIn } from './session.js?v=100';
import { toast } from './ui.js?v=100';
import { T } from './i18n.js?v=100';
import { track } from './analytics.js?v=100';

function markDone(btn) {
  btn.hidden = true;
  const box = btn.closest('.pj-cs-hero, .pjb-soon') || document;
  const done = box.querySelector('[data-pj-notify-done]');
  if (done) done.hidden = false;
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
    if (saved) markDone(btn);
  }));
  // Already on the list for this place? Say so instead of asking again.
  if (isSignedIn()) {
    api.get('/api/puja/waitlist/me').then((r) => {
      const have = new Set((r.places || []).map((x) => `${x.place_kind}:${x.place_slug}`));
      btns.forEach((b) => { if (have.has(`${b.dataset.kind}:${b.dataset.place}`) && b.dataset.place !== 'other') markDone(b); });
    }).catch(() => {});
  }
}

if (document.querySelector('.pj-cs-hero')) wireNotify();
