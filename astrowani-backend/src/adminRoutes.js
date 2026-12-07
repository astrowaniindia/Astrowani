// ─────────────────────────────────────────────────────────────────────────────
// Admin Dashboard routes — auth + content/management CRUD.
//
// All routes are mounted under /api/admin. Everything except /login is guarded by
// `requireAdmin` (Bearer JWT with role === 'admin'). Writes use the Supabase
// service-role client (bypasses RLS), mirroring src/sessionManager.js.
// ─────────────────────────────────────────────────────────────────────────────
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');
const { sendPush } = require('./push');
const { recordInAppAsync } = require('./notifications/inApp');
const {
  ANALYTICS_SINCE_KEY,
  clampSince: clampAnalyticsSince,
  refreshAnalyticsSince,
} = require('./analyticsSince');
const {
  ANALYTICS_EXCLUDED_KEY,
  parseIds: parseExcludedIds,
  refreshAnalyticsExclusions,
  withoutExcluded,
  recordDeletedCustomer,
} = require('./analyticsExclusions');
const { computeAstrologerMetrics } = require('./astrologerMetrics');
const wallet = require('./wallet');
const { contentCache } = require('./contentCache');
const {
  invalidateAppPromptCache,
  UPDATE_KEY: APP_PROMPT_UPDATE_KEY,
  REVIEW_KEY: APP_PROMPT_REVIEW_KEY,
} = require('./appPromptRoutes');
const audienceRules = require('./audience');
const welcomePromise = require('./welcomePromise');
const rechargeOffer = require('./rechargeOffer');
const { pagedSelect, chunkIds } = require('./pagedSelect');
const sessionFolding = require('./sessionFolding');
// Phone canonicalization + the tolerant "is this number already an astrologer"
// lookup, shared with the OTP/login path so an admin-created account is stored in
// exactly the shape mobile-otp-verify searches for. See POST /api/admin/astrologers.
const { canonicalDigits, findAstrologerByPhone } = require('./customerLookup');
const { payoutOrderCommissions } = require('./remedyCommission');
const liveAarti = require('./liveAarti');
const { queueBlogTranslation, queueRemedyItemTranslation, queueRemedyCategoryTranslation, queueCategoryTranslation } = require('./autoTranslate');

const JWT_SECRET = process.env.JWT_SECRET;

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://fxpoustnddrgumhwdcma.supabase.co';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Service-role client for admin writes (falls back to anon if service key missing,
// in which case writes depend on RLS being permissive on the new tables).
const db = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY || 'sb_publishable_iLfw8Co1PiXDyYJZvzCRKw_5hQBKn_O'
);

// ── Auth middleware ───────────────────────────────────────────────────────────
// Delegates to the single admin check (security audit 2026-11-13): a token is an
// admin token only if its id is a row in `admins` — see src/adminAuth.js.
const requireAdmin = require('./adminAuth').requireAdmin;
const adminTotp = require('./adminTotp');
const originalPrice = require('./originalPrice');

// Small async wrapper so each handler can throw and we return 500 once.
const h = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error(`[admin] ${req.method} ${req.path} error:`, err.message);
  res.status(500).json({ success: false, message: err.message || 'Server error' });
});

const { rateLimit } = require('express-rate-limit');

const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts. Please try again after 15 minutes.' },
});

