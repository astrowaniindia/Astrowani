// Book a Pandit: telling the TEAM about a booking, and the CUSTOMER about its progress.
//
// WHY. The booking confirmation tells the customer "our team calls you, usually
// within 30 to 40 minutes, 8 am to 9 pm". Until 2026-12-13 nothing told the team a
// booking existed: it sat on the admin screen until somebody happened to open it.
// That is the same failure supportAlerts.js was written for (74 support chats that
// never got a human reply because NOTHING TOLD ANYONE), so it uses the same channel:
// the operational email in src/mailer.js (Brevo, ALERT_EMAIL_TO on the VPS).
//
//   newBooking()       an email NOW, with everything needed to make the call.
//   customerCancelled() an email, so nobody calls about a booking that was withdrawn.
//   sweepOverdue()     once per booking, a "still waiting" email when the promised
//                      40 minutes pass with nobody having touched it. The clock only
//                      runs 8 am to 9 pm IST (the hours the screen promises), so a
//                      booking at 11 pm is chased at 8:40 the next morning, not at
//                      11:40 pm. Any admin save on the booking (status, pandit,
//                      notes) sets team_reminded_at too, so a booking somebody has
//                      in hand is never chased.
//   statusChanged()    the CUSTOMER: a push to their phones plus a row in the app's
//                      notification list, when the team moves the booking along.
//
// NEVER THROWS. Every entry point runs beside a request that has already succeeded;
// a failed email or push must never fail a booking or an admin save.

const { createClient } = require('@supabase/supabase-js');
const mailer = require('./mailer');
const { sendPush } = require('./push');
const { recordInAppAsync } = require('./notifications/inApp');
const CATALOG = require('./pujaCatalog.json');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const ADMIN_URL = (process.env.ADMIN_DASHBOARD_URL || 'https://manu.astrowani.com').replace(/\/+$/, '') + '/puja-bookings';
const CALL_WITHIN_MIN = 40;          // the confirmation screen says "30 to 40 minutes"
const DAY_START_H = 8;               // "8 am to 9 pm", IST
const DAY_END_H = 21;
const IST_MS = 5.5 * 3600 * 1000;
const SWEEP_EVERY_MS = 5 * 60 * 1000;

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const pujaName = (b) => (CATALOG.pujas.find((p) => p.slug === b.puja_slug) || {}).name || b.other_puja || 'Puja';
const slotLabel = (b) => (CATALOG.slots.find((s) => s.key === b.time_slot) || {}).label || 'Any time';

/**
 * When the team should have called by. Pure, so it is tested offline.
 * The 40 minutes only run inside 8 am to 9 pm IST: a booking outside those hours
 * starts its clock at the next 8 am.
 */
function callDueAt(createdAt) {
  const created = new Date(createdAt).getTime();
  const ist = new Date(created + IST_MS);            // wall clock in IST, read via getUTC*
  const h = ist.getUTCHours() + ist.getUTCMinutes() / 60;
  let startIst = ist;
  if (h < DAY_START_H || h >= DAY_END_H) {
    startIst = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + (h >= DAY_END_H ? 1 : 0), DAY_START_H));
  }
  return new Date(startIst.getTime() - IST_MS + CALL_WITHIN_MIN * 60 * 1000);
}

function whenText(b) {
  const day = b.pandit_decides ? 'Pandit Ji to suggest the muhurat' : b.preferred_date;
  return `${day} · ${slotLabel(b)}`;
}

function whereText(b) {
  if (b.mode === 'online') return `Online puja · ${b.city_name || ''}, ${b.country_slug || ''}`;
  return [b.address_line, b.locality, b.landmark, b.city_name, b.state, b.pincode].filter(Boolean).join(', ');
}

