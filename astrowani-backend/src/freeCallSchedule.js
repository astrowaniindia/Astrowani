// Daily "switch the free call ON" schedule.
//
// Astrologers forget to turn their free-call switch on, so the admin sets a time (IST)
// and every day at that time the backend turns `astrologers.free_intro_call_enabled`
// on for them. It only ever switches ON, and only for astrologers who are allowed to
// take free calls (the admin's selected list when there is one).
//
// It does NOT touch `is_online`: putting somebody online who is not there would only
// ring a phone nobody answers.
//
// The worker runs only where ENABLE_SESSION_MANAGER is 'true' (the real production
// process), so a laptop that loads this module cannot change anybody's switch.

const CONFIG_KEY = 'free_call_auto_on';
const STATE_KEY = 'free_call_auto_on_state';
const VISIBILITY_KEY = 'free_intro_call_visibility';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const parseJson = (raw) => {
  try { return (typeof raw === 'string' ? JSON.parse(raw) : raw) || {}; } catch (_) { return {}; }
};

// Anything unreadable means OFF.
function normaliseConfig(raw) {
  const v = parseJson(raw);
  return {
    enabled: v.enabled === true,
    time: TIME_RE.test(v.time) ? v.time : '09:00',
    scope: v.scope === 'some' ? 'some' : 'all',
    astrologerIds: Array.isArray(v.astrologerIds)
      ? [...new Set(v.astrologerIds.filter((id) => typeof id === 'string' && UUID_RE.test(id)))]
      : [],
  };
}

function istNow(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return { date: ist.toISOString().slice(0, 10), minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes() };
}

const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

function isDue(config, lastRunDate, now = new Date()) {
  if (!config.enabled) return false;
  const { date, minutes } = istNow(now);
  return lastRunDate !== date && minutes >= minutesOf(config.time);
}

async function readSetting(db, key) {
  const { data, error } = await db.from('app_settings').select('value').eq('key', key).limit(1);
  if (error) throw new Error(error.message);
  return data && data.length ? data[0].value : null;
}

async function writeSetting(db, key, value) {
  const { error } = await db.from('app_settings')
    .upsert({ key, value: JSON.stringify(value) }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
}

/** Everyone allowed to take free calls, with why each can or cannot be switched on. */
async function candidates(db) {
  const visibility = parseJson(await readSetting(db, VISIBILITY_KEY));
  const allowed = visibility.mode === 'selected'
    ? new Set(Array.isArray(visibility.allowedAstrologerIds) ? visibility.allowedAstrologerIds : [])
    : null;
  const { data, error } = await db.from('astrologers')
    .select('id, first_name, last_name, is_online, free_intro_call_enabled, approval_status, is_suspended, hidden_from_customers')
    .limit(1000);
  if (error) throw new Error(error.message);
  return (data || [])
    .filter((a) => (allowed ? allowed.has(a.id) : a.approval_status === 'approved'))
    .map((a) => ({
      id: a.id,
      name: `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer',
      switchedOn: a.free_intro_call_enabled === true,
      online: a.is_online === true,
      blocked: a.is_suspended === true ? 'Suspended'
        : a.approval_status !== 'approved' ? 'Not approved'
          : a.hidden_from_customers === true ? 'Hidden from customers' : null,
    }))
    .sort((x, y) => x.name.localeCompare(y.name));
}

function targetsOf(list, config) {
  const some = config.scope === 'some' ? new Set(config.astrologerIds) : null;
  return list.filter((a) => !a.blocked && !a.switchedOn && (!some || some.has(a.id)));
}

/** Switch the free call on for everyone the config covers. Safe to run twice. */
async function switchOn(db, config) {
  const ids = targetsOf(await candidates(db), config).map((a) => a.id);
  if (ids.length) {
    const { error } = await db.from('astrologers').update({ free_intro_call_enabled: true }).in('id', ids);
    if (error) throw new Error(error.message);
  }
  return ids.length;
}

let running = false;
async function tick(db, now = new Date()) {
  if (running) return null;
  running = true; // set before the first await
  try {
    const config = normaliseConfig(await readSetting(db, CONFIG_KEY));
    if (!config.enabled) return null;
    const state = parseJson(await readSetting(db, STATE_KEY));
    if (!isDue(config, state.lastRunDate, now)) return null;
    const count = await switchOn(db, config);
    await writeSetting(db, STATE_KEY, { lastRunDate: istNow(now).date, lastRunAt: now.toISOString(), lastCount: count });
    console.log(`[freeCallSchedule] switched the free call on for ${count} astrologer(s)`);
    return count;
  } finally {
    running = false;
  }
}

/**
 * Saving decides whether it may still run today: a time already gone by starts
 * tomorrow (the "Switch on now" button covers today), a later time runs today.
 */
async function saveConfig(db, raw, now = new Date()) {
  const config = normaliseConfig(raw);
  await writeSetting(db, CONFIG_KEY, config);
  const { date, minutes } = istNow(now);
  const state = parseJson(await readSetting(db, STATE_KEY));
  await writeSetting(db, STATE_KEY, { ...state, lastRunDate: minutesOf(config.time) <= minutes ? date : null });
  return config;
}

async function view(db) {
  const [config, state, list] = await Promise.all([
    readSetting(db, CONFIG_KEY).then(normaliseConfig),
    readSetting(db, STATE_KEY).then(parseJson),
    candidates(db),
  ]);
  return { success: true, config, lastRunAt: state.lastRunAt || null, lastCount: state.lastCount ?? null, astrologers: list };
}

function register(app) {
  const { createClient } = require('@supabase/supabase-js');
  const { requireAdmin } = require('./adminAuth');
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  const h = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      console.error('[freeCallSchedule]', err.message);
      res.status(500).json({ success: false, message: 'Could not do that just now. Please try again.' });
    }
  };

  app.get('/api/admin/free-call-schedule', requireAdmin, h(() => view(db)));
  app.put('/api/admin/free-call-schedule', requireAdmin, h(async (req) => {
    await saveConfig(db, req.body);
    return view(db);
  }));
  // "Switch on now": uses whatever the admin has on screen, saved or not.
  app.post('/api/admin/free-call-schedule/run', requireAdmin, h(async (req) => {
    const count = await switchOn(db, normaliseConfig(req.body));
    return { ...(await view(db)), switchedOnNow: count };
  }));

  if (process.env.ENABLE_SESSION_MANAGER === 'true') {
    setInterval(() => {
      tick(db).catch((err) => console.error('[freeCallSchedule] run failed:', err.message));
    }, 60 * 1000).unref();
  }
}

module.exports = register;
Object.assign(module.exports, { normaliseConfig, istNow, isDue, targetsOf, candidates, switchOn, tick, saveConfig, view });
