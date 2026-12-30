#!/usr/bin/env node
// The recharge bonus must survive the app callback and the Razorpay webhook racing.
// Offline: supabase, wallet and the offer are stubbed in memory. No network, no DB.
//   node scripts/testRechargeBonusRace.js
// Regression for 2026-12-15: the bonus used to be written in a second update after
// the claim, so the losing caller credited the plain amount first under the shared
// idempotency key, and the bonus was never paid.
const path = require('path');
const Module = require('module');

let row, ledger, bonusDelayMs;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- in-memory wallet_recharges with PostgREST-ish update/select semantics ---
function table() {
  const q = { filters: [], patch: null, mode: 'select' };
  const match = () => q.filters.every(([k, v]) => row[k] === v);
  const api = {
    select() { return api; },
    update(p) { q.patch = p; q.mode = 'update'; return api; },
    eq(k, v) { q.filters.push([k, v]); return api; },
    async maybeSingle() { await sleep(1); return { data: match() ? { ...row } : null, error: null }; },
    then(res, rej) {
      return (async () => {
        await sleep(1);
        if (q.mode === 'update') {
          if (!match()) return { data: [], error: null };
          Object.assign(row, q.patch);
          return { data: [{ ...row }], error: null };
        }
        return { data: match() ? [{ ...row }] : [], error: null };
      })().then(res, rej);
    },
  };
  return api;
}
const stubs = {
  '@supabase/supabase-js': { createClient: () => ({ from: () => table() }) },
  './wallet': {
    async adjustCustomerWallet(id, amount, { idempotencyKey, description }) {
      await sleep(2);
      if (!ledger.find((l) => l.key === idempotencyKey)) ledger.push({ key: idempotencyKey, amount, description });
      return 0;
    },
  },
  './razorpay': {},
  './rechargeOffer': {
    async bonusFor(amount) {
      await sleep(bonusDelayMs);
      return amount >= 101 ? { bonus: 25, label: '₹25 recharge bonus' } : { bonus: 0, label: null };
    },
  },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return stubs[req] || origLoad.call(this, req, ...rest); };
const { completeRecharge } = require(path.join(__dirname, '..', 'src', 'walletRecharge.js'));

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); };
const reset = (amount) => {
  row = { id: 'r1', customer_id: 'c1', amount, razorpay_order_id: 'o1', status: 'created', razorpay_payment_id: null, bonus_amount: 0, offer_label: null };
  ledger = [];
};

(async () => {
  for (const delay of [0, 5, 30]) {
    for (let i = 0; i < 25; i++) {
      reset(101); bonusDelayMs = delay;
      const app = completeRecharge({ razorpayOrderId: 'o1', razorpayPaymentId: 'p1', customerId: 'c1' });
      await sleep(i % 4);
      const hook = completeRecharge({ razorpayOrderId: 'o1', razorpayPaymentId: 'p1', expectedAmountPaise: 10100 });
      await Promise.all([app, hook]);
      if (ledger.length !== 1 || ledger[0].amount !== 126 || row.bonus_amount !== 25) {
        ok(false, `delay ${delay}ms run ${i}: credited ${ledger.map((l) => l.amount)} row bonus ${row.bonus_amount}`);
        break;
      }
      if (i === 24) ok(true, `bonus delay ${delay}ms: 25 racing runs, each credited exactly 126 once`);
    }
  }
  reset(101); bonusDelayMs = 0;
  await completeRecharge({ razorpayOrderId: 'o1', razorpayPaymentId: 'p1', customerId: 'c1' });
  ok(ledger[0].description.includes('recharge bonus'), 'ledger line names the bonus');
  reset(50); bonusDelayMs = 0;
  await completeRecharge({ razorpayOrderId: 'o1', razorpayPaymentId: 'p1', customerId: 'c1' });
  ok(ledger.length === 1 && ledger[0].amount === 50 && row.bonus_amount === 0, 'below the offer: plain 50, no bonus');
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