function bookingHtml(b, lead) {
  const phone = b.customer_phone ? String(b.customer_phone).replace(/\D/g, '').slice(-10) : '';
  const rows = [
    ['Customer', `${esc(b.customer_name)}${phone ? ` · <a href="tel:+91${phone}">+91 ${phone}</a>` : ''}`],
    ['Puja', `${esc(pujaName(b))} · ${b.samagri ? 'with samagri' : 'without samagri'}`],
    ['When', esc(whenText(b))],
    ['Where', esc(whereText(b))],
    ['Language', esc(b.language || '')],
    ...(b.notes ? [['Customer note', esc(b.notes)]] : []),
  ];
  return `<p>${lead}</p>
<table cellpadding="6" style="border-collapse:collapse;font-family:sans-serif;font-size:14px">
${rows.map(([k, v]) => `<tr><td style="color:#777;vertical-align:top">${k}</td><td><b>${v}</b></td></tr>`).join('\n')}
</table>
<p><a href="${ADMIN_URL}">Open Puja Bookings in the admin</a> · booking ${esc(b.reference)}</p>`;
}

/** A new booking: email the team now. */
async function newBooking(b) {
  try {
    const due = callDueAt(b.created_at || new Date());
    const dueIst = new Date(due.getTime() + IST_MS);
    const dueText = `${String(dueIst.getUTCHours()).padStart(2, '0')}:${String(dueIst.getUTCMinutes()).padStart(2, '0')} IST`;
    return await mailer.sendAlertEmail({
      subject: `New puja booking ${b.reference}: ${pujaName(b)}, ${b.city_name || 'online'}`,
      html: bookingHtml(b, `A customer has requested a pandit. <b>Please call them by ${dueText}</b>, as the booking screen promises.`),
    });
  } catch (e) {
    console.error('[pujaAlerts] new booking email failed:', e.message);
    return { sent: false, error: e.message };
  }
}

/** The customer withdrew a booking: tell the team so nobody calls about it. */
async function customerCancelled(b) {
  try {
    return await mailer.sendAlertEmail({
      subject: `Puja booking ${b.reference} cancelled by the customer`,
      html: bookingHtml(b, 'The customer cancelled this request. <b>No call is needed.</b>'),
    });
  } catch (e) {
    console.error('[pujaAlerts] cancel email failed:', e.message);
    return { sent: false, error: e.message };
  }
}

/**
 * Bookings still untouched after the promised time: one reminder each.
 * The claim (team_reminded_at) is written BEFORE the email and only where it is
 * still null, so two processes, or a slow email, cannot send it twice.
 */
async function sweepOverdue(now = new Date()) {
  const out = { checked: 0, reminded: 0 };
  try {
    const { data, error } = await db.from('puja_bookings')
      .select('*').eq('status', 'requested').is('team_reminded_at', null)
      .lte('created_at', new Date(now.getTime() - CALL_WITHIN_MIN * 60 * 1000).toISOString())
      .order('created_at', { ascending: true }).limit(50);
    if (error) throw error;
    for (const b of data || []) {
      out.checked++;
      if (callDueAt(b.created_at) > now) continue;
      const { data: claimed } = await db.from('puja_bookings')
        .update({ team_reminded_at: now.toISOString() })
        .eq('id', b.id).is('team_reminded_at', null).select('id').maybeSingle();
      if (!claimed) continue;
      const mins = Math.round((now - new Date(b.created_at)) / 60000);
      await mailer.sendAlertEmail({
        subject: `STILL WAITING: puja booking ${b.reference} (${mins} min, nobody has called)`,
        html: bookingHtml(b, `This customer was promised a call within ${CALL_WITHIN_MIN} minutes and the booking has not been touched yet. <b>Please call now</b>, then update it in the admin.`),
      });
      out.reminded++;
    }
  } catch (e) {
    console.error('[pujaAlerts] overdue sweep failed:', e.message);
  }
  return out;
}

