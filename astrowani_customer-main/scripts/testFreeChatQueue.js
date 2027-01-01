// scripts/testFreeChatQueue.js — the free chat's one-reply-at-a-time rules
// (src/utils/freeChatQueue.js). Fake timers, no app.   node scripts/testFreeChatQueue.js

let pass = 0; let fail = 0;
const ok = (c, label, extra = '') => { if (c) { pass++; console.log(`  PASS ${label}`); } else { fail++; console.log(`  FAIL ${label} ${extra}`); } };

// A virtual clock: timers fire only when advance() moves past them.
function clock() {
  let now = 0; let seq = 0; const list = new Map();
  return {
    timers: {
      setTimeout: (fn, ms) => { const id = ++seq; list.set(id, { at: now + ms, fn }); return id; },
      clearTimeout: (id) => list.delete(id),
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...list.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        list.delete(due[0]); now = due[1].at; due[1].fn();
        await new Promise((r) => setImmediate(r));
      }
      now = end;
      await new Promise((r) => setImmediate(r));
    },
  };
}

(async () => {
  const mod = await require('./loadFreeChatUtility')('freeChatQueue.js');
  const { createReplyQueue, DEBOUNCE_MS, FOLLOW_UP_MS } = mod;

  // A reply that takes `ms` of virtual time; records when each started and how many
  // replies overlapped.
  const harness = (replyMs) => {
    const c = clock(); const starts = []; let running = 0; let maxRunning = 0; const busy = [];
    const q = createReplyQueue({
      timers: c.timers,
      setBusy: (b) => busy.push(b),
      reply: () => {
        starts.push(true); running++; maxRunning = Math.max(maxRunning, running);
        return new Promise((r) => c.timers.setTimeout(() => { running--; r(); }, replyMs));
      },
    });
    return { c, q, starts, busy, max: () => maxRunning };
  };

  console.log('one message -> one reply, after the debounce');
  {
    const h = harness(5000);
    h.q.nudge();
    await h.c.advance(DEBOUNCE_MS - 1);
    ok(h.starts.length === 0, 'not before the debounce');
    await h.c.advance(1);
    ok(h.starts.length === 1, 'starts at the debounce');
    await h.c.advance(10000);
    ok(h.starts.length === 1, 'exactly one reply');
    ok(h.busy.join() === 'true,false', 'typing shown then hidden', h.busy.join());
  }

  console.log('two quick messages ("Loyal", "Hoga") -> one reply');
  {
    const h = harness(5000);
    h.q.nudge(); await h.c.advance(1000); h.q.nudge();
    await h.c.advance(20000);
    ok(h.starts.length === 1, 'answered once', `got ${h.starts.length}`);
  }

  console.log('messages during a reply -> answered together, after it, never overlapping');
  {
    const h = harness(5000);
    h.q.nudge(); await h.c.advance(DEBOUNCE_MS + 1000);
    ok(h.starts.length === 1, 'first reply running');
    h.q.nudge(); await h.c.advance(500); h.q.nudge(); await h.c.advance(500); h.q.nudge();
    await h.c.advance(3000 + FOLLOW_UP_MS - 1);
    ok(h.starts.length === 1, 'nothing new while the first is still being written');
    await h.c.advance(5);
    ok(h.starts.length === 2, 'one follow-up reply for all three', `got ${h.starts.length}`);
    await h.c.advance(30000);
    ok(h.starts.length === 2, 'and no more');
    ok(h.max() === 1, 'never two at once', `max ${h.max()}`);
  }

  console.log('message while the greeting loads -> greeting, then one reply (no second greeting)');
  {
    const h = harness(5000);
    let greeted = 0;
    h.q.start(() => new Promise((r) => h.c.timers.setTimeout(() => { greeted++; r(); }, 8000)));
    await h.c.advance(2000); h.q.nudge();
    await h.c.advance(5000);
    ok(h.starts.length === 0, 'reply waits for the greeting');
    await h.c.advance(1000 + FOLLOW_UP_MS);
    ok(greeted === 1 && h.starts.length === 1, 'then exactly one reply', `greeted ${greeted} replies ${h.starts.length}`);
    ok(h.q.start(() => Promise.resolve()) instanceof Promise, 'start() while busy is refused quietly');
  }

  console.log('a failing reply does not wedge the queue');
  {
    const c = clock(); let calls = 0;
    const q = createReplyQueue({ timers: c.timers, reply: async () => { calls++; if (calls === 1) throw new Error('boom'); } });
    q.nudge(); await c.advance(DEBOUNCE_MS);
    q.nudge(); await c.advance(DEBOUNCE_MS);
    ok(calls === 2 && !q.isBusy(), 'next message still answered', `calls ${calls}`);
  }

  console.log('dispose stops pending replies');
  {
    const h = harness(5000);
    h.q.nudge(); h.q.dispose(); await h.c.advance(10000);
    ok(h.starts.length === 0, 'nothing runs after the screen closes');
  }

  console.log('silence after a reply triggers one follow-up');
  {
    const { IDLE_MS } = mod;
    const c = clock(); let replies = 0; let idles = 0; let allow = true; const busy = [];
    const q = createReplyQueue({
      reply: async () => { replies++; }, onIdle: async () => { idles++; }, canIdle: () => allow,
      setBusy: (b) => busy.push(b), timers: c.timers,
    });
    q.nudge(); await c.advance(DEBOUNCE_MS + 10);
    ok(replies === 1 && idles === 0, 'reply first, no follow-up yet');
    await c.advance(IDLE_MS - 100);
    ok(idles === 0, 'no follow-up before the silence is long enough');
    await c.advance(200);
    ok(idles === 1, 'a follow-up after IDLE_MS of silence', `idles ${idles}`);
    q.nudge(); await c.advance(IDLE_MS - 1000);
    ok(idles === 1, 'a customer message resets the silence clock', `idles ${idles}`);
    allow = false; const before = busy.length; await c.advance(IDLE_MS * 3);
    ok(idles === 1 && busy.length === before, 'when canIdle says no: nothing runs and the typing dots never flash', `busy changes ${busy.length - before}`);
    q.dispose();
    allow = true; await c.advance(IDLE_MS * 2);
    ok(idles === 1, 'no follow-up after dispose');
  }
  {
    const c = clock(); let idles = 0;
    const q = createReplyQueue({ reply: async () => {}, timers: c.timers });
    q.nudge(); await c.advance(60000);
    ok(idles === 0 && !q.isBusy(), 'without onIdle nothing changes (old behaviour)');
  }

  console.log('a reply becomes at most 3 bubbles');
  {
    const { splitBurst } = mod;
    ok(JSON.stringify(splitBurst('Ok\n\nKab se?')) === '["Ok","Kab se?"]', 'blank lines separate bubbles');
    ok(splitBurst('one line only').length === 1, 'a single line stays one bubble');
    const many = splitBurst('a\nb\nc\nd\ne');
    ok(many.length === 3 && many[2] === 'c d e', 'past 3, the rest joins the last bubble (nothing dropped)', JSON.stringify(many));
    ok(splitBurst('  \n ').length === 0 && splitBurst(null).length === 0, 'empty text gives no bubbles');
    ok(splitBurst('safety first\nemergency help\ntrusted person').length === 1, 'urgent guidance is delivered together');
  }

  console.log('interrupted turns in the actual delivery path');
  const { conversationHistory, deliverBurst, waitForTurn } = mod;
  for (const phase of ['network', 'typing', 'burst', 'greeting', 'idle', 'disposed']) {
    const c = clock();
    const transcript = [];
    const requests = [];
    const append = (message) => transcript.push({ sender: 'bot', message });
    const send = (message) => {
      transcript.push({ sender: 'me', message });
      q.nudge();
    };
    const stale = async (signal) => {
      if (phase === 'network') {
        transcript.push({ sender: 'bot', message: 'ek min ji', holding: true });
        await new Promise((r) => c.timers.setTimeout(r, 1500));
      } else if (phase !== 'burst') await waitForTurn(30000, signal, c.timers);
      await deliverBurst('acha\nkab hua?', signal, append, c.timers);
    };
    const q = createReplyQueue({
      timers: c.timers,
      idleMs: 1000,
      canIdle: () => phase === 'idle' && requests.length === 1,
      onIdle: stale,
      reply: async (signal) => {
        requests.push(conversationHistory(transcript).map((m) => m.message).join('|'));
        if (phase !== 'greeting' && phase !== 'idle' && requests.length === 1) return stale(signal);
        await deliverBurst('jawab', signal, append, c.timers);
      },
    });
    if (phase === 'greeting') q.start(stale);
    else {
      send('block');
      await c.advance(DEBOUNCE_MS + (phase === 'idle' ? 1000 : 0));
    }
    if (phase === 'disposed') q.dispose();
    else send('kal hua');
    await c.advance(0); // flush abort listeners and queue completion microtasks
    await c.advance(3000);
    const expected = {
      greeting: 'kal hua', network: 'block|kal hua', typing: 'block|kal hua',
      burst: 'block|acha|kal hua', idle: 'block|jawab|kal hua', disposed: 'block',
    }[phase];
    ok(requests.at(-1) === expected, phase + ': next request covers real transcript', JSON.stringify(requests));
    await c.advance(40000);
    const visible = conversationHistory(transcript).map((m) => m.message).join('|');
    ok(visible === expected + (phase === 'disposed' ? '' : '|jawab'), phase + ': no stale bubble', visible);
    q.dispose();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
