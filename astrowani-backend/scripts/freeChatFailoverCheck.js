// scripts/freeChatFailoverCheck.js
//
// Checks that the free chat moves on to the NEXT Gemini key on any failure (busy,
// slow, quota, network) instead of sending the customer to the scripted chat while
// the other keys sit unused (2026-12-04). Gemini is faked by replacing axios.post,
// so nothing is sent to Google and no key is spent. index.js is never booted.
//
//   node --env-file=.env scripts/freeChatFailoverCheck.js

if (typeof globalThis.WebSocket === 'undefined') {
  try { globalThis.WebSocket = require('ws'); } catch (_) { /* supabase import may fail below */ }
}

// Seven fake keys, in the real order. Read lazily by geminiKeys(), so setting them
// here (after --env-file) wins.
const KEY_ENVS = ['GEMINI_API_KEY', 'GEMINI_API_KEY_CONSULT', 'GEMINI_API_KEY_PRODUCT', 'GEMINI_API_KEY_STARTUP',
  'GEMINI_API_KEY_WASTEEE006', 'GEMINI_API_KEY_PRIYA', 'GEMINI_API_KEY_KRISH'];
KEY_ENVS.forEach((k, i) => { process.env[k] = `fake-key-${i + 1}`; });
delete process.env.GEMINI_API_KEY_PAID;
delete process.env.GEMINI_API_KEY_3;

const axios = require('axios');
const { _test } = require('../src/freeChatAi');
const { generate, attemptPlan, state } = _test;

const MODELS = ['m-a', 'm-b', 'm-c'];
const config = { instructions: 'test', sendProfile: false, temperature: 0.5, models: MODELS };
const baseArgs = { config, customer: null, history: [{ sender: 'me', message: 'hello' }], opening: false, secondsLeft: 200, language: 'en', personaName: 'Test', personaGender: 'female' };

