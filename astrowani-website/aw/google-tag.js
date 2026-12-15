/**
 * The Google Ads tag (gtag.js), for Performance Max and any other campaign that
 * sends people to the website.
 *
 * Google Ads can only optimise for what it can see happen. Three website events
 * are reported to it as conversions, by the SAME names analytics.js already
 * tracks for PostHog, so there is one place an event is raised:
 *   signup_completed   a new account made on the website   (the main goal)
 *   wallet_recharged   a paid wallet recharge, with its value in INR
 *   app_store_click    a tap on a "Get the app" button
 *
 * HOW TO SWITCH IT ON: put the account's tag id (AW-XXXXXXXXXX) in GOOGLE_TAG_ID
 * and each conversion action's label in CONVERSION_LABELS (Google Ads -> Goals ->
 * Conversions -> the action -> "Use Google tag" shows both as
 * send_to: 'AW-XXXXXXXXXX/abcDEF123'). With GOOGLE_TAG_ID empty this file does
 * nothing at all: no script loads, nothing is sent.
 *
 * What is sent: the page address is passed through the same scrubber PostHog
 * uses (scrubUrl), so a phone number or code in a query string never reaches
 * Google. No name, number or account id is sent with any event. Only the live
 * site reports, never a developer machine.
 */
import { scrubUrl } from './analytics-scrub.js?v=132';

export const GOOGLE_TAG_ID = 'AW-18456813756';

export const CONVERSION_LABELS = {
  signup_completed: 'aSuhCPGf3skdELzB8uBE',
  wallet_recharged: '94H-CPSf3skdELzB8uBE',
  app_store_click: 'R7YWCNW738kdELzB8uBE',
  // A puja booking request on the website (owner, 2026-12-15, for Performance Max).
  // EMPTY until the conversion action exists in Google Ads: put its label here
  // (Goals -> Conversions -> "Puja booking request" -> Use Google tag -> the part of
  // send_to after the slash). While it is empty nothing is sent for it.
  puja_booking_requested: '',
};

// The platform keeps half of every recharge (50/50 split, CLAUDE.md DB).
const PLATFORM_SHARE = 0.5;

const LIVE_HOSTS = ['astrowani.com', 'www.astrowani.com'];

let started = false;

function enabled() {
  return /^AW-\d{6,15}$/.test(GOOGLE_TAG_ID)
    && typeof location !== 'undefined'
    && LIVE_HOSTS.includes(location.hostname);
}

// Google's own click ids. They are what tie a conversion to the ad that was
// clicked, so they are put back after the scrub removes every other parameter.
const AD_CLICK_PARAMS = ['gclid', 'gbraid', 'wbraid', 'gad_source', 'gad_campaignid', 'utm_source', 'utm_medium', 'utm_campaign'];

function cleanLocation() {
  try {
    const kept = new URL(scrubUrl(location.href, location.origin) || location.origin + location.pathname);
    const from = new URLSearchParams(location.search);
    AD_CLICK_PARAMS.forEach((k) => { if (from.has(k)) kept.searchParams.set(k, from.get(k)); });
    return kept.toString();
  } catch (_) { return location.origin + location.pathname; }
}

/** Called once per page from initAnalytics(). */
export function initGoogleTag() {
  if (started || !enabled()) return;
  started = true;
  try {
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', GOOGLE_TAG_ID, {
      page_location: cleanLocation(),
      page_referrer: (() => { try { return scrubUrl(document.referrer, location.origin) || ''; } catch (_) { return ''; } })(),
    });
    // Loaded after the page is up, so it never competes with the first paint.
    const load = () => {
      const s = document.createElement('script');
      s.async = true;
      s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GOOGLE_TAG_ID)}`;
      document.head.appendChild(s);
    };
    if (document.readyState === 'complete') setTimeout(load, 0);
    else window.addEventListener('load', () => setTimeout(load, 0), { once: true });
  } catch (_) {}
}

/** Called by analytics.track() for every event; only the three above are sent. */
export function reportConversion(name, props) {
  try {
    if (!started) return;
    const label = CONVERSION_LABELS[name];
    if (!label) return;
    // Only the customer app's store button counts, not the astrologer app's.
    if (name === 'app_store_click' && props && props.app === 'astrologer') return;
    const params = { send_to: `${GOOGLE_TAG_ID}/${label}` };
    if (name === 'wallet_recharged') {
      // Half the recharge: the platform's share, the same value the customer
      // app reports for its purchase conversion, so a rupee recharged on the
      // website and in the app are worth the same to Google's bidding.
      const value = Math.round((Number(props && props.amount) || 0) * PLATFORM_SHARE * 100) / 100;
      if (value > 0) { params.value = value; params.currency = 'INR'; }
    }
    // The booking reference, so Google never counts one booking twice (a reload of
    // the thank-you state, or the event firing again on the same request).
    if (name === 'puja_booking_requested' && props && props.booking_ref) params.transaction_id = String(props.booking_ref);
    // Beacon, so a tap that leaves for the Play Store is still delivered.
    params.transport_type = 'beacon';
    window.gtag('event', 'conversion', params);
  } catch (_) {}
}
