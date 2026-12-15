import { esc, toast } from './ui.js?v=121';
import { isSignedIn, getUser, signOut, onAuthChange } from './session.js?v=121';
import { requireSignIn } from './auth.js?v=121';
import { fetchBalance, fetchTransactions, startRecharge, onWalletChange, cachedBalance } from './wallet.js?v=121';

/**
 * wallet.html: balance, add money, and the full transaction history.
 *
 * The history shown here is the SAME ledger the app shows, already folded
 * server-side so a ten-minute call is one row rather than ten per-minute
 * debits. There is no web-only wallet to reconcile: both clients read the one
 * balance on the customers row, keyed by phone number.
 */

const el = (id) => document.getElementById(id);
const PRESETS = [100, 200, 500, 1000, 2000, 5000];

export async function initWalletPage() {
  const gate = el('aw-wallet-gate');
  const body = el('aw-wallet-body');

  if (!isSignedIn()) {
    gate.hidden = false;
    body.hidden = true;
    el('aw-wallet-signin').addEventListener('click', async () => {
      const ok = await requireSignIn({ reason: 'Sign in to see your wallet.' });
      if (ok) location.reload();
    });
    return;
  }

  gate.hidden = true;
  body.hidden = false;

  const user = getUser() || {};
  el('aw-wallet-who').textContent = user.name ? `${user.name} · +91 ${user.phoneNumber || ''}` : `+91 ${user.phoneNumber || ''}`;

  el('aw-amount-grid').innerHTML = PRESETS
    .map((a) => `<button type="button" class="aw-amount" data-amt="${a}">₹${a}</button>`)
    .join('');

  const pending = readPendingConsultation();
  if (pending) showPendingNotice(pending);

  el('aw-amount-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('.aw-amount');
    if (!btn) return;
    el('aw-amount-grid').querySelectorAll('.aw-amount').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    el('aw-amount-input').value = btn.dataset.amt;
  });

  el('aw-recharge-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(el('aw-amount-input').value);
    const err = el('aw-recharge-error');
    const submit = e.currentTarget.querySelector('button[type="submit"]');
    if (!Number.isFinite(amount) || amount < 10) {
      err.textContent = 'Please enter an amount of ₹10 or more.';
      err.hidden = false;
      return;
    }
    err.hidden = true;
    submit.disabled = true;
    submit.textContent = 'Starting payment…';
    const result = await startRecharge(amount);
    submit.disabled = false;
    submit.textContent = 'Proceed to pay';
    if (result.ok) {
      toast(`₹${amount} added to your wallet.`, { kind: 'success' });
      paintBalance();
      loadHistory();
      if (pending) await returnToConsultation(pending);
    } else if (result.message) {
      err.textContent = result.message;
      err.hidden = false;
    }
  });

  el('aw-wallet-signout').addEventListener('click', () => {
    signOut();
    toast('Signed out.');
    setTimeout(() => { window.location.href = 'index.html'; }, 600);
  });

  onWalletChange(paintBalance);
  onAuthChange(() => location.reload());

  paintBalance();
  await fetchBalance({ force: true });
  paintBalance();
  loadHistory();
}

function paintBalance() {
  const b = el('aw-wallet-balance');
  if (!b) return;
  const v = cachedBalance();
  b.textContent = v == null ? '…' : `₹${v}`;
}

async function loadHistory() {
  const list = el('aw-history-list');
  list.innerHTML = '<div class="aw-chat-sys">Loading…</div>';
  const rows = await fetchTransactions();
  if (!rows.length) {
    list.innerHTML = '<div class="aw-chat-sys">No transactions yet. Add money to get started.</div>';
    return;
  }
  list.innerHTML = rows.map((t) => {
    const credit = Number(t.amount) >= 0;
    return `<div class="aw-history-row">
      <div class="aw-history-main">
        <div class="aw-history-desc">${esc(t.description)}</div>
        <div class="aw-history-date">${esc(t.date)}${t.minutesBilled ? ` · ${esc(t.minutesBilled)} min` : ''}</div>
      </div>
      <div class="aw-history-amt ${credit ? 'is-credit' : 'is-debit'}">${credit ? '+' : '−'}₹${esc(Math.abs(Number(t.amount)))}</div>
    </div>`;
  }).join('');
}

// ---------- coming here from a chat or call that needed money ----------
// wallet.js ensureFunds() sends a customer here with ?need=<rupees> and keeps
// where they were (aw_wallet_return) and why (aw_wallet_reason). A first-time
// website customer always has ₹0, so this is the path of nearly every first
// paid consultation: say why they are here, pre-select enough, and once the
// money is in take them straight back to the astrologer they chose.

function readPendingConsultation() {
  try {
    const need = Number(new URLSearchParams(location.search).get('need')) || 0;
    const reason = sessionStorage.getItem('aw_wallet_reason') || '';
    const raw = sessionStorage.getItem('aw_wallet_return') || '';
    let back = '';
    if (raw) {
      // Same site only: never send someone to an address another page wrote.
      const u = new URL(raw, location.href);
      if (u.origin === location.origin) back = u.pathname + u.search;
    }
    if (!need && !back) return null;
    return { need, reason, back };
  } catch (_) { return null; }
}

function clearPendingConsultation() {
  try {
    sessionStorage.removeItem('aw_wallet_return');
    sessionStorage.removeItem('aw_wallet_reason');
  } catch (_) {}
}

function showPendingNotice({ need, reason, back }) {
  const form = el('aw-recharge-form');
  if (form && !el('aw-wallet-need')) {
    const box = document.createElement('div');
    box.id = 'aw-wallet-need';
    box.className = 'aw-wallet-need';
    box.setAttribute('role', 'status');
    box.style.cssText = 'margin:0 0 14px;padding:12px 14px;border-radius:12px;background:rgba(244,196,48,.14);border:1px solid rgba(244,196,48,.45);font-size:14px;line-height:1.5;';
    box.innerHTML = `<strong>Add money to start your consultation.</strong><br>${esc(reason || (need ? `You need at least ₹${need} to start.` : ''))}`
      + (back ? `<br><a href="${esc(back)}" style="text-decoration:underline;">I already have enough, take me back</a>` : '');
    const grid = el('aw-amount-grid');
    (grid || form).parentNode.insertBefore(box, grid || form);
  }
  // Pre-select the smallest amount that covers it, so one tap is enough.
  if (need > 0) {
    const pick = PRESETS.find((a) => a >= need);
    const value = pick || Math.ceil(need);
    el('aw-amount-input').value = String(value);
    el('aw-amount-grid').querySelectorAll('.aw-amount').forEach((b) => {
      b.classList.toggle('is-active', Number(b.dataset.amt) === value);
    });
  }
}

async function returnToConsultation({ need, back }) {
  if (!back) { clearPendingConsultation(); return; }
  const balance = (await fetchBalance({ force: true })) ?? 0;
  if (balance >= need) {
    clearPendingConsultation();
    toast('Taking you back to your astrologer…', { kind: 'success' });
    setTimeout(() => { window.location.href = back; }, 1200);
    return;
  }
  // The payment went through but the balance has not caught up yet (the
  // webhook settles it): never bounce them in a loop, let them choose.
  const box = el('aw-wallet-need');
  if (box) {
    box.innerHTML = `<strong>Payment received.</strong> Your balance is updating. <a href="${esc(back)}" style="text-decoration:underline;">Continue to your astrologer</a>`;
  }
}
