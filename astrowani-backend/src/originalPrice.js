// Admin-set "original" per-minute prices, shown struck through next to the real
// price (sql/astrologer_original_prices.sql). DISPLAY ONLY.
//
// Nothing in here touches what a customer is charged. Billing, the wallet checks,
// /api/call/initiate, /api/chat/initiate and earnings all read the
// *_charge_per_minute columns and never these. This module only decides whether a
// strike is shown, and validates what an admin types.
//
// THE ONE RULE: a strike is served only while it is HIGHER than the live rate, and
// only when the live rate is above zero. It is checked when the list is READ, not
// only when the admin saves it, because the astrologer can change their own rate
// afterwards. So a "was" price that is equal to or below what is charged never
// reaches a customer, and there is never a fake discount.

const SERVICES = {
  chat: { column: 'original_chat_price', live: 'chat_charge_per_minute', field: 'originalChatPrice' },
  call: { column: 'original_call_price', live: 'call_charge_per_minute', field: 'originalCallPrice' },
  video: { column: 'original_video_price', live: 'video_charge_per_minute', field: 'originalVideoPrice' },
};

const COLUMNS = Object.values(SERVICES).map((s) => s.column);

// A per-minute price above this is a typo, not a marketing label.
const MAX_ORIGINAL_PRICE = 100000;

/** The struck-through value to show, or null when none should be shown. */
function strikePrice(original, live) {
  const o = Number(original);
  const l = Number(live);
  if (original === null || original === undefined || original === '') return null;
  if (!Number.isFinite(o) || o <= 0) return null;
  if (!Number.isFinite(l) || l <= 0) return null;
  return o > l ? o : null;
}

/** { originalChatPrice, originalCallPrice, originalVideoPrice } for one astrologer row. */
function originalPriceFields(row) {
  const out = {};
  for (const s of Object.values(SERVICES)) {
    out[s.field] = strikePrice(row ? row[s.column] : null, row ? row[s.live] : null);
  }
  return out;
}

/**
 * Validate one admin input. null / '' clears it. Anything else must be a positive
 * number, rounded to paise.
 * @returns {{ok: true, value: number|null} | {ok: false, message: string}}
 */
function parseOriginalPriceInput(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === 'string' && value.trim() === '') return { ok: true, value: null };
  if (typeof value === 'boolean' || (typeof value !== 'number' && typeof value !== 'string')) {
    return { ok: false, message: 'must be a number or empty' };
  }
  const n = Number(typeof value === 'string' ? value.trim() : value);
  if (!Number.isFinite(n)) return { ok: false, message: 'must be a number or empty' };
  if (n <= 0) return { ok: false, message: 'must be greater than 0' };
  if (n > MAX_ORIGINAL_PRICE) return { ok: false, message: `must be at most ${MAX_ORIGINAL_PRICE}` };
  return { ok: true, value: Math.round(n * 100) / 100 };
}

function isMissingColumnError(error) {
  if (!error) return false;
  const msg = `${error.message || ''} ${error.details || ''}`;
  return error.code === '42703' || error.code === 'PGRST204'
    || (/original_(chat|call|video)_price/.test(msg) && /does not exist|could not find|column/i.test(msg));
}

/**
 * PUT /api/admin/astrologers/:id/original-prices
 * Body: any of { chat, call, video }, each a positive number or null/'' to clear.
 * Only the keys sent are changed. Writes ONLY the three original_* columns.
 */
function registerOriginalPriceRoutes(app, { db, requireAdmin }) {
  app.put('/api/admin/astrologers/:id/original-prices', requireAdmin, async (req, res) => {
    try {
      const body = req.body || {};
      const patch = {};
      for (const [key, s] of Object.entries(SERVICES)) {
        if (!(key in body)) continue;
        const parsed = parseOriginalPriceInput(body[key]);
        if (!parsed.ok) {
          return res.status(400).json({ success: false, message: `${key} original price ${parsed.message}` });
        }
        patch[s.column] = parsed.value;
      }
      if (!Object.keys(patch).length) {
        return res.status(400).json({ success: false, message: 'Send at least one of chat, call, video' });
      }

      const liveCols = Object.values(SERVICES).map((s) => s.live).join(', ');
      const { data, error } = await db.from('astrologers')
        .update(patch)
        .eq('id', req.params.id)
        .select(`id, ${COLUMNS.join(', ')}, ${liveCols}`)
        .maybeSingle();
      if (error) {
        if (isMissingColumnError(error)) {
          return res.status(503).json({ success: false, message: 'Original prices are not set up yet (run sql/astrologer_original_prices.sql)' });
        }
        throw error;
      }
      if (!data) return res.status(404).json({ success: false, message: 'Astrologer not found' });

      // What customers will actually see right now, per service, so the admin is
      // told plainly when a value is saved but not shown (equal to or below the rate).
      const shown = originalPriceFields(data);
      const services = {};
      for (const [key, s] of Object.entries(SERVICES)) {
        services[key] = {
          original: data[s.column] === null ? null : Number(data[s.column]),
          live: Number(data[s.live]) || 0,
          shownToCustomers: shown[s.field] !== null,
        };
      }
      return res.json({ success: true, data: services });
    } catch (e) {
      console.error('[original-prices] update failed:', e.message);
      return res.status(500).json({ success: false, message: 'Could not save original prices' });
    }
  });
}

module.exports = {
  SERVICES,
  COLUMNS,
  MAX_ORIGINAL_PRICE,
  strikePrice,
  originalPriceFields,
  parseOriginalPriceInput,
  isMissingColumnError,
  registerOriginalPriceRoutes,
};
