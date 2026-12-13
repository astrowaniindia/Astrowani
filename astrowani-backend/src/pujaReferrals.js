// Book a Pandit referrals: share your code, get a gift from Astrowani when a NEW
// customer you sent books a puja and that puja is COMPLETED.
//
// Owner's decisions, 2026-12-13 (see sql/puja_referrals.sql):
//   * the reward is a physical gift the TEAM sends. Nothing is credited automatically;
//     the admin lists who has earned one, with their address, and marks it sent.
//   * earned only when the friend's puja is completed (a booking that never happens
//     earns nothing), and voided if the team cancels that booking.
//   * only NEW customers count: the friend's account was created at most
//     NEW_CUSTOMER_DAYS before the booking, it is their first puja booking, and it is
//     not the sharer's own code. One referral per friend, ever (UNIQUE in the table).
//
// The code is the customer's existing customers.referral_code, the same one the app's
// "Refer a friend" uses. Deliberately NOT written to public.referrals: that table pays
// ₹25 into the wallet after a first consultation, and a puja referral must not.
//
// NEVER THROWS from the booking path. A referral that fails to record must never fail
// or slow the booking it rides on.

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const mailer = require('./mailer');
const pujaAlerts = require('./pujaAlerts');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const NEW_CUSTOMER_DAYS = 7;
const SITE = (process.env.WEBSITE_URL || 'https://astrowani.com').replace(/\/+$/, '');
const CODE_RE = /^[A-Z2-9]{7}$/;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // the alphabet index.js uses

/** A typed or linked code, normalised; null if it cannot be one. Pure. */
function normaliseCode(raw) {
  const c = String(raw == null ? '' : raw).trim().toUpperCase();
  return CODE_RE.test(c) ? c : null;
}

const shareLink = (code) => `${SITE}/book-pandit.html?ref=${encodeURIComponent(code)}`;
const firstName = (name) => {
  const n = String(name || '').trim().split(/\s+/)[0] || '';
  return n && n.toLowerCase() !== 'user' ? n : '';
};

/**
 * The customer's referral code, creating one for the ~300 older accounts that never
 * got one. Claimed with "where referral_code is null" so two taps cannot give the
 * same person two codes, and re-read afterwards so both callers see the winner.
 */