module.exports = function registerAdminRoutes(app) {
  // ── Login ────────────────────────────────────────────────────────────────
  app.post('/api/admin/login', adminLoginLimiter, h(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password required' });
    }
    let { data: admins, error } = await db
      .from('admins')
      .select('id, email, name, password_hash, totp_secret, totp_last_step')
      .eq('email', email.toLowerCase().trim())
      .limit(1);
    if (error && /totp_/.test(error.message || '')) {
      // sql/admin_totp.sql not applied: password-only, exactly as before.
      ({ data: admins, error } = await db.from('admins')
        .select('id, email, name, password_hash').eq('email', email.toLowerCase().trim()).limit(1));
    }
    if (error) throw error;
    const admin = admins && admins[0];
    if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }
    // Two-factor (security audit 2026-11-13), once this admin has turned it on. The
    // password is checked FIRST so this never reveals whether an email has 2FA.
    if (admin.totp_secret) {
      const code = req.body?.totp;
      if (!code) {
        return res.status(401).json({ success: false, code: 'TOTP_REQUIRED', message: 'Enter the 6-digit code from your authenticator app.' });
      }
      const step = adminTotp.verify(admin.totp_secret, code, { minStep: admin.totp_last_step ?? null });
      if (step == null) {
        return res.status(401).json({ success: false, code: 'TOTP_INVALID', message: 'That code is not valid. Check your authenticator app and try again.' });
      }
      // Burn the step atomically so the same code cannot be used twice, even by two
      // requests racing each other.
      const { data: burned } = await db.from('admins').update({ totp_last_step: step })
        .eq('id', admin.id).or(`totp_last_step.is.null,totp_last_step.lt.${Number(step)}`).select('id');
      if (!burned || !burned.length) {
        return res.status(401).json({ success: false, code: 'TOTP_INVALID', message: 'That code was already used. Wait for the next one.' });
      }
    }
    const token = jwt.sign(
      { id: admin.id, email: admin.email, role: 'admin' },
      JWT_SECRET,
      // 24h, down from 7 days: an admin token in localStorage is the most valuable thing
      // a browser holds in this system, and a stolen one should not last a week.
      { expiresIn: '24h' }
    );
    return res.json({
      success: true,
      token,
      admin: { id: admin.id, email: admin.email, name: admin.name },
    });
  }));

  // ── Admin two-factor setup (security audit 2026-11-13) ─────────────────────
  // setup -> shows a NEW secret (stored as pending), enable -> proves the app works and
  // promotes it, disable -> needs a current code. A half-finished setup changes nothing.
  app.get('/api/admin/2fa/status', requireAdmin, h(async (req, res) => {
    const { data } = await db.from('admins').select('totp_secret').eq('id', req.admin.id).maybeSingle();
    return res.json({ success: true, enabled: !!data?.totp_secret });
  }));

  app.post('/api/admin/2fa/setup', requireAdmin, h(async (req, res) => {
    const secret = adminTotp.generateSecret();
    const { error } = await db.from('admins').update({ totp_pending_secret: secret }).eq('id', req.admin.id);
    if (error) throw error;
    return res.json({ success: true, secret, otpauthUrl: adminTotp.otpauthUrl(secret, req.admin.email || 'admin') });
  }));

  app.post('/api/admin/2fa/enable', requireAdmin, h(async (req, res) => {
    const { data: row } = await db.from('admins').select('totp_pending_secret').eq('id', req.admin.id).maybeSingle();
    if (!row?.totp_pending_secret) return res.status(400).json({ success: false, message: 'Start setup first.' });
    const step = adminTotp.verify(row.totp_pending_secret, req.body?.code);
    if (step == null) return res.status(400).json({ success: false, message: 'That code is not valid. Make sure you scanned the new QR code.' });
    const { error } = await db.from('admins').update({
      totp_secret: row.totp_pending_secret, totp_pending_secret: null, totp_last_step: step,
    }).eq('id', req.admin.id);
    if (error) throw error;
    return res.json({ success: true, enabled: true });
  }));

  app.post('/api/admin/2fa/disable', requireAdmin, h(async (req, res) => {
    const { data: row } = await db.from('admins').select('totp_secret, totp_last_step').eq('id', req.admin.id).maybeSingle();
    if (!row?.totp_secret) return res.json({ success: true, enabled: false });
    if (adminTotp.verify(row.totp_secret, req.body?.code, { minStep: row.totp_last_step ?? null }) == null) {
      return res.status(400).json({ success: false, message: 'Enter a current code from your authenticator app to turn this off.' });
    }
    const { error } = await db.from('admins').update({ totp_secret: null, totp_pending_secret: null, totp_last_step: null }).eq('id', req.admin.id);
    if (error) throw error;
    return res.json({ success: true, enabled: false });
  }));

  // ── Dashboard stats ─────────────────────────────────────────────────────--
  app.get('/api/admin/stats', requireAdmin, h(async (req, res) => {
    const [customers, astrologers, activeSessions, sessions, txns] = await Promise.all([
      db.from('customers').select('id', { count: 'exact', head: true }),
      db.from('astrologers').select('id', { count: 'exact', head: true }),
      db.from('chat_sessions').select('id', { count: 'exact', head: true }).eq('is_active', true),
      db.from('chat_sessions').select('id', { count: 'exact', head: true }),
      db.from('wallet_transactions').select('amount, type').eq('type', 'debit'),
    ]);
    const revenue = (txns.data || []).reduce((s, t) => s + (Number(t.amount) || 0), 0);
    // admin_wallet only exists once sql/astro_services_schema.sql has been run — degrade to 0
    // rather than 500ing the whole dashboard if it's missing.
    let adminWalletBalance = 0;
    try {
      const { data } = await db.from('admin_wallet').select('balance').limit(1).maybeSingle();
      adminWalletBalance = Number(data?.balance) || 0;
    } catch (_) { /* table not migrated yet */ }
    return res.json({
      success: true,
      stats: {
        customers: customers.count || 0,
        astrologers: astrologers.count || 0,
        activeSessions: activeSessions.count || 0,
        totalSessions: sessions.count || 0,
        revenue,
        adminWalletBalance,
      },
    });
  }));

  // ── Admin (platform revenue) wallet — the ONE ledger every 50/50 split and every
  // platform-only charge lands in: session billing (chat/call/video, 50% share),
  // gifts (50% share), astro reports (100%), free services (100%), remedy orders
  // (100%, minus referral-commission payouts). Built 2026-09-29 alongside the
  // chat/call/video billing split, so the platform's cut of every revenue stream is
  // visible in one place instead of only in admin_wallet.balance on the Dashboard.
  app.get('/api/admin/wallet', requireAdmin, h(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
    const { type, serviceKey, from, to } = req.query;

    let balance = 0;
    try {
      const { data } = await db.from('admin_wallet').select('balance').limit(1).maybeSingle();
      balance = Number(data?.balance) || 0;
    } catch (_) { /* table not migrated yet */ }

    const applyFilters = (q) => {
      if (type === 'credit' || type === 'debit') q = q.eq('type', type);
      if (serviceKey) q = q.eq('service_key', serviceKey);
      if (from) q = q.gte('created_at', from);
      if (to) q = q.lte('created_at', to);
      return q;
    };

    // Pull every matching row (bounded — see pagedSelect.js), not just one DB page. Needed
    // so session-billing rows for the SAME chat/call/video session can be folded into one
    // entry BEFORE pagination — folding after a DB-level .range() would split one session's
    // per-minute ticks across two pages and undercount it. Mirrors the exact fix already
    // applied to the customer/vendor apps' own transaction history (index.js's GET
    // /api/wallet / GET /api/vendor/wallet, 2026-09-29) — a 10-minute call used to write
    // 8 separate ~Rs2.50 admin_wallet_transactions rows (one per billing tick), which read
    // as noise rather than "this conversation earned the platform Rs20".
    const { rows: allRows, truncated } = await pagedSelect(() =>
      applyFilters(db.from('admin_wallet_transactions').select('*').order('created_at', { ascending: false }))
    );

    // Breakdown by service_key is computed over the RAW rows — folding only changes how
    // many display rows a session becomes, never the underlying amounts, so the totals
    // here are correct either way. `count` intentionally stays a raw-row (audit) count.
    const bySource = new Map();
    for (const t of allRows) {
      const key = t.service_key || 'other';
      const entry = bySource.get(key) || { serviceKey: key, credit: 0, debit: 0, count: 0 };
      const amt = Number(t.amount) || 0;
      if (t.type === 'debit') entry.debit += amt; else entry.credit += amt;
      entry.count += 1;
      bySource.set(key, entry);
    }
    const breakdown = [...bySource.values()]
      .map((e) => ({ ...e, net: e.credit - e.debit }))
      .sort((a, b) => b.net - a.net);

    // Fold session-billing ticks for the SAME session into one entry, via the shared
    // src/sessionFolding.js — the customer and astrologer wallet histories fold with the
    // exact same code, so the three views can never disagree about what one consultation
    // looked like. Only rows whose session_id resolves to a real chat_sessions row fold;
    // gifts (whose session_id can point at live_sessions), astro reports, free services
    // and remedy orders are one-shot already and pass through untouched, as do rows
    // written before sql/hardening_20_admin_wallet_session_id.sql, which have no
    // session_id at all.
    const billingRows = allRows.filter((t) => t.service_key === 'session_billing');
    const foldSessionMap = await sessionFolding.loadSessionMap(db, billingRows, 'both');
    const folded = sessionFolding.foldBySession(
      allRows.map((t) => (t.service_key === 'session_billing' ? t : { ...t, session_id: null })),
      foldSessionMap,
      (sess) => `${sessionFolding.callTypeLabel(sess.callType)}: ${sess.astrologerName} with ${sess.customerName} (platform share)`
    );

    const total = folded.length;
    const pageRows = folded.slice((page - 1) * pageSize, page * pageSize);

    // Best-effort customer names for the page in view — never fails the ledger view.
    const customerIds = [...new Set(pageRows.map((r) => r.customer_id).filter(Boolean))];
    let namesById = {};
    if (customerIds.length) {
      try {
        const { data: custs } = await db.from('customers').select('id, name, mobile').in('id', customerIds);
        namesById = Object.fromEntries((custs || []).map((c) => [c.id, c.name || c.mobile || null]));
      } catch (_) { /* best-effort only */ }
    }

    return res.json({
      success: true,
      balance,
      truncated,
      breakdown,
      total,
      page,
      pageSize,
      transactions: pageRows.map((r) => ({
        ...r,
        // A folded consultation already resolved BOTH parties from chat_sessions; only
        // fall back to the per-row customer_id lookup for the one-shot rows (reports,
        // free services, gifts) where that is the only attribution there is.
        customerName: r.customerName || (r.customer_id ? namesById[r.customer_id] || null : null),
      })),
    });
  }));

  // Remove one or more ledger rows from the Platform Wallet — for clearing out test
  // charges, never for correcting a real customer/astrologer dispute (that needs a
  // documented manual adjustment, not a silent delete).
  //
  // The id in the URL is whatever the wallet list actually displayed, which for a
  // FOLDED consultation (src/sessionFolding.js) is "session:<uuid>", not a real
  // admin_wallet_transactions id — that one visible row can be several real rows
  // underneath (one per billed minute). So this always resolves to the full set of
  // real ids before deleting anything, and deletes+reverses them in ONE atomic RPC
  // (sql/hardening_22_admin_wallet_delete_transactions.sql) so admin_wallet.balance
  // can never drift out of sync with what the ledger actually holds.
  app.delete('/api/admin/wallet/:id', requireAdmin, h(async (req, res) => {
    const { id } = req.params;
    let realIds;

    if (id.startsWith('session:')) {
      const sessionId = id.slice('session:'.length);
      const { data: rows, error: selErr } = await db
        .from('admin_wallet_transactions')
        .select('id')
        .eq('session_id', sessionId)
        .eq('service_key', 'session_billing');
      if (selErr) throw selErr;
      realIds = (rows || []).map((r) => r.id);
    } else {
      realIds = [id];
    }

    if (!realIds.length) {
      // Nothing left to delete is a successful no-op, not an error — the row may
      // already be gone from a previous click.
      return res.json({ success: true, deletedCount: 0, reversedAmount: 0 });
    }

    const { data, error } = await db.rpc('admin_wallet_delete_transactions', { p_ids: realIds });
    if (error) throw error;
    const result = Array.isArray(data) ? data[0] : data;

    return res.json({
      success: true,
      deletedCount: result?.deleted_count ?? 0,
      reversedAmount: Number(result?.reversed_amount) || 0,
      newBalance: Number(result?.new_balance) || 0,
    });
  }));

  // ── Generic CRUD factory for simple content tables ────────────────────────
  // Registers GET (list), POST (create), PUT/:id (update), DELETE/:id for a table.
  // afterWrite(row): optional side effect run once a create/update has succeeded.
  // Deliberately NOT awaited — it is for work that must not delay the admin's
  // save response or make a save look failed if the side effect fails.
  // `prepare(body, existingRow|null)` may rewrite the body or refuse the write by
  // returning { error: { status, code, message } }. `uniqueMessage` turns a
  // unique-index clash (Postgres 23505, e.g. two saves racing for one slug) into
  // a 409 the admin can read instead of a generic 500.
  function crud(resource, table, { orderBy = 'created_at', ascending = false, allowed, afterWrite, prepare, uniqueMessage } = {}) {
    const pick = (body) => {
      if (!allowed) return body;
      const out = {};
      for (const k of allowed) if (k in body) out[k] = body[k];
      return out;
    };
    const refuse = (res, e) => res.status(e.status).json({ success: false, code: e.code, message: e.message });
    const clash = (res, error) => (error && error.code === '23505' && uniqueMessage
      ? res.status(409).json({ success: false, code: 'DUPLICATE', message: uniqueMessage }) : null);

    app.get(`/api/admin/${resource}`, requireAdmin, h(async (req, res) => {
      const { data, error } = await db.from(table).select('*').order(orderBy, { ascending });
      if (error) throw error;
      return res.json({ success: true, data: data || [] });
    }));

    app.post(`/api/admin/${resource}`, requireAdmin, h(async (req, res) => {
      let body = pick(req.body || {});
      if (prepare) {
        const p = await prepare(body, null);
        if (p.error) return refuse(res, p.error);
        body = p.body;
      }
      const { data, error } = await db.from(table).insert([body]).select().single();
      if (clash(res, error)) return undefined;
      if (error) throw error;
      // No-op for resources the customer-facing routes don't cache (e.g. blogs,
      // support-tickets) — invalidate() on a prefix with no matching keys is safe.
      contentCache.invalidate(`${resource}:`);
      if (afterWrite) afterWrite(data);
      return res.json({ success: true, data });
    }));

    app.put(`/api/admin/${resource}/:id`, requireAdmin, h(async (req, res) => {
      let body = pick(req.body || {});
      if (prepare) {
        const { data: existing, error: readErr } = await db.from(table).select('*').eq('id', req.params.id).maybeSingle();
        if (readErr) throw readErr;
        if (!existing) return res.status(404).json({ success: false, message: 'Not found' });
        const p = await prepare(body, existing);
        if (p.error) return refuse(res, p.error);
        body = p.body;
      }
      if (table === 'blogs') body.updated_at = new Date().toISOString();
      if (table === 'support_tickets' && body.status === 'resolved') body.resolved_at = new Date().toISOString();
      const { data, error } = await db.from(table).update(body).eq('id', req.params.id).select().single();
      if (clash(res, error)) return undefined;
      if (error) throw error;
      contentCache.invalidate(`${resource}:`);
      if (afterWrite) afterWrite(data);
      return res.json({ success: true, data });
    }));

    app.delete(`/api/admin/${resource}/:id`, requireAdmin, h(async (req, res) => {
      const { error } = await db.from(table).delete().eq('id', req.params.id);
      if (error) throw error;
      contentCache.invalidate(`${resource}:`);
      return res.json({ success: true });
    }));
  }

  // Blogs are written in English only; the Hindi columns are filled by machine
  // translation here, on SAVE. Fire-and-forget so publishing stays instant, and
  // it only ever fills columns the admin left empty — hand-written or corrected
  // Hindi is never overwritten. See src/autoTranslate.js.
  crud('blogs', 'blogs', {
    allowed: ['title', 'excerpt', 'excerpt_hi', 'meta_description', 'meta_description_hi', 'thumbnail', 'category_id',
      'title_en', 'content_en', 'title_hi', 'content_hi', 'is_published', 'slug'],
    afterWrite: (row) => {
      queueBlogTranslation(db, row);
      // A published post with an address: tell Bing/Copilot now (src/indexNow.js).
      // Fire-and-forget; skips itself outside production.
      if (row && row.is_published && row.slug) {
        const { postUrl, SITE_BASE } = require('./blogAgent/seo');
        const hi = row.title_hi && row.content_hi ? `${SITE_BASE}/hi/blog/${encodeURIComponent(row.slug)}` : null;
        // Its Web Story too, when the article has one (src/blogStories.js).
        const stories = require('./blogStories');
        const storyUrls = stories.hasStory(row.content_en)
          ? [stories.storyUrl(row.slug), stories.hasHindi(row) ? stories.storyUrl(row.slug, SITE_BASE, true) : null]
          : [];
        require('./indexNow').notify([postUrl(row.slug), hi, `${SITE_BASE}/blog.html`, ...storyUrls].filter(Boolean));
      }
    },
    // The article's address, /blog/<slug> — generated, validated and locked once
    // published by src/blogSlugs.js. See that file's header.
    prepare: (body, existing) => require('./blogSlugs').prepareBlogSlug(db, body, existing),
    uniqueMessage: 'That article address is already in use. Choose a different one.',
  });
  crud('banners', 'banners', {
    orderBy: 'sort_order', ascending: true,
    // image_hi = optional Hindi artwork; blank means Hindi customers see `image`.
    // See sql/banner_image_hi.sql and the resolution in GET /api/banners/all.
    allowed: ['title', 'title_hi', 'description', 'description_hi', 'image', 'image_hi', 'link', 'sort_order',
      'is_active', 'app', 'language', 'placement', 'action_type', 'action_value',
      // Who the banner is for: all | new | returning. See sql/banner_audience.sql —
      // 'new' is a customer who can still claim the free chat.
      'audience', 'segments'],
  });
  crud('thoughts', 'thoughts', {
    allowed: ['text', 'text_hi', 'author', 'author_hi', 'is_active'],
  });
  crud('categories', 'categories', {
    orderBy: 'sort_order', ascending: true,
    allowed: ['name', 'name_hi', 'image', 'sort_order'],
    afterWrite: (row) => queueCategoryTranslation(db, row),
  });
  // Remedy shop items (type = puja | gemstone | specific_puja). Admin UI filters by tab.
  /* -- Per-weight gemstone pricing -----------------------------------------
   * A gemstone does not have one price: a 5 ratti Neelam and an 8 ratti Neelam
   * are the same product at very different prices, and the WhatsApp assistant
   * cannot quote honestly without them. Items with no variants keep behaving
   * exactly as before (single price on the parent row), which is what every
   * puja and vastu item wants.
   *
   * Not the generic crud() factory: these are always scoped to one item, and
   * listing every variant in the shop is never a thing anyone wants to do.
   */
  app.get('/api/admin/remedies/:itemId/variants', requireAdmin, async (req, res) => {
    const { data, error } = await db
      .from('remedy_item_variants')
      .select('*')
      .eq('item_id', req.params.itemId)
      .order('sort_order', { ascending: true });
    if (error) {
      // Migration not applied yet is a "run the SQL", not a server fault - the
      // admin page shows a banner rather than an error.
      return res.status(200).json({ success: true, variants: [], tableMissing: true });
    }
    return res.status(200).json({ success: true, variants: data || [] });
  });

  const VARIANT_FIELDS = ['label', 'ratti', 'price', 'mrp', 'stock', 'is_active', 'sort_order'];

  // Blank is not zero for mrp/stock/ratti: blank means "not set" (no struck-through
  // price, unlimited stock), zero means zero. Same rule as the item form.
  const numOrNull = (v) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  app.post('/api/admin/remedies/:itemId/variants', requireAdmin, async (req, res) => {
    const body = req.body || {};
    if (!String(body.label || '').trim()) {
      return res.status(400).json({ success: false, message: 'A label is required, e.g. "5 ratti".' });
    }
    if (numOrNull(body.price) === null) {
      return res.status(400).json({ success: false, message: 'A price is required.' });
    }
    const row = {
      item_id: req.params.itemId,
      label: String(body.label).trim(),
      ratti: numOrNull(body.ratti),
      price: numOrNull(body.price),
      mrp: numOrNull(body.mrp),
      stock: numOrNull(body.stock),
      is_active: body.is_active !== false,
      sort_order: numOrNull(body.sort_order) || 0,
    };
    const { data, error } = await db
      .from('remedy_item_variants').insert([row]).select('*').single();
    if (error) {
      // 23505 = the (item_id, lower(label)) unique index. Two rows for "5 ratti"
      // would let the bot quote two different prices for the same thing.
      if (error.code === '23505') {
        return res.status(409).json({ success: false, message: `This item already has a "${row.label}".` });
      }
      return res.status(500).json({ success: false, message: error.message });
    }
    return res.status(201).json({ success: true, variant: data });
  });

  app.patch('/api/admin/remedy-variants/:id', requireAdmin, async (req, res) => {
    const patch = {};
    VARIANT_FIELDS.forEach((f) => {
      if (!(f in (req.body || {}))) return;
      if (f === 'label') patch.label = String(req.body.label).trim();
      else if (f === 'is_active') patch.is_active = req.body.is_active !== false;
      else patch[f] = numOrNull(req.body[f]);
    });
    if (!Object.keys(patch).length) {
      return res.status(400).json({ success: false, message: 'Nothing to update' });
    }
    patch.updated_at = new Date().toISOString();
    const { data, error } = await db
      .from('remedy_item_variants').update(patch).eq('id', req.params.id).select('*').maybeSingle();
    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ success: false, message: 'That weight already exists on this item.' });
      }
      return res.status(500).json({ success: false, message: error.message });
    }
    if (!data) return res.status(404).json({ success: false, message: 'Not found' });
    return res.status(200).json({ success: true, variant: data });
  });

  app.delete('/api/admin/remedy-variants/:id', requireAdmin, async (req, res) => {
    const { error } = await db.from('remedy_item_variants').delete().eq('id', req.params.id);
    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.status(200).json({ success: true });
  });

  crud('remedies', 'remedy_items', {
    orderBy: 'sort_order', ascending: true,
    allowed: [
      'type', 'title', 'title_hi', 'description', 'description_hi', 'price', 'image',
      'is_active', 'sort_order',
      // Retail fields added with the cart checkout (2026-08-21). mrp is the struck-through
      // "was" price, unit_label the "5.25 ratti" line, stock NULL = unlimited (which is
      // what every pre-existing row means — is_active used to be the only switch).
      'mrp', 'stock', 'unit_label',
      // The merchandising group the storefront's category tiles filter on
      // (sql/vastu_subcategory.sql). Without it here the admin could show the field
      // but never save it.
      'subcategory',
      // Which storefront the item belongs to: 'app', 'shop' or 'both'
      // (sql/remedy_channel.sql). Set when an item is created from one of the two
      // admin sections; without it here that stamp would be silently dropped.
      'channel',
    ],
    // Auto-translate to Hindi on save, same as blogs. These are admin-authored
    // product names with no bundled translation anywhere in the app, so machine
    // translation is the only path by which they ever become Hindi. Only fills
    // empty columns, so hand-written Hindi is never overwritten.
    afterWrite: (row) => queueRemedyItemTranslation(db, row),
  });
  // The 4 top-level category cards (Puja/Gemstones/Specific Puja/Life Reports) on the
  // Remedies landing screen — distinct from remedy_items above (the items *inside*
  // each category). Fixed set of 4 rows seeded by sql/remedy_categories_schema.sql;
  // the admin UI only ever PUTs existing rows, never creates/deletes.
  crud('remedy-categories', 'remedy_categories', {
    orderBy: 'sort_order', ascending: true,
    allowed: ['title', 'title_hi', 'description', 'description_hi', 'image', 'sort_order'],
    afterWrite: (row) => queueRemedyCategoryTranslation(db, row),
  });
  // Live-stream gift catalog.
  crud('gifts', 'gifts', {
    orderBy: 'sort_order', ascending: true,
    allowed: ['name', 'price', 'image', 'is_active', 'sort_order'],
  });
  // Paid astrology report catalog (JyotishamAstroAPI) — prices flow into admin_wallet on purchase.
  crud('astro-services', 'astro_services', {
    orderBy: 'sort_order', ascending: true,
    allowed: ['key', 'name', 'name_hi', 'description', 'description_hi', 'category', 'price', 'image', 'is_active', 'sort_order'],
  });
  // Astrowani Store catalog — an isolated table (see sql/store_products_schema.sql),
  // deliberately NOT remedy_items. No customer-facing screen reads this yet.
  crud('store-products', 'store_products', {
    orderBy: 'sort_order', ascending: true,
    allowed: ['category', 'name', 'description', 'tags', 'benefits', 'price', 'mrp', 'unit_label', 'image', 'is_active', 'sort_order'],
  });

  // ── Live Aarti / Pooja channels ──────────────────────────────────────────
  // Not the generic crud() factory: adding or editing a channel has to RESOLVE
  // the pasted link to a UC… channel id before the row is of any use, and the
  // admin needs to see why a link failed rather than getting a row that simply
  // never goes live.
  const LIVE_AARTI_FIELDS = ['name', 'channel_url', 'is_enabled', 'sort_order'];
  const pickAarti = (body) => {
    const out = {};
    for (const k of LIVE_AARTI_FIELDS) if (k in (body || {})) out[k] = body[k];
    return out;
  };

  app.get('/api/admin/live-aarti-channels', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('live_aarti_channels').select('*')
      .order('sort_order', { ascending: true }).order('created_at', { ascending: true });
    if (error) throw error;
    return res.json({
      success: true,
      data: data || [],
      // Lets the page explain itself when detection can't run at all, instead
      // of showing a list of channels that mysteriously never go live.
      youtubeConfigured: liveAarti.isConfigured(),
    });
  }));

  app.post('/api/admin/live-aarti-channels', requireAdmin, h(async (req, res) => {
    const body = pickAarti(req.body);
    if (!body.name || !body.channel_url) {
      return res.status(400).json({ success: false, message: 'Name and channel link are required.' });
    }
    const resolved = await liveAarti.resolveChannelId(body.channel_url);
    const { data, error } = await db.from('live_aarti_channels').insert([{
      ...body,
      channel_id: resolved.channelId || null,
      resolve_error: resolved.error || null,
    }]).select().single();
    if (error) throw error;
    contentCache.invalidate('live-aarti:');
    return res.json({ success: true, data });
  }));

  app.put('/api/admin/live-aarti-channels/:id', requireAdmin, h(async (req, res) => {
    const body = pickAarti(req.body);
    // Re-resolve when the link changed — resolution can cost 100 quota units
    // for a /c/ vanity URL, so renaming a channel shouldn't trigger it.
    //
    // ALSO re-resolve when the row has no channel_id yet. Without this a row
    // that failed to resolve is permanently stuck: the link is already correct,
    // so saving it again changes nothing and never retries, and the only way
    // out is to delete and re-add. Resolution fails for transient reasons —
    // a mis-scoped API key, a quota blip — that are fixed elsewhere and then
    // need exactly this retry.
    if (body.channel_url) {
      const { data: existing } = await db
        .from('live_aarti_channels').select('channel_url, channel_id').eq('id', req.params.id).single();
      if (!existing || existing.channel_url !== body.channel_url || !existing.channel_id) {
        const resolved = await liveAarti.resolveChannelId(body.channel_url);
        body.channel_id = resolved.channelId || null;
        body.resolve_error = resolved.error || null;
        // Stale live state belongs to the old channel.
        body.is_live = false;
        body.live_video_id = null;
      }
    }
    const { data, error } = await db
      .from('live_aarti_channels').update(body).eq('id', req.params.id).select().single();
    if (error) throw error;
    contentCache.invalidate('live-aarti:');
    return res.json({ success: true, data });
  }));

  app.delete('/api/admin/live-aarti-channels/:id', requireAdmin, h(async (req, res) => {
    const { error } = await db.from('live_aarti_channels').delete().eq('id', req.params.id);
    if (error) throw error;
    contentCache.invalidate('live-aarti:');
    return res.json({ success: true });
  }));

  // "Check now" — the escape hatch for the cheap detection path. The poller
  // finds streams via the free RSS feed, which occasionally lags or omits a
  // live broadcast; this asks YouTube directly (search.list, 100 quota units).
  // Admin-triggered only, never on a timer. See src/liveAarti.js.
  app.post('/api/admin/live-aarti-channels/:id/check', requireAdmin, h(async (req, res) => {
    const { data: row, error } = await db
      .from('live_aarti_channels').select('*').eq('id', req.params.id).single();
    if (error) throw error;

    // An unresolved row used to dead-end here, repeating the stored error
    // forever. "Check now" is the obvious button to press after fixing whatever
    // broke resolution, so make it actually retry.
    let channelId = row?.channel_id;
    if (!channelId) {
      const resolved = await liveAarti.resolveChannelId(row.channel_url);
      await db.from('live_aarti_channels')
        .update({ channel_id: resolved.channelId || null, resolve_error: resolved.error || null })
        .eq('id', row.id);
      if (!resolved.channelId) {
        return res.status(400).json({ success: false, message: resolved.error || 'Could not resolve this channel link.' });
      }
      channelId = resolved.channelId;
    }

    const result = await liveAarti.forceCheckChannel(channelId);
    if (result.error) return res.status(502).json({ success: false, message: result.error });

    const now = new Date().toISOString();
    const patch = result.live
      ? {
        is_live: true,
        live_video_id: result.videoId,
        live_title: result.info?.title || null,
        live_thumbnail: result.info?.thumbnail || null,
        is_embeddable: result.info?.embeddable ?? null,
        last_checked_at: now,
        last_live_at: now,
      }
      : { is_live: false, live_video_id: null, live_title: null, live_thumbnail: null, last_checked_at: now };

    const { data: updated } = await db
      .from('live_aarti_channels').update(patch).eq('id', row.id).select().single();
    contentCache.invalidate('live-aarti:');
    return res.json({ success: true, live: !!result.live, data: updated });
  }));

  // Re-run the whole cheap poll immediately (costs ~1 unit) so an admin doesn't
  // have to wait out the interval after adding a channel.
  app.post('/api/admin/live-aarti-channels/poll', requireAdmin, h(async (req, res) => {
    const result = typeof app.locals.pollLiveAarti === 'function'
      ? await app.locals.pollLiveAarti()
      : { skipped: 'poller not running' };
    contentCache.invalidate('live-aarti:');
    return res.json({ success: true, result });
  }));

  // Customer support tickets (POST /api/support/create-support in index.js writes here).
  // Admin only reads/updates status+note — creation happens on the customer-facing route.
  crud('support-tickets', 'support_tickets', {
    allowed: ['status', 'admin_note'],
  });

  // ── Live moderation ───────────────────────────────────────────────────────
  app.get('/api/admin/live', requireAdmin, h(async (req, res) => {
    const { data: sessions, error } = await db
      .from('live_sessions').select('*').eq('is_active', true).order('started_at', { ascending: false });
    if (error) throw error;
    const ids = (sessions || []).map((s) => s.astrologer_id);
    let names = {};
    if (ids.length) {
      const { data: astros } = await db.from('astrologers').select('id, first_name, last_name').in('id', ids);
      (astros || []).forEach((a) => { names[a.id] = `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer'; });
    }
    return res.json({
      success: true,
      data: (sessions || []).map((s) => ({
        id: s.id,
        astrologerId: s.astrologer_id,
        astrologerName: names[s.astrologer_id] || '—',
        title: s.title,
        viewerCount: s.viewer_count || 0,
        totalGiftAmount: s.total_gift_amount || 0,
        startedAt: s.started_at,
      })),
    });
  }));

  // Force-stop a live stream (reuses backend endLiveSession → emits live_ended + flips flags).
  app.post('/api/admin/live/:id/stop', requireAdmin, h(async (req, res) => {
    const endLiveSession = app.locals.endLiveSession;
    if (endLiveSession) {
      await endLiveSession(req.params.id, 'admin_stopped');
    } else {
      await db.from('live_sessions').update({ is_active: false, ended_at: new Date().toISOString() }).eq('id', req.params.id);
    }
    return res.json({ success: true });
  }));

  // Missed sessions — unanswered call + chat requests across all astrologers.
  app.get('/api/admin/missed', requireAdmin, h(async (req, res) => {
    const [callsRes, chatsRes] = await Promise.all([
      db.from('call_requests')
        .select('id, astrologer_id, customer_id, customer_name, call_type, created_at')
        .eq('status', 'missed').order('created_at', { ascending: false }).limit(150),
      db.from('chat_requests')
        .select('id, receiver_id, caller_id, caller_name, created_at')
        .eq('status', 'missed').order('created_at', { ascending: false }).limit(150),
    ]);
    const calls = callsRes.data || [];
    const chats = chatsRes.data || [];

    // Resolve astrologer names
    const astroIds = [...new Set([
      ...calls.map(c => c.astrologer_id),
      ...chats.map(c => c.receiver_id),
    ].filter(Boolean))];
    let astroNames = {};
    if (astroIds.length) {
      const { data: astros } = await db.from('astrologers').select('id, first_name, last_name').in('id', astroIds);
      (astros || []).forEach(a => { astroNames[a.id] = `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer'; });
    }

    const rows = [
      ...calls.map(c => ({
        id: c.id,
        type: c.call_type === 'video' ? 'Video Call' : 'Audio Call',
        astrologerName: astroNames[c.astrologer_id] || '—',
        customerName: c.customer_name || 'Customer',
        createdAt: c.created_at,
      })),
      ...chats.map(c => ({
        id: c.id,
        type: 'Chat',
        astrologerName: astroNames[c.receiver_id] || '—',
        customerName: c.caller_name || 'Customer',
        createdAt: c.created_at,
      })),
    ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return res.json({ success: true, data: rows });
  }));

  // Gift revenue (platform_cut = platform's share).
  app.get('/api/admin/gift-transactions', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('gift_transactions').select('*').order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  // ── Astrologers (read + moderate) ─────────────────────────────────────────

  // Create an astrologer directly from the admin dashboard.
  //
  // WHY THIS EXISTS. The only other way an astrologers row can be created is the
  // vendor app's signup: Registration form -> OTP request -> OTP verify ->
  // POST /api/vendor/register, which lands as approval_status='pending' with all
  // services off and every charge at 0. That is correct for a stranger signing
  // themselves up, but it is the wrong flow for an astrologer the business has
  // already vetted offline — someone had to walk them through the app just to
  // create a row an admin then had to approve and fill in anyway.
  //
  // WHAT IS SKIPPED, AND WHAT IS NOT. This skips the signup form, the signup-time
  // OTP and the approval queue — the row is created ready to work. It does NOT
  // skip OTP at LOGIN, and cannot: the vendor app has no password, so the OTP is
  // the only thing proving the person holding the handset is the astrologer this
  // row belongs to. Without it, anyone who knew the number could log in as them,
  // read their customers' details and draw their earnings. The astrologer simply
  // opens the app, enters this phone number and the code, and is straight in —
  // mobile-otp-verify finds this row by phone_number and treats it as an existing
  // astrologer, so no registration screen ever appears for them.
  //
  // The phone number is therefore the identity: it must be their real, reachable
  // handset, and it is stored in the canonical bare-10-digit form the OTP
  // endpoints normalize to (see normalizePhone in index.js). Stored in any other
  // shape, the login lookup misses and they get sent to the signup form instead.
  app.post('/api/admin/astrologers', requireAdmin, h(async (req, res) => {
    const body = req.body || {};
    const s = (v) => (v == null ? '' : String(v)).trim();

    // canonicalDigits() only reshapes; normalizePhone() in index.js — which is what
    // the OTP endpoints run the typed number through — also requires a real Indian
    // mobile prefix. Apply that same rule here, or an admin typo like 1234567890
    // creates an account that is accepted at creation and then rejected at every
    // login attempt forever, since the number can never be canonicalized to match.
    const phone = canonicalDigits(body.phone_number);
    if (!phone || !/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({
        success: false,
        message: 'A valid 10-digit Indian mobile number is required — it is how the astrologer logs in.',
      });
    }

    const firstName = s(body.first_name).slice(0, 300);
    if (!firstName) {
      return res.status(400).json({ success: false, message: 'First name is required' });
    }

    const email = s(body.email).slice(0, 300);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'That email address is not valid' });
    }

    const badge = body.badge || null;
    if (badge !== null && !['verified', 'celebrity', 'top_rated'].includes(badge)) {
      return res.status(400).json({ success: false, message: 'badge must be verified, celebrity, top_rated, or null' });
    }

    const approvalStatus = ['approved', 'pending', 'rejected'].includes(body.approval_status)
      ? body.approval_status
      : 'approved'; // an astrologer an admin typed in by hand is vetted by definition

    // Same rule the vendor registration path applies: only a URL our own upload
    // endpoint could have produced, never an arbitrary string that ends up as an
    // <img src> in three apps.
    const photo = s(body.profile_pic_url);
    if (photo && !/^https:\/\/\S+$/i.test(photo)) {
      return res.status(400).json({ success: false, message: 'Profile photo must be an https URL (or uploaded here)' });
    }

    const strArray = (v) => (Array.isArray(v) ? v : String(v || '').split(','))
      .map((x) => s(x).slice(0, 120))
      .filter(Boolean)
      .slice(0, 40);

    const num = (v, max) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
    };

    const chat = num(body.chat_charge_per_minute, 100000);
    const call = num(body.call_charge_per_minute, 100000);
    const video = num(body.video_charge_per_minute, 100000);

    // Refuse a duplicate rather than letting the phone_number UNIQUE constraint
    // surface as a 500 — and so an admin never creates a second account for a
    // number that already has one, which would leave the login lookup picking
    // arbitrarily between two rows.
    const existing = await findAstrologerByPhone(db, phone, 'id, first_name, last_name');
    if (existing) {
      const who = `${existing.first_name || ''} ${existing.last_name || ''}`.trim() || 'an astrologer';
      return res.status(409).json({
        success: false,
        code: 'PHONE_TAKEN',
        message: `${phone} already belongs to ${who}. Edit that account instead of creating a second one.`,
      });
    }

    const row = {
      phone_number: phone,
      first_name: firstName,
      last_name: s(body.last_name).slice(0, 300),
      email: email || null,
      gender: s(body.gender).slice(0, 40) || null,
      bio: s(body.bio).slice(0, 5000) || null,
      profile_pic_url: photo || null,
      experience: Math.min(Math.max(Number.parseInt(body.experience, 10) || 0, 0), 80),
      languages: strArray(body.languages),
      specialties: strArray(body.specialties),

      approval_status: approvalStatus,
      is_suspended: false,
      badge,
      admin_notes: s(body.admin_notes).slice(0, 5000)
        || `Created directly from the admin dashboard on ${new Date().toISOString().slice(0, 10)} — did not go through vendor-app signup.`,

      chat_charge_per_minute: chat,
      call_charge_per_minute: call,
      video_charge_per_minute: video,
      chat_price: chat,
      audio_price: call,
      video_price: video,
      // Which services are on is the admin's call here (an astrologer added by
      // hand is usually meant to be reachable straight away), but a service stays
      // off unless it has a real charge — a 0/min service is not a price.
      is_chat_enabled: !!body.is_chat_enabled && chat > 0,
      is_call_enabled: !!body.is_call_enabled && call > 0,
      is_video_call_enabled: !!body.is_video_call_enabled && video > 0,

      // The astrologer's own charge self-edit is a one-time grant (see
      // PUT /api/vendor/profile). If the admin has already set the rates, that
      // decision stands and the lock is taken here — 'Allow charge self-edit'
      // in the actions menu hands it back whenever the admin wants to. If no
      // rate was set, leave it open so they set their first rate themselves,
      // exactly as a normal signup would.
      charges_locked_at: (chat || call || video) ? new Date().toISOString() : null,

      // ---- server-owned: never taken from the request body ----
      wallet_balance: 0,
      total_earnings: 0,
      today_earnings: 0,
      average_rating: 0,
      total_reviews: 0,
      is_live: false,
      is_online: false,
      // Online / GO LIVE is the astrologer's own switch on their own device — an
      // admin cannot truthfully assert someone is sitting there ready to answer.
      is_available: false,
    };

    // Terms are deliberately NOT stamped. sql/terms_acceptance_schema.sql's own
    // reasoning applies: this astrologer was never shown a checkbox, so a
    // timestamp here would be manufactured evidence. NULL is the truthful state.
    const { data, error } = await db.from('astrologers').insert([row]).select().single();
    if (error) {
      // 23505 = the phone_number UNIQUE constraint, i.e. we lost a race with
      // another admin creating the same number between the check above and here.
      if (error.code === '23505') {
        return res.status(409).json({
          success: false,
          code: 'PHONE_TAKEN',
          message: `${phone} was just registered by someone else. Reload the list and edit that account instead.`,
        });
      }
      throw error;
    }

    // Tell the admin whether this astrologer is actually visible to customers yet,
    // and if not, exactly what is missing. astrologerVisibleToCustomers() (index.js)
    // requires approval + not suspended + a COMPLETE profile, so an account created
    // without, say, a photo is silently invisible — which reads as "the feature is
    // broken" rather than "one field is empty".
    const missing = [];
    if (!row.profile_pic_url) missing.push('profile photo');
    if (!row.email) missing.push('email address');
    if (!row.gender) missing.push('gender');
    if (!row.experience) missing.push('years of experience');
    if (row.languages.length === 0) missing.push('at least one language');
    if (!(chat || call || video)) missing.push('at least one per-minute charge');

    return res.json({
      success: true,
      data,
      visibleToCustomers: approvalStatus === 'approved' && missing.length === 0,
      missingForVisibility: missing,
    });
  }));

  app.get('/api/admin/astrologers', requireAdmin, h(async (req, res) => {
    const baseCols = 'id, first_name, last_name, email, phone_number, gender, experience, specialties, ' +
        'languages, profile_pic_url, bio, created_at, hidden_from_customers, ' +
        'approval_status, is_suspended, is_available, is_chat_enabled, is_call_enabled, ' +
        'is_video_call_enabled, chat_charge_per_minute, call_charge_per_minute, ' +
        'video_charge_per_minute, charges_locked_at, wallet_balance, today_earnings, total_earnings, admin_notes, badge, allow_reviews_without_session';
    // The display-only original prices (sql/astrologer_original_prices.sql). A column
    // PostgREST does not know 400s the whole query, so before that migration is
    // applied this falls back to the old list instead of emptying the page.
    let { data, error } = await db
      .from('astrologers')
      .select(`${baseCols}, ${originalPrice.COLUMNS.join(', ')}`)
      .order('created_at', { ascending: false });
    if (error && originalPrice.isMissingColumnError(error)) {
      ({ data, error } = await db.from('astrologers').select(baseCols).order('created_at', { ascending: false }));
    }
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  // Display-only "was" prices, struck through in the customer app. Never billed.
  originalPrice.registerOriginalPriceRoutes(app, { db, requireAdmin });

  app.patch('/api/admin/astrologers/:id', requireAdmin, h(async (req, res) => {
    // wallet_balance is intentionally NOT in this list — it must go through the ledgered
    // POST /wallet endpoint below (wallet.adjustVendorWallet), never a raw column overwrite,
    // so every admin balance correction leaves a vendor_wallet_transactions row.
    const allowed = ['approval_status', 'is_suspended', 'is_available', 'is_chat_enabled',
      'is_call_enabled', 'is_video_call_enabled', 'chat_charge_per_minute',
      'call_charge_per_minute', 'video_charge_per_minute', 'admin_notes',
      'first_name', 'last_name', 'profile_pic_url', 'bio', 'experience', 'languages', 'badge',
      'hidden_from_customers', 'allow_reviews_without_session', 'email', 'gender'];
    const body = {};
    for (const k of allowed) if (k in (req.body || {})) body[k] = req.body[k];
    if ('email' in body) {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, message: 'That email address is not valid (it must look like name@example.com)' });
      }
      body.email = email;
    }
    if ('badge' in body && body.badge !== null && !['verified', 'celebrity', 'top_rated'].includes(body.badge)) {
      return res.status(400).json({ success: false, message: 'badge must be verified, celebrity, top_rated, or null' });
    }
    const { data, error } = await db.from('astrologers').update(body).eq('id', req.params.id).select().single();
    if (error) throw error;

    // If this update just made the astrologer ineligible to be live (suspended, or
    // approval taken away), force-end any broadcast they're currently running — being
    // filtered out of GET /api/live/active isn't enough on its own, since a viewer who
    // already joined via socket before the suspension would keep watching indefinitely.
    const madeIneligible =
      body.is_suspended === true || (body.approval_status && body.approval_status !== 'approved');
    if (madeIneligible) {
      const { data: activeLive } = await db
        .from('live_sessions')
        .select('id')
        .eq('astrologer_id', req.params.id)
        .eq('is_active', true);
      const endLiveSession = req.app.locals.endLiveSession;
      if (endLiveSession && activeLive && activeLive.length > 0) {
        await Promise.all(activeLive.map((s) => endLiveSession(s.id, 'astrologer_suspended')));
      }
    }

    return res.json({ success: true, data });
  }));

  // An astrologer can self-set chat/call/video charges via the vendor app only
  // ONCE (see PUT /api/vendor/profile in index.js, which sets charges_locked_at
  // on their first save and refuses to touch charges after that). This lets an
  // admin grant them one more self-edit — e.g. after agreeing to a rate change
  // request made outside the app — by clearing the lock; it re-locks the next
  // time the vendor saves a charge from EditProfile.js, same as the first time.
  app.post('/api/admin/astrologers/:id/unlock-charges', requireAdmin, h(async (req, res) => {
    const { error } = await db.from('astrologers').update({ charges_locked_at: null }).eq('id', req.params.id);
    if (error) throw error;
    return res.json({ success: true });
  }));

  // Ledgered wallet correction for an astrologer — mirrors POST /api/admin/customers/:id/wallet.
  // Used for mishap corrections (e.g. a disputed session) reported to and verified by an admin.
  app.post('/api/admin/astrologers/:id/wallet', requireAdmin, h(async (req, res) => {
    const amount = Number(req.body?.amount);
    if (!amount || amount === 0) {
      return res.status(400).json({ success: false, message: 'Invalid amount' });
    }
    let newBalance;
    try {
      newBalance = await wallet.adjustVendorWallet(req.params.id, amount, {
        description: req.body?.description || 'Admin wallet adjustment',
        allowNegative: true,
        countEarnings: false, // a correction is not real earned income
      });
    } catch (err) {
      if (/NO_SUCH_ASTROLOGER/.test(err.message || '')) {
        return res.status(404).json({ success: false, message: 'Astrologer not found' });
      }
      throw err;
    }
    return res.json({ success: true, newBalance });
  }));

  // Delete an astrologer. Real deletion when it's safe (no financial/session
  // history to protect); otherwise falls back to a full soft-removal that hides
  // them everywhere the apps read astrologer data — never a silent no-op.
  //
  // `chat_sessions.vendor_id` and `vendor_wallet_transactions.vendor_id` both carry
  // ON DELETE RESTRICT (hardening_01_core_tables.sql) precisely so a row with real
  // session/earnings history can never be hard-deleted — that's the DB protecting
  // the money trail, not a bug. `call_requests`/`chat_messages` have no FK at all,
  // so they're cleaned up explicitly here first; everything else referencing an
  // astrologer (favorites, reviews, live_sessions, astrologer_waitlist,
  // astrologer_reports, voice_notes, withdrawal_requests) is ON DELETE CASCADE and
  // is removed automatically the moment the astrologer row itself is deleted.
  app.delete('/api/admin/astrologers/:id', requireAdmin, h(async (req, res) => {
    const id = req.params.id;

    const { data: astro } = await db.from('astrologers').select('id, first_name, last_name').eq('id', id).single();
    if (!astro) return res.status(404).json({ success: false, message: 'Astrologer not found' });

    await db.from('call_requests').delete().eq('astrologer_id', id);
    // chat_messages are deliberately KEPT (evidence retention, owner decision 2026-09-25).

    const { error: delErr } = await db.from('astrologers').delete().eq('id', id);

    if (!delErr) {
      return res.json({ success: true, mode: 'deleted' });
    }

    // 23503 = foreign_key_violation. Anything else is a real error, not a "has history" signal.
    if (delErr.code !== '23503') throw delErr;

    // Has session/earnings history the DB refuses to let us destroy — fall back to
    // hiding the account completely instead of just returning an error.
    const { error: softErr } = await db.from('astrologers').update({
      approval_status: 'rejected',
      is_suspended: true,
      is_available: false,
      is_chat_enabled: false,
      is_call_enabled: false,
      is_video_call_enabled: false,
      admin_notes: `Delete requested via admin dashboard on ${new Date().toISOString().slice(0, 10)} — kept in the ` +
        `database because it has session or earnings history the ledger must not lose; ` +
        `rejected + suspended + all services disabled instead, which hides it everywhere the apps read astrologer data.`,
    }).eq('id', id);
    if (softErr) throw softErr;

    return res.json({ success: true, mode: 'hidden', reason: 'has_financial_history' });
  }));

  // ── Leaderboard — ranks astrologers by the same metrics the vendor performance ──
  // dashboard shows them (response time, acceptance rate, repeat-customer rate), so
  // admin sees exactly what astrologers see about themselves.
  app.get('/api/admin/leaderboard', requireAdmin, h(async (req, res) => {
    const { data: astros, error } = await db
      .from('astrologers')
      .select('id, first_name, last_name, average_rating, total_reviews, is_suspended, approval_status');
    if (error) throw error;

    const activeAstros = (astros || []).filter((a) => !a.is_suspended && a.approval_status !== 'rejected');
    const metrics = await computeAstrologerMetrics(db, activeAstros.map((a) => a.id));

    const rows = activeAstros.map((a) => ({
      id: a.id,
      name: `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer',
      rating: a.average_rating || 0,
      totalReviews: a.total_reviews || 0,
      ...metrics[a.id],
    }));

    // Rank by a simple composite: acceptance rate and rating matter most, response time
    // matters least (converted to a 0-100 scale, faster = higher, capped at 5 minutes).
    const score = (r) => {
      const acceptance = r.acceptanceRate ?? 0;
      const rating = (r.rating || 0) * 20; // 0-5 stars -> 0-100
      const responseScore = r.avgResponseSeconds == null ? 0 : Math.max(0, 100 - (r.avgResponseSeconds / 3));
      return acceptance * 0.4 + rating * 0.4 + responseScore * 0.2;
    };
    rows.sort((a, b) => score(b) - score(a));

    return res.json({ success: true, data: rows });
  }));

  // ── New Entries (pending astrologer signups awaiting approval) ─────────────
  // Powers the admin "New Entries" screen. Returns pending applications with the
  // detail an admin needs to vet them. Approve/Reject reuse the PATCH above.
  app.get('/api/admin/new-entries', requireAdmin, h(async (req, res) => {
    // `profile_image` is not a real column on this table (see ASTROLOGER_LIST_COLUMNS'
    // comment in index.js — it's a legacy name that always evaluates undefined; the actual
    // column EditProfile/VerifyOtp write to is `profile_pic_url`). Selecting a nonexistent
    // column makes PostgREST 400 the whole query, so this endpoint was 500ing on every call
    // and the admin "New Entries" page silently showed nothing for every new signup.
    const { data, error } = await db
      .from('astrologers')
      .select('id, first_name, last_name, email, phone_number, gender, experience, ' +
        'languages, specialties, profile_pic_url, approval_status, admin_notes, created_at')
      .eq('approval_status', 'pending')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  // ── Customers (read + wallet top-up) ──────────────────────────────────────

  // A customer with wallet or session history cannot be hard-deleted (see the DELETE
  // route below) — the row survives with its phone number replaced by a `deleted:<id>:<ts>`
  // tag. That is the marker for "this account was deleted", and it is deliberately a
  // mangled MOBILE rather than a status column, because freeing the number for re-signup
  // is half the point of the delete.
  const isSoftDeletedCustomer = (row) => /^deleted:/.test(String(row?.mobile || ''));

  app.get('/api/admin/customers', requireAdmin, h(async (req, res) => {
    // PAGED, deliberately. A plain `.select()` is capped at 1000 rows by PostgREST and
    // does NOT error — it just returns the newest 1000 and stops. The page counts rows
    // in JS, so "Total customers" froze at exactly 1,000 and stayed there for days while
    // real signups kept arriving (measured 2026-09-27: 1,219 visible, 1,000 shown).
    // Ordered newest-first, so the rows it silently dropped were the OLDEST ones —
    // "Joined today" still looked right, which is why it read as a plausible number
    // rather than an obvious break. See src/pagedSelect.js.
    // `app_removed_at`/`app_removed_reason` come from sql/customer_app_removed.sql and
    // drive the "App removed" state in the UI.
    //
    // The fallback below is NOT defensive padding. Naming a column PostgREST does not
    // know 400s the ENTIRE query — it does not merely omit the field — so on a database
    // without that migration this select would return nothing and the Customer Tracking
    // page would show zero customers. That exact trap has bitten this codebase before
    // (`astrologers.profile_image` in freeCallRoutes, 2026-09-27). Degrade to "no
    // removal info" instead, so deploy order does not matter.
    const BASE_COLS = 'id, name, mobile, email, wallet_balance, created_at, fcm_token';
    const REMOVAL_COLS = `${BASE_COLS}, app_removed_at, app_removed_reason`;
    // `platform` / `signup_platform` come from sql/customer_platform.sql and drive the
    // iPhone-vs-Android filter and column. Added as a THIRD tier of the same fallback
    // rather than appended to REMOVAL_COLS, so a database missing only the platform
    // columns still gets the app-removal info, and one missing both still renders rows.
    const PLATFORM_COLS = `${REMOVAL_COLS}, platform, signup_platform`;

    // `id` is the tiebreaker, not decoration: .range() paging is only correct against
    // a TOTAL order, and created_at alone has ties (bulk signups share a timestamp),
    // which lets Postgres return a tied row on two pages and drop another entirely.
    const buildCustomers = (cols) => () => db
      .from('customers')
      .select(cols)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    // Tried widest-first, each tier dropping one optional column group. A column
    // PostgREST does not know 400s the WHOLE query rather than omitting the field, so
    // without this an un-migrated database shows zero customers instead of showing them
    // without the extra info. Only a missing-column error falls through — anything else
    // (auth, network, a real query bug) is rethrown, so a genuine fault cannot hide
    // behind a silently narrower column set.
    const isMissingColumn = (err) => {
      const msg = `${err?.message || ''} ${err?.details || ''}`.toLowerCase();
      return err?.code === '42703' || err?.code === 'PGRST204'
        // Postgres' own wording for an unknown column. Matched as well as the codes
        // because PostgREST does not always carry one through. Deliberately NOT a bare
        // check for the column names — an unrelated error whose text happens to mention
        // "platform" would then silently narrow the column set.
        || msg.includes('does not exist');
    };

    const TIERS = [
      { cols: PLATFORM_COLS, warn: null },
      {
        cols: REMOVAL_COLS,
        warn: '[admin] customers.platform missing — run sql/customer_platform.sql. '
          + 'Listing without platform info; every customer will read "Unknown".',
      },
      {
        cols: BASE_COLS,
        warn: '[admin] customers.app_removed_at missing — run sql/customer_app_removed.sql. '
          + 'Listing without app-removal info.',
      },
    ];

    let data;
    let truncated;
    let lastErr;
    for (const tier of TIERS) {
      try {
        ({ rows: data, truncated } = await pagedSelect(buildCustomers(tier.cols)));
        lastErr = null;
        break;
      } catch (err) {
        if (!isMissingColumn(err)) throw err;
        lastErr = err;
        // The warning belongs to the tier we are falling BACK to, so it is printed by
        // the next iteration succeeding — print it here, before retrying.
        const next = TIERS[TIERS.indexOf(tier) + 1];
        if (next?.warn) console.warn(next.warn);
      }
    }
    // Every tier failed with a missing-column error, which means something other than a
    // known optional column is wrong. Surfacing it beats returning an empty list.
    if (lastErr) throw lastErr;

    // Deleted accounts are hidden by default. They used to stay in the list forever
    // with "(deleted)" bolted onto the name and a `deleted:…` string where the phone
    // number should be, so deleting a customer looked like it had failed — the row
    // was still right there, still with a Delete button.
    //
    // Filtered here in Node rather than as a PostgREST `not.like` because `mobile` is
    // nullable, and `NOT (mobile LIKE 'deleted:%')` is NULL — therefore false — for a
    // customer with no phone number at all, which would silently hide real accounts.
    // That failure would look exactly like this bug's mirror image and be much harder
    // to spot.
    const all = data || [];
    const includeDeleted = req.query.includeDeleted === '1' || req.query.includeDeleted === 'true';
    const visible = includeDeleted ? all : all.filter((r) => !isSoftDeletedCustomer(r));

    return res.json({
      success: true,
      data: visible.map((r) => ({ ...r, isDeleted: isSoftDeletedCustomer(r) })),
      // Lets the page offer "show deleted" only when there is something to show, and
      // proves the rows still exist rather than looking like they were destroyed.
      deletedCount: all.filter(isSoftDeletedCustomer).length,
      // Only set if pagedSelect's hard limit tripped, so the page can say the totals
      // under-report instead of quietly showing a wrong number again.
      truncated,
    });
  }));

  // A customer can never be hard-deleted while financial history references them —
  // `chat_sessions.caller_id` and `wallet_transactions.user_id` both carry ON DELETE
  // RESTRICT (hardening_01_core_tables.sql) precisely so the money trail can't be lost.
  // `call_requests.customer_id` and `chat_messages.sender_id`/`receiver_id` have no FK at
  // all, so they're cleaned up explicitly here first; everything else referencing a
  // customer (favorites, reviews, referrals, wallet_recharges, voice_notes,
  // astrologer_waitlist, astrologer_reports, support_tickets) is ON DELETE CASCADE/SET
  // NULL and is handled automatically the moment the customer row itself is deleted.
  // Mirrors DELETE /api/admin/astrologers/:id.
  // Everything the customer has (or hasn't) filled in, for the admin's details popup.
  // Separate from the list route so the list never carries photos for every row.
  app.get('/api/admin/customers/:id/profile', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('customers')
      .select('id, name, gender, dob, time_of_birth, place_of_birth, state, marital_status, email, profile_image, hand_image, referral_code, coin_balance, terms_accepted_at, terms_version, free_bot_chat_credited_at')
      .eq('id', req.params.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Customer not found' });
    return res.json({ success: true, data });
  }));

  app.delete('/api/admin/customers/:id', requireAdmin, h(async (req, res) => {
    const id = req.params.id;

    const { data: customer } = await db.from('customers').select('id, name, mobile, wallet_balance').eq('id', id).single();
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found' });

    // Remember which new-customer offers this number already used (src/offerGuard.js).
    await require('./offerGuard').snapshotCustomer(id);
    // Same for a negative balance — must survive the delete (src/debtGuard.js).
    await require('./debtGuard').recordDebt(customer.mobile, customer.wallet_balance, id);

    // Keeps their past events out of Analytics once the row is gone.
    await recordDeletedCustomer(id);

    await db.from('call_requests').delete().eq('customer_id', id);
    // chat_messages are deliberately KEPT (evidence retention, owner decision 2026-09-25).

    const { error: delErr } = await db.from('customers').delete().eq('id', id);

    if (!delErr) {
      return res.json({ success: true, mode: 'deleted' });
    }

    // 23503 = foreign_key_violation. Anything else is a real error, not a "has history" signal.
    if (delErr.code !== '23503') throw delErr;

    // Has session/wallet history the DB refuses to let us destroy — fall back to hiding
    // the account completely instead of just returning an error. There's no
    // approval_status/is_suspended pair on customers like there is on astrologers, so we
    // clear the phone number and mark it, which both frees the number for re-signup
    // (mobile-otp-request only matches on an exact phone_number) and hides the account
    // from any UI that looks up a customer by mobile.
    const deletedTag = `deleted:${id}:${Date.now()}`;
    const { error: softErr } = await db.from('customers').update({
      mobile: deletedTag,
      name: customer.name ? `${customer.name} (deleted)` : 'Deleted user',
    }).eq('id', id);
    if (softErr) throw softErr;

    return res.json({ success: true, mode: 'hidden', reason: 'has_financial_history' });
  }));

  app.post('/api/admin/customers/:id/wallet', requireAdmin, h(async (req, res) => {
    const amount = Number(req.body?.amount);
    if (!amount || amount === 0) {
      return res.status(400).json({ success: false, message: 'Invalid amount' });
    }
    // allowNegative: an admin correcting a bad balance may legitimately need to
    // take it below zero; every other path in the system must not.
    let newBalance;
    try {
      newBalance = await wallet.adjustCustomerWallet(req.params.id, amount, {
        description: req.body?.description || 'Admin wallet adjustment',
        allowNegative: true,
      });
    } catch (err) {
      if (/NO_SUCH_CUSTOMER/.test(err.message || '')) {
        return res.status(404).json({ success: false, message: 'Customer not found' });
      }
      throw err;
    }
    return res.json({ success: true, newBalance });
  }));

  // Buckets a wallet_transactions debit description into a coarse spend category, so
  // the admin can see at a glance what a recharge was actually spent on without
  // reading every ledger row. Matched against the exact description strings written
  // by sessionManager.js / astroRoutes.js / orderRoutes.js / freeServicesRoutes.js /
  // index.js (gifts) / adminRoutes.js (manual debits) / process_session_billing.sql —
  // update this alongside any of those if a description prefix ever changes.
  function categorizeDebit(description) {
    const d = String(description || '');
    if (/^Refund/i.test(d)) return 'refund';
    // Session billing is broken out by call type ('Automated chat billing' /
    // 'Automated audio|voice billing' / 'Automated video billing') so the summary
    // table shows chat vs. audio vs. video spend separately instead of one lumped
    // "sessions" bucket. 'sessions' is kept as a fallback for a null/unrecognised
    // call_type (process_session_billing.sql's COALESCE(v_call_type, 'session')).
    const billingMatch = d.match(/^Automated (\w+) billing/i);
    if (billingMatch) {
      const callType = billingMatch[1].toLowerCase();
      if (callType === 'chat') return 'chatSessions';
      if (callType === 'audio' || callType === 'voice') return 'audioSessions';
      if (callType === 'video') return 'videoSessions';
      return 'sessions';
    }
    if (/^Astro Report/i.test(d)) return 'reports';
    if (/^Remedy order/i.test(d)) return 'shop';
    if (/^Free Service/i.test(d)) return 'freeServices';
    if (/^Gift:/i.test(d)) return 'gifts';
    if (/^Coin purchase/i.test(d)) return 'coins';
    if (/^Admin wallet/i.test(d)) return 'adminAdjustment';
    return 'other';
  }
  const SESSION_SPEND_CATEGORIES = new Set(['chatSessions', 'audioSessions', 'videoSessions', 'sessions']);

  // Human label for chat_sessions.call_type ('chat' | 'audio' | 'voice' | 'video' —
  // 'audio'/'voice' are the same thing, see CLAUDE.md's note on that inconsistency).
  function sessionTypeLabel(callType) {
    const t = String(callType || '').toLowerCase();
    if (t === 'video') return 'Video call';
    if (t === 'audio' || t === 'voice') return 'Audio call';
    if (t === 'chat') return 'Chat';
    return 'Session';
  }
  const SPEND_CATEGORY_LABELS = {
    chatSessions: 'Chat sessions',
    audioSessions: 'Audio call sessions',
    videoSessions: 'Video call sessions',
    sessions: 'Other sessions',
    reports: 'Astro reports',
    shop: 'Wani Shop orders',
    freeServices: 'Free services (₹1)',
    gifts: 'Gifts sent',
    coins: 'Coin purchases',
    adminAdjustment: 'Admin deduction',
    refund: 'Refunded back',
    other: 'Other / uncategorized',
  };

  // Every debit ever made by any of the given customer ids, chunked (a single
  // `.in()` with 1000s of UUIDs 414s — see pagedSelect.js) and paged (a table this
  // size otherwise silently truncates at PostgREST's 1000-row cap).
  async function fetchDebitsForCustomers(ids) {
    const rows = [];
    let truncated = false;
    for (const chunk of chunkIds(ids)) {
      const { rows: page, truncated: t } = await pagedSelect(() =>
        db.from('wallet_transactions').select('user_id, amount, description, created_at').eq('type', 'debit').in('user_id', chunk)
      );
      rows.push(...page);
      truncated = truncated || t;
    }
    return { rows, truncated };
  }

  // ── Recharge activity — every customer who has ever completed a paid recharge,
  // with a running total of what they've spent since, broken down by category. Built
  // to answer "who put money in, and what did they actually do with it" without
  // reading raw ledger rows by hand.
  app.get('/api/admin/customers/recharge-activity', requireAdmin, h(async (req, res) => {
    const { rows: recharges, truncated: rechargesTruncated } = await pagedSelect(() =>
      db.from('wallet_recharges').select('customer_id, amount, paid_at').eq('status', 'paid')
    );

    if (!recharges.length) {
      return res.json({ success: true, data: [], truncated: false, categoryLabels: SPEND_CATEGORY_LABELS });
    }

    const byCustomer = new Map();
    for (const r of recharges) {
      const entry = byCustomer.get(r.customer_id) || { totalRecharged: 0, rechargeCount: 0, firstRechargeAt: r.paid_at, lastRechargeAt: r.paid_at, recharges: [] };
      entry.totalRecharged += Number(r.amount) || 0;
      entry.rechargeCount += 1;
      if (r.paid_at && (!entry.firstRechargeAt || r.paid_at < entry.firstRechargeAt)) entry.firstRechargeAt = r.paid_at;
      if (r.paid_at && (!entry.lastRechargeAt || r.paid_at > entry.lastRechargeAt)) entry.lastRechargeAt = r.paid_at;
      // Individual events, not just the lifetime roll-up — the admin date chips (Today,
      // Last 7 Days, ...) filter WHICH customers appear by their last/first recharge, but
      // the "Recharged" amount shown must be what they recharged IN that window, not their
      // all-time total. Without these per-event amounts there was no way to tell the two
      // apart client-side.
      entry.recharges.push({ amount: Number(r.amount) || 0, paidAt: r.paid_at });
      byCustomer.set(r.customer_id, entry);
    }

    const ids = [...byCustomer.keys()];

    const custRows = [];
    for (const chunk of chunkIds(ids)) {
      const { data, error } = await db.from('customers').select('id, name, mobile, email, wallet_balance, created_at').in('id', chunk);
      if (error) throw error;
      custRows.push(...(data || []));
    }
    const custMap = new Map(custRows.map((c) => [c.id, c]));

    const { rows: debits, truncated: debitsTruncated } = await fetchDebitsForCustomers(ids);
    const spendByCustomer = new Map();
    for (const t of debits) {
      const cat = categorizeDebit(t.description);
      const entry = spendByCustomer.get(t.user_id) || {};
      entry[cat] = (entry[cat] || 0) + (Number(t.amount) || 0);
      spendByCustomer.set(t.user_id, entry);
    }

    const data = ids
      .filter((id) => custMap.has(id)) // a hard-deleted customer cascades its recharge rows away too, but guard anyway
      .map((id) => {
        const c = custMap.get(id);
        const r = byCustomer.get(id);
        const spend = spendByCustomer.get(id) || {};
        const totalSpent = Object.values(spend).reduce((s, v) => s + v, 0);
        return {
          id,
          name: c.name,
          mobile: /^deleted:/.test(String(c.mobile || '')) ? null : c.mobile,
          isDeleted: /^deleted:/.test(String(c.mobile || '')),
          email: c.email,
          walletBalance: Number(c.wallet_balance || 0),
          createdAt: c.created_at,
          totalRecharged: r.totalRecharged,
          rechargeCount: r.rechargeCount,
          firstRechargeAt: r.firstRechargeAt,
          lastRechargeAt: r.lastRechargeAt,
          recharges: r.recharges,
          spend,
          totalSpent,
        };
      })
      .sort((a, b) => b.totalRecharged - a.totalRecharged);

    return res.json({
      success: true,
      data,
      truncated: rechargesTruncated || debitsTruncated,
      categoryLabels: SPEND_CATEGORY_LABELS,
    });
  }));

  // ── One customer's full wallet timeline — every recharge and every debit/credit,
  // merged and time-ordered, for the "what exactly did they do with it" drill-down. ──
  app.get('/api/admin/customers/:id/wallet-timeline', requireAdmin, h(async (req, res) => {
    const id = req.params.id;
    const [{ data: recharges, error: rErr }, { data: txns, error: tErr }] = await Promise.all([
      db.from('wallet_recharges').select('id, amount, status, created_at, paid_at, razorpay_payment_id').eq('customer_id', id).order('created_at', { ascending: false }).limit(200),
      db.from('wallet_transactions').select('id, type, amount, description, created_at, session_id').eq('user_id', id).order('created_at', { ascending: false }).limit(500),
    ]);
    if (rErr) throw rErr;
    if (tErr) throw tErr;

    // Enrich the 'sessions' category (chat/call/video billing) with WHICH kind of
    // session it was and WHICH astrologer it was with, so the timeline doesn't
    // lump three different services under one generic "Automated X billing" line.
    // wallet_transactions.session_id -> chat_sessions.vendor_id -> astrologers.name.
    const sessionIds = [...new Set((txns || []).map((t) => t.session_id).filter(Boolean))];
    const sessionInfoById = new Map();
    if (sessionIds.length) {
      const { data: sessions, error: sErr } = await db
        .from('chat_sessions').select('id, vendor_id, call_type').in('id', sessionIds);
      if (sErr) throw sErr;
      const vendorIds = [...new Set((sessions || []).map((s) => s.vendor_id).filter(Boolean))];
      let astroNameById = new Map();
      if (vendorIds.length) {
        const { data: astros, error: aErr } = await db.from('astrologers').select('id, first_name, last_name').in('id', vendorIds);
        if (aErr) throw aErr;
        astroNameById = new Map((astros || []).map((a) => [a.id, `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer']));
      }
      for (const s of sessions || []) {
        sessionInfoById.set(s.id, {
          sessionType: sessionTypeLabel(s.call_type),
          astrologerName: astroNameById.get(s.vendor_id) || null,
        });
      }
    }

    const events = [
      ...(recharges || []).map((r) => ({
        kind: 'recharge',
        status: r.status,
        amount: Number(r.amount),
        // Plain English, not the raw column value — 'created' reads as success to anyone
        // skimming, when it actually means the Razorpay order was opened and the customer
        // never finished paying. Wallet was NOT credited for either non-'paid' case.
        description: r.status === 'paid'
          ? `Recharge via Razorpay (${r.razorpay_payment_id || '—'})`
          : r.status === 'failed'
            ? 'Payment failed at the gateway — wallet was not credited'
            : 'Payment was never completed — wallet was not credited',
        at: r.paid_at || r.created_at,
      })),
      ...(txns || []).map((t) => {
        const category = t.type === 'debit' ? categorizeDebit(t.description) : null;
        const info = t.session_id ? sessionInfoById.get(t.session_id) : null;
        return {
          kind: t.type, // 'credit' | 'debit'
          category,
          amount: Number(t.amount),
          description: t.description,
          at: t.created_at,
          sessionType: SESSION_SPEND_CATEGORIES.has(category) ? (info?.sessionType || null) : null,
          astrologerName: SESSION_SPEND_CATEGORIES.has(category) ? (info?.astrologerName || null) : null,
        };
      }),
    ].sort((a, b) => new Date(b.at) - new Date(a.at));

    return res.json({ success: true, data: events, categoryLabels: SPEND_CATEGORY_LABELS });
  }));

  // ── Sessions ──────────────────────────────────────────────────────────────
  app.get('/api/admin/sessions', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('chat_sessions')
      .select('*')
      .order('started_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  // ── Vendor withdrawal requests (view + approve/reject/mark paid) ──────────
  app.get('/api/admin/withdrawals', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('withdrawal_requests')
      .select('*, astrologers(first_name, last_name, phone_number, payout_details_changed_at)')
      .order('requested_at', { ascending: false })
      .limit(300);
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  app.patch('/api/admin/withdrawals/:id', requireAdmin, h(async (req, res) => {
    const { status, admin_note } = req.body || {};
    if (!['approved', 'rejected', 'paid'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }

    const { data: withdrawal, error: fetchErr } = await db
      .from('withdrawal_requests')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (fetchErr) throw fetchErr;

    // Valid transitions: pending -> approved/rejected, approved -> paid. The old check
    // (anything other than 'pending' is "already processed") blocked marking an approved
    // request as paid, since by then its status is legitimately 'approved', not 'pending'.
    const validFrom = status === 'paid' ? 'approved' : 'pending';
    if (withdrawal.status !== validFrom) {
      return res.status(400).json({ success: false, message: 'Request already processed' });
    }

    // Rejecting refunds the amount that was put on hold when the vendor requested it.
    // countEarnings:false — this is returning held money, not new income, and the
    // original hold did not decrement the earnings counters either.
    // Keyed on the withdrawal id so a double-tap on Reject cannot refund twice.
    if (status === 'rejected') {
      await wallet.adjustVendorWallet(withdrawal.astrologer_id, Number(withdrawal.amount), {
        description: 'Withdrawal request rejected — refunded',
        requestId: withdrawal.id,
        idempotencyKey: `withdrawal-refund:${withdrawal.id}`,
        countEarnings: false,
      });
    }

    const { data, error } = await db
      .from('withdrawal_requests')
      .update({ status, admin_note: admin_note || null, processed_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select()
      .single();
    if (error) throw error;
    return res.json({ success: true, data });
  }));

  // ── Customer reports (astrologer moderation flags) ────────────────────────
  // The mirror of /api/admin/reports below. Both stores expect reporting to work in
  // BOTH directions for an app whose users communicate; this is the side an
  // astrologer files. Tolerates the migration not being applied — the page shows an
  // empty list with tableMissing rather than a 500.
  app.get('/api/admin/customer-reports', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('customer_reports')
      .select('*, customers(name, mobile), astrologers(first_name, last_name, phone_number)')
      .order('created_at', { ascending: false })
      .limit(300);
    if (error) {
      const code = String(error.code || '');
      if (code === 'PGRST205' || code === '42P01') {
        return res.json({ success: true, data: [], tableMissing: true });
      }
      throw error;
    }
    return res.json({ success: true, data: data || [] });
  }));

  app.patch('/api/admin/customer-reports/:id', requireAdmin, h(async (req, res) => {
    const { status, admin_note } = req.body || {};
    if (!['reviewed', 'actioned'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    const { data, error } = await db
      .from('customer_reports')
      .update({ status, admin_note: admin_note || null, reviewed_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select()
      .single();
    if (error) throw error;

    // Notify the astrologer who filed it, same as the customer-facing direction.
    if (admin_note && data.astrologer_id) {
      const { data: astroRow } = await db
        .from('astrologers').select('fcm_token').eq('id', data.astrologer_id).single();
      if (astroRow?.fcm_token) {
        sendPush(astroRow.fcm_token, {
          title: 'Update on your report',
          body: admin_note,
          data: { type: 'report_update', reportId: data.id },
        }).catch((e) => console.error('[customer-reports] push send error:', e.message));
      }
  // Written OUTSIDE the `has a token` guard on purpose: the in-app list is the
  // DURABLE record and the push is only the alert. Of 4,890 customers, 289 can
  // receive a push — gating the record on the token would leave the other 94%
  // with no trace of the thing at all, which is the population this exists for.
      recordInAppAsync({
        type: 'report_update',
        audience: 'astrologer',
        astrologerId: data.astrologer_id,
        title: 'Update on your report',
        body: admin_note,
        data: { reportId: data.id },
        // The astrologer app has no My Orders and a safety report has no screen of
        // its own there, so this stays a message rather than a destination.
        deepLink: null,
      });
    }
    return res.json({ success: true, data });
  }));

  // Read-only visibility of who has blocked whom. Blocking is the astrologer's own
  // call and an admin does not override it here — this exists so a support agent can
  // explain to a customer why they cannot reach someone.
  app.get('/api/admin/customer-blocks', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('customer_blocks')
      .select('*, customers(name, mobile), astrologers(first_name, last_name)')
      .order('created_at', { ascending: false })
      .limit(300);
    if (error) {
      const code = String(error.code || '');
      if (code === 'PGRST205' || code === '42P01') {
        return res.json({ success: true, data: [], tableMissing: true });
      }
      throw error;
    }
    return res.json({ success: true, data: data || [] });
  }));

  // ── Astrologer reports (customer moderation flags) ────────────────────────
  app.get('/api/admin/reports', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('astrologer_reports')
      .select('*, customers(name, mobile), astrologers(first_name, last_name, phone_number)')
      .order('created_at', { ascending: false })
      .limit(300);
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  app.patch('/api/admin/reports/:id', requireAdmin, h(async (req, res) => {
    const { status, admin_note } = req.body || {};
    if (!['reviewed', 'actioned'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    const { data, error } = await db
      .from('astrologer_reports')
      .update({ status, admin_note: admin_note || null, reviewed_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select()
      .single();
    if (error) throw error;

    // Let the reporting customer know their complaint is being handled — the admin_note
    // written when resolving the report IS the message sent to them.
    if (admin_note && data.customer_id) {
      const { data: custRow } = await db
        .from('customers').select('fcm_token').eq('id', data.customer_id).single();
      if (custRow?.fcm_token) {
        sendPush(custRow.fcm_token, {
          title: 'Update on your report',
          body: admin_note,
          data: { type: 'report_update', reportId: data.id },
        }).catch((e) => console.error('[reports] push send error:', e.message));
      }
  // Written OUTSIDE the `has a token` guard on purpose: the in-app list is the
  // DURABLE record and the push is only the alert. Of 4,890 customers, 289 can
  // receive a push — gating the record on the token would leave the other 94%
  // with no trace of the thing at all, which is the population this exists for.
      recordInAppAsync({
        type: 'report_update',
        customerId: data.customer_id,
        title: 'Update on your report',
        body: admin_note,
        data: { reportId: data.id },
        deepLink: null,
      });
    }

    return res.json({ success: true, data });
  }));

  // ── Orders (view + update status) ─────────────────────────────────────────
  app.get('/api/admin/orders', requireAdmin, h(async (req, res) => {
    // 'pending_payment' rows are abandoned checkouts, not orders to fulfil — excluded by
    // default so the queue isn't padded with things nobody paid for. ?includeUnpaid=1 shows
    // them, which is how you'd investigate a customer saying "I paid but see no order".
    let query = db
      .from('orders')
      .select('*, order_items(*), order_status_events(id, status, note, created_by, created_at)')
      .order('created_at', { ascending: false })
      .limit(300);
    if (!req.query.includeUnpaid) query = query.neq('status', 'pending_payment');
    if (req.query.status) query = query.eq('status', req.query.status);
    if (req.query.type) query = query.eq('item_type', req.query.type);
    // Which storefront placed it. Filtered here rather than in the browser because the
    // query is capped at 300 rows — web orders are the rare kind, so client-side filtering
    // would search only the newest 300 and quietly miss most of them.
    if (req.query.source) query = query.eq('source', req.query.source);
    let { data, error } = await query;

    // orders.source only exists once sql/order_source.sql has been applied. Until then a
    // filter on it is a 42703 and the whole page 500s — falling back to the unfiltered
    // query keeps the Orders queue working, which matters far more than the filter.
    if (error && (error.code === '42703' || error.code === 'PGRST204' || /source/.test(error.message || ''))) {
      console.warn('[admin] orders.source is missing — run sql/order_source.sql. Ignoring the source filter.');
      let retry = db
        .from('orders')
        .select('*, order_items(*), order_status_events(id, status, note, created_by, created_at)')
        .order('created_at', { ascending: false })
        .limit(300);
      if (!req.query.includeUnpaid) retry = retry.neq('status', 'pending_payment');
      if (req.query.status) retry = retry.eq('status', req.query.status);
      if (req.query.type) retry = retry.eq('item_type', req.query.type);
      ({ data, error } = await retry);
    }
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  // Statuses an admin may set, in fulfilment order. 'pending_payment' is deliberately NOT
  // here — that state is owned by the payment flow in src/orderRoutes.js, and an admin
  // pushing an order back into it would make a paid order look unpaid.
  const ADMIN_SETTABLE_STATUSES = [
    'placed', 'confirmed', 'packed', 'shipped', 'out_for_delivery', 'completed', 'cancelled',
  ];

  // What the customer is told when their order moves. Only the states worth interrupting
  // someone for — 'confirmed' and 'packed' are internal steps they can see in the app.
  const STATUS_PUSH = {
    shipped: { title: 'Your order has shipped!', body: (o) => `${o.item_title} is on its way.` },
    out_for_delivery: { title: 'Out for delivery', body: (o) => `${o.item_title} arrives today.` },
    completed: { title: 'Order delivered', body: (o) => `${o.item_title} has been delivered. Enjoy!` },
    cancelled: { title: 'Order cancelled', body: (o) => `Your order for ${o.item_title} was cancelled.` },
  };

  app.patch('/api/admin/orders/:id', requireAdmin, h(async (req, res) => {
    const allowed = ['status', 'payment_status', 'report_content'];
    const body = {};
    for (const k of allowed) if (k in (req.body || {})) body[k] = req.body[k];

    // The status column now carries a CHECK constraint (sql/remedy_commerce_schema.sql).
    // Rejecting the value here means a typo'd status returns a readable message instead of
    // a raw Postgres constraint error surfacing in the admin UI.
    if ('status' in body && !ADMIN_SETTABLE_STATUSES.includes(body.status)) {
      return res.status(400).json({
        success: false,
        message: `status must be one of: ${ADMIN_SETTABLE_STATUSES.join(', ')}`,
      });
    }

    // Writing the finished report content IS the delivery action for life_report orders.
    const isDelivering = 'report_content' in body && body.report_content;
    if (isDelivering) {
      body.delivered_at = new Date().toISOString();
      body.status = 'completed';
    }
    if (body.status === 'cancelled') body.cancelled_at = new Date().toISOString();

    // Read the previous status first: the whole point of the history table is knowing what
    // changed, and an admin re-selecting the current value shouldn't log a phantom event.
    const { data: before } = await db.from('orders')
      .select('status, payment_status').eq('id', req.params.id).single();

    // A cancelled order is terminal. Reviving one would put an order the customer was
    // already REFUNDED for back into the fulfilment queue — i.e. ship goods nobody paid
    // for. Enforced here rather than only by hiding the dropdown, because the UI is never
    // the enforcement point (same reasoning as the per-category ordering gate).
    if (before?.status === 'cancelled' && body.status && body.status !== 'cancelled') {
      return res.status(409).json({
        success: false,
        code: 'ORDER_CANCELLED',
        message: 'This order was cancelled'
          + (before.payment_status === 'refunded' ? ' and refunded' : '')
          + '. Reviving it would mark a refunded order as fulfillable — place a new order instead.',
      });
    }

    // Same reasoning for payment_status: an admin must not flip a refunded order back to
    // paid, which would make a refund look like revenue.
    if (before?.payment_status === 'refunded' && body.payment_status && body.payment_status !== 'refunded') {
      return res.status(409).json({
        success: false,
        code: 'ALREADY_REFUNDED',
        message: 'This order has already been refunded; its payment status cannot be changed.',
      });
    }

    const { data, error } = await db.from('orders').update(body).eq('id', req.params.id).select().single();
    if (error) throw error;

    // An admin cancelling a PAID order must refund it. Without this, choosing "cancelled"
    // from the dropdown left the customer out of pocket with no trace — only the
    // customer-facing POST /api/orders/:id/cancel ever refunded.
    //
    // The idempotency key is deliberately IDENTICAL to the one that endpoint uses
    // (`order-refund:<id>`), so whichever path runs first wins and the other becomes a
    // no-op: a customer cancelling and an admin cancelling the same order cannot both
    // refund it. Razorpay-paid orders can't be refunded through our own ledger, so they are
    // flagged for manual processing instead, matching the customer path.
    if (body.status === 'cancelled' && before?.status !== 'cancelled'
        && data.payment_status === 'paid' && data.customer_id) {
      const amount = Number(data.grand_total ?? data.total) || 0;
      if (amount > 0 && data.payment_method === 'wallet') {
        try {
          await wallet.adjustCustomerWallet(data.customer_id, amount, {
            description: `Refund for admin-cancelled remedy order ${data.id}`,
            idempotencyKey: `order-refund:${data.id}`,
          });
          await db.from('orders').update({ payment_status: 'refunded' }).eq('id', data.id);
          data.payment_status = 'refunded';
          try {
            await wallet.adjustAdminWallet(-amount, {
              description: `Refund: admin-cancelled remedy order ${data.id}`,
              customerId: data.customer_id,
              idempotencyKey: `order-refund:${data.id}:admin`,
            });
          } catch (e) {
            console.error(`[orders] admin ledger reversal failed for ${data.id}:`, e.message);
          }
        } catch (e) {
          // Surfaced, not swallowed: an admin who thinks they cancelled-and-refunded but
          // didn't is exactly the situation that produces an angry customer.
          console.error(`[orders] REFUND FAILED for admin-cancelled ${data.id}:`, e.message);
          return res.status(500).json({
            success: false,
            code: 'REFUND_FAILED',
            message: 'The order was cancelled but the refund did not go through. Refund manually before telling the customer.',
          });
        }
      } else if (amount > 0) {
        await db.from('orders').update({ payment_status: 'refund_pending' }).eq('id', data.id);
        data.payment_status = 'refund_pending';
      }
    }

    // Astrologer referral commission is paid on DELIVERY, not at checkout — so a
    // cancelled or refunded order never needs a clawback. Idempotent twice over
    // (commission_paid_at plus wallet idempotency keys), so an admin re-selecting
    // 'completed' cannot pay twice. Never throws: the delivery must still record even
    // if a payout fails, and the lines stay unpaid so it can be retried.
    if (body.status === 'completed' && before?.status !== 'completed') {
      const payout = await payoutOrderCommissions(db, data.id);
      if (payout.total > 0) {
        console.log(`[orders] paid ₹${payout.total} referral commission on ${data.id} to ${payout.astrologers} astrologer(s)`);
      }
      if (payout.error) {
        console.error(`[orders] commission payout incomplete for ${data.id}: ${payout.error}`);
      }
      data.commissionPayout = payout;
    }

    // Status history — orders.status is a single mutable column, so without this row a
    // status change leaves no record of when it happened or who made it.
    if (body.status && before && body.status !== before.status) {
      await db.from('order_status_events').insert([{
        order_id: data.id,
        status: body.status,
        note: req.body?.note || null,
        created_by: req.admin?.email || 'admin',
      }]).then(({ error: e }) => {
        if (e) console.error('[orders] status event insert failed:', e.message);
      });
    }

    // Push, on the states a customer actually wants to hear about.
    if (data.customer_id) {
      const { data: cust } = await db.from('customers').select('fcm_token').eq('id', data.customer_id).single();

      // WHAT TO SAY, DECIDED ONCE. The push text and the in-app text used to be two
      // separate literals; deciding here means they cannot drift, and it is what
      // lets the record be written whether or not a push went out.
      let msg = null;
      if (isDelivering) {
        msg = {
          type: 'report_delivered',
          title: 'Your report is ready!',
          body: `Your ${data.item_title} report has been delivered — open the app to view it.`,
          extra: { orderId: data.id },
        };
      } else if (body.status && before && body.status !== before.status && STATUS_PUSH[body.status]) {
        const tmpl = STATUS_PUSH[body.status];
        msg = {
          type: 'order_update',
          title: tmpl.title,
          body: tmpl.body(data),
          extra: { orderId: data.id, status: body.status },
        };
      }

      if (msg) {
        if (cust?.fcm_token) {
          sendPush(cust.fcm_token, {
            title: msg.title,
            body: msg.body,
            data: { type: msg.type, ...msg.extra },
          }).catch((e) => console.error('[orders] push error:', e.message));
        }
  // Written OUTSIDE the `has a token` guard on purpose: the in-app list is the
  // DURABLE record and the push is only the alert. Of 4,890 customers, 289 can
  // receive a push — gating the record on the token would leave the other 94%
  // with no trace of the thing at all, which is the population this exists for.
        recordInAppAsync({
          type: msg.type,
          customerId: data.customer_id,
          title: msg.title,
          body: msg.body,
          data: msg.extra,
        });
      }
    }

    return res.json({ success: true, data });
  }));

  // ── Reviews (moderate: list / edit / hide / delete) ───────────────────────
  // Recomputes an astrologer's cached average + count from non-hidden reviews.
  async function recompute(astrologerId) {
    if (!astrologerId) return;
    const { data: rows } = await db
      .from('reviews').select('rating').eq('astrologer_id', astrologerId).eq('is_hidden', false);
    const list = rows || [];
    const total = list.length;
    const avg = total
      ? Math.round((list.reduce((s, r) => s + (Number(r.rating) || 0), 0) / total) * 10) / 10
      : 0;
    await db.from('astrologers').update({ average_rating: avg, total_reviews: total }).eq('id', astrologerId);
  }

  // Validation shared by the review routes. The DB enforces rating BETWEEN 1
  // AND 5 on an int column, so a 4.5 or "abc" would otherwise surface as a 500.
  const validRating = (v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 5;
  const isUuidLike = (v) => typeof v === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const cleanName = (v, max = 60) => String(v == null ? '' : v).trim().slice(0, max) || 'Customer';
  const cleanComment = (v) => String(v == null ? '' : v).trim().slice(0, 2000);

  app.get('/api/admin/reviews', requireAdmin, h(async (req, res) => {
    // Paged, not .limit(500): the admin can now add any number of reviews, and a
    // fixed cap would make the oldest ones silently impossible to find or hide.
    const { rows } = await pagedSelect(
      () => db.from('reviews').select('*').order('created_at', { ascending: false }).order('id'),
      { hardLimit: 20000 },
    );
    const astroIds = [...new Set(rows.map((r) => r.astrologer_id).filter(Boolean))];
    const custIds = [...new Set(rows.map((r) => r.customer_id).filter(Boolean))];
    const astroNames = {}, custInfo = {};
    for (const chunk of chunkIds(astroIds)) {
      const { data: a } = await db.from('astrologers').select('id, first_name, last_name').in('id', chunk);
      (a || []).forEach((x) => { astroNames[x.id] = `${x.first_name || ''} ${x.last_name || ''}`.trim() || 'Astrologer'; });
    }
    for (const chunk of chunkIds(custIds)) {
      const { data: c } = await db.from('customers').select('id, name, mobile').in('id', chunk);
      (c || []).forEach((x) => { custInfo[x.id] = { name: x.name || 'Customer', mobile: x.mobile || '' }; });
    }
    return res.json({
      success: true,
      data: rows.map((r) => ({
        ...r,
        astrologerName: astroNames[r.astrologer_id] || '—',
        // Real customer review -> their account name. Admin-added review (no
        // customer_id) -> whatever display name the admin gave it.
        customerName: custInfo[r.customer_id]?.name || r.author_name || 'Customer',
        customerMobile: custInfo[r.customer_id]?.mobile || '',
      })),
    });
  }));

  // Admin adds a brand-new review for an astrologer — no real customer or
  // completed session required. Any number of these can exist per astrologer.
  app.post('/api/admin/reviews', requireAdmin, h(async (req, res) => {
    const { astrologerId, rating, comment, authorName, isHidden } = req.body || {};
    if (!isUuidLike(astrologerId)) return res.status(400).json({ success: false, message: 'Please choose an astrologer' });
    if (!validRating(rating)) {
      return res.status(400).json({ success: false, message: 'rating must be a whole number from 1 to 5' });
    }
    const { data: astro } = await db.from('astrologers').select('id').eq('id', astrologerId).maybeSingle();
    if (!astro) return res.status(404).json({ success: false, message: 'Astrologer not found' });
    const { data, error } = await db
      .from('reviews')
      .insert([{
        astrologer_id: astrologerId,
        customer_id: null,
        rating: Number(rating),
        comment: cleanComment(comment),
        author_name: cleanName(authorName),
        is_admin_added: true,
        is_hidden: isHidden === true,
      }])
      .select().single();
    if (error) throw error;
    await recompute(astrologerId);
    return res.json({ success: true, data });
  }));

  // Edit any review (real or admin-added): rating, comment, admin's internal note,
  // admin's public reply, visibility, and — for an admin-added review only — its
  // display name. Deliberately no DELETE route: a review is hidden, never removed.
  app.patch('/api/admin/reviews/:id', requireAdmin, h(async (req, res) => {
    if (!isUuidLike(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid review id' });
    const b = req.body || {};
    const { data: existing } = await db.from('reviews').select('id, customer_id').eq('id', req.params.id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, message: 'Review not found' });
    const body = { updated_at: new Date().toISOString() };
    if ('rating' in b) {
      if (!validRating(b.rating)) return res.status(400).json({ success: false, message: 'rating must be a whole number from 1 to 5' });
      body.rating = Number(b.rating);
    }
    if ('is_hidden' in b) body.is_hidden = b.is_hidden === true;
    if ('comment' in b) body.comment = cleanComment(b.comment);
    if ('admin_note' in b) body.admin_note = String(b.admin_note ?? '');
    if ('admin_reply' in b) body.admin_reply = String(b.admin_reply ?? '');
    // A real customer's review keeps their account name; only an admin-added
    // review has a display name to change.
    if ('author_name' in b && !existing.customer_id) body.author_name = cleanName(b.author_name);
    const { data, error } = await db.from('reviews').update(body).eq('id', req.params.id).select().single();
    if (error) throw error;
    await recompute(data.astrologer_id);
    return res.json({ success: true, data });
  }));

  // ── Platform reviews (about the Astrowani app itself, not any astrologer) ──
  // Fully admin-authored: name, photo, rating and comment are all editable, and
  // the admin can add or delete entries freely — there is no real customer
  // behind a row here, so there is nothing to protect by refusing delete.
  app.get('/api/admin/platform-reviews', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('platform_reviews').select('*')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });
    if (error) throw error;
    return res.json({ success: true, data: data || [] });
  }));

  const cleanPhoto = (v) => {
    const u = String(v == null ? '' : v).trim();
    return /^https?:\/\//i.test(u) ? u : null; // only web images; no data:/javascript: URLs
  };

  app.post('/api/admin/platform-reviews', requireAdmin, h(async (req, res) => {
    const { customerName, customerPhoto, rating, comment, isHidden, sortOrder } = req.body || {};
    if (!validRating(rating)) {
      return res.status(400).json({ success: false, message: 'rating must be a whole number from 1 to 5' });
    }
    const { data, error } = await db
      .from('platform_reviews')
      .insert([{
        customer_name: cleanName(customerName),
        customer_photo: cleanPhoto(customerPhoto),
        rating: Number(rating),
        comment: cleanComment(comment),
        is_hidden: isHidden === true,
        sort_order: Math.trunc(Number(sortOrder)) || 0,
      }])
      .select().single();
    if (error) throw error;
    return res.json({ success: true, data });
  }));

  app.patch('/api/admin/platform-reviews/:id', requireAdmin, h(async (req, res) => {
    if (!isUuidLike(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid review id' });
    const b = req.body || {};
    const body = { updated_at: new Date().toISOString() };
    if ('rating' in b) {
      if (!validRating(b.rating)) return res.status(400).json({ success: false, message: 'rating must be a whole number from 1 to 5' });
      body.rating = Number(b.rating);
    }
    if ('customer_name' in b) body.customer_name = cleanName(b.customer_name);
    if ('customer_photo' in b) body.customer_photo = cleanPhoto(b.customer_photo);
    if ('comment' in b) body.comment = cleanComment(b.comment);
    if ('is_hidden' in b) body.is_hidden = b.is_hidden === true;
    if ('sort_order' in b) body.sort_order = Math.trunc(Number(b.sort_order)) || 0;
    const { data, error } = await db.from('platform_reviews').update(body).eq('id', req.params.id).select().maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Review not found' });
    return res.json({ success: true, data });
  }));

  app.delete('/api/admin/platform-reviews/:id', requireAdmin, h(async (req, res) => {
    if (!isUuidLike(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid review id' });
    const { error } = await db.from('platform_reviews').delete().eq('id', req.params.id);
    if (error) throw error;
    return res.json({ success: true });
  }));

  // ── App settings (key/value) ──────────────────────────────────────────────
  // Returns all settings as a flat { key: value } object.
  app.get('/api/admin/settings', requireAdmin, h(async (req, res) => {
    const { data, error } = await db.from('app_settings').select('key, value');
    if (error) throw error;
    const settings = {};
    (data || []).forEach((r) => { settings[r.key] = r.value; });
    return res.json({ success: true, settings });
  }));

  // Upsert a single setting: body { key, value }.
  // ── Audience targeting ──────────────────────────────────────────────────────
  // Which welcome offers each acquisition segment still gets. The rules themselves are
  // written through the generic PATCH /api/admin/settings below (key `audience_rules`);
  // these two routes exist for reading the current shape and, more importantly, for
  // showing an admin what a rule would actually DO before they save it.

  app.get('/api/admin/audience/rules', requireAdmin, h(async (req, res) => {
    const rules = await audienceRules.loadRules();
    return res.json({
      success: true,
      key: audienceRules.SETTINGS_KEY,
      features: audienceRules.FEATURES,
      defaultSegments: audienceRules.DEFAULT_SEGMENTS,
      // A stored config with no segments at all is the un-configured state, not a
      // broken one — hand the admin page the defaults to start from.
      rules: rules.segments.length ? rules : { segments: audienceRules.DEFAULT_SEGMENTS, features: rules.features },
    });
  }));

  /**
   * How many CURRENT customers a candidate rule set would allow and block.
   *
   * This is the guard rail. The owner's hard requirement is that the existing customer
   * base is never touched by accident, and every one of them has acquisition_source
   * NULL — so a careless `only:` rule would silently cut off everybody. The admin page
   * calls this on every edit and refuses to save without showing the numbers.
   *
   * Counts from the live customers table, paged (PostgREST caps a plain select at 1000
   * rows and does NOT error — at 684 signups in the last 30 days this table crosses
   * that line imminently, so a plain .select() here would quietly under-report).
   */
  app.post('/api/admin/audience/preview', requireAdmin, h(async (req, res) => {
    const candidate = audienceRules.normalizeRules(req.body?.rules);

    const { rows, truncated } = await pagedSelect(() => db
      .from('customers')
      .select('id, mobile, acquisition_source, acquisition_raw')
      .order('id'));

    // Soft-removed accounts carry a 'deleted:' phone tag and are not a real audience.
    const live = rows.filter((c) => !String(c.mobile || '').startsWith('deleted:'));

    const bySegment = new Map();
    const blocked = {};
    for (const f of audienceRules.FEATURES) blocked[f] = 0;

    for (const c of live) {
      const { segment, features } = audienceRules.decideWith(candidate, c.acquisition_source, c.acquisition_raw);
      bySegment.set(segment, (bySegment.get(segment) || 0) + 1);
      for (const f of audienceRules.FEATURES) if (features[f] === false) blocked[f] += 1;
    }

    const labels = new Map(candidate.segments.map((seg) => [seg.id, seg.label]));
    return res.json({
      success: true,
      totalCustomers: live.length,
      truncated,
      blocked,
      segments: [...bySegment.entries()]
        .map(([id, count]) => ({ id, label: labels.get(id) || id, count }))
        .sort((a, b) => b.count - a.count),
    });
  }));

  // ── The blog agent's switch ────────────────────────────────────────────────
  //
  // The agent writes three articles a day to a live site with nobody reading
  // first, so the only thing standing between "installed" and "publishing" is
  // this one flag. It had no admin control at all: the only way to flip it was
  // editing app_settings by hand or SSHing to the VPS and running the CLI.
  //
  // THE TIMERS ARE ALREADY ARMED (installed 2026-10-29, 03:30 / 09:30 / 17:30
  // IST). They fire regardless and exit immediately while this is false, so
  // turning the agent on really is just this switch — and turning it off stops
  // the next article without touching the server.
  //
  // The generic PATCH /api/admin/settings could write this key, but it stores
  // String(value) and would happily save "[object Object]" or a half-typed blob
  // into the one setting that decides whether a bot publishes to a live site.
  // This route writes a known-good shape instead.
  app.get('/api/admin/blog-agent', requireAdmin, h(async (req, res) => {
    const { data, error } = await db
      .from('app_settings')
      .select('value')
      .eq('key', 'blog_agent_config')
      .maybeSingle();
    if (error) throw error;

    let cfg = {};
    try { cfg = data && data.value ? JSON.parse(data.value) : {}; } catch (_) { cfg = {}; }

    // Recent runs, so the page can show whether it is actually working rather
    // than only whether it is switched on. A quiet agent and a broken one look
    // identical without this.
    let runs = [];
    try {
      const r = await db
        .from('blog_agent_runs')
        .select('started_at, status, topic_title, slug, word_count, error')
        .order('started_at', { ascending: false })
        .limit(10);
      runs = r.data || [];
    } catch (_) { /* ledger unreadable — report the switch anyway */ }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const publishedToday = runs.filter((x) => x.status === 'published' && x.started_at > since).length;

    return res.json({
      success: true,
      enabled: cfg.enabled === true,
      config: cfg,
      publishedLast24h: publishedToday,
      runs,
    });
  }));

  app.patch('/api/admin/blog-agent', requireAdmin, h(async (req, res) => {
    const { enabled } = req.body || {};
    // Only a real boolean. A missing or stringy value must not be read as "on"
    // for the flag that starts a publishing bot.
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: 'enabled must be true or false' });
    }

    const { data } = await db
      .from('app_settings')
      .select('value')
      .eq('key', 'blog_agent_config')
      .maybeSingle();
    let cfg = {};
    try { cfg = data && data.value ? JSON.parse(data.value) : {}; } catch (_) { cfg = {}; }

    // Merge, never replace: the row also carries articlesPerRun, maxPerDay and
    // the quality limits, and a replace here would silently reset them to the
    // code defaults.
    const next = { ...cfg, enabled };
    const { error } = await db
      .from('app_settings')
      .upsert(
        { key: 'blog_agent_config', value: JSON.stringify(next), updated_at: new Date().toISOString() },
        { onConflict: 'key' },
      );
    if (error) throw error;

    return res.json({ success: true, enabled, config: next });
  }));

  app.patch('/api/admin/settings', requireAdmin, h(async (req, res) => {
    const { key, value } = req.body || {};
    if (!key) return res.status(400).json({ success: false, message: 'key required' });
    const stored = key === ANALYTICS_EXCLUDED_KEY ? JSON.stringify(parseExcludedIds(value)) : String(value);
    const { error } = await db
      .from('app_settings')
      .upsert({ key, value: stored, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
    // Settings read through contentCache (e.g. live_aarti_youtube_url via
    // GET /api/live-aarti) would otherwise only pick up an edit after the TTL
    // expires — drop it so admin changes reflect immediately. No-op for
    // settings nothing has cached (most of them read app_settings directly
    // at app launch instead, per the banner-interval/session-replay pattern).
    if (key === 'live_aarti_youtube_url') contentCache.invalidate('live-aarti:');
    if (key === 'remedy_unavailable_title' || key === 'remedy_unavailable_message') {
      contentCache.invalidate('remedy-unavailable-popup:');
    }
    // The update/review prompt configs are served through appPromptRoutes' own 60s
    // TtlCache. Dropping the entry makes an admin edit take effect on the next app
    // launch instead of up to a minute later — which matters most for switching a
    // wrongly-configured "force update" back OFF.
    if (key === APP_PROMPT_UPDATE_KEY || key === APP_PROMPT_REVIEW_KEY) {
      invalidateAppPromptCache(key);
    }
    // Same reasoning for the audience rules: an admin switching an offer back ON for a
    // segment should take effect on the next app launch, not up to a minute later.
    if (key === audienceRules.SETTINGS_KEY) audienceRules.invalidateAudienceCache();
    // The welcome promise grants an offer at sign-up, so an admin switching it off
    // must stop the very next signup getting one, not the ones in the next minute.
    if (key === welcomePromise.SETTINGS_KEY) welcomePromise.invalidateWelcomePromiseCache();
    // A recharge offer is money. An admin who switches one OFF because the numbers were
    // wrong must not keep paying it out for another half-minute while a cache expires.
    if (key === rechargeOffer.SETTINGS_KEY) rechargeOffer.invalidateCache();
    // The Analytics page's "count from" date is held in memory; reload it now so
    // the next refresh of the page already uses the new date.
    if (key === ANALYTICS_SINCE_KEY) await refreshAnalyticsSince();
    if (key === ANALYTICS_EXCLUDED_KEY) await refreshAnalyticsExclusions();
    return res.json({ success: true });
  }));

  // Shared by every Supabase-backed analytics route below — same date-range control
  // (preset buttons + custom From/To) as the PostHog-backed routes in postHogRoutes.js.
  // `from`/`to` (YYYY-MM-DD, inclusive) take priority; `days` (a rolling window ending
  // now) stays as a fallback for any caller that hasn't been updated.
  const ANALYTICS_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  // The start is never earlier than the admin's "count analytics from" date
  // (src/analyticsSince.js), so pre-launch test data drops out of every card.
  function resolveDateBounds(req, { defaultDays = 30, maxDays = 180 } = {}) {
    const { from, to } = req.query;
    if (ANALYTICS_ISO_DATE.test(from || '') && ANALYTICS_ISO_DATE.test(to || '')) {
      return { since: clampAnalyticsSince(`${from}T00:00:00.000Z`), until: `${to}T23:59:59.999Z` };
    }
    const days = Math.min(parseInt(req.query.days, 10) || defaultDays, maxDays);
    return { since: clampAnalyticsSince(new Date(Date.now() - days * 86400000).toISOString()), until: null };
  }

  // ── Analytics: revenue + session volume ─────────────────────────────────────
  // Sourced from Supabase directly, not PostHog — wallet_recharges/chat_sessions are the
  // accurate ground truth for money and session counts, whereas PostHog's business events
  // are a product-analytics proxy (and subject to the same test/production environment
  // split the PostHog-backed routes below use). No environment filtering needed here since
  // this data isn't tagged that way — this pass explicitly scopes the analytics rebuild to
  // real, unfaked money movement, and every wallet_recharges/chat_sessions row already IS
  // real (it only exists if a real payment or session happened) — there is no "test" row to
  // exclude here the way there is with product-analytics events from friends/family testers.
  app.get('/api/admin/analytics/revenue', requireAdmin, h(async (req, res) => {
    const { since, until } = resolveDateBounds(req, { defaultDays: 30 });
    // Paged — a plain .select() stops at 1000 rows and silently under-reports revenue.
    // See src/pagedSelect.js for why that failure mode is worse than an error.
    const { rows: data, truncated } = await pagedSelect(() => {
      let q = db.from('wallet_recharges').select('amount, paid_at, customer_id').eq('status', 'paid').gte('paid_at', since).order('paid_at', { ascending: true });
      if (until) q = q.lte('paid_at', until);
      return q;
    });

    const byDay = new Map();
    for (const row of withoutExcluded(data, 'customer_id')) {
      const day = (row.paid_at || '').slice(0, 10);
      if (!day) continue;
      byDay.set(day, (byDay.get(day) || 0) + Number(row.amount || 0));
    }
    const points = Array.from(byDay.entries())
      .map(([day, revenue]) => ({ day, revenue }))
      .sort((a, b) => a.day.localeCompare(b.day));
    const total = points.reduce((sum, p) => sum + p.revenue, 0);

    return res.json({ success: true, total, points, truncated });
  }));

  app.get('/api/admin/analytics/session-volume', requireAdmin, h(async (req, res) => {
    const { since, until } = resolveDateBounds(req, { defaultDays: 30 });
    // No duration_minutes column exists on chat_sessions — duration is derived from
    // ended_at - started_at (still-active sessions with no ended_at yet count toward
    // the session total for their day, just contribute 0 minutes until they finish).
    const { rows: data, truncated } = await pagedSelect(() => {
      let q = db.from('chat_sessions').select('call_type, started_at, ended_at, caller_id').not('started_at', 'is', null).gte('started_at', since).order('started_at', { ascending: true });
      if (until) q = q.lte('started_at', until);
      return q;
    });

    // Duration outliers are excluded from MINUTES (but still counted as sessions).
    //
    // Measured 2026-08-21: two rows accounted for 144,409 of 145,553 total minutes —
    // 99.2% of the reported figure from 1.8% of the rows. Both are the zombie sessions
    // from the data-layer audit (is_active = true with next_billing_at = NULL, so
    // sessionManager never billed or closed them); their ended_at was stamped ~50 days
    // after started_at when they were finally cleaned up. That is a bookkeeping
    // artifact, not talk time, and it made "Session Minutes" useless as a headline
    // number — the real average is about 10 minutes.
    //
    // Excluded rather than clamped, and reported separately rather than dropped
    // silently: a session that claims to run for days is a data-quality signal worth
    // seeing, not something to quietly round down.
    const MAX_PLAUSIBLE_SESSION_MINUTES = 12 * 60;
    let implausibleSessions = 0;
    let implausibleMinutes = 0;

    const byDay = new Map();
    for (const row of withoutExcluded(data, 'caller_id')) {
      const day = (row.started_at || '').slice(0, 10);
      if (!day) continue;
      if (!byDay.has(day)) byDay.set(day, { day, sessions: 0, minutes: 0 });
      const entry = byDay.get(day);
      entry.sessions += 1;
      if (row.ended_at) {
        const mins = Math.max(0, (new Date(row.ended_at) - new Date(row.started_at)) / 60000);
        if (mins > MAX_PLAUSIBLE_SESSION_MINUTES) {
          implausibleSessions += 1;
          implausibleMinutes += mins;
        } else {
          entry.minutes += mins;
        }
      }
    }
    const points = Array.from(byDay.values())
      .map((p) => ({ ...p, minutes: Math.round(p.minutes) }))
      .sort((a, b) => a.day.localeCompare(b.day));
    const totalSessions = points.reduce((sum, p) => sum + p.sessions, 0);
    const totalMinutes = points.reduce((sum, p) => sum + p.minutes, 0);

    return res.json({
      success: true,
      totalSessions,
      totalMinutes,
      points,
      truncated,
      implausibleSessions,
      implausibleMinutes: Math.round(implausibleMinutes),
      maxPlausibleMinutes: MAX_PLAUSIBLE_SESSION_MINUTES,
    });
  }));

  // ── Revenue by service type (chat / call / video) ──────────────────────────
  // Joined in JS, not a Postgres join — wallet_transactions.session_id has no declared
  // FK to chat_sessions.id (see the "Data-layer audit" notes on the original core
  // tables), so PostgREST embedding isn't available; two queries + a JS Map is simple
  // and correct at this scale. Only debit rows tied to a real session count as service
  // revenue — this deliberately excludes wallet top-ups, admin adjustments, gifts, and
  // the historical drift-reconciliation rows (none of those have a session_id), so this
  // is a clean measure of "money customers actually spent talking to an astrologer."
  // 'audio' and 'voice' are the same thing (a pre-existing inconsistency in what
  // different call sites write to chat_sessions.call_type — see CLAUDE.md subsystem T)
  // and are merged into one 'call' bucket here.
  app.get('/api/admin/analytics/revenue-by-type', requireAdmin, h(async (req, res) => {
    const { since, until } = resolveDateBounds(req, { defaultDays: 30 });

    // This is the route the 1000-row cap bites first — wallet_transactions gets one
    // row per billed minute, so ~4 rows per session.
    const { rows: txnRows, truncated } = await pagedSelect(() => {
      let q = db.from('wallet_transactions').select('amount, session_id, user_id').eq('type', 'debit').not('session_id', 'is', null).gte('created_at', since).order('created_at', { ascending: true });
      if (until) q = q.lte('created_at', until);
      return q;
    });

    const txns = withoutExcluded(txnRows, 'user_id');
    const sessionIds = [...new Set(txns.map((t) => t.session_id))];
    if (sessionIds.length === 0) return res.json({ success: true, chat: 0, call: 0, video: 0, total: 0, truncated });

    // Chunked: a single .in() with thousands of UUIDs builds a query string large
    // enough to 414 before it ever hits a row cap. See chunkIds() for the sizing.
    const typeById = new Map();
    for (const chunk of chunkIds(sessionIds)) {
      const { data: sessions, error: sessErr } = await db
        .from('chat_sessions')
        .select('id, call_type')
        .in('id', chunk);
      if (sessErr) throw sessErr;
      for (const s of sessions || []) typeById.set(s.id, s.call_type);
    }
    const totals = { chat: 0, call: 0, video: 0 };
    for (const t of txns || []) {
      const rawType = typeById.get(t.session_id);
      const bucket = rawType === 'video' ? 'video' : rawType === 'chat' ? 'chat' : (rawType === 'audio' || rawType === 'voice') ? 'call' : null;
      if (bucket) totals[bucket] += Number(t.amount || 0);
    }
    const total = totals.chat + totals.call + totals.video;
    return res.json({ success: true, ...totals, total, truncated });
  }));

  // ── Payment funnel: recharge started → actually paid ────────────────────────
  // Every failed/abandoned Razorpay checkout is invisible without this — a customer
  // who taps "Add Money", picks an amount, and then the payment fails or they back out
  // never shows up anywhere else in the admin dashboard.
  app.get('/api/admin/analytics/payment-funnel', requireAdmin, h(async (req, res) => {
    const { since, until } = resolveDateBounds(req, { defaultDays: 30 });
    const { rows: data, truncated } = await pagedSelect(() => {
      let q = db.from('wallet_recharges').select('status, created_at, customer_id').gte('created_at', since).order('created_at', { ascending: true });
      if (until) q = q.lte('created_at', until);
      return q;
    });

    const counts = { created: 0, paid: 0, failed: 0 };
    const kept = withoutExcluded(data, 'customer_id');
    for (const row of kept) {
      if (row.status in counts) counts[row.status] += 1;
    }
    return res.json({ success: true, ...counts, total: kept.length, truncated });
  }));

  // ── New vs. returning customer revenue split ────────────────────────────────
  // "New" = this is the customer's first EVER paid recharge (their whole history is
  // checked, not just the requested window) — a repeat customer whose latest recharge
  // happens to fall in this window is still "returning", which is the point: this
  // answers "is revenue coming from people who keep coming back, or a constant churn
  // of first-timers."
  app.get('/api/admin/analytics/customer-revenue-split', requireAdmin, h(async (req, res) => {
    const { since, until } = resolveDateBounds(req, { defaultDays: 30 });

    // Deliberately fetches the customer's FULL history (no date filter on the query
    // itself) — "first ever" has to be checked against everything, not just this
    // window — then filters to the requested window in JS below.
    // Paged, and this is the one that degrades PERMANENTLY rather than per-window:
    // it has no date filter by design, so it grows with the business forever. Without
    // paging, every customer past the first ~1000 paid recharges would be classified
    // "new" on a repeat purchase, inverting the exact signal this card exists to show.
    const { rows: splitRows, truncated } = await pagedSelect(() => db
      .from('wallet_recharges')
      .select('customer_id, amount, paid_at')
      .eq('status', 'paid')
      .not('paid_at', 'is', null)
      .order('paid_at', { ascending: true }));
    const data = withoutExcluded(splitRows, 'customer_id');

    const firstPaidAt = new Map();
    for (const row of data || []) {
      if (!firstPaidAt.has(row.customer_id)) firstPaidAt.set(row.customer_id, row.paid_at);
    }

    let newRevenue = 0, returningRevenue = 0, newCount = 0, returningCount = 0;
    for (const row of data || []) {
      if (row.paid_at < since || (until && row.paid_at > until)) continue; // outside the requested window
      const isFirstEver = firstPaidAt.get(row.customer_id) === row.paid_at;
      if (isFirstEver) { newRevenue += Number(row.amount || 0); newCount += 1; }
      else { returningRevenue += Number(row.amount || 0); returningCount += 1; }
    }

    return res.json({
      success: true,
      new: { revenue: newRevenue, count: newCount },
      returning: { revenue: returningRevenue, count: returningCount },
      truncated,
    });
  }));

  // ── Why call/chat attempts didn't connect ───────────────────────────────────
  // The PostHog funnel (call_initiated → call_connected) gives ONE conversion rate
  // and no cause. That tells you there's a problem and nothing about which problem —
  // "the astrologer was busy", "nobody picked up", "the astrologer rejected it" and
  // "the customer changed their mind" are four completely different things to fix.
  //
  // No new instrumentation is needed for this: call_requests.status and
  // chat_requests.status have recorded the outcome of every attempt all along
  // (pending / accepted / rejected / cancelled / missed). Reading Postgres rather
  // than events also makes this exact rather than a sampled proxy, and it works
  // retroactively over data already collected.
  //
  // 'audio' and 'voice' are the same thing in call_type (a pre-existing
  // inconsistency across the five call-initiation sites) and merge into one bucket.
  const REQUEST_OUTCOMES = ['accepted', 'rejected', 'missed', 'cancelled', 'pending'];

  function blankOutcomes() {
    return REQUEST_OUTCOMES.reduce((acc, k) => { acc[k] = 0; return acc; }, { other: 0, total: 0 });
  }

  function tallyOutcome(bucket, status) {
    const key = REQUEST_OUTCOMES.includes(status) ? status : 'other';
    bucket[key] += 1;
    bucket.total += 1;
  }

  app.get('/api/admin/analytics/request-outcomes', requireAdmin, h(async (req, res) => {
    const { since, until } = resolveDateBounds(req, { defaultDays: 30 });

    const [{ rows: callRows }, { rows: chatRows }] = await Promise.all([
      pagedSelect(() => {
        let q = db.from('call_requests').select('status, call_type, created_at, customer_id').gte('created_at', since).order('created_at', { ascending: true });
        if (until) q = q.lte('created_at', until);
        return q;
      }),
      pagedSelect(() => {
        let q = db.from('chat_requests').select('status, created_at, caller_id').gte('created_at', since).order('created_at', { ascending: true });
        if (until) q = q.lte('created_at', until);
        return q;
      }),
    ]);

    const calls = withoutExcluded(callRows, 'customer_id');
    const chats = withoutExcluded(chatRows, 'caller_id');

    const audio = blankOutcomes();
    const video = blankOutcomes();
    const chat = blankOutcomes();
    for (const r of calls) {
      const t = r.call_type === 'video' ? video : audio; // audio | voice | null → audio
      tallyOutcome(t, r.status);
    }
    for (const r of chats) tallyOutcome(chat, r.status);

    const combined = blankOutcomes();
    for (const b of [audio, video, chat]) {
      for (const k of [...REQUEST_OUTCOMES, 'other', 'total']) combined[k] += b[k];
    }

    return res.json({ success: true, audio, video, chat, combined });
  }));

  // ── Per-astrologer performance ──────────────────────────────────────────────
  // On a two-sided marketplace this is the supply-side question that matters most,
  // and nothing in the dashboard answered it: an astrologer who rejects or misses
  // most of their requests was previously indistinguishable from one who accepts
  // everything. Both cost you demand; only one is worth promoting on the home screen.
  //
  // Sourced entirely from Postgres (requests, sessions, billing rows, cached rating)
  // rather than from events, so the numbers are exact and cover history that predates
  // any analytics instrumentation.
  app.get('/api/admin/analytics/astrologer-performance', requireAdmin, h(async (req, res) => {
    const { since, until } = resolveDateBounds(req, { defaultDays: 30 });
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

    const [{ rows: callRows }, { rows: chatRows }, { rows: sessionRows }] = await Promise.all([
      pagedSelect(() => {
        let q = db.from('call_requests').select('astrologer_id, status, created_at, customer_id').gte('created_at', since).order('created_at', { ascending: true });
        if (until) q = q.lte('created_at', until);
        return q;
      }),
      pagedSelect(() => {
        let q = db.from('chat_requests').select('receiver_id, status, created_at, caller_id').gte('created_at', since).order('created_at', { ascending: true });
        if (until) q = q.lte('created_at', until);
        return q;
      }),
      pagedSelect(() => {
        let q = db.from('chat_sessions').select('id, vendor_id, caller_id, started_at, ended_at').not('started_at', 'is', null).gte('started_at', since).order('started_at', { ascending: true });
        if (until) q = q.lte('started_at', until);
        return q;
      }),
    ]);

    const calls = withoutExcluded(callRows, 'customer_id');
    const chats = withoutExcluded(chatRows, 'caller_id');
    const sessions = withoutExcluded(sessionRows, 'caller_id');

    // Revenue per astrologer: billing rows carry no vendor_id, so map session → vendor.
    // A session dropped above maps to no vendor, so its billing rows drop out too.
    const vendorBySession = new Map(sessions.map((s) => [s.id, s.vendor_id]));
    const { rows: txns } = await pagedSelect(() => {
      let q = db.from('wallet_transactions').select('amount, session_id').eq('type', 'debit').not('session_id', 'is', null).gte('created_at', since).order('created_at', { ascending: true });
      if (until) q = q.lte('created_at', until);
      return q;
    });

    const byAstro = new Map();
    const ensure = (id) => {
      if (!id) return null;
      if (!byAstro.has(id)) {
        byAstro.set(id, {
          astrologerId: id, name: '', badge: null, rating: 0, totalReviews: 0,
          requests: 0, accepted: 0, rejected: 0, missed: 0, cancelled: 0,
          sessions: 0, minutes: 0, revenue: 0,
          customers: new Set(), repeatCustomers: 0,
        });
      }
      return byAstro.get(id);
    };

    const countRequest = (id, status) => {
      const row = ensure(id);
      if (!row) return;
      row.requests += 1;
      if (status === 'accepted') row.accepted += 1;
      else if (status === 'rejected') row.rejected += 1;
      else if (status === 'missed') row.missed += 1;
      else if (status === 'cancelled') row.cancelled += 1;
    };
    for (const r of calls) countRequest(r.astrologer_id, r.status);
    for (const r of chats) countRequest(r.receiver_id, r.status);

    // Sessions per customer per astrologer, to derive the repeat rate below.
    const sessionsPerPair = new Map();
    for (const s of sessions) {
      const row = ensure(s.vendor_id);
      if (!row) continue;
      row.sessions += 1;
      if (s.ended_at) {
        // Same outlier exclusion as /session-volume — a couple of never-closed zombie
        // sessions would otherwise dominate one astrologer's minutes entirely.
        const mins = Math.max(0, (new Date(s.ended_at) - new Date(s.started_at)) / 60000);
        if (mins <= 12 * 60) row.minutes += mins;
      }
      if (s.caller_id) {
        row.customers.add(s.caller_id);
        const key = `${s.vendor_id}|${s.caller_id}`;
        sessionsPerPair.set(key, (sessionsPerPair.get(key) || 0) + 1);
      }
    }
    for (const [key, n] of sessionsPerPair) {
      if (n > 1) {
        const row = byAstro.get(key.split('|')[0]);
        if (row) row.repeatCustomers += 1;
      }
    }

    for (const t of txns) {
      const vendorId = vendorBySession.get(t.session_id);
      const row = vendorId ? byAstro.get(vendorId) : null;
      if (row) row.revenue += Number(t.amount || 0);
    }

    // Names + cached rating, chunked so a large astrologer set can't build an
    // oversized `in.(...)` query string.
    const ids = [...byAstro.keys()];
    for (const chunk of chunkIds(ids)) {
      const { data, error } = await db
        .from('astrologers')
        .select('id, first_name, last_name, badge, average_rating, total_reviews')
        .in('id', chunk);
      if (error) throw error;
      for (const a of data || []) {
        const row = byAstro.get(a.id);
        if (!row) continue;
        row.name = `${a.first_name || ''} ${a.last_name || ''}`.trim() || '(unnamed)';
        row.badge = a.badge || null;
        row.rating = Number(a.average_rating) || 0;
        row.totalReviews = Number(a.total_reviews) || 0;
      }
    }

    const astrologers = [...byAstro.values()]
      .map((r) => {
        const uniqueCustomers = r.customers.size;
        const { customers, ...rest } = r;
        return {
          ...rest,
          minutes: Math.round(r.minutes),
          revenue: Math.round(r.revenue * 100) / 100,
          uniqueCustomers,
          // Of everyone who ever connected with this astrologer, how many came back.
          repeatRatePercent: uniqueCustomers > 0 ? Math.round((r.repeatCustomers / uniqueCustomers) * 1000) / 10 : 0,
          acceptRatePercent: r.requests > 0 ? Math.round((r.accepted / r.requests) * 1000) / 10 : 0,
        };
      })
      .sort((a, b) => b.revenue - a.revenue || b.sessions - a.sessions)
      .slice(0, limit);

    return res.json({ success: true, astrologers });
  }));

  // Audience segmentation by signup date — 'new' = joined within the last N days,
  // 'old' = joined before that, 'all' = no date filter.
  function applyAudienceFilter(query, audience, cutoffIso) {
    if (audience === 'new') return query.gte('created_at', cutoffIso);
    if (audience === 'old') return query.lt('created_at', cutoffIso);
    return query;
  }

  // ── Segment preview — lets the admin see audience size before sending ──
  app.get('/api/admin/customers/segment-count', requireAdmin, h(async (req, res) => {
    const audience = req.query.audience || 'all';
    const days = Number(req.query.days) > 0 ? Number(req.query.days) : 30;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const [{ count: total }, { count: withToken }] = await Promise.all([
      applyAudienceFilter(db.from('customers').select('id', { count: 'exact', head: true }), audience, cutoff),
      applyAudienceFilter(db.from('customers').select('id', { count: 'exact', head: true }).not('fcm_token', 'is', null), audience, cutoff),
    ]);
    return res.json({ success: true, total: total || 0, withToken: withToken || 0 });
  }));

  // ── Push broadcast — send an announcement/offer to a customer segment ──
  app.post('/api/admin/push/broadcast', requireAdmin, h(async (req, res) => {
    const { title, body, audience = 'all', days } = req.body || {};
    if (!title || !body) return res.status(400).json({ success: false, message: 'title and body are required' });

    const thresholdDays = Number(days) > 0 ? Number(days) : 30;
    const cutoff = new Date(Date.now() - thresholdDays * 24 * 60 * 60 * 1000).toISOString();

    // PAGED. The preview endpoint above counts with `count: 'exact', head: true`, which
    // is uncapped — but this send used a plain `.select()`, capped at 1000 rows and
    // silent about it. Past 1000 token-holders the admin would be shown "N will receive
    // this", only the first 1000 would actually get it, and the response's `targeted`
    // would agree with the under-delivery. 779 today, so this has not bitten yet.
    const { rows: customers, truncated } = await pagedSelect(() => applyAudienceFilter(
      // Ordered by id purely to give .range() a stable total order to page against;
      // an unordered paged select can skip and duplicate rows. Order is irrelevant to
      // a broadcast otherwise.
      db.from('customers').select('fcm_token').not('fcm_token', 'is', null).order('id'),
      audience,
      cutoff,
    ));
    const tokens = (customers || []).map((c) => c.fcm_token).filter(Boolean);

    // FCM allows up to 500 tokens per multicast call — chunk accordingly.
    const CHUNK_SIZE = 500;
    let successCount = 0;
    let failureCount = 0;
    for (let i = 0; i < tokens.length; i += CHUNK_SIZE) {
      const chunk = tokens.slice(i, i + CHUNK_SIZE);
      const result = await sendPush(chunk, { title, body, data: { type: 'admin_broadcast' } });
      successCount += result.successCount || 0;
      failureCount += result.failureCount || 0;
    }
    return res.json({ success: true, audience, days: thresholdDays, targeted: tokens.length, successCount, failureCount, truncated });
  }));

  console.log('[admin] routes registered under /api/admin');
};

// Exported so other route modules (e.g. postHogRoutes.js) can guard admin-only
// endpoints without duplicating the JWT-verification logic.
module.exports.requireAdmin = requireAdmin;
