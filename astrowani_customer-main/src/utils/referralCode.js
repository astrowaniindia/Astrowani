// The referral code box at signup, shared by SignupName and SignupGatePopup so the two
// cannot disagree about how a code is read or what happens when it is wrong.
import Instance from '../api/ApiCall';
import { captureEvent } from './Analytics';

// Long enough for a pasted share message. The box used to stop at 10 characters, which
// kept "JOIN ME ON" and threw the code away.
export const REFERRAL_INPUT_MAX = 400;

const CODE = /^[A-HJ-NP-Z2-9]{7}$/; // the backend's alphabet: no 0/O, 1/I

/** What the box should show: the code alone when a whole message was pasted in. */
export function readReferralInput(value) {
  const text = String(value || '').toUpperCase();
  if (text.trim().length <= 10) return text;
  const words = text.split(/[^A-Z0-9]+/).filter(Boolean);
  const next = words[words.indexOf('CODE') + 1];
  if (words.includes('CODE') && CODE.test(next || '')) return next;
  return words.find((w) => CODE.test(w)) || text;
}

/**
 * Sends the code. Resolves to null when there is nothing for the customer to do (it
 * worked, or they are already linked to a friend), else 'invalid' or 'failed'.
 */
export async function applyReferralCode(code, token, at) {
  try {
    await Instance.post(
      '/api/customer/referral/apply',
      { referralCode: code },
      { headers: { Authorization: `Bearer ${token}` } },
    );
    captureEvent('referral_code_applied', { at });
    return null;
  } catch (e) {
    const reason = e?.response?.data?.code || 'other';
    captureEvent('referral_code_rejected', { at, reason });
    if (reason === 'ALREADY_REFERRED' || reason === 'TOO_LATE') return null;
    return reason === 'INVALID_CODE' || reason === 'OWN_CODE' ? 'invalid' : 'failed';
  }
}
