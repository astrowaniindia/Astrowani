// Admin: online time per astrologer per day, and the team's notes per astrologer.
// sql/astrologer_online_time_and_notes.sql (APPLIED 2026-12-01) holds the tables.
//
//   GET    /api/admin/astrologer-online-time?range=today|yesterday|7d|30d|date&date=YYYY-MM-DD
//   GET    /api/admin/astrologers/:id/online-days?days=14      (one astrologer, day by day)
//   GET    /api/admin/astrologer-notes/counts                  ({ [astrologerId]: count })
//   GET    /api/admin/astrologers/:id/notes
//   POST   /api/admin/astrologers/:id/notes                    { body, pinned? }
//   PATCH  /api/admin/astrologer-notes/:noteId                 { body?, pinned? }
//   DELETE /api/admin/astrologer-notes/:noteId
//
// Days are IST calendar days. Exact recording began 2026-12-01 01:08 IST; 4 Sep - 1 Dec was
// rebuilt from PostHog switch events (scripts/importOnlineHistoryFromPostHog.js) and is
// flagged `estimated`.

const { createClient } = require('@supabase/supabase-js');
const { requireAdmin } = require('./adminAuth');
const { avatarUrl } = require('./imageUrl');
const { isUuid } = require('./pgrstFilter');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const IST_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const nameOf = (a) => `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer';

/** Midnight IST of the day containing `ms`, as a UTC epoch ms. */
function istDayStart(ms) {
  const shifted = ms + IST_MS;
  return shifted - (shifted % DAY_MS) - IST_MS;
}
const istDateString = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);

/** Turns the range filter into [from, to) plus a label. Returns null for a bad request. */
function resolveRange(q, now = Date.now()) {
  const today = istDayStart(now);
  const range = String(q.range || 'today');
  if (range === 'today') return { from: today, to: today + DAY_MS, label: 'Today' };
  if (range === 'yesterday') return { from: today - DAY_MS, to: today, label: 'Yesterday' };
  if (range === '7d') return { from: today - 6 * DAY_MS, to: today + DAY_MS, label: 'Last 7 days' };
  if (range === '30d') return { from: today - 29 * DAY_MS, to: today + DAY_MS, label: 'Last 30 days' };
  if (range === 'date') {
    const d = String(q.date || '');
    if (!ISO_DATE.test(d)) return null;
    const from = Date.parse(`${d}T00:00:00+05:30`);
    if (!Number.isFinite(from) || from > now) return null;
    return { from, to: from + DAY_MS, label: d };
  }
  return null;
}

async function onlineSeconds(fromMs, toMs) {
  const { data, error } = await db.rpc('astrologer_online_seconds', {
    p_from: new Date(fromMs).toISOString(),
    p_to: new Date(toMs).toISOString(),
  });
  if (error) throw error;
  return data || [];
}

function cleanBody(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length >= 1 && s.length <= 4000 ? s : null;
}

module.exports = function register(app) {
  app.get('/api/admin/astrologer-online-time', requireAdmin, async (req, res) => {
    const r = resolveRange(req.query);
    if (!r) return res.status(400).json({ success: false, message: 'Pick today, yesterday, 7d, 30d, or a past date.' });
    try {
      const [rows, astrosRes] = await Promise.all([
        onlineSeconds(r.from, r.to),
        db.from('astrologers')
          .select('id, first_name, last_name, profile_pic_url, is_online, approval_status, is_suspended')
          .eq('approval_status', 'approved')
          .limit(2000),
      ]);
      if (astrosRes.error) throw astrosRes.error;
      const byId = new Map(rows.map((x) => [x.astrologer_id, x]));
      const days = Math.round((r.to - r.from) / DAY_MS);
      const list = (astrosRes.data || []).map((a) => {
        const s = byId.get(a.id);
        return {
          id: a.id,
          name: nameOf(a),
          image: avatarUrl(a.profile_pic_url) || '',
          onlineNow: a.is_online === true,
          suspended: a.is_suspended === true,
          seconds: s ? Number(s.seconds) : 0,
          sessions: s ? Number(s.sessions) : 0,
          firstOn: s?.first_on || null,
          lastOff: s?.last_off || null,
          estimated: s?.estimated === true,
        };
      }).sort((x, y) => y.seconds - x.seconds || x.name.localeCompare(y.name));
      return res.json({
        success: true,
        range: { ...r, from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString(), days },
        trackingSince: '2026-12-01',
        historySince: '2026-09-04',
        estimated: rows.some((x) => x.estimated === true),
        astrologers: list,
      });
    } catch (err) {
      console.error('[astrologerOnlineTime]', err.message);
      return res.status(500).json({ success: false, message: 'Could not load online time.' });
    }
  });

  app.get('/api/admin/astrologers/:id/online-days', requireAdmin, async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Bad astrologer id' });
    const days = Math.min(60, Math.max(1, parseInt(req.query.days, 10) || 14));
    const today = istDayStart(Date.now());
    try {
      const out = [];
      // One small RPC per day; at most 60, and each only scans sessions overlapping that day.
      const results = await Promise.all(Array.from({ length: days }, (_, i) => {
        const from = today - i * DAY_MS;
        return onlineSeconds(from, from + DAY_MS).then((rows) => ({ from, row: rows.find((x) => x.astrologer_id === req.params.id) }));
      }));
      for (const { from, row } of results) {
        out.push({ date: istDateString(from), seconds: row ? Number(row.seconds) : 0, sessions: row ? Number(row.sessions) : 0, estimated: row?.estimated === true });
      }
      return res.json({ success: true, days: out });
    } catch (err) {
      console.error('[astrologerOnlineDays]', err.message);
      return res.status(500).json({ success: false, message: 'Could not load online days.' });
    }
  });

  app.get('/api/admin/astrologer-notes/counts', requireAdmin, async (_req, res) => {
    try {
      const counts = {};
      // Paged: PostgREST caps a response at 1000 rows.
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from('astrologer_notes').select('astrologer_id').order('id').range(from, from + 999);
        if (error) throw error;
        for (const n of data || []) counts[n.astrologer_id] = (counts[n.astrologer_id] || 0) + 1;
        if (!data || data.length < 1000) break;
      }
      return res.json({ success: true, counts });
    } catch (err) {
      console.error('[astrologerNotes] counts', err.message);
      return res.status(500).json({ success: false, message: 'Could not load note counts.' });
    }
  });

  app.get('/api/admin/astrologers/:id/notes', requireAdmin, async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Bad astrologer id' });
    const { data, error } = await db.from('astrologer_notes')
      .select('id, body, author_email, pinned, created_at, updated_at')
      .eq('astrologer_id', req.params.id)
      .order('pinned', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) return res.status(500).json({ success: false, message: 'Could not load notes.' });
    return res.json({ success: true, notes: data || [] });
  });

  app.post('/api/admin/astrologers/:id/notes', requireAdmin, async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, message: 'Bad astrologer id' });
    const body = cleanBody(req.body?.body);
    if (!body) return res.status(400).json({ success: false, message: 'Write a note (up to 4000 characters).' });
    const { data, error } = await db.from('astrologer_notes')
      .insert({ astrologer_id: req.params.id, body, pinned: req.body?.pinned === true, author_email: req.admin?.email || null })
      .select('id, body, author_email, pinned, created_at, updated_at')
      .single();
    if (error) {
      const missing = error.code === '23503';
      return res.status(missing ? 404 : 500).json({ success: false, message: missing ? 'Astrologer not found.' : 'Could not save the note.' });
    }
    return res.json({ success: true, note: data });
  });

  app.patch('/api/admin/astrologer-notes/:noteId', requireAdmin, async (req, res) => {
    if (!isUuid(req.params.noteId)) return res.status(400).json({ success: false, message: 'Bad note id' });
    const patch = { updated_at: new Date().toISOString() };
    if (req.body?.body !== undefined) {
      const body = cleanBody(req.body.body);
      if (!body) return res.status(400).json({ success: false, message: 'A note cannot be empty (up to 4000 characters).' });
      patch.body = body;
    }
    if (typeof req.body?.pinned === 'boolean') patch.pinned = req.body.pinned;
    const { data, error } = await db.from('astrologer_notes').update(patch).eq('id', req.params.noteId)
      .select('id, body, author_email, pinned, created_at, updated_at').maybeSingle();
    if (error) return res.status(500).json({ success: false, message: 'Could not update the note.' });
    if (!data) return res.status(404).json({ success: false, message: 'Note not found.' });
    return res.json({ success: true, note: data });
  });

  app.delete('/api/admin/astrologer-notes/:noteId', requireAdmin, async (req, res) => {
    if (!isUuid(req.params.noteId)) return res.status(400).json({ success: false, message: 'Bad note id' });
    const { data, error } = await db.from('astrologer_notes').delete().eq('id', req.params.noteId).select('id');
    if (error) return res.status(500).json({ success: false, message: 'Could not delete the note.' });
    if (!data || !data.length) return res.status(404).json({ success: false, message: 'Note not found.' });
    return res.json({ success: true });
  });
};

module.exports.resolveRange = resolveRange;
module.exports.istDayStart = istDayStart;
