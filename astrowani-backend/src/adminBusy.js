// Admin "Make busy" switch (2026-12-10).
//
// Lets an admin show any astrologer as BUSY to customers, so the app looks busy. To a
// customer it is indistinguishable from a real consultation: busyStatus.js reports
// reason 'session', chat/call/video are refused with the normal "busy right now"
// message, and the astrologer drops out of the free-call screen.
//
// Stored in app_settings.admin_busy_astrologers as
//   { "<astrologerId>": { "until": ISO | null, "at": ISO, "by": "<admin email>" } }
// No table, no migration. `until: null` means "until an admin turns it off".
//
// Rules worth not breaking:
//   * A REAL consultation always wins. busyStatus checks sessions, ringing requests,
//     lives and holds first; this is only consulted when the astrologer is otherwise
//     free. The admin page uses `realBusy` to show "really on a call" differently, so
//     nobody switches the wrong person.
//   * It FAILS OPEN (not busy) when the setting cannot be read, like the rest of
//     busyStatus: a database blip must never take astrologers off the market.
//   * Internal checks that are about the astrologer's OWN actions (resuming their live,
//     starting a booked free call) pass ignoreAdminBusy, so this never gets in their way.

const { createClient } = require('@supabase/supabase-js');

const KEY = 'admin_busy_astrologers';
const CACHE_MS = 5000;
let client = null;
const db = () => client || (client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY));

let cache = { at: 0, map: {} };

function parse(raw) {
  if (raw == null) return {};
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) {
    return {};
  }
}

function isActive(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.until == null) return true;
  const t = new Date(entry.until).getTime();
  return Number.isFinite(t) && t > now;
}

async function readRaw(supabase) {
  const { data, error } = await (supabase || db()).from('app_settings').select('value').eq('key', KEY).maybeSingle();
  if (error) throw error;
  return parse(data && data.value);
}

// { astrologerId: entry } for everyone CURRENTLY shown busy by an admin. Cached 5s.
async function activeMap(supabase) {
  if (Date.now() - cache.at < CACHE_MS) return cache.map;
  let map = {};
  try {
    const all = await readRaw(supabase);
    const now = Date.now();
    for (const [id, entry] of Object.entries(all)) if (isActive(entry, now)) map[id] = entry;
  } catch (e) {
    console.warn('[adminBusy] read failed, treating nobody as admin-busy:', e.message);
    map = {};
  }
  cache = { at: Date.now(), map };
  return map;
}

async function save(next, supabase) {
  const { error } = await (supabase || db()).from('app_settings').upsert(
    { key: KEY, value: JSON.stringify(next), updated_at: new Date().toISOString() },
    { onConflict: 'key' },
  );
  if (error) throw error;
  cache = { at: 0, map: {} };
}

// minutes: a positive number, or 0/null for "until turned off".
async function setBusy(astrologerId, { minutes = null, by = null } = {}, supabase) {
  const all = await readRaw(supabase);
  // Drop expired entries while we are here so the blob cannot grow forever.
  const now = Date.now();
  for (const [id, entry] of Object.entries(all)) if (!isActive(entry, now)) delete all[id];
  const m = Number(minutes);
  all[astrologerId] = {
    until: Number.isFinite(m) && m > 0 ? new Date(now + m * 60000).toISOString() : null,
    at: new Date(now).toISOString(),
    by: by || null,
  };
  await save(all, supabase);
  return all[astrologerId];
}

async function clearBusy(astrologerId, supabase) {
  const all = await readRaw(supabase);
  const had = isActive(all[astrologerId]);
  delete all[astrologerId];
  await save(all, supabase);
  return had;
}

function _resetCache() { cache = { at: 0, map: {} }; }

module.exports = { KEY, activeMap, setBusy, clearBusy, isActive, parse, _resetCache };
