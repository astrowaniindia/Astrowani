// astrowani-backend/src/liveRoomState.js
//
// Per-live room state that only matters while a stream is running: the pinned
// announcement, slow mode, the viewers the host muted for this live, and the reaction
// batcher. In memory on purpose: the backend is one pm2 process in fork mode (CLAUDE.md
// DN), all of this dies with the stream, and a restart forgetting a pin is harmless.
//
// Nothing here is strict by default (owner, 2026-12-07: "we don't want customers to get
// throttled"). Slow mode is OFF until the host turns it on; a mute applies to one person
// for one live; reactions are batched rather than refused.

const SLOW_MODE_CHOICES = [0, 5, 15, 30];
const REACTIONS = ['❤️', '🙏', '🔥', '👏', '✨', '😮'];
// Generous: a viewer tapping as fast as they can stays under this. It exists so one
// script cannot flood a room, not to slow down a happy audience.
const REACTIONS_PER_SECOND = 10;
// Reactions are sent to the room as one counted batch per interval instead of one
// message per tap. With 100 viewers tapping, per-tap fan-out is 100 x 100 messages a
// second; a batch is ~3 messages a second whatever the audience does.
const REACTION_FLUSH_MS = 350;

// Two independent pin slots, not one: the host's own announcement (shown at the top,
// to everyone, like a banner) and a viewer's comment the host chose to feature (shown
// in its own spot just above the comment box). Pinning one must never clear the other ,
// an astrologer pinning a customer's question shouldn't blow away their own announcement.
const rooms = new Map(); // sessionId -> { pinnedAnnouncement, pinnedComment, slowSeconds, muted:Set, lastComment:Map }

function room(sessionId) {
  const key = String(sessionId);
  let r = rooms.get(key);
  if (!r) {
    r = { pinnedAnnouncement: null, pinnedComment: null, slowSeconds: 0, muted: new Set(), lastComment: new Map() };
    rooms.set(key, r);
  }
  return r;
}

function setPinned(sessionId, kind, pinned) {
  const slot = kind === 'comment' ? 'pinnedComment' : 'pinnedAnnouncement';
  const r = room(sessionId);
  r[slot] = pinned || null;
  return r[slot];
}

function setSlowMode(sessionId, seconds) {
  const s = Number(seconds);
  const value = SLOW_MODE_CHOICES.includes(s) ? s : 0;
  room(sessionId).slowSeconds = value;
  return value;
}

function setMuted(sessionId, customerId, muted) {
  const r = room(sessionId);
  if (muted) r.muted.add(String(customerId));
  else r.muted.delete(String(customerId));
  return r.muted.has(String(customerId));
}

function isMuted(sessionId, customerId) {
  const r = rooms.get(String(sessionId));
  return !!r && r.muted.has(String(customerId));
}

/**
 * Slow mode for one comment. Returns 0 when it may go, or the seconds left to wait.
 * Records the comment time only when it is allowed, so a refused attempt does not
 * restart the wait.
 */
function slowModeWait(sessionId, senderId, now = Date.now()) {
  const r = rooms.get(String(sessionId));
  if (!r || !r.slowSeconds) return 0;
  const last = r.lastComment.get(String(senderId)) || 0;
  const waitMs = r.slowSeconds * 1000 - (now - last);
  if (waitMs > 0) return Math.ceil(waitMs / 1000);
  r.lastComment.set(String(senderId), now);
  if (r.lastComment.size > 5000) r.lastComment.delete(r.lastComment.keys().next().value);
  return 0;
}

function snapshot(sessionId) {
  const r = rooms.get(String(sessionId));
  return {
    pinnedAnnouncement: r ? r.pinnedAnnouncement : null,
    pinnedComment: r ? r.pinnedComment : null,
    slowSeconds: r ? r.slowSeconds : 0,
  };
}

// ── Reactions ────────────────────────────────────────────────────────────────
const reactionBuckets = new Map(); // socket key -> { windowStart, count }
const pendingReactions = new Map(); // sessionId -> { counts, timer }

function allowReaction(socketKey, now = Date.now()) {
  const b = reactionBuckets.get(socketKey);
  if (!b || now - b.windowStart >= 1000) {
    reactionBuckets.set(socketKey, { windowStart: now, count: 1 });
    if (reactionBuckets.size > 20000) reactionBuckets.delete(reactionBuckets.keys().next().value);
    return true;
  }
  if (b.count >= REACTIONS_PER_SECOND) return false;
  b.count += 1;
  return true;
}

/** Queue one reaction; `emit(counts)` is called once per flush window. */
function queueReaction(sessionId, emoji, emit) {
  if (!REACTIONS.includes(emoji)) return false;
  const key = String(sessionId);
  let p = pendingReactions.get(key);
  if (!p) {
    p = { counts: {}, timer: null };
    pendingReactions.set(key, p);
  }
  p.counts[emoji] = (p.counts[emoji] || 0) + 1;
  if (!p.timer) {
    p.timer = setTimeout(() => {
      pendingReactions.delete(key);
      try { emit(p.counts); } catch (_) {}
    }, REACTION_FLUSH_MS);
    if (p.timer.unref) p.timer.unref();
  }
  return true;
}

function forgetSocket(socketKey) {
  reactionBuckets.delete(socketKey);
}

function clear(sessionId) {
  const key = String(sessionId);
  rooms.delete(key);
  const p = pendingReactions.get(key);
  if (p && p.timer) clearTimeout(p.timer);
  pendingReactions.delete(key);
}

module.exports = {
  REACTIONS,
  SLOW_MODE_CHOICES,
  setPinned,
  setSlowMode,
  setMuted,
  isMuted,
  slowModeWait,
  snapshot,
  allowReaction,
  queueReaction,
  forgetSocket,
  clear,
};
