// Admin "Make busy" page (see src/adminBusy.js for what it does to customers).
//
//   GET  /api/admin/make-busy                       every customer-visible astrologer, with
//                                                   their REAL state and the admin switch
//   POST /api/admin/make-busy/:astrologerId         { minutes } 0 = until turned off
//   POST /api/admin/make-busy/:astrologerId/free    turn the admin switch off
//
// The list keeps the two kinds of busy apart on purpose: `real` is what busyStatus says
// with the admin switch ignored (a real chat/call, ringing, live, or reserved), so an
// admin never mistakes a person who is genuinely working for one they switched.

const { createClient } = require('@supabase/supabase-js');
const { requireAdmin } = require('./adminAuth');
const { buildBusyMap } = require('./busyStatus');
const adminBusy = require('./adminBusy');
const { avatarUrl } = require('./imageUrl');
const { isUuid } = require('./pgrstFilter');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const MAX_MINUTES = 12 * 60;

const nameOf = (a) => `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer';

async function buildList() {
  const [{ data: astros, error }, { data: sessions }, busyMap, forced] = await Promise.all([
    db.from('astrologers')
      .select('id, first_name, last_name, profile_pic_url, is_online, is_chat_enabled, is_call_enabled, is_video_call_enabled, is_suspended, hidden_from_customers')
      .eq('approval_status', 'approved')
      .limit(1000),
    db.from('chat_sessions').select('vendor_id, call_type, started_at').eq('is_active', true).limit(1000),
    buildBusyMap(db, { ignoreAdminBusy: true }).catch(() => ({})),
    adminBusy.activeMap(db),
  ]);
  if (error) throw error;
  const talking = new Map((sessions || []).map((s) => [s.vendor_id, s]));

  const rows = (astros || [])
    .filter((a) => a.is_suspended !== true && a.hidden_from_customers !== true)
    .map((a) => {
      const b = busyMap[a.id];
      const s = talking.get(a.id);
      // What the astrologer is REALLY doing, ignoring the admin switch.
      let real = null;
      if (s) real = s.call_type === 'video' ? 'video' : s.call_type === 'chat' ? 'chat' : 'call';
      else if (b && b.isBusy && b.reason === 'live') real = 'live';
      else if (b && b.isBusy && b.reason === 'hold') real = 'held';
      else if (b && b.isBusy) real = 'ringing';
      else if (b && b.isLive) real = 'live';
      const f = forced[a.id] || null;
      return {
        id: a.id,
        name: nameOf(a),
        image: avatarUrl(a.profile_pic_url) || '',
        online: a.is_online === true,
        servicesOn: a.is_chat_enabled === true || a.is_call_enabled === true || a.is_video_call_enabled === true,
        real,
        realSince: s ? s.started_at : (b && b.busySince) || null,
        adminBusy: !!f,
        adminUntil: f ? f.until : null,
        adminSince: f ? f.at : null,
      };
    });

  // Online first, then the ones that matter most to look at, then by name.
  const rank = (r) => (r.real ? 0 : r.adminBusy ? 1 : r.online ? 2 : 3);
  rows.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));
  return rows;
}

module.exports = function registerAdminBusyRoutes(app, { onChange } = {}) {
  const changed = (astrologerId) => {
    try { if (onChange) onChange(); } catch (_) { /* cache only */ }
    // Tell every open customer app to refetch its list, the same event the astrologer
    // fanout sends, so the change shows within a second rather than on next focus.
    try {
      const io = app.locals && app.locals.io;
      if (io) io.emit('astrologers_changed', { at: Date.now(), changes: 1, astrologerId });
    } catch (_) { /* best effort */ }
  };

  app.get('/api/admin/make-busy', requireAdmin, async (req, res) => {
    try {
      return res.json({ success: true, at: new Date().toISOString(), astrologers: await buildList() });
    } catch (err) {
      console.error('[adminBusy] list failed:', err.message);
      return res.status(500).json({ success: false, message: 'Could not load astrologers' });
    }
  });

  app.post('/api/admin/make-busy/:astrologerId', requireAdmin, async (req, res) => {
    const { astrologerId } = req.params;
    if (!isUuid(astrologerId)) return res.status(400).json({ success: false, message: 'Bad astrologer id' });
    const minutes = Number(req.body && req.body.minutes);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MINUTES) {
      return res.status(400).json({ success: false, message: `minutes must be 0 (until turned off) to ${MAX_MINUTES}` });
    }
    try {
      const { data: astro } = await db.from('astrologers').select('id').eq('id', astrologerId).maybeSingle();
      if (!astro) return res.status(404).json({ success: false, message: 'Astrologer not found' });
      const by = (req.admin && (req.admin.email || req.admin.id)) || null;
      const entry = await adminBusy.setBusy(astrologerId, { minutes, by }, db);
      changed(astrologerId);
      return res.json({ success: true, entry });
    } catch (err) {
      console.error('[adminBusy] set failed:', err.message);
      return res.status(500).json({ success: false, message: 'Could not make busy' });
    }
  });

  app.post('/api/admin/make-busy/:astrologerId/free', requireAdmin, async (req, res) => {
    const { astrologerId } = req.params;
    if (!isUuid(astrologerId)) return res.status(400).json({ success: false, message: 'Bad astrologer id' });
    try {
      await adminBusy.clearBusy(astrologerId, db);
      changed(astrologerId);
      // Anyone who tapped "notify me" while they looked busy should hear they are free,
      // unless they are really busy now.
      try {
        const { checkAstrologerBusy } = require('./busyStatus');
        const still = await checkAstrologerBusy(db, astrologerId);
        if (!still.busy) {
          const { notifyWaitlistIfFree } = require('./waitlist');
          const { sendPush } = require('./push');
          notifyWaitlistIfFree(db, sendPush, astrologerId).catch(() => {});
        }
      } catch (_) { /* waitlist is best effort */ }
      return res.json({ success: true });
    } catch (err) {
      console.error('[adminBusy] clear failed:', err.message);
      return res.status(500).json({ success: false, message: 'Could not make free' });
    }
  });
};

module.exports._buildList = buildList;
