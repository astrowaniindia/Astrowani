// When a referral reward is paid. Offline: the database client is replaced by an
// in-memory one, so nothing is read from or written to production.
// Run: node scripts/testReferralReward.js
const Module = require('module');
process.env.SUPABASE_URL = 'http://localhost:1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';

let tables = {};
function query(name) {
  const filters = [];
  let patch = null;
  let max = Infinity;
  const rows = () => (tables[name] || []).filter((r) => filters.every((f) => f(r))).slice(0, max);
  const run = () => {
    const found = rows();
    if (patch) found.forEach((r) => Object.assign(r, patch));
    return { data: found, count: found.length, error: null };
  };
  const q = {
    select: () => q,
    update: (p) => { patch = p; return q; },
    eq: (c, v) => { filters.push((r) => r[c] === v); return q; },
    in: (c, vs) => { filters.push((r) => vs.includes(r[c])); return q; },
    gt: (c, v) => { filters.push((r) => Number(r[c]) > v); return q; },
    gte: (c, v) => { filters.push((r) => r[c] >= v); return q; },
    not: (c) => { filters.push((r) => r[c] != null); return q; },
    limit: (n) => { max = n; return q; },
    maybeSingle: async () => ({ data: rows()[0] || null, error: null }),
    single: async () => ({ data: rows()[0] || null, error: null }),
    then: (ok, bad) => Promise.resolve(run()).then(ok, bad),
  };
  return q;
}

const credits = [];
const inApp = [];
const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === '@supabase/supabase-js') return { createClient: () => ({ from: query }) };
  if (request === './wallet') {
    return { adjustCustomerWallet: async (id, amount, o) => { credits.push({ id, amount, key: o.idempotencyKey }); } };
  }
  if (request === './push') return { sendPush: async () => ({}) };
  if (request === './notifications/inApp') return { recordInAppAsync: (n) => inApp.push(n) };
  return realLoad.call(this, request, ...rest);
};
const manager = require('../src/sessionManager');

let failed = 0;
const check = (label, ok) => { if (!ok) failed += 1; console.log(`${ok ? '  OK ' : 'FAIL '} ${label}`); };
function reset(debits, devices = [['alice', 'phone-a'], ['bob', 'phone-b']]) {
  credits.length = 0;
  inApp.length = 0;
  tables = {
    referrals: [{ id: 'r1', referrer_customer_id: 'alice', referred_customer_id: 'bob', status: 'pending', reward_amount: 50 }],
    customers: [{ id: 'alice', fcm_token: null }],
    // Bob always has an earlier, finished free call: the case that used to block the reward.
    chat_sessions: [
      { id: 'free', caller_id: 'bob', ended_at: '2026-01-01' },
      { id: 's1', caller_id: 'bob', ended_at: '2026-01-02' },
    ],
    wallet_transactions: debits,
    customer_devices: devices.map(([customer_id, device_id]) => ({ customer_id, device_id })),
  };
}
const debit = (session, amount = 20, extra = {}) => ({ id: `${session}-d`, session_id: session, user_id: 'bob', type: 'debit', amount, ...extra });

(async () => {
  reset([debit('s1')]);
  await manager.maybeRewardReferral('bob', 's1');
  check('paid session after a free call rewards the referrer', credits.length === 1 && credits[0].id === 'alice' && credits[0].amount === 50);
  check('the referral is marked rewarded', tables.referrals[0].status === 'rewarded');
  check('the in-app record names the referrer', inApp.length === 1 && inApp[0].customerId === 'alice');
  await manager.maybeRewardReferral('bob', 's1');
  check('a second paid session pays nothing more', credits.length === 1);

  reset([]);
  await manager.maybeRewardReferral('bob', 's1');
  check('a session that was never charged pays nothing', credits.length === 0);
  check('and the referral stays pending', tables.referrals[0].status === 'pending');
  tables.wallet_transactions.push(debit('s2'));
  await manager.maybeRewardReferral('bob', 's2');
  check('so the next session that IS charged pays', credits.length === 1);

  reset([debit('other')]);
  await manager.maybeRewardReferral('bob', 's1');
  check("another session's charge does not count", credits.length === 0);

  reset([debit('s1', 20, { type: 'credit' })]);
  await manager.maybeRewardReferral('bob', 's1');
  check('a credit is not a charge', credits.length === 0);

  reset([debit('s1')]);
  await manager.maybeRewardReferral('carol', 's1');
  check('a customer nobody referred triggers nothing', credits.length === 0);

  reset([debit('s1')], [['alice', 'phone-a'], ['bob', 'phone-b'], ['bob', 'phone-a']]);
  await manager.maybeRewardReferral('bob', 's1');
  check('both accounts on one phone pays nothing', credits.length === 0 && tables.referrals[0].status === 'pending');

  reset([debit('s1')], [['alice', 'legacy'], ['bob', 'legacy']]);
  await manager.maybeRewardReferral('bob', 's1');
  check('the shared placeholder device id does not block anyone', credits.length === 1);

  console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
  process.exit(failed ? 1 : 0);
})();
