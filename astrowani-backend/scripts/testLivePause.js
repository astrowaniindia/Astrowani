// Offline checks for live consultations (busyStatus flag + src/livePause.js).
// No network, no database: a small in-memory stand-in for the Supabase client.
//   node scripts/testLivePause.js
const path = require('path');

let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

function fakeDb(tables, { missingPauseColumns = false } = {}) {
  const PAUSE_COLS = ['is_paused', 'paused_at', 'pause_reason'];
  return {
    from(table) {
      const rows = () => (tables[table] = tables[table] || []);
      const filters = [];
      let op = 'select', patch = null, cols = '*', limitN = null, single = false;
      const q = {
        select(c) { if (op !== 'update') { op = 'select'; cols = c || '*'; } return q; },
        update(p) { op = 'update'; patch = p; return q; },
        eq(k, v) { filters.push((r) => r[k] === v); return q; },
        is(k, v) { filters.push((r) => (r[k] ?? null) === v); return q; },
        order() { return q; },
        limit(n) { limitN = n; return q; },
        maybeSingle() { single = true; return q; },
        then(res, rej) {
          try {
            const usesPause = (op === 'update' ? Object.keys(patch) : String(cols).split(',').map((s) => s.trim()))
              .some((c) => PAUSE_COLS.includes(c));
            if (table === 'live_sessions' && missingPauseColumns && usesPause) {
              return Promise.resolve({ data: null, error: { code: '42703', message: 'column live_sessions.is_paused does not exist' } }).then(res, rej);
            }
            let out = rows().filter((r) => filters.every((f) => f(r)));
            if (op === 'update') out.forEach((r) => Object.assign(r, patch));
            if (limitN != null) out = out.slice(0, limitN);
            const data = single ? (out[0] || null) : out;
            return Promise.resolve({ data, error: null }).then(res, rej);
          } catch (e) { return Promise.reject(e).then(res, rej); }
        },
      };
      return q;
    },
  };
}

function fakeIo() {
  const sent = [];
  return { sent, to(room) { return { emit(ev, data) { sent.push({ room, ev, data }); } }; } };
}

const fresh = () => {
  for (const m of ['busyStatus', 'livePause', 'astrologerHolds']) {
    delete require.cache[path.resolve(__dirname, '..', 'src', m + '.js')];
  }
  return { busy: require('../src/busyStatus'), live: require('../src/livePause') };
};

const ASTRO = 'a1', LIVE = 'l1';
const baseTables = (flag) => ({
  live_sessions: [{ id: LIVE, astrologer_id: ASTRO, is_active: true, started_at: '2026-12-07T00:00:00Z', is_paused: false }],
  chat_sessions: [], call_requests: [], chat_requests: [], astrologer_holds: [],
  app_settings: flag === undefined ? [] : [{ key: 'live_consultations_enabled', value: JSON.stringify({ enabled: flag }) }],
});

