// scripts/testFreeChatAsk.js — the free chat's "ask again before going scripted" rules
// (src/utils/freeChatAsk.js). No app, no network.   node scripts/testFreeChatAsk.js
const fs = require('fs');
const path = require('path');
const os = require('os');

const src = path.join(__dirname, '..', 'src', 'utils', 'freeChatAsk.js');
const tmp = path.join(os.tmpdir(), `freeChatAsk-${process.pid}.mjs`);
fs.writeFileSync(tmp, fs.readFileSync(src, 'utf8'));

let pass = 0; let fail = 0;
const ok = (c, label, extra = '') => { if (c) { pass++; console.log(`  PASS ${label}`); } else { fail++; console.log(`  FAIL ${label} ${extra}`); } };

(async () => {
  const { askWithRetry, GIVE_UP_AFTER } = await import(`file://${tmp.replace(/\\/g, '/')}`);
  const newState = () => ({ streak: 0, gaveUp: false, anyScripted: false });
  // answers: list of results, one per fetch, in order
  const run = async (state, answers, { secondsLeft = 200, ended = false } = {}) => {
    const events = []; let holding = 0; let fetches = 0; const retries = [];
    const r = await askWithRetry({
      state,
      fetchReply: async ({ retry }) => { retries.push(retry); return answers[fetches++] || { reply: null, reason: 'http_503' }; },
      capture: (e, p) => events.push([e, p]),
      onHolding: () => { holding++; },
      secondsLeftNow: () => secondsLeft,
      ended: () => ended,
    });
    return { r, events, holding, fetches, retries };
  };
  const names = (ev) => ev.map((e) => e[0]);

  console.log('AI answers first time');
  let st = newState(); let x = await run(st, [{ reply: 'hi' }]);
  ok(x.r?.reply === 'hi' && x.fetches === 1 && x.holding === 0 && x.events.length === 0, 'one ask, no holding line, no events');

  console.log('Busy first, OK on second ask   [before: rest of chat scripted]');
  st = newState(); x = await run(st, [{ reply: null, reason: 'http_503' }, { reply: 'yes' }]);
  ok(x.r?.reply === 'yes', 'customer gets the AI reply');
  ok(x.holding === 1, 'holding line shown once');
  ok(x.retries[0] === false && x.retries[1] === true, 'second ask is marked retry (server skips the keys that failed)');
  ok(names(x.events).join() === 'free_bot_chat_ai_retry_ok', 'records the rescue', names(x.events).join());
  ok(st.streak === 0 && !st.gaveUp, 'nothing counted against the chat');

  console.log('Both asks fail -> scripted for THIS message only');
  st = newState(); x = await run(st, [{ reply: null, reason: 'timeout' }, { reply: null, reason: 'http_503' }]);
  ok(x.r === null, 'scripted reply for this message');
  ok(!st.gaveUp && st.streak === 1, 'chat NOT given up');
  ok(names(x.events).join() === 'free_bot_chat_ai_fallback,free_bot_chat_scripted_reply', 'first scripted reply in the chat is recorded once', names(x.events).join());
  x = await run(st, [{ reply: 'back' }]);
  ok(x.r?.reply === 'back' && st.streak === 0, 'NEXT message asks Gemini again and gets it');

  console.log(`${GIVE_UP_AFTER} failed messages in a row -> scripted for the rest of the chat`);
  st = newState();
  for (let i = 0; i < GIVE_UP_AFTER - 1; i++) await run(st, []);
  ok(!st.gaveUp, `${GIVE_UP_AFTER - 1} in a row: still trying`);
  x = await run(st, []);
  ok(st.gaveUp && names(x.events).includes('free_bot_chat_ai_gave_up'), `${GIVE_UP_AFTER} in a row: gives up`);
  ok(names(x.events).filter((n) => n === 'free_bot_chat_ai_fallback').length === 0, 'fallback event not repeated');

  console.log('A success in between resets the count');
  st = newState(); await run(st, []); await run(st, []); await run(st, [{ reply: 'ok' }]); await run(st, []);
  ok(!st.gaveUp && st.streak === 1, 'streak back to 1, still trying');

  console.log('Permanent reasons -> scripted at once, no second ask');
  for (const reason of ['disabled', 'customer_cap', 'outside_chat_window', 'not_in_audience']) {
    st = newState(); x = await run(st, [{ reply: null, reason }]);
    ok(x.r === null && x.fetches === 1 && x.holding === 0 && st.gaveUp, `${reason}: one ask, gives up`);
  }

  console.log('Not enough time left -> no second ask');
  st = newState(); x = await run(st, [{ reply: null, reason: 'http_503' }], { secondsLeft: 20 });
  ok(x.fetches === 1 && x.holding === 0 && x.r === null && !st.gaveUp, 'one ask only, scripted this message');

  console.log('Chat already ended -> no second ask');
  st = newState(); x = await run(st, [{ reply: null, reason: 'http_503' }], { ended: true });
  ok(x.fetches === 1 && x.holding === 0, 'no holding line after the chat ended');

  console.log('fetch throws -> never crashes');
  st = newState();
  const r = await askWithRetry({ state: st, fetchReply: async () => { throw new Error('boom'); }, capture: () => {}, onHolding: () => {}, secondsLeftNow: () => 200, ended: () => false });
  ok(r === null && st.streak === 1, 'scripted reply, counted once');

  fs.unlinkSync(tmp);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { fs.unlinkSync(tmp); } catch (_) {} process.exit(1); });
