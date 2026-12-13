// Book a Pandit: ratings and proof of the puja (owner, 2026-12-13). See sql/puja_reviews_proof.sql.
//
//   POST   /api/puja/bookings/:id/review          customer: rate their own COMPLETED puja
//   GET    /api/puja/reviews?puja=<slug>          public: real, visible reviews for one puja
//   GET    /api/admin/puja-reviews                admin: every review, newest first
//   PATCH  /api/admin/puja-reviews/:id            admin: hide or show one
//   GET    /api/admin/puja-bookings/:id/proof     admin: the photos/videos of one booking
//   POST   /api/admin/puja-bookings/:id/proof/upload-url   admin: a signed upload URL for one file
//   POST   /api/admin/puja-bookings/:id/proof     admin: record a file once it is uploaded
//   DELETE /api/admin/puja-proof/:id              admin: remove one file
//   POST   /api/admin/puja-bookings/:id/proof/share        admin: show it to the customer, notify them
//
// RATINGS ARE REAL ONLY. A review exists only for a booking the customer owns that our team
// marked completed; there is no other way to write one. Comments are passed through the
// chat contact masker, and the team can hide a review. The public endpoint shows a first
// name and the city, never a phone number or a surname.
//
// PROOF FILES ARE PRIVATE. They show the inside of a customer's home, so they sit in the
// private `puja-proof` bucket and are only ever served through signed URLs that expire in
// an hour, to the booking's own customer and to admins. The admin browser uploads a file
// straight to storage with a signed upload URL (no file passes through this server), then
// records it here. Nothing is visible to the customer until "Share with customer".

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { isUuid } = require('./pgrstFilter');
const { maskContacts } = require('./contactLeakDetector');
const pujaAlerts = require('./pujaAlerts');
const CATALOG = require('./pujaCatalog.json');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const BUCKET = 'puja-proof';
const SIGNED_SECONDS = 3600;
const EXT = { photo: ['jpg', 'jpeg', 'png', 'webp'], video: ['mp4', 'mov'] };
const MAX_FILES = 30;

