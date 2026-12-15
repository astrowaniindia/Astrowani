import { api, ApiError } from './api.js?v=118';
import { RING_TIMEOUT_MS, REQUEST_POLL_MS } from './config.js?v=118';
import { getSocket, joinPersonalRoom } from './socket.js?v=118';

/**
 * Ask an astrologer for a consultation and wait for them to pick up.
 *
 * Shared by the chat screen and the call screen, because the waiting part is
 * identical and the lesson behind it is the expensive one:
 *
 * ACCEPTANCE MUST NEVER DEPEND ON A SINGLE MESSAGE ARRIVING. The apps shipped
 * with exactly that and it broke in production: an astrologer accepting from a
 * notification emitted no socket event at all, and a customer whose socket was
 * mid-reconnect never learned they had been picked up, so the call rang out
 * while the astrologer sat waiting in the room (CLAUDE.md DF). There are two
 * independent paths here and whichever lands first wins:
 *
 *   1. socket: `call_accepted` / `chat_accepted` on the personal room
 *   2. polling: GET /api/requests/:kind/:id/status every 2s, and immediately
 *                whenever the tab becomes visible again
 *
 * Resolves { sessionId, requestId } on acceptance, or throws a RequestClosed
 * carrying a reason the screen can show.
 */

export class RequestClosed extends Error {
  constructor(message, { reason } = {}) {
    super(message);
    this.name = 'RequestClosed';
    this.reason = reason;
  }
}

