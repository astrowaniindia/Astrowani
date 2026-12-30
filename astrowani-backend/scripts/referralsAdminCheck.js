// The Referrals admin endpoints and the code reader. Reads production; the only writes are
// two throwaway customers (plus their referral and code attempts), always deleted after.
// index.js is not booted.
// Run: node --env-file=.env scripts/referralsAdminCheck.js   (add --serve 4601 to keep it up)
if (!globalThis.WebSocket) globalThis.WebSocket = require('ws');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const referrals = require('../src/referrals');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
let failed = 0;
const check = (label, ok) => { if (!ok) failed += 1; console.log(`${ok ? '  OK ' : 'FAIL '} ${label}`); };
const first = (t) => referrals.candidateCodes(t)[0];

async function main() {
  check('plain code', first('GFVYPKK') === 'GFVYPKK');
  check('lower case and spaces', first(' gfv ypkk ') === 'GFVYPKK');
  check('whole share message', first('Join me on Astrowani! Use my referral code GFVYPKK when you sign up. Download: https://play.google.com/store/apps/details?id=com.astrowanicustomer') === 'GFVYPKK');
  check('the truncated paste has no code', referrals.candidateCodes('JOIN ME ON').length === 0);
  check('a phone number is not a code', referrals.candidateCodes('9588149897').length === 0);
  check('filter characters cannot get through', referrals.candidateCodes('A"),(B').length === 0);

  const app = express();
  app.use(express.json());
  if (process.argv.includes('--serve')) app.use(require('cors')());
  referrals.registerAdminReferralRoutes(app);
  const port = process.argv.includes('--serve') ? Number(process.argv[process.argv.indexOf('--serve') + 1]) : 0;
  const server = await new Promise((r) => { const s = app.listen(port, () => r(s)); });
  const base = `http://localhost:${server.address().port}/api/admin/referrals`;
  const { data: admin } = await db.from('admins').select('id').limit(1).single();
  const sign = (p) => ({ Authorization: `Bearer ${jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '1h' })}`, 'Content-Type': 'application/json' });
  const auth = sign({ id: admin.id, role: 'admin' });

  check('no token is refused', (await fetch(base)).status === 401);
  check('a customer token is refused', (await fetch(base, { headers: sign({ id: admin.id, role: 'customer' }) })).status === 403);

  const got = await fetch(base, { headers: auth });
  const body = await got.json();
  const { count } = await db.from('referrals').select('id', { count: 'exact', head: true });
  const { data: ledger } = await db.from('wallet_transactions').select('amount').like('idempotency_key', 'referral:%');
  const sent = body.rows.reduce((t, r) => t + r.paidAmount, 0);
  check(`every referral is listed (${count})`, got.status === 200 && body.rows.length === count && count > 0);
  check(`money sent matches the wallet ledger (${sent})`, sent === ledger.reduce((t, r) => t + Number(r.amount), 0));
  check('every person was found (deleted accounts have no number)', body.rows.every((r) => [r.referrer, r.friend].every((p) => p.mobile || p.deleted)));
  check('same-phone referrals are blocked unless already paid', body.rows.some((r) => r.stage === 'blocked')
    && body.rows.every((r) => (r.stage === 'blocked') === (r.sameDevice && r.paidAmount === 0)));
  const stages = {};
  body.rows.forEach((r) => { stages[r.stage] = (stages[r.stage] || 0) + 1; });
  console.log('      stages', stages, 'same phone', body.rows.filter((r) => r.sameDevice).length);

  const tag = `zz-referral-check-${Date.now()}`;
  const mobiles = ['+919123450021', '+919123450022'];
  const ids = [];
  try {
    const { data: taken } = await db.from('customers').select('id').in('mobile', mobiles);
    if (taken.length) throw new Error('test numbers already in use, not touching them');
    for (const [i, mobile] of mobiles.entries()) {
      const { data, error } = await db.from('customers').insert([{
        name: `${tag}-${i}`, mobile, referral_code: i ? 'ZZZZZZ3' : 'ZZZZZZ2',
      }]).select('id').single();
      if (error) throw error;
      ids.push(data.id);
    }
    const link = (a, b) => fetch(`${base}/link`, { method: 'POST', headers: auth, body: JSON.stringify({ referrerMobile: a, friendMobile: b }) });
    check('a pasted message finds its owner', (await referrals.findReferrer('use my code zzzzzz2 now'))?.id === ids[0]);
    check('an unknown code finds nobody', (await referrals.findReferrer('ZZZZZZ9')) === null);
    check('cannot refer yourself', (await link(mobiles[0], mobiles[0])).status === 400);
    check('cannot link backwards in time', (await link(mobiles[1], mobiles[0])).status === 400);
    await db.from('customer_devices').insert(ids.map((customer_id) => ({ customer_id, device_id: tag, platform: 'android' })));
    check('one phone for both accounts is refused', (await link(mobiles[0], mobiles[1])).status === 400);
    await db.from('customer_devices').delete().in('customer_id', ids);
    check('linking works', (await link(mobiles[0], '9123450022')).status === 200);
    check('linking twice is refused', (await link(mobiles[0], mobiles[1])).status === 400);
    const { data: made } = await db.from('referrals').select('*').eq('referred_customer_id', ids[1]).single();
    check('the new referral is pending at the promised amount', made.status === 'pending' && Number(made.reward_amount) === referrals.REFERRAL_REWARD_AMOUNT);
    const { data: wallets } = await db.from('wallet_transactions').select('id').in('user_id', ids);
    check('and no money moved', wallets.length === 0);
    const again = await (await fetch(base, { headers: auth })).json();
    check('it shows as signed up only', again.rows.find((r) => r.id === made.id)?.stage === 'joined');
    check('and the attempt is recorded', again.attempts.some((a) => a.customer.id === ids[1] && a.outcome === 'linked_by_admin'));
  } catch (e) {
    check(`link section ran (${e.message})`, false);
  } finally {
    if (ids.length) {
      await db.from('customer_devices').delete().in('customer_id', ids);
      await db.from('referral_code_attempts').delete().in('customer_id', ids);
      await db.from('referrals').delete().in('referred_customer_id', ids);
      await db.from('customers').delete().in('id', ids);
    }
    const { data: left } = await db.from('customers').select('id').like('name', `${tag}%`);
    check('test customers removed', left.length === 0);
  }
  console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
  if (process.argv.includes('--serve')) { console.log('serving on', port); return; }
  server.close();
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