let pass = 0; let fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${label}`); } else { fail++; console.log(`  FAIL ${label} ${extra}`); }
};

// Fake Gemini. `behave(keyNo, model)` returns 'reply' | 503 | 429 | 'timeout' | 'network' | 'blocked'.
let calls = [];
function fake(behave) {
  calls = [];
  axios.post = async (url, body, opts) => {
    const model = decodeURIComponent(url.split('/models/')[1].split(':')[0]);
    const keyNo = Number(String(opts.headers['x-goog-api-key']).split('-').pop());
    calls.push({ keyNo, model, timeout: opts.timeout });
    const b = behave(keyNo, model, calls.length);
    if (b === 'reply') return { data: { candidates: [{ content: { parts: [{ text: `reply from key${keyNo} ${model}` }] } }] } };
    if (b === 'blocked') return { data: { promptFeedback: { blockReason: 'SAFETY' } } };
    if (b === 'timeout') {
      await new Promise((r) => setTimeout(r, opts.timeout));
      const e = new Error(`timeout of ${opts.timeout}ms exceeded`); e.code = 'ECONNABORTED'; throw e;
    }
    if (b === 'network') { const e = new Error('socket hang up'); throw e; }
    const e = new Error(`status ${b}`);
    e.response = { status: b, data: { error: { message: b === 429 ? 'Quota exceeded per day' : 'The model is overloaded', details: b === 429 ? [{ quotaId: 'GenerateRequestsPerDayPerProject' }] : [] } } };
    throw e;
  };
}
const reset = () => { state.modelBlocks.clear(); };

(async () => {
  console.log('Attempt plan');
  const plan = attemptPlan(7, 3);
  ok(plan.length === 21 && new Set(plan.map((p) => p.join(':'))).size === 21, 'covers all 21 key x model slots once');
  ok(plan[0][0] === 0 && plan[0][1] === 0, 'first attempt is key 1 with the first model (unchanged)');
  ok(plan.slice(0, 7).every((p, i) => p[0] === i), 'first 7 attempts are on 7 different keys');
  ok(attemptPlan(1, 1).length === 1 && attemptPlan(4, 2).length === 8, 'other sizes covered too');

  console.log('\nKey 1 busy (503) -> key 2 answers   [before the fix: scripted chat]');
  reset(); fake((k) => (k === 1 ? 503 : 'reply'));
  let r = await generate(baseArgs);
  ok(!!r.reply, 'customer gets an AI reply', JSON.stringify(r).slice(0, 200));
  ok(calls.length === 2 && calls[1].keyNo === 2, 'second call went to key 2', JSON.stringify(calls));

  console.log('\nKey 1 slow (timeout) -> key 2 answers');
  reset(); fake((k) => (k === 1 ? 'timeout' : 'reply'));
  let t0 = Date.now(); r = await generate(baseArgs);
  ok(!!r.reply && calls[1].keyNo === 2, 'AI reply from key 2');
  ok(Date.now() - t0 < 6000, `waited only one short timeout (${Date.now() - t0}ms)`);
  ok(state.modelBlocks.has('m-a') && state.modelBlocks.get('m-a').reason === 'slow', 'slow slot is skipped for a minute');

  console.log('\nNext customer right after: starts on a slot that is answering');
  fake((k, m) => (k === 1 && m === 'm-a' ? 'timeout' : 'reply'));
  t0 = Date.now(); r = await generate(baseArgs);
  ok(!!r.reply && calls[0].keyNo !== 1, 'did not wait on the slow slot again', JSON.stringify(calls));

  console.log('\nKeys 1-6 busy, only key 7 works');
  reset(); fake((k) => (k === 7 ? 'reply' : 503));
  r = await generate(baseArgs);
  ok(!!r.reply && /key7/.test(r.reply), 'reached key 7', JSON.stringify(calls.map((c) => c.keyNo)));

  console.log('\nKey 1 out of daily quota -> key 2 (old behaviour kept)');
  reset(); fake((k) => (k === 1 ? 429 : 'reply'));
  r = await generate(baseArgs);
  ok(!!r.reply && calls[1].keyNo === 2, 'AI reply from key 2');

  console.log('\nNetwork error on key 1 -> key 2');
  reset(); fake((k) => (k === 1 ? 'network' : 'reply'));
  r = await generate(baseArgs);
  ok(!!r.reply, 'AI reply');

  console.log('\nEverything busy -> scripted, after trying every slot');
  reset(); fake(() => 503);
  r = await generate(baseArgs);
  ok(r.fallback && r.reason === 'http_503', 'falls back with reason http_503');
  ok(new Set(calls.map((c) => c.keyNo)).size === 7, `all 7 keys were tried (${calls.length} calls)`);

  console.log('\nEverything slow -> stays inside the 15s budget');
  reset(); fake(() => 'timeout');
  t0 = Date.now(); r = await generate(baseArgs);
  const took = Date.now() - t0;
  ok(r.fallback && r.reason === 'timeout', 'falls back with reason timeout');
  ok(took <= 15500, `finished in ${took}ms (app waits 18s)`);
  ok(new Set(calls.map((c) => c.keyNo)).size === calls.length && calls.length >= 3, `${calls.length} different keys tried in one request`);

  console.log('\n...and the app\'s retry right after goes to the keys not tried yet');
  const firstKeys = new Set(calls.map((c) => `${c.keyNo}:${c.model}`));
  fake(() => 'reply');
  r = await generate(baseArgs);
  ok(!!r.reply && !firstKeys.has(`${calls[0].keyNo}:${calls[0].model}`), 'retry starts on a fresh key', JSON.stringify(calls[0]));

  console.log('\nEvery slot marked busy a minute ago -> tried anyway (block is only a guess)');
  reset();
  for (const [k, m] of attemptPlan(7, 3)) {
    const tier = ['free', 'consult', 'product', 'startup', 'wasteee006', 'priya', 'krish'][k];
    const suffix = tier === 'free' ? '' : ` (${tier} key)`;
    state.modelBlocks.set(`${MODELS[m]}${suffix}`, { until: Date.now() + 120000, reason: 'overloaded' });
  }
  fake(() => 'reply');
  r = await generate(baseArgs);
  ok(!!r.reply, 'customer still gets an AI reply');

  console.log('\nEvery slot out of DAILY quota -> no calls, scripted (correct: nothing left)');
  for (const [k] of state.modelBlocks) state.modelBlocks.set(k, { until: Date.now() + 3600000, reason: 'daily limit' });
  fake(() => 'reply');
  r = await generate(baseArgs);
  ok(r.fallback && r.reason === 'all_models_blocked' && calls.length === 0, 'no wasted calls, all_models_blocked');

  console.log('\nSafety block -> stops (another key would say the same)');
  reset(); fake(() => 'blocked');
  r = await generate(baseArgs);
  ok(r.fallback && r.reason === 'blocked' && calls.length === 1, 'one call, then fallback');

  console.log('\nRescued counter');
  reset(); const before = _test.state.stats?.rescued || 0;
  fake((k) => (k === 1 ? 503 : 'reply')); await generate(baseArgs);
  ok((_test.state.stats.rescued || 0) === before + 1, 'counts a reply that needed another key');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
