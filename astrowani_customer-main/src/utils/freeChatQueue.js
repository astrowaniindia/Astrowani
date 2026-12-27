// utils/freeChatQueue.js — one reply at a time in the free chat.
//
// Until 2026-12-11 every message the customer sent started its own AI request, so
// "Loyal" + "Hoga" sent a second apart got two near-identical answers, a message sent
// while the greeting was still loading got a second greeting, and later replies could
// land out of order. Now:
//   - only one reply is ever being written;
//   - a reply starts DEBOUNCE_MS after the customer's last message, so a thought typed
//     as several quick messages is answered once;
//   - a new customer message interrupts unfinished output. The next request sees
//     every unanswered message in order, with no stale bot bubble in between.
//   - if the customer goes quiet for IDLE_MS after the astrologer's last message, the
//     caller's `onIdle` runs (a short follow-up), the way the paid astrologers chase a
//     silent customer. The caller decides whether to actually say anything (its cap).
// The reply itself (which messages it covers, AI or scripted) is the caller's `reply`
// function; this only decides WHEN it runs. No React, so scripts/testFreeChatQueue.js
// can drive it with fake timers.

export const DEBOUNCE_MS = 1500;
// Messages that piled up during a reply have already waited; just catch a last one.
export const FOLLOW_UP_MS = 400;
// Silence after the astrologer's last bubble before a follow-up. The paid astrologers'
// own unprompted follow-ups land a median 12s apart; 25s leaves room to type a reply.
export const IDLE_MS = 25000;

/**
 * reply(): async, writes one reply covering every unanswered customer message. Never
 * called twice at once. setBusy(bool): optional, for the typing indicator.
 */
export function createReplyQueue({ reply, onIdle = null, canIdle = () => true, setBusy = () => {}, debounceMs = DEBOUNCE_MS, followUpMs = FOLLOW_UP_MS, idleMs = IDLE_MS, timers = { setTimeout, clearTimeout } }) {
  let busy = false;
  let wanted = false;
  let timer = null;
  let idleTimer = null;
  let disposed = false;
  let active = null;

  const clearIdle = () => {
    if (idleTimer) timers.clearTimeout(idleTimer);
    idleTimer = null;
  };
  const armIdle = () => {
    clearIdle();
    if (!onIdle || disposed) return;
    idleTimer = timers.setTimeout(() => {
      idleTimer = null;
      if (busy || disposed || wanted) return;
      // Checked before going busy, so a follow-up that would say nothing never flashes
      // the typing dots.
      let ok = false;
      try { ok = !!canIdle(); } catch (_) { ok = false; }
      if (ok) runExclusive(onIdle);
    }, idleMs);
  };

  const schedule = (ms) => {
    if (timer) timers.clearTimeout(timer);
    timer = timers.setTimeout(fire, ms);
  };

  const finish = () => {
    active = null;
    busy = false;
    if (disposed) return;
    setBusy(false);
    if (wanted) schedule(followUpMs);
    else armIdle();
  };

  const runExclusive = (task) => {
    busy = true;
    active = new AbortController();
    setBusy(true);
    let p;
    try { p = Promise.resolve(task(active.signal)); } catch (_) { p = Promise.resolve(); }
    return p.catch(() => {}).then(finish);
  };

  function fire() {
    timer = null;
    if (busy || disposed || !wanted) return;
    wanted = false;
    runExclusive(reply);
  }

  return {
    /** The customer sent a message. */
    nudge() {
      if (disposed) return;
      wanted = true;
      active?.abort();
      clearIdle();
      if (!busy) schedule(debounceMs);
    },
    /** Run a task (the greeting) as the current reply; messages sent meanwhile wait for it. */
    start(task) {
      if (disposed || busy) return Promise.resolve();
      return runExclusive(task);
    },
    isBusy: () => busy,
    dispose() {
      disposed = true;
      active?.abort();
      if (timer) timers.clearTimeout(timer);
      timer = null;
      clearIdle();
    },
  };
}

// A reply arrives as one text with each chat message on its own line (the prompt asks
// for 1-3 short lines). Shown as separate bubbles, the way an astrologer texts. Capped
// at 3 so a model that ignores the instruction cannot flood the screen; anything past
// the third line joins the third bubble rather than being dropped.
export const MAX_BURST = 3;
// Urgent guidance must be visible together, even if the customer speaks again.
export const isUrgentReply = (text) => /emergency|आपातकाल|तत्काल खतरा/iu.test(text);
// The pause before each bubble after the first: roughly the time to type it, so a
// longer line takes longer, as it does for a person. Kept short enough for 5 minutes.
export function burstGapMs(text) {
  const n = String(text || '').length;
  return Math.min(4500, Math.max(1800, 1200 + 45 * n));
}

export function splitBurst(text) {
  if (isUrgentReply(text)) return [text.trim()];
  const lines = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length <= MAX_BURST) return lines;
  return [...lines.slice(0, MAX_BURST - 1), lines.slice(MAX_BURST - 1).join(' ')];
}

// The persisted/UI transcript includes retry notices, but they never mark a
// customer turn answered or appear in the model's history.
export function conversationHistory(messages) {
  return messages.filter((m) => !m.holding).map(({ sender, message }) => ({ sender, message }));
}

export function waitForTurn(ms, signal, timers = { setTimeout, clearTimeout }) {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      timers.clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = timers.setTimeout(finish, ms);
    signal.addEventListener('abort', finish);
  });
}

// Check immediately before EACH append, including the first one after the
// network/typing delay. No await between the check and appending a bubble.
export async function deliverBurst(text, signal, append, timers) {
  const parts = splitBurst(text);
  for (let i = 0; i < parts.length; i++) {
    if (i) await waitForTurn(burstGapMs(parts[i]), signal, timers);
    if (signal.aborted) return;
    append(parts[i]);
  }
}
