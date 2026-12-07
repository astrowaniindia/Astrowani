// Open an astrologer's live from outside the Live tab: a "X is live now" notification,
// or a shared https://astrowani.com/astrologers/<slug> link.
//
// The live viewer needs the astrologer as the live list formats it, so this asks the
// list (/api/live/active) rather than trusting what a push or a link carried. If the
// astrologer is no longer live it lands on the Live tab, where the other lives and the
// upcoming ones are, instead of a viewer that would only say "connecting".

import { Share } from 'react-native';
import Instance from '../api/ApiCall';
import { navigationRef } from './NavigationService';
import { PLAY_STORE_URL } from '../config/api';

const SITE = 'https://astrowani.com';

// Must equal astroProfileSlug() in astrowani-website/script.js and profileSlug() in the
// backend's astrologerProfilePages.js: the website serves the profile at this address.
export function profileSlug(astrologer) {
  const id = String(astrologer?.userId || astrologer?._id || astrologer?.id || '');
  const name = String(astrologer?.name || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return `${name || 'astrologer'}-${id.slice(0, 6).toLowerCase()}`;
}

export function liveLink(astrologer) {
  return `${SITE}/astrologers/${profileSlug(astrologer)}?live=1`;
}

/** The id prefix at the end of a profile slug, or null. */
export function idPrefixFromUrl(url) {
  const m = /astrowani\.com\/(?:hi\/)?astrologers\/[a-z0-9-]*-([0-9a-f]{6})(?:[/?#]|$)/i.exec(String(url || ''));
  return m ? m[1].toLowerCase() : null;
}

function go(screen, params) {
  if (!navigationRef.isReady()) return false;
  navigationRef.navigate(screen, params);
  return true;
}

/**
 * Opens the live. Matches by session id, then astrologer id, then id prefix (a link).
 * Returns true when a live was opened.
 */
export async function openLive({ sessionId, astrologerId, idPrefix } = {}) {
  let list = [];
  try {
    const res = await Instance.get('/api/live/active');
    list = res?.data?.data || [];
  } catch (_) {}
  const id = (a) => String(a.userId || a._id || '');
  const hit = list.find((a) => sessionId && String(a.sessionId) === String(sessionId))
    || list.find((a) => astrologerId && id(a) === String(astrologerId))
    || list.find((a) => idPrefix && id(a).toLowerCase().startsWith(idPrefix));
  if (hit) {
    // The root-stack copy of the viewer, reachable from wherever the app is.
    go('LiveViewerScreen', { sessionId: hit.sessionId, astrologer: hit });
    return true;
  }
  // Not live (any more): a link goes to the astrologer, otherwise the Live tab.
  if (astrologerId) go('AstrologerInfo', { person: { userId: astrologerId, _id: astrologerId } });
  else go('Live');
  return false;
}

/** Share a live to WhatsApp or anywhere: a link that opens it, plus the app link. */
export async function shareLive({ astrologer, t, onEvent }) {
  const name = astrologer?.name || t('live.theAstrologer');
  const message = t('live.shareMessage', { name, link: liveLink(astrologer), store: PLAY_STORE_URL });
  try {
    const result = await Share.share({ message });
    if (onEvent) onEvent('live_shared', { astrologer_id: astrologer?.userId, action: result?.action });
    return true;
  } catch (_) {
    return false;
  }
}
