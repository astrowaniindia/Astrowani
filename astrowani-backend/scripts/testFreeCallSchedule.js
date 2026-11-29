// Offline checks for src/freeCallSchedule.js against an in-memory database.
//   node scripts/testFreeCallSchedule.js
const assert = require('assert');
const s = require('../src/freeCallSchedule');

const id = (n) => `00000000-0000-0000-0000-00000000000${n}`;
const astro = (n, extra) => ({
  id: id(n), first_name: `A${n}`, last_name: '', is_online: false, free_intro_call_enabled: false,
  approval_status: 'approved', is_suspended: false, hidden_from_customers: false, ...extra,
});

function fakeDb() {
  const settings = new Map([['free_intro_call_visibility',
    JSON.stringify({ mode: 'selected', allowedAstrologerIds: [1, 2, 3, 4, 5].map(id) })]]);
  const rows = [
    astro(1), astro(2), astro(3, { free_intro_call_enabled: true }),
    astro(4, { is_suspended: true }), astro(5, { hidden_from_customers: true }),
    astro(6), // approved but NOT selected
  ];
  const db = {
    settings,
    rows,
    from(table) {
      if (table === 'app_settings') {
        return {
          select: () => ({ eq: (_c, key) => ({ limit: async () => ({ data: settings.has(key) ? [{ value: settings.get(key) }] : [] }) }) }),
          upsert: async ({ key, value }) => { settings.set(key, value); return {}; },
        };
      }
      return {
        select: () => ({ limit: async () => ({ data: rows.map((r) => ({ ...r })) }) }),
        update: (patch) => ({ in: async (_c, ids) => { rows.filter((r) => ids.includes(r.id)).forEach((r) => Object.assign(r, patch)); return {}; } }),
      };
    },
  };
  return db;
}

const on = (db) => db.rows.filter((r) => r.free_intro_call_enabled).map((r) => Number(r.id.slice(-1)));
const at = (hhmm, day = '2026-11-29') => new Date(`${day}T${hhmm}:00+05:30`);
let checks = 0;
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); checks += 1; };

(async () => {
  eq(s.normaliseConfig('garbage').enabled, false, 'unreadable config is off');
  eq(s.normaliseConfig({ enabled: 'true', time: '25:00' }), { enabled: false, time: '09:00', scope: 'all', astrologerIds: [] }, 'bad values clamp');

  let db = fakeDb();
  eq(await s.tick(db, at('10:00')), null, 'nothing happens when never configured');
  eq(on(db), [3], 'and nobody changed');

  await s.saveConfig(db, { enabled: true, time: '09:00', scope: 'all' }, at('08:00'));
  eq(await s.tick(db, at('08:59')), null, 'not before the time');
  eq(await s.tick(db, at('09:00')), 2, 'runs at the time');
  eq(on(db), [1, 2, 3], 'selected only: not suspended, hidden or unselected');

  db.rows[0].free_intro_call_enabled = false;
  eq(await s.tick(db, at('12:00')), null, 'once a day');
  eq(await s.tick(db, at('09:01', '2026-11-30')), 1, 'runs again next day');

  db = fakeDb();
  await s.saveConfig(db, { enabled: true, time: '09:00' }, at('11:00'));
  eq(await s.tick(db, at('11:01')), null, 'a time already past starts tomorrow');
  eq(await s.tick(db, at('09:00', '2026-11-30')), 2, 'tomorrow it runs');

  db = fakeDb();
  await s.saveConfig(db, { enabled: true, time: '09:00', scope: 'some', astrologerIds: [id(2), id(4), id(6)] }, at('08:00'));
  eq(await s.tick(db, at('09:00')), 1, 'ticked ones only');
  eq(on(db), [2, 3], 'ticked but suspended or unselected stay off');

  db = fakeDb();
  await s.saveConfig(db, { enabled: false, time: '09:00' }, at('08:00'));
  eq(await s.tick(db, at('09:30')), null, 'disabled never runs');

  console.log(`${checks} checks passed`);
})().catch((e) => { console.error(e.message); process.exit(1); });