const str = (v, max) => {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

/** Pure: validate a review body. Returns { rating, comment } or { error }. */
function validateReview(body) {
  const b = body || {};
  const rating = Number(b.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Please choose 1 to 5 stars.' };
  const raw = str(b.comment, 600);
  return { rating, comment: raw ? maskContacts(raw).text : null };
}

// A first name only, as people expect on a review. "Deleted user" and blanks show nothing.
function firstName(name) {
  const n = String(name || '').trim();
  if (!n || /^deleted user$/i.test(n)) return null;
  return n.split(/\s+/)[0].slice(0, 40);
}

// ── public reviews, cached briefly: every puja page asks for them ───────────────────────
const reviewCache = new Map(); // slug -> { at, body }
const REVIEW_TTL_MS = 5 * 60 * 1000;

async function publicReviews(slug) {
  const hit = reviewCache.get(slug);
  if (hit && Date.now() - hit.at < REVIEW_TTL_MS) return hit.body;
  const { data, error } = await db.from('puja_reviews')
    .select('rating, comment, reviewer_name, city_name, created_at')
    .eq('puja_slug', slug).eq('hidden', false)
    .order('created_at', { ascending: false }).limit(500);
  if (error) throw error;
  const rows = data || [];
  const count = rows.length;
  const average = count ? Math.round((rows.reduce((a, r) => a + r.rating, 0) / count) * 10) / 10 : null;
  const body = {
    count, average,
    reviews: rows.slice(0, 6).map((r) => ({ rating: r.rating, comment: r.comment, name: r.reviewer_name, city: r.city_name, date: r.created_at })),
  };
  reviewCache.set(slug, { at: Date.now(), body });
  return body;
}

// ── what the customer's own booking list carries ────────────────────────────────────────
/** Adds `review` and (once shared) `proof` with signed URLs to the customer's bookings. */
async function attachToBookings(bookings) {
  if (!bookings.length) return bookings;
  const ids = bookings.map((b) => b.id);
  const [{ data: reviews }, { data: shared }] = await Promise.all([
    db.from('puja_reviews').select('booking_id, rating, comment').in('booking_id', ids),
    db.from('puja_bookings').select('id, proof_shared_at').in('id', ids).not('proof_shared_at', 'is', null),
  ]);
  const sharedIds = (shared || []).map((x) => x.id);
  const proof = sharedIds.length ? await proofFor(sharedIds) : [];
  return bookings.map((b) => ({
    ...b,
    review: (reviews || []).find((r) => r.booking_id === b.id) || null,
    proof: proof.filter((p) => p.booking_id === b.id).map(({ kind, url }) => ({ kind, url })),
  }));
}

/** Proof rows for some bookings, each with a signed URL valid for an hour. */
async function proofFor(bookingIds) {
  const { data, error } = await db.from('puja_proof').select('id, booking_id, kind, path, bytes, created_at')
    .in('booking_id', bookingIds).order('created_at', { ascending: true });
  if (error) throw error;
  const rows = data || [];
  if (!rows.length) return [];
  const { data: signed, error: sErr } = await db.storage.from(BUCKET).createSignedUrls(rows.map((r) => r.path), SIGNED_SECONDS);
  if (sErr) throw sErr;
  const byPath = new Map((signed || []).map((s) => [s.path, s.signedUrl]));
  return rows.map((r) => ({ ...r, url: byPath.get(r.path) || null })).filter((r) => r.url);
}

module.exports = function registerPujaFeedback(app, { h, customerFromReq, requireAdmin }) {
  app.post('/api/puja/bookings/:id/review', h(async (req, res) => {
    const customerId = await customerFromReq(req);
    if (!customerId) return res.status(401).json({ success: false, message: 'Please sign in.' });
    if (!isUuid(req.params.id)) return res.status(404).json({ success: false, message: 'Booking not found.' });
    const { rating, comment, error } = validateReview(req.body);
    if (error) return res.status(400).json({ success: false, message: error });
    const { data: b, error: bErr } = await db.from('puja_bookings').select('id, customer_id, status, puja_slug, city_name')
      .eq('id', req.params.id).maybeSingle();
    if (bErr) throw bErr;
    if (!b || b.customer_id !== customerId) return res.status(404).json({ success: false, message: 'Booking not found.' });
    if (b.status !== 'completed') return res.status(409).json({ success: false, message: 'You can rate the puja once it is completed.' });
    const { data: cust } = await db.from('customers').select('name').eq('id', customerId).maybeSingle();
    const row = {
      booking_id: b.id, customer_id: customerId, puja_slug: b.puja_slug, city_name: b.city_name,
      reviewer_name: firstName(cust && cust.name), rating, comment, updated_at: new Date().toISOString(),
    };
    // One review per booking; rating again updates it. `hidden` is left as the team set it.
    const { data, error: uErr } = await db.from('puja_reviews').upsert([row], { onConflict: 'booking_id' })
      .select('rating, comment').single();
    if (uErr) throw uErr;
    reviewCache.delete(b.puja_slug);
    res.json({ success: true, review: data });
  }));

  app.get('/api/puja/reviews', h(async (req, res) => {
    const slug = String(req.query.puja || '');
    if (!CATALOG.pujas.some((p) => p.slug === slug)) return res.status(400).json({ success: false, message: 'Unknown puja.' });
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ success: true, ...(await publicReviews(slug)) });
  }));

  app.get('/api/admin/puja-reviews', requireAdmin, h(async (req, res) => {
    const { data, error } = await db.from('puja_reviews')
      .select('id, booking_id, puja_slug, city_name, reviewer_name, rating, comment, hidden, created_at')
      .order('created_at', { ascending: false }).limit(500);
    if (error) throw error;
    res.json({ success: true, reviews: data || [] });
  }));

  app.patch('/api/admin/puja-reviews/:id', requireAdmin, h(async (req, res) => {
    if (!isUuid(req.params.id) || typeof (req.body || {}).hidden !== 'boolean') return res.status(400).json({ success: false, message: 'Bad request.' });
    const { data, error } = await db.from('puja_reviews').update({ hidden: req.body.hidden, updated_at: new Date().toISOString() })
      .eq('id', req.params.id).select('id, puja_slug, hidden').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Review not found.' });
    reviewCache.delete(data.puja_slug);
    res.json({ success: true, review: data });
  }));

  // ── proof ─────────────────────────────────────────────────────────────────────────────
  async function bookingOr404(id, res) {
    if (!isUuid(id)) { res.status(404).json({ success: false, message: 'Booking not found.' }); return null; }
    const { data, error } = await db.from('puja_bookings').select('id, customer_id, puja_slug, other_puja, reference, proof_shared_at').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) { res.status(404).json({ success: false, message: 'Booking not found.' }); return null; }
    return data;
  }

  app.get('/api/admin/puja-bookings/:id/proof', requireAdmin, h(async (req, res) => {
    const b = await bookingOr404(req.params.id, res);
    if (!b) return;
    const items = await proofFor([b.id]);
    res.json({ success: true, sharedAt: b.proof_shared_at, items: items.map(({ id, kind, url, bytes, created_at }) => ({ id, kind, url, bytes, created_at })) });
  }));

  app.post('/api/admin/puja-bookings/:id/proof/upload-url', requireAdmin, h(async (req, res) => {
    const b = await bookingOr404(req.params.id, res);
    if (!b) return;
    const kind = req.body && req.body.kind === 'video' ? 'video' : req.body && req.body.kind === 'photo' ? 'photo' : null;
    const ext = String((req.body || {}).ext || '').toLowerCase();
    if (!kind || !EXT[kind].includes(ext)) return res.status(400).json({ success: false, message: 'Only photos (jpg, png, webp) and videos (mp4, mov).' });
    const { count } = await db.from('puja_proof').select('id', { count: 'exact', head: true }).eq('booking_id', b.id);
    if ((count || 0) >= MAX_FILES) return res.status(409).json({ success: false, message: `At most ${MAX_FILES} files per booking.` });
    const path = `${b.id}/${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
    const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error) throw error;
    res.json({ success: true, path, signedUrl: data.signedUrl });
  }));

  app.post('/api/admin/puja-bookings/:id/proof', requireAdmin, h(async (req, res) => {
    const b = await bookingOr404(req.params.id, res);
    if (!b) return;
    const path = String((req.body || {}).path || '');
    const kind = req.body && req.body.kind === 'video' ? 'video' : 'photo';
    if (!path.startsWith(`${b.id}/`)) return res.status(400).json({ success: false, message: 'That file does not belong to this booking.' });
    // The upload must really be there before it is recorded.
    const name = path.slice(b.id.length + 1);
    const { data: found, error: lErr } = await db.storage.from(BUCKET).list(b.id, { search: name, limit: 5 });
    if (lErr) throw lErr;
    const obj = (found || []).find((o) => o.name === name);
    if (!obj) return res.status(409).json({ success: false, message: 'The upload did not finish. Please try again.' });
    const { data, error } = await db.from('puja_proof').insert([{ booking_id: b.id, kind, path, bytes: obj.metadata && obj.metadata.size ? obj.metadata.size : null }])
      .select('id').single();
    if (error) throw error;
    res.json({ success: true, id: data.id });
  }));

  app.delete('/api/admin/puja-proof/:id', requireAdmin, h(async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ success: false, message: 'Not found.' });
    const { data, error } = await db.from('puja_proof').select('id, path').eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Not found.' });
    await db.storage.from(BUCKET).remove([data.path]);
    const { error: dErr } = await db.from('puja_proof').delete().eq('id', data.id);
    if (dErr) throw dErr;
    res.json({ success: true });
  }));

  app.post('/api/admin/puja-bookings/:id/proof/share', requireAdmin, h(async (req, res) => {
    const b = await bookingOr404(req.params.id, res);
    if (!b) return;
    const { count } = await db.from('puja_proof').select('id', { count: 'exact', head: true }).eq('booking_id', b.id);
    if (!count) return res.status(409).json({ success: false, message: 'Upload at least one photo or video first.' });
    const sharedAt = new Date().toISOString();
    const { error } = await db.from('puja_bookings').update({ proof_shared_at: sharedAt }).eq('id', b.id);
    if (error) throw error;
    res.json({ success: true, sharedAt });
    const name = pujaAlerts.pujaName(b);
    pujaAlerts.notifyCustomer(b.customer_id, {
      en: [`Photos of your ${name}`, 'Photos and video of your puja are ready. Open My puja bookings to see them.'],
      hi: [`आपकी ${name} की तस्वीरें`, 'आपकी पूजा की तस्वीरें और वीडियो तैयार हैं। देखने के लिए मेरी पूजा बुकिंग खोलें।'],
    }, { type: 'puja_update', bookingId: b.id });
  }));
};

module.exports.validateReview = validateReview;
module.exports.attachToBookings = attachToBookings;
module.exports.firstName = firstName;