export function requestConsultation({ kind, astrologer, callType, onStatus = () => {} }) {
  // kind 'free' is the free intro call: rung through /api/free-call/instant/ring,
  // which writes call_requests.is_free so the session is never billed. After the
  // ring it is an ordinary call request, so polling reads the 'call' status.
  const free = kind === 'free';
  const statusKind = free ? 'call' : kind;
  return new Promise((resolve, reject) => {
    let requestId = null;
    let ringInfo = null;
    let ringTimeoutMs = RING_TIMEOUT_MS;
    let sessionId = null;
    let roomId = null;
    let settled = false;
    let socket = null;
    let pollTimer = null;
    let ringTimer = null;

    /**
     * The tab is going away while we are still ringing. Tell the astrologer
     * over the socket (authenticated, and it flushes before the socket closes)
     * so their incoming-call popup dismisses and they stop showing busy.
     */
    function onPageHide() {
      if (settled || !requestId) return;
      if (!free) {
        try {
          socket?.emit('cancel_call', { astrologer_id: astrologer.id, requestId, roomId: roomId || undefined });
        } catch (_) {}
      }
      try { postCancel('cancelled', { keepalive: true }).catch(() => {}); } catch (_) {}
    }

    // The free call is cancelled through its own endpoint: it also closes the
    // ring in the free-call stats and keeps the customer's free call unspent.
    // keepalive on the page-leave path: a back button or a closed tab otherwise
    // kills this request mid-flight, the ring stays `pending`, and the astrologer
    // shows BUSY to every customer for minutes (seen 2026-12-11).
    function postCancel(status, opts = {}) {
      return free
        ? api.post('/api/free-call/instant/give-up', { requestId, status }, opts)
        : api.post(`/api/requests/${kind}/${requestId}/status`, { status: 'cancelled' }, opts);
    }

    function cleanup() {
      clearInterval(pollTimer);
      clearTimeout(ringTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onPageHide);
      if (socket) {
        socket.off('call_accepted', onAccepted);
        socket.off('chat_accepted', onAccepted);
        socket.off('call_rejected', onRejected);
        socket.off('chat_rejected', onRejected);
      }
    }

    function accept(nextSessionId) {
      if (settled || !nextSessionId) return;
      settled = true;
      cleanup();
      resolve({ sessionId: nextSessionId, requestId, ring: ringInfo });
    }

    function close(message, reason) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new RequestClosed(message, { reason }));
    }

    function onAccepted(data) {
      // The personal room carries every request this customer has ever made,
      // including stale ones: ignore anything that is not this request.
      if (data?.requestId && requestId && String(data.requestId) !== String(requestId)) return;
      accept(data?.sessionId || sessionId);
    }

    function onRejected(data) {
      if (data?.requestId && requestId && String(data.requestId) !== String(requestId)) return;
      close(`${astrologer.name} could not take your request right now.`, 'rejected');
    }

    async function pollOnce() {
      if (settled || !requestId) return;
      try {
        const res = await api.get(`/api/requests/${statusKind}/${requestId}/status`);
        if (res?.status === 'accepted') accept(res.sessionId);
        else if (res?.status === 'rejected') close(`${astrologer.name} could not take your request right now.`, 'rejected');
        else if (res?.status === 'cancelled' || res?.status === 'missed') close('That request is no longer active.', 'closed');
      } catch (_) {
        // A failed poll is nothing: the socket may still deliver and the next
        // tick retries. Never tear down a live request over one bad read.
      }
    }

    function onVisible() {
      if (document.visibilityState === 'visible') pollOnce();
    }

    /** Cancel from the screen's Cancel button, or on timeout. */
    async function cancel(message, { missed = false } = {}) {
      if (settled) return;
      settled = true;
      cleanup();
      if (requestId) {
        // Both paths, same as the apps: the HTTP write is what the vendor's
        // Realtime listener sees, the socket emit is the fast path that
        // dismisses their incoming-call popup immediately.
        try { await postCancel(missed ? 'missed' : 'cancelled'); } catch (_) {}
        // NOT for a free call: its endpoint already tells the astrologer, socket AND
        // push. And it must be the ROOM id, never the session id: the astrologer's
        // ringing notification is keyed on the room id, so the session id matched
        // nothing and their phone kept ringing (2026-12-11).
        if (!free) {
          try { socket?.emit('cancel_call', { astrologer_id: astrologer.id, requestId, roomId: roomId || undefined, }); } catch (_) {}
        }
      }
      reject(new RequestClosed(message || 'Request cancelled.', { reason: 'cancelled' }));
    }

    (async () => {
      // Wire the socket BEFORE initiating, so an astrologer who accepts within a
      // second of the request cannot beat our listener into place.
      try {
        socket = await getSocket();
        joinPersonalRoom();
        socket.on('call_accepted', onAccepted);
        socket.on('chat_accepted', onAccepted);
        socket.on('call_rejected', onRejected);
        socket.on('chat_rejected', onRejected);
      } catch (_) {
        // No socket: polling alone still completes the flow, just a little slower.
      }

      try {
        if (free) {
          const res = await api.post('/api/free-call/instant/ring', { astrologerId: astrologer.id });
          requestId = res?.requestId;
          sessionId = res?.sessionId || null;
          roomId = res?.roomId || null;
          ringInfo = res || null;
          if (Number(res?.ringTimeoutSeconds) > 0) ringTimeoutMs = Number(res.ringTimeoutSeconds) * 1000;
        } else if (kind === 'chat') {
          const res = await api.post('/api/chat/initiate', { astrologerId: astrologer.id });
          requestId = res?.requestId;
        } else {
          const res = await api.post('/api/call/initiate', { receiverId: astrologer.id, callType });
          requestId = res?.data?.requestId;
          sessionId = res?.data?.sessionId || null;
          roomId = res?.data?.roomId || null;
        }
      } catch (err) {
        const b = err instanceof ApiError ? err.body : null;
        if (free) {
          // The free-call endpoint answers every refusal with a code and a
          // sentence written for the customer; show it as it is.
          const reason = (b?.code || 'error').toLowerCase();
          close(b?.message || (err instanceof ApiError ? err.message : 'Could not start your free call.'), reason);
          return;
        }
        if (b?.busy && b?.selfBusy) close('You already have a call or chat in progress. Finish that one first.', 'self_busy');
        else if (b?.busy) close(`${astrologer.name} just became busy. Please try again shortly.`, 'busy');
        else if (b?.blocked) close('This astrologer is not accepting consultations from you at the moment.', 'blocked');
        else close(err instanceof ApiError ? err.message : 'Could not start the consultation.', 'error');
        return;
      }

      if (!requestId) {
        close('Could not start the consultation. Please try again.', 'error');
        return;
      }

      onStatus(`Ringing ${astrologer.name}…`, { requestId, cancel });
      pollTimer = setInterval(pollOnce, REQUEST_POLL_MS);
      document.addEventListener('visibilitychange', onVisible);

      // CLOSING THE TAB WHILE IT IS RINGING MUST CANCEL THE REQUEST.
      // The 45s auto-cancel below lives in this page's timer, so a closed or
      // navigated-away tab takes it with it: and the request stays `pending`,
      // which `checkAstrologerBusy` reads as "in a consultation". The
      // astrologer then shows busy to EVERY other customer until something else
      // clears it. Seen for real during testing.
      //
      // sendBeacon survives unload where fetch does not. It carries no auth
      // header, so it goes to the socket instead, already authenticated, and
      // the HTTP cancel is attempted too for the normal navigation case.
      window.addEventListener('pagehide', onPageHide);

      // Matches the apps' 45s window, so the astrologer sees the same ring time
      // whichever platform the customer called from.
      ringTimer = setTimeout(() => {
        cancel(free
          ? `${astrologer.name} did not pick up. Your free call is still unused, try another astrologer.`
          : `${astrologer.name} did not pick up. You have not been charged.`, { missed: true });
      }, ringTimeoutMs);
    })();
  });
}
