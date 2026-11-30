#!/usr/bin/env node
/**
 * Rebuild astrologers' past online time from PostHog, as ESTIMATED sessions.
 *
 *   node --env-file=.env scripts/importOnlineHistoryFromPostHog.js            # dry run
 *   node --env-file=.env scripts/importOnlineHistoryFromPostHog.js --apply    # write
 *   ... --apply --replace   # delete earlier imported (estimated) rows first
 *
 * Source: the vendor app's `availability_toggled` event with field `is_online`
 * (HomeScreen.updateToggleStatus), sent since 2026-09-04, distinct_id = astrologer id.
 * Exact recording by the database trigger began at CUTOFF (the earliest non-estimated
 * session), so only events before it are used and nothing overlaps the real data.
 *
 * It mirrors what the trigger records: "online" is the astrologer's switch, so an "on"
 * stays open until the next "off", however long that is (many astrologers leave the switch
 * on for days, and the live recording counts those days in full too).
 *
 * Only where an "off" was clearly MISSED does it guess:
 *   - "on" twice with no "off" between, on different IST days (a lost event, or the server
 *     switched them off at sign-out): the first is closed at the end of its IST day.
 *     A repeat "on" the same day is a double tap and the session simply continues.
 *   - The last "on" before CUTOFF: if the astrologer was online at CUTOFF (the trigger
 *     seeded a row then) it runs to CUTOFF and joins the live record; otherwise they went
 *     off at an unknown time and it is closed at the end of that IST day.
 *   - An "off" with no "on" before it is ignored.
 */
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = require('ws');
const { createClient } = require('@supabase/supabase-js');

const APPLY = process.argv.includes('--apply');
const REPLACE = process.argv.includes('--replace');
const IST_MS = 330 * 60 * 1000;
const DAY_MS = 86400000;

let db;
const endOfIstDay = (ms) => { const s = ms + IST_MS; return s - (s % DAY_MS) + DAY_MS - IST_MS; };
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);

async function hogql(query) {
  const r = await fetch(`${process.env.POSTHOG_HOST}/api/projects/${process.env.POSTHOG_PROJECT_ID}/query/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.POSTHOG_PERSONAL_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  const j = await r.json();
  if (!r.ok || !Array.isArray(j.results)) throw new Error(`PostHog: ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j.results;
}

/** Pure: events [{t, on}] sorted by t -> sessions. Exported for testing. */
function buildSessions(events, { cutoff, onlineAtCutoff }) {
  const out = [];
  let open = null; // { start }
  const close = (end, how) => {
    if (end - open.start >= 1000) out.push({ start: open.start, end, how });
    open = null;
  };
  for (const e of events) {
    if (e.t >= cutoff) break;
    if (e.on) {
      if (open && e.t > endOfIstDay(open.start)) close(endOfIstDay(open.start), 'capped');
      if (!open) open = { start: e.t };
    } else if (open) {
      close(e.t, 'matched');
    }
  }
  if (open) {
    if (onlineAtCutoff) close(cutoff, 'joined');
    else close(Math.min(endOfIstDay(open.start), cutoff), 'capped');
  }
  return out;
}

async function main() {
  db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data: first, error: e1 } = await db.from('astrologer_online_sessions')
    .select('started_at').eq('estimated', false).order('started_at').limit(1);
  if (e1) throw e1;
  if (!first.length) throw new Error('No trigger-recorded session yet; nothing to anchor the cutoff to.');
  const cutoff = Date.parse(first[0].started_at);
  const { data: seeded } = await db.from('astrologer_online_sessions')
    .select('astrologer_id').eq('estimated', false).eq('started_at', first[0].started_at);
  const onlineAtCutoff = new Set((seeded || []).map((r) => r.astrologer_id));

  const { data: astros, error: e2 } = await db.from('astrologers').select('id, first_name, last_name').limit(5000);
  if (e2) throw e2;
  const names = new Map(astros.map((a) => [a.id, `${a.first_name || ''} ${a.last_name || ''}`.trim()]));

  const rows = await hogql(`
    select distinct_id, properties.enabled, timestamp
      from events
     where event = 'availability_toggled' and properties.field = 'is_online'
       and timestamp < toDateTime('${new Date(cutoff).toISOString().slice(0, 19).replace('T', ' ')}')
     order by timestamp
     limit 100000`);
  const byAstro = new Map();
  let unknown = 0;
  for (const [id, enabled, ts] of rows) {
    if (!names.has(id)) { unknown++; continue; }
    if (!byAstro.has(id)) byAstro.set(id, []);
    byAstro.get(id).push({ t: Date.parse(ts), on: enabled === true || enabled === 'true' });
  }

  const sessions = [];
  for (const [id, evs] of byAstro) {
    for (const s of buildSessions(evs, { cutoff, onlineAtCutoff: onlineAtCutoff.has(id) })) sessions.push({ id, ...s });
  }

  // Report
  const how = {}; const perDay = {}; let hours = 0;
  for (const s of sessions) {
    how[s.how] = (how[s.how] || 0) + 1;
    const h = (s.end - s.start) / 3600000; hours += h;
    const d = istDate(s.start);
    perDay[d] = perDay[d] || { people: new Set(), h: 0 };
    perDay[d].people.add(s.id); perDay[d].h += h;
  }
  console.log(`cutoff ${new Date(cutoff).toISOString()}  events ${rows.length} (${unknown} not an astrologer)  astrologers ${byAstro.size}`);
  console.log(`sessions ${sessions.length}  total ${hours.toFixed(0)} h  how:`, how);
  const days = Object.keys(perDay).sort();
  for (const d of days.slice(-10)) console.log(`  ${d}: ${perDay[d].people.size} astrologers, ${perDay[d].h.toFixed(1)} h, avg ${(perDay[d].h / perDay[d].people.size).toFixed(1)} h each`);
  const lastDay = days[days.length - 1];
  const top = {};
  for (const s of sessions) if (istDate(s.start) === lastDay) top[s.id] = (top[s.id] || 0) + (s.end - s.start) / 3600000;
  console.log(`top on ${lastDay}:`, Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id, h]) => `${names.get(id)} ${h.toFixed(1)}h`).join(' | '));

  if (!APPLY) { console.log('\nDry run. Re-run with --apply to write.'); return; }

  const { count } = await db.from('astrologer_online_sessions').select('id', { count: 'exact', head: true }).eq('estimated', true);
  if (count && !REPLACE) throw new Error(`${count} estimated rows already exist. Use --replace to rebuild them.`);
  if (count) {
    const { error } = await db.from('astrologer_online_sessions').delete().eq('estimated', true).lt('started_at', new Date(cutoff).toISOString());
    if (error) throw error;
  }
  for (let i = 0; i < sessions.length; i += 500) {
    const batch = sessions.slice(i, i + 500).map((s) => ({
      astrologer_id: s.id, started_at: new Date(s.start).toISOString(), ended_at: new Date(s.end).toISOString(), estimated: true,
    }));
    const { error } = await db.from('astrologer_online_sessions').insert(batch);
    if (error) throw error;
  }
  const { count: after } = await db.from('astrologer_online_sessions').select('id', { count: 'exact', head: true }).eq('estimated', true);
  console.log(`\nWrote ${after} estimated sessions.`);
}

module.exports = { buildSessions };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
