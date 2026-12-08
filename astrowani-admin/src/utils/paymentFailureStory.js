// Turns one customer's payments and app activity (from /api/admin/payment-failures)
// into the rows the "call these customers" lists show. Pure: no React, no network.

const IST = { timeZone: 'Asia/Kolkata' };

export function fmtIst(iso, withTime = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' });
  if (!withTime) return date;
  const time = d.toLocaleTimeString('en-IN', { ...IST, hour: '2-digit', minute: '2-digit', hour12: true });
  return `${date}, ${time}`;
}

export function fmtGap(ms) {
  const m = Math.round(ms / 60e3);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

const ACTIVITY_LABELS = {
  paid_chat: ['paid chat', 'paid chats'],
  paid_call: ['paid call', 'paid calls'],
  paid_video: ['paid video call', 'paid video calls'],
  free_session: ['free consultation', 'free consultations'],
  free_call: ['free call attempt', 'free call attempts'],
  free_ai_chat: ['free AI chat', 'free AI chats'],
  chat_request: ['chat request', 'chat requests'],
  call_request: ['call request', 'call requests'],
};
const ACTIVITY_ORDER = Object.keys(ACTIVITY_LABELS);

/**
 * The payments after the first failure with `methodKey`, until the first success,
 * folded into steps: "PhonePe Wallet failed ×2", then "Paid ₹51 by UPI after 8 min".
 */
export function paymentStory(person, methodKey) {
  const pays = person.payments;
  const first = methodKey
    ? pays.findIndex((p) => p.failed && p.methodKey === methodKey)
    : pays.findIndex((p) => p.failed);
  if (first < 0) return null;
  const f = pays[first];
  const fAt = new Date(f.at).getTime();
  const sameMethodFails = pays.filter((p) => p.failed && p.methodKey === f.methodKey);
  const after = pays.slice(first + 1);
  const paidIdx = after.findIndex((p) => p.paid);
  const until = paidIdx >= 0 ? after.slice(0, paidIdx + 1) : after;

  const steps = [];
  for (const p of until) {
    const last = steps[steps.length - 1];
    const kind = p.paid ? 'paid' : 'failed';
    if (last && kind === 'failed' && last.kind === 'failed' && last.methodKey === p.methodKey) { last.count += 1; continue; }
    steps.push({ kind, methodKey: p.methodKey, methodLabel: p.methodLabel, amount: p.amount, count: 1, at: p.at });
  }

  const paid = paidIdx >= 0 ? after[paidIdx] : null;
  const switched = until.some((p) => p.methodKey !== f.methodKey);
  let outcome;
  if (paid) {
    const gap = fmtGap(new Date(paid.at).getTime() - fAt);
    outcome = paid.methodKey === f.methodKey
      ? `Paid ₹${paid.amount} with ${paid.methodLabel} again, ${gap} later`
      : `Switched to ${paid.methodLabel} and paid ₹${paid.amount}, ${gap} later`;
  } else if (!after.length) {
    outcome = 'Never tried to pay again';
  } else {
    outcome = switched ? 'Tried other methods, never paid' : `Kept retrying ${f.methodLabel}, never paid`;
  }
  const text = steps.map((s) => (s.kind === 'paid'
    ? `paid ₹${s.amount} by ${s.methodLabel}`
    : `${s.methodLabel} failed${s.count > 1 ? ` ×${s.count}` : ''}`)).join(' → ');

  return {
    firstFailure: f,
    failuresOnMethod: sameMethodFails,
    steps,
    stepsText: text || 'No further payment',
    paid: Boolean(paid),
    paidAfterMs: paid ? new Date(paid.at).getTime() - fAt : null,
    switched,
    triedOnce: !after.length,
    outcome,
  };
}

/** What they did in the app after `fromIso`. */
export function appStory(person, fromIso) {
  const from = new Date(fromIso).getTime();
  const counts = {};
  for (const e of person.activity || []) {
    if (new Date(e.at).getTime() > from) counts[e.kind] = (counts[e.kind] || 0) + 1;
  }
  const parts = ACTIVITY_ORDER.filter((k) => counts[k]).map((k) => `${counts[k]} ${ACTIVITY_LABELS[k][counts[k] > 1 ? 1 : 0]}`);
  return { counts, text: parts.length ? parts.join(', ') : 'Nothing in the app', any: parts.length > 0 };
}

export function nowStatus(person) {
  if (person.removedAt) return { text: `Uninstalled (${fmtIst(person.removedAt, false)})`, gone: true };
  if (person.lastSeen) return { text: `Last opened ${fmtIst(person.lastSeen, false)}`, gone: false };
  return { text: 'Not seen since', gone: false };
}

/** One row per customer who had a failure with `methodKey` (or any, when null). */
export function customerRows(people, methodKey) {
  const rows = [];
  for (const person of people) {
    const story = paymentStory(person, methodKey);
    if (!story) continue;
    const firstPaid = person.firstPaidAt ? new Date(person.firstPaidAt).getTime() : Infinity;
    rows.push({
      person,
      story,
      app: appStory(person, story.firstFailure.at),
      now: nowStatus(person),
      firstTime: !(firstPaid < new Date(story.firstFailure.at).getTime()),
      lastFailureAt: story.failuresOnMethod[story.failuresOnMethod.length - 1].at,
    });
  }
  return rows.sort((a, b) => b.lastFailureAt.localeCompare(a.lastFailureAt));
}
