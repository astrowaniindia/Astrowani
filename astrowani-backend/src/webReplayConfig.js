// GET /api/web/replay-config: whether the WEBSITE records sessions, and for what share of
// visitors (owner, 2026-12-16). Set from admin → Analytics → Session replay → Website.
// Kept apart from the apps' own keys (session_replay_enabled / _sample_rate, which both
// apps read from app_settings directly) so each product can be switched on its own.
//
// Public and read-only: it says nothing beyond "on, at this rate". It fails CLOSED: if the
// row cannot be read the website does not record, because a recorder nobody switched on
// is the wrong surprise. Cached for 60 s, since every page view asks.
const KEYS = ['web_session_replay_enabled', 'web_session_replay_sample_rate'];
const TTL_MS = 60 * 1000;

function parse(rows) {
  const s = Object.fromEntries((rows || []).map((r) => [r.key, r.value]));
  const rate = Number(s.web_session_replay_sample_rate);
  return {
    enabled: s.web_session_replay_enabled === 'true',
    sampleRate: Number.isFinite(rate) ? Math.max(0, Math.min(1, rate)) : 0,
  };
}

module.exports = function registerWebReplayConfig(app, db) {
  let cache = null;
  let cachedAt = 0;
  app.get('/api/web/replay-config', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    if (cache && Date.now() - cachedAt < TTL_MS) return res.json(cache);
    try {
      const { data, error } = await db.from('app_settings').select('key, value').in('key', KEYS);
      if (error) throw error;
      cache = parse(data);
      cachedAt = Date.now();
      return res.json(cache);
    } catch (_) {
      return res.json({ enabled: false, sampleRate: 0 });
    }
  });
};
module.exports.parse = parse;