// What the customer is told at each step. Hindi for a phone set to Hindi.
const STATUS_COPY = {
  assigned: {
    en: (b) => [`Pandit assigned for your ${pujaName(b)}`, `${b.pandit_name ? `${b.pandit_name} will perform your puja.` : 'A pandit has been assigned.'} Our team will confirm the date and time with you.`],
    hi: (b) => [`आपकी ${pujaName(b)} के लिए पंडित तय हो गए`, `${b.pandit_name ? `${b.pandit_name} आपकी पूजा करेंगे।` : 'आपकी पूजा के लिए पंडित तय हो गए हैं।'} हमारी टीम आपसे तारीख और समय पक्का करेगी।`],
  },
  confirmed: {
    en: (b) => [`Your ${pujaName(b)} is confirmed`, `${b.pandit_decides ? 'Pandit Ji will share the muhurat with you.' : `Date: ${b.preferred_date}.`} You pay Pandit Ji after the puja.`],
    hi: (b) => [`आपकी ${pujaName(b)} पक्की हो गई`, `${b.pandit_decides ? 'पंडित जी आपको मुहूर्त बताएँगे।' : `तारीख: ${b.preferred_date}।`} भुगतान पूजा के बाद पंडित जी को करें।`],
  },
  completed: {
    en: (b) => ['Puja completed', `We hope your ${pujaName(b)} went well. Thank you for booking with Astrowani.`],
    hi: (b) => ['पूजा संपन्न हुई', `आशा है आपकी ${pujaName(b)} अच्छी रही। Astrowani से बुकिंग के लिए धन्यवाद।`],
  },
  cancelled: {
    en: (b) => [`Your ${pujaName(b)} booking was cancelled`, `Booking ${b.reference} was cancelled by our team. Book again any time, or contact us if you still need a pandit.`],
    hi: (b) => [`आपकी ${pujaName(b)} बुकिंग रद्द हो गई`, `बुकिंग ${b.reference} हमारी टीम ने रद्द की है। आप फिर से बुक कर सकते हैं, या पंडित चाहिए तो हमसे संपर्क करें।`],
  },
};

/** The team moved a booking along: tell the customer. `before` is the row before the save. */
async function statusChanged(before, after) {
  try {
    if (!after || !after.customer_id || !before || before.status === after.status) return { skipped: 'no_change' };
    const copy = STATUS_COPY[after.status];
    if (!copy) return { skipped: 'no_copy' };

    // The phones the customer is signed in on with notifications allowed; the
    // account's own token as the fallback, as order updates do.
    let tokens = [];
    let locale = null;
    try {
      const { liveDevicesFor } = require('./notifications/devices');
      const entry = (await liveDevicesFor([after.customer_id])).get(String(after.customer_id));
      if (entry) { tokens = entry.tokens; locale = entry.locale; }
    } catch (_) { /* fall back below */ }
    if (!tokens.length) {
      const { data: c } = await db.from('customers').select('fcm_token').eq('id', after.customer_id).maybeSingle();
      if (c && c.fcm_token) tokens = [c.fcm_token];
    }

    const lang = String(locale || '').toLowerCase().startsWith('hi') ? 'hi' : 'en';
    const [title, body] = copy[lang](after);
    const data = { type: 'puja_update', bookingId: after.id, reference: after.reference, status: after.status };
    let push = { successCount: 0, failureCount: 0 };
    if (tokens.length) push = await sendPush(tokens, { title, body, data });
    // Written whether or not a push went out: the in-app list is the durable record.
    recordInAppAsync({ type: 'puja_update', customerId: after.customer_id, title, body, data });
    return { tokens: tokens.length, sent: push.successCount || 0, lang };
  } catch (e) {
    console.error('[pujaAlerts] customer notification failed:', e.message);
    return { error: e.message };
  }
}

let timer = null;
/** Starts the overdue sweep. Only on the real production process. */
function start() {
  if (timer || process.env.ENABLE_SESSION_MANAGER !== 'true') return false;
  timer = setInterval(() => { sweepOverdue(); }, SWEEP_EVERY_MS);
  if (timer.unref) timer.unref();
  return true;
}

module.exports = { newBooking, customerCancelled, sweepOverdue, statusChanged, callDueAt, start, STATUS_COPY };