(async () => {
  // Flag absent: old behaviour, live is busy.
  let { busy } = fresh();
  let db = fakeDb(baseTables(undefined));
  let r = await busy.checkAstrologerBusy(db, ASTRO);
  check('flag absent: live astrologer is busy (reason live)', r.busy === true && r.reason === 'live');
  let map = await busy.buildBusyMap(db);
  check('flag absent: list shows busyReason live', map[ASTRO]?.isBusy === true && map[ASTRO]?.reason === 'live');

  // Flag on.
  ({ busy } = fresh());
  db = fakeDb(baseTables(true));
  r = await busy.checkAstrologerBusy(db, ASTRO);
  check('flag on: live astrologer is NOT busy', r.busy === false);
  map = await busy.buildBusyMap(db);
  check('flag on: list not busy but carries isLive + liveSessionId',
    map[ASTRO]?.isBusy === false && map[ASTRO]?.isLive === true && map[ASTRO]?.liveSessionId === LIVE && map[ASTRO]?.reason == null);
  r = await busy.checkAstrologerBusy(db, ASTRO, { isFreeCall: true });
  check('flag on: a FREE call still treats live as busy', r.busy === true && r.reason === 'live');
  map = await busy.buildBusyMap(db, { liveIsBusy: true });
  check('flag on: free-call list (liveIsBusy) still busy', map[ASTRO]?.isBusy === true && map[ASTRO]?.reason === 'live');

  // Flag on + in a consultation: busy as a session, live info kept.
  const t2 = baseTables(true);
  t2.chat_sessions.push({ vendor_id: ASTRO, is_active: true, started_at: '2026-12-07T01:00:00Z' });
  ({ busy } = fresh());
  db = fakeDb(t2);
  r = await busy.checkAstrologerBusy(db, ASTRO);
  check('flag on + active session: busy (session)', r.busy === true && r.reason === 'session');
  map = await busy.buildBusyMap(db);
  check('flag on + active session: list busy=session and still isLive',
    map[ASTRO]?.isBusy === true && map[ASTRO]?.reason === 'session' && map[ASTRO]?.isLive === true);

  // Flag explicitly off.
  ({ busy } = fresh());
  db = fakeDb(baseTables(false));
  r = await busy.checkAstrologerBusy(db, ASTRO);
  check('flag {enabled:false}: live is busy', r.busy === true && r.reason === 'live');

  // Pause / resume.
  let live;
  ({ live } = fresh());
  const t3 = baseTables(true);
  db = fakeDb(t3);
  let io = fakeIo();
  const pausedId = await live.pauseForConsultation(db, io, ASTRO, 'video');
  check('pause returns the live id', pausedId === LIVE);
  check('pause stored is_paused + reason', t3.live_sessions[0].is_paused === true && t3.live_sessions[0].pause_reason === 'video');
  check('pause told the live room', io.sent.some((s) => s.room === 'live_' + LIVE && s.ev === 'live_paused' && s.data.kind === 'video'));
  check('isPaused reports it for a late joiner', (await live.isPaused(db, LIVE))?.kind === 'video');
  check('no live -> pause is a no-op', (await live.pauseForConsultation(db, io, 'nobody', 'chat')) === null);

  io = fakeIo();
  const resumedId = await live.resumeIfPaused(db, io, ASTRO);
  check('resume returns the live id', resumedId === LIVE);
  check('resume cleared is_paused', t3.live_sessions[0].is_paused === false && t3.live_sessions[0].pause_reason === null);
  check('resume told the live room', io.sent.some((s) => s.room === 'live_' + LIVE && s.ev === 'live_resumed'));
  io = fakeIo();
  check('resume of a non-paused live does nothing', (await live.resumeIfPaused(db, io, ASTRO)) === null && io.sent.length === 0);

  // Ended live is never touched.
  t3.live_sessions[0].is_active = false;
  io = fakeIo();
  check('ended live: pause is a no-op', (await live.pauseForConsultation(db, io, ASTRO, 'chat')) === null && io.sent.length === 0);

  // Migration not applied: viewers are still told.
  ({ live } = fresh());
  const t4 = baseTables(true);
  delete t4.live_sessions[0].is_paused;
  db = fakeDb(t4, { missingPauseColumns: true });
  io = fakeIo();
  check('no columns: pause still emits live_paused', (await live.pauseForConsultation(db, io, ASTRO, 'chat')) === LIVE
    && io.sent.some((s) => s.ev === 'live_paused'));
  io = fakeIo();
  check('no columns: resume still emits live_resumed', (await live.resumeIfPaused(db, io, ASTRO)) === LIVE
    && io.sent.some((s) => s.ev === 'live_resumed'));

  // Never throws.
  const broken = { from() { throw new Error('db down'); } };
  check('pause never throws', (await live.pauseForConsultation(broken, fakeIo(), ASTRO, 'chat')) === null);
  check('resume never throws', (await live.resumeIfPaused(broken, fakeIo(), ASTRO)) === null);
  ({ busy } = fresh());
  r = await busy.checkAstrologerBusy(broken, ASTRO);
  check('busy check still fails open on a dead db', r.busy === false);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
