// utils/freeChatAsk.js — when the free chat asks Gemini again, and when it gives up.
//
// Kept apart from FreeBotChatScreen.js so the rules can be tested without the app
// (scripts/testFreeChatAsk.js). No React, no imports: everything it touches is passed in.
//
// One customer message:
//   1. ask the server (which itself walks every Gemini key);
//   2. failed for a reason that will not change this chat (AI off, cap, ...) ->
//      scripted reply, and scripted for the rest of the chat;
//   3. otherwise, if there is time, show the holding line and ask once more - the keys
//      that just failed are skipped for a minute, so this reaches the untried ones;
//   4. still nothing -> scripted reply for THIS message only. After GIVE_UP_AFTER
//      such messages in a row, scripted for the rest of the chat.

export const GIVE_UP_AFTER = 3;
export const MIN_SECONDS_FOR_RETRY = 25;
export const PERMANENT_REASONS = new Set([
  'disabled', 'not_in_audience', 'outside_chat_window', 'customer_cap',
  'no_api_key', 'http_401', 'http_403', 'http_404',
]);

/**
 * state: { streak, gaveUp, anyScripted } - kept by the caller between messages.
 * fetchReply({ retry }) -> { reply, typingMs } | { reply: null, reason }
 * capture(event, props), onHolding(), secondsLeftNow() -> number, ended() -> bool
 * Resolves the AI result, or null for "use a scripted reply". Never throws.
 */
export async function askWithRetry({ state, fetchReply, capture, onHolding, secondsLeftNow, ended }) {
  const scripted = (reason, permanent) => {
    if (!state.anyScripted) {
      state.anyScripted = true;
      // Once per chat, at the first scripted reply: comparable with the weeks before.
      capture('free_bot_chat_ai_fallback', { reason, permanent });
    }
    capture('free_bot_chat_scripted_reply', { reason, permanent });
    if (permanent && !state.gaveUp) {
      state.gaveUp = true;
      capture('free_bot_chat_ai_gave_up', { reason, streak: state.streak });
    }
    return null;
  };

  try {
    const first = await fetchReply({ retry: false });
    if (ended()) return null;
    if (first && first.reply) { state.streak = 0; return first; }
    let reason = (first && first.reason) || 'no_reply';
    if (PERMANENT_REASONS.has(reason)) return scripted(reason, true);

    if (!ended() && secondsLeftNow() > MIN_SECONDS_FOR_RETRY) {
      if (onHolding) onHolding();
      const second = await fetchReply({ retry: true });
      if (ended()) return null;
      if (second && second.reply) {
        state.streak = 0;
        capture('free_bot_chat_ai_retry_ok', { first_reason: reason });
        return second;
      }
      reason = (second && second.reason) || reason;
      if (PERMANENT_REASONS.has(reason)) return scripted(reason, true);
    }
    state.streak += 1;
    return scripted(reason, state.streak >= GIVE_UP_AFTER);
  } catch (_) {
    if (ended()) return null;
    state.streak += 1;
    return scripted('client_error', state.streak >= GIVE_UP_AFTER);
  }
}