async function ensureCode(customerId) {
  const { data: me, error } = await db.from('customers').select('referral_code').eq('id', customerId).maybeSingle();
  if (error) throw error;
  if (!me) return null;
  if (me.referral_code) return String(me.referral_code).toUpperCase();
  for (let i = 0; i < 5; i++) {
    const code = Array.from(crypto.randomBytes(7), (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
    const { data: taken } = await db.from('customers').select('id').eq('referral_code', code).limit(1).maybeSingle();
    if (taken) continue;
    await db.from('customers').update({ referral_code: code }).eq('id', customerId).is('referral_code', null);
    const { data: again } = await db.from('customers').select('referral_code').eq('id', customerId).maybeSingle();
    if (again && again.referral_code) return String(again.referral_code).toUpperCase();
  }
  return null;
}

/**
 * Called after a booking is saved. Records the referral if every rule holds;
 * otherwise records nothing and says why (the reason is for tests and logs only:
 * the customer is never told their friend's code "did not count").
 */
async function recordOnBooking({ customerId, booking, code: raw }) {
  try {
    const code = normaliseCode(raw);
    if (!code || !booking || !booking.id) return { recorded: false, reason: 'no_code' };

    const { data: referrer } = await db.from('customers').select('id').eq('referral_code', code).limit(1).maybeSingle();
    if (!referrer) return { recorded: false, reason: 'unknown_code' };
    if (String(referrer.id) === String(customerId)) return { recorded: false, reason: 'own_code' };

    const { data: me } = await db.from('customers').select('created_at').eq('id', customerId).maybeSingle();
    if (!me) return { recorded: false, reason: 'no_customer' };
    const ageMs = new Date(booking.created_at || Date.now()).getTime() - new Date(me.created_at).getTime();
    if (ageMs > NEW_CUSTOMER_DAYS * 86400000) return { recorded: false, reason: 'not_new' };

    const { count } = await db.from('puja_bookings').select('id', { count: 'exact', head: true })
      .eq('customer_id', customerId).neq('id', booking.id);
    if (count) return { recorded: false, reason: 'not_first_booking' };

    // Shown to the team beside the booking, whatever happens to the referral row.
    await db.from('puja_bookings').update({ referral_code: code }).eq('id', booking.id);

    const { error } = await db.from('puja_referrals').insert([{
      referrer_customer_id: referrer.id, referred_customer_id: customerId, booking_id: booking.id, code,
    }]);
    if (error) {
      if (error.code === '23505') return { recorded: false, reason: 'already_referred' };
      throw error;
    }
    return { recorded: true };
  } catch (e) {
    console.error('[pujaReferrals] could not record a referral:', e.message);
    return { recorded: false, reason: 'error' };
  }
}

const EARNED_COPY = (friend) => ({
  en: ['You have earned a gift from Astrowani', `${friend || 'Your friend'} completed their puja booked with your link. Our team will send your gift to your saved address.`],
  hi: ['आपको Astrowani से एक उपहार मिला है', `${friend || 'आपके मित्र'} ने आपके लिंक से बुक की पूजा पूरी कर ली। हमारी टीम आपका उपहार आपके सेव किए गए पते पर भेजेगी।`],
});
const SENT_COPY = {
  en: ['Your gift is on its way', 'Thank you for sharing Astrowani. Your gift has been sent.'],
  hi: ['आपका उपहार भेज दिया गया है', 'Astrowani शेयर करने के लिए धन्यवाद। आपका उपहार भेज दिया गया है।'],
};

/**
 * The team moved a booking along. Completed earns the gift (pending -> earned);
 * cancelled voids a referral that had not been earned yet. Never throws.
 */
async function onBookingStatus(before, after) {
  try {
    if (!after || !before || before.status === after.status) return { skipped: 'no_change' };
    if (after.status === 'completed') {
      const now = new Date().toISOString();
      const { data: r } = await db.from('puja_referrals')
        .update({ status: 'earned', earned_at: now, updated_at: now })
        .eq('booking_id', after.id).eq('status', 'pending').select('*').maybeSingle();
      if (!r) return { skipped: 'no_pending_referral' };
      const { data: people } = await db.from('customers').select('id, name, mobile').in('id', [r.referrer_customer_id, r.referred_customer_id]);
      const by = Object.fromEntries((people || []).map((p) => [String(p.id), p]));
      const referrer = by[String(r.referrer_customer_id)] || {};
      const friend = by[String(r.referred_customer_id)] || {};
      await pujaAlerts.notifyCustomer(r.referrer_customer_id, EARNED_COPY(firstName(friend.name)),
        { type: 'puja_referral', referralId: r.id, status: 'earned' });
      const phone = String(referrer.mobile || '').replace(/\D/g, '').slice(-10);
      await mailer.sendAlertEmail({
        subject: `Referral gift due: ${referrer.name || 'a customer'} referred booking ${after.reference}`,
        html: `<p><b>${escapeHtml(referrer.name || 'A customer')}</b>${phone ? ` (+91 ${phone})` : ''} shared their link, and their friend's puja (${escapeHtml(pujaAlerts.pujaName(after))}, booking ${escapeHtml(after.reference)}) is now completed.</p>
<p>A gift is due. Their saved address and a Mark sent button are on the Puja Bookings page in the admin, under Referral gifts.</p>`,
      });
      return { earned: true };
    }
    if (after.status === 'cancelled') {
      const now = new Date().toISOString();
      await db.from('puja_referrals').update({ status: 'void', updated_at: now }).eq('booking_id', after.id).eq('status', 'pending');
      return { voided: true };
    }
    return { skipped: 'other_status' };
  } catch (e) {
    console.error('[pujaReferrals] status handling failed:', e.message);
    return { error: e.message };
  }
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** What the customer sees on My puja bookings: their code, link and referrals. */
async function mine(customerId) {
  const code = await ensureCode(customerId);
  const { data: rows, error } = await db.from('puja_referrals')
    .select('id, referred_customer_id, status, created_at, earned_at, gift_sent_at')
    .eq('referrer_customer_id', customerId).order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  const ids = [...new Set((rows || []).map((r) => r.referred_customer_id))];
  const names = {};
  if (ids.length) {
    const { data } = await db.from('customers').select('id, name').in('id', ids);
    for (const p of data || []) names[String(p.id)] = firstName(p.name);
  }
  return {
    code,
    link: code ? shareLink(code) : null,
    // Only the friend's FIRST name goes back: the sharer does not need their number.
    referrals: (rows || []).map((r) => ({
      id: r.id, friend: names[String(r.referred_customer_id)] || '', status: r.status,
      createdAt: r.created_at, earnedAt: r.earned_at, giftSentAt: r.gift_sent_at,
    })),
  };
}

/** The admin's gift list: who referred whom, and the sharer's default address. */
async function adminList(status) {
  let q = db.from('puja_referrals').select('*').order('created_at', { ascending: false }).limit(300);
  if (status) q = q.eq('status', status);
  const { data: rows, error } = await q;
  if (error) throw error;
  const custIds = [...new Set((rows || []).flatMap((r) => [r.referrer_customer_id, r.referred_customer_id]))];
  const bookingIds = [...new Set((rows || []).map((r) => r.booking_id).filter(Boolean))];
  const people = {};
  const addresses = {};
  const bookings = {};
  for (let i = 0; i < custIds.length; i += 150) {
    const slice = custIds.slice(i, i + 150);
    const { data: c } = await db.from('customers').select('id, name, mobile').in('id', slice);
    for (const p of c || []) people[String(p.id)] = p;
    const { data: a } = await db.from('customer_addresses').select('*').in('customer_id', slice)
      .order('is_default', { ascending: false }).order('created_at', { ascending: false });
    for (const x of a || []) if (!addresses[String(x.customer_id)]) addresses[String(x.customer_id)] = x;
  }
  for (let i = 0; i < bookingIds.length; i += 150) {
    const { data: b } = await db.from('puja_bookings').select('id, reference, puja_slug, other_puja, status, city_name')
      .in('id', bookingIds.slice(i, i + 150));
    for (const x of b || []) bookings[String(x.id)] = x;
  }
  return (rows || []).map((r) => {
    const ref = people[String(r.referrer_customer_id)] || {};
    const fr = people[String(r.referred_customer_id)] || {};
    const b = bookings[String(r.booking_id)] || null;
    const a = addresses[String(r.referrer_customer_id)] || null;
    return {
      ...r,
      referrer: { id: ref.id, name: ref.name || '', mobile: ref.mobile || '' },
      friend: { id: fr.id, name: fr.name || '', mobile: fr.mobile || '' },
      booking: b ? { ...b, puja: pujaAlerts.pujaName(b) } : null,
      address: a ? [a.full_name, a.house_flat, a.street_area, a.landmark, a.city, a.state, a.pincode].filter(Boolean).join(', ') : '',
      addressPhone: a ? a.phone : '',
    };
  });
}

/** The team sent the gift (earned -> gift_sent), and the sharer is told. */
async function markSent(id, note) {
  const now = new Date().toISOString();
  const { data: r, error } = await db.from('puja_referrals')
    .update({ status: 'gift_sent', gift_sent_at: now, gift_note: note ? String(note).slice(0, 300) : null, updated_at: now })
    .eq('id', id).eq('status', 'earned').select('*').maybeSingle();
  if (error) throw error;
  if (!r) return null;
  pujaAlerts.notifyCustomer(r.referrer_customer_id, SENT_COPY, { type: 'puja_referral', referralId: r.id, status: 'gift_sent' });
  return r;
}

module.exports = {
  normaliseCode, shareLink, ensureCode, recordOnBooking, onBookingStatus, mine, adminList, markSent,
  NEW_CUSTOMER_DAYS,
};
