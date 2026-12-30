// POST /api/customer/referral/apply on the real server, started through devServer.js (no
// billing worker). Uses two throwaway customers and removes them.
// Run: node --env-file=.env scripts/referralApplyCheck.js
if (!globalThis.WebSocket) globalThis.WebSocket = require('ws');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const PORT = '4634';
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const mobiles = ['+919123450023', '+919123450024'];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
let failed = 0;
const check = (l, ok) => { if (!ok) failed += 1; console.log(`${ok ? '  OK ' : 'FAIL '} ${l}`); };
(async () => {
  let log = '';
  const child = spawn(process.execPath, ['scripts/devServer.js'], { env: { ...process.env, PORT, ENABLE_SESSION_MANAGER: 'false' } });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const url = `http://localhost:${PORT}/api/customer/referral/apply`;
  const ids = [];
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i += 1) { await sleep(1000); up = await fetch(url, { method: 'POST' }).then((r) => r.status === 401, () => false); }
    if (!up || /EADDRINUSE/.test(log)) throw new Error(`server did not start: ${log.slice(-300)}`);
    const { data: taken } = await db.from('customers').select('id').in('mobile', mobiles);
    if (taken.length) throw new Error('test numbers already in use');
    for (const [i, mobile] of mobiles.entries()) {
      const { data, error } = await db.from('customers').insert([{ name: 'zz-apply-check', mobile, referral_code: i ? 'ZZZZZZ5' : 'ZZZZZZ4' }]).select('id').single();
      if (error) throw error;
      ids.push(data.id);
    }
    const token = jwt.sign({ userId: ids[1], phone: mobiles[1], role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const send = async (referralCode) => {
      const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ referralCode }) });
      return [r.status, (await r.json()).code].join(' ').trim();
    };
    check('a wrong code says so', (await send('JOIN ME ON')) === '404 INVALID_CODE');
    check('your own code is refused', (await send('ZZZZZZ5')) === '400 OWN_CODE');
    check('a pasted message is accepted', (await send('Use my referral code ZZZZZZ4 when you sign up.')) === '200');
    check('a second code is refused', (await send('ZZZZZZ4')) === '409 ALREADY_REFERRED');
    const { data: ref } = await db.from('referrals').select('*').eq('referred_customer_id', ids[1]).single();
    check('linked to the right person at Rs 50', ref.referrer_customer_id === ids[0] && ref.referral_code === 'ZZZZZZ4' && Number(ref.reward_amount) === 50 && ref.status === 'pending');
    await sleep(800);
    const { data: tries } = await db.from('referral_code_attempts').select('entered_text, outcome').eq('customer_id', ids[1]);
    check('all four attempts were recorded', tries.length === 4 && tries.some((t) => t.entered_text === 'JOIN ME ON' && t.outcome === 'INVALID_CODE'));
  } catch (e) { check(e.message, false); } finally {
    child.kill();
    if (ids.length) {
      await db.from('referral_code_attempts').delete().in('customer_id', ids);
      await db.from('referrals').delete().in('referred_customer_id', ids);
      await db.from('customers').delete().in('id', ids);
    }
    const { data: left } = await db.from('customers').select('id').in('mobile', mobiles);
    check('test customers removed', left.length === 0);
  }
  console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
  process.exit(failed ? 1 : 0);
})();
