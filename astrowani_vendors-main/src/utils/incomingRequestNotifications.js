// Heads-up, actionable notification for incoming calls/video calls/chat requests — shows
// even when the app is backgrounded or fully killed (unlike the in-app-only popup in
// HomeScreen.js, which only works while that screen is mounted). Data-only FCM payloads
// from the backend land here via Firebase.js's onMessage/setBackgroundMessageHandler.
import { Platform } from 'react-native';
import notifee, { AndroidImportance, AndroidVisibility, AndroidCategory, AndroidStyle } from '@notifee/react-native';
import { startRinging, stopRinging } from './incomingRingtone';
import { translateAlert as translate, loadSavedLanguage } from '../context/LanguageContext';

const IS_IOS = Platform.OS === 'ios';

// ---------------------------------------------------------------------------
// iOS ACTION BUTTONS AND SOUND
//
// Everything below the `android:` key in displayNotification() is Android-only. For the
// whole of the iOS rollout this notification therefore had NO sound (notifee's iOS
// default is silent unless `sound` is set) and NO Accept/Reject buttons — `android.actions`
// does not cross platforms. Reported from TestFlight as "it even not rings, nothing, no
// sound comes" and "not able to pick it up from the notification bar", both exactly right.
//
// iOS buttons do not travel with the notification the way Android's do. They come from a
// CATEGORY registered with the system up front; the notification then names that category
// and iOS draws the matching buttons. The id is also what the backend puts in the APNs
// payload's `aps.category`, which is what gives a SYSTEM-RENDERED push (a killed app,
// where our JS never runs to build a notifee notification) the same two buttons.
//
// The action ids are deliberately the same strings the Android pressActions use —
// 'accept' and 'reject' — so index.js's shared handleNotificationAction switch needs no
// platform branch at all.
export const IOS_INCOMING_CATEGORY_ID = 'astrowani-incoming-request';

let iosCategoriesPromise = null;

/**
 * Register the category with iOS. MUST run at app STARTUP, not lazily.
 *
 * THE BUG THIS FIXES: this was only ever called from inside
 * displayIncomingRequestNotification, i.e. only when OUR JS posts a notification. On a
 * KILLED app our JS never runs at all — iOS renders the APNs alert itself. That alert
 * names `category: astrowani-incoming-request`, iOS looks it up, finds nothing registered,
 * and draws a plain two-line notification with no buttons. Which is exactly what was
 * reported: "at the top, New Chat Request, and just below it a simple line. But there is
 * no accept, reject, nothing."
 *
 * It also explains why the buttons appeared ONCE and then stopped: a session where the app
 * had already displayed a notification had the category registered as a side effect, so the
 * next push could use it. A fresh kill lost it again.
 *
 * iOS persists registered categories for the app, so doing this on every launch is cheap
 * and idempotent.
 */
export function registerIncomingRequestCategories() {
  return ensureIosCategories();
}

function ensureIosCategories() {
  if (!IS_IOS) return Promise.resolve();
  if (!iosCategoriesPromise) {
    iosCategoriesPromise = notifee
      .setNotificationCategories([
        {
          id: IOS_INCOMING_CATEGORY_ID,
          actions: [
            // destructive => rendered in red, and does NOT open the app, which is what a
            // decline should do.
            { id: 'reject', title: translate('common.reject'), destructive: true },
            // foreground: true brings the app up, mirroring the Android action's
            // `launchActivity: 'default'`. Accept has to open the app — it navigates
            // straight into the consultation.
            { id: 'accept', title: translate('common.accept'), foreground: true },
          ],
        },
      ])
      .catch((e) => {
        // Never let a failed category registration stop the notification itself from
        // being shown. Worst case it appears without buttons, which is still better than
        // the astrologer learning nothing at all.
        console.warn('[incomingRequestNotifications] iOS categories failed:', e?.message);
      });
  }
  return iosCategoriesPromise;
}

// TWO channels, and the difference is the whole point (fixed 2026-09-28).
//
// THE BUG: there was one channel, deliberately SILENT (sound: undefined, vibration: false),
// because incomingRingtone.js plays the ringtone itself. That works while the app is alive —
// and is exactly why astrologers were missing requests when it was not. With the app killed,
// an incoming request runs through Firebase's headless background handler, which rings for a
// second or two and is then killed by Android along with the whole process. The ringtone is a
// JS setInterval, so it dies with it. The notification itself survives (verified: process
// dead, notification still posted) but is silent, and its heads-up banner collapses into the
// shade after a few seconds. To the astrologer that is "it came for one second and vanished",
// and the customer sat there ringing out. Measured on an Android 14 emulator.
//
// THE FIX: when the app is NOT in the foreground, post on a channel that carries the sound and
// vibration itself, so ANDROID rings it — that keeps ringing whether or not our process is
// alive. When the app IS in the foreground we keep the silent channel and let
// incomingRingtone.js ring, because the app is alive by definition and this avoids the
// "ping then ring" double-sound that the old v1 channel caused.
//
// ⚠ Channel sound/vibration are IMMUTABLE once created on a device (Android platform
// restriction — Notifee cannot override them afterwards), so these ids must be bumped rather
// than edited to change sound behaviour on already-installed apps. That is why they are v4.
const CHANNEL_ID_SILENT = 'astrowani-incoming-requests-v4-silent';
const CHANNEL_ID_RINGING = 'astrowani-incoming-requests-v4-ringing';
// Kept so an upgrading device deletes older channels from notification settings.
const LEGACY_CHANNEL_IDS = [
  'astrowani-incoming-requests-v2',
  'astrowani-incoming-requests-v3-silent',
  'astrowani-incoming-requests-v3-ringing',
];
const channelsReady = {};

// The ringtone used to be started only from HomeScreen.js's popupQueue effect — which
// requires the React app to actually be mounted. That's fine while the app is open, but a
// killed-app push runs through Firebase's headless background handler (setBackgroundMessageHandler
// in Firebase.js), which calls displayIncomingRequestNotification() directly and never mounts
// HomeScreen — so the OS notification appeared but nothing ever rang (confirmed on a real
// device: notification shown, zero ringing). Starting/stopping the ringtone here instead, keyed
// to notification display/cancel, covers every app state uniformly. Tracked as a Set (not a
// single boolean) because more than one request can be queued — see HomeScreen.js's popupQueue
// — and ringing should only stop once none of them are still outstanding.
const activeNotificationIds = new Set();

async function ensureChannel(ringing) {
  const id = ringing ? CHANNEL_ID_RINGING : CHANNEL_ID_SILENT;
  if (!channelsReady[id]) {
    channelsReady[id] = notifee.createChannel({
      id,
      name: ringing ? 'Incoming Calls & Chats' : 'Incoming Calls & Chats (in app)',
      importance: AndroidImportance.HIGH,
      visibility: AndroidVisibility.PUBLIC,
      // Both channels are silent: RingingCallService (background/killed) and
      // incomingRingtone.js (foreground) own the real ringtone playback and vibration.
      sound: undefined,
      vibration: false,
    });
    // Best-effort tidy-up of superseded channels; never let it block a ringing request.
    LEGACY_CHANNEL_IDS.forEach((legacy) => {
      notifee.deleteChannel(legacy).catch(() => {});
    });
  }
  return channelsReady[id];
}

// Exported so Firebase.js can build a matching title for RingingCallService's own
// (silent) foreground notification without duplicating this switch.
export function titleFor(type) {
  if (type === 'incoming_video_call') return translate('popup.incomingVideoCall');
  if (type === 'incoming_call') return translate('popup.incomingCall');
  if (type === 'chat_request') return translate('popup.incomingChat');
  return 'Astrowani';
}

// "From <name>" under the title, in the app's language. Shared with Firebase.js so the
// notification and the ringing overlay always say the same thing.
export function bodyFor(callerName) {
  return callerName ? translate('popup.fromCaller', { name: callerName }) : undefined;
}

function callTypeFor(type) {
  if (type === 'incoming_video_call') return 'video';
  if (type === 'incoming_call') return 'audio';
  return 'chat';
}

// Shared key so display and cancel always compute the same notification id for the same
// request — calls key on roomId, chats (no room_id column) key on callerId.
function idKeyFor(payload) {
  return payload.roomId || payload.callerId;
}

// Returns the notification's id (also used as the notifee-side dedupe key, keyed to the
// room/caller so a duplicate socket+push delivery of the same request doesn't double-post).
// `foreground` says the React app is alive and on screen, so incomingRingtone.js can be
// trusted to ring. Anything else (backgrounded, or a headless push into a killed app) must
// use the ringing channel, because our process may be gone a second from now.
export async function displayIncomingRequestNotification(payload, { foreground = false } = {}) {
  const ringing = !foreground;
  // Killed app: nothing has read the saved language yet. Must run before any translate().
  await loadSavedLanguage();
  await ensureChannel(ringing);
  await ensureIosCategories();
  const type = payload.type;
  const isChat = type === 'chat_request';
  const notificationId = `incoming_${idKeyFor(payload) || Date.now()}`;

  const requestData = {
    table: isChat ? 'chat_requests' : 'call_requests',
    callType: callTypeFor(type),
    callerId: payload.callerId || '',
    callerName: payload.callerName || '',
    roomId: payload.roomId || '',
    sessionId: payload.sessionId || '',
    token: payload.token || '',
  };

  await notifee.displayNotification({
    id: notificationId,
    title: titleFor(type),
    body: bodyFor(payload.callerName),
    data: requestData,
    ios: {
      // Draws the Reject / Accept buttons registered in ensureIosCategories() above.
      categoryId: IOS_INCOMING_CATEGORY_ID,
      // iOS notifications are SILENT unless this is set. There is no iOS equivalent of
      // the Android channel split above (CHANNEL_ID_RINGING vs _SILENT), because the
      // foreground case on iOS is CallKit's full-screen UI rather than this notification,
      // so there is no in-app ringtone for this to double up against.
      sound: 'default',
      // An incoming notification while the app is OPEN is silent on iOS unless the app
      // says otherwise — the OS assumes you can already see it. An astrologer looking at
      // the dashboard is exactly who needs to hear a request arrive.
      foregroundPresentationOptions: {
        alert: true,
        badge: true,
        sound: true,
      },
      // NO `interruptionLevel`. It was set to 'timeSensitive' to break through Focus, which
      // requires the com.apple.developer.usernotifications.time-sensitive entitlement — and
      // this app's .entitlements holds only `aps-environment`, so the level is unentitled.
      // Apple documents an unentitled level as ignored, but the observed behaviour on a real
      // device was a notification delivered with NO SOUND, which is the one thing this block
      // exists to fix. Omitting it falls back to `active`, which rings normally.
      // Add it back only together with the entitlement, which needs a new build.
      critical: false,
    },
    android: {
      channelId: ringing ? CHANNEL_ID_RINGING : CHANNEL_ID_SILENT,
      importance: AndroidImportance.HIGH,
      category: AndroidCategory.CALL,
      ongoing: true,
      autoCancel: false,
      // ⚠ INTERIM MITIGATION (2026-09-29), NOT the real fix — see the note above
      // CHANNEL_ID_RINGING. `loopSound: true` here made Android's own short default
      // notification "ding" repeat back-to-back for as long as the notification stayed
      // up — sounding nothing like a phone ringing and reported as an "irritating loop".
      // false plays that ding ONCE per request (still audible, still actionable) instead
      // of looping it. The real fix (a phoneCall-type foreground service keeping the
      // actual InCallManager ringtone playing even with the app killed) is tracked
      // separately and needs a native build; this line can be reverted once that ships.
      loopSound: false,
      // NO fullScreenAction, deliberately (removed 2026-09-03).
      //
      // It used to be set here so an incoming request could launch the app full-screen over
      // a locked phone. The manifest declares USE_FULL_SCREEN_INTENT and the app targets
      // SDK 36, so on Android 14+ this counts as a calling app and the intent IS granted —
      // meaning Android threw the app to the foreground the instant a request arrived. The
      // astrologer therefore never got to use the Accept/Reject buttons below: by the time
      // they looked at the screen they were already inside the app, facing the in-app popup,
      // and had to action it a second time there. Reported as "I can't accept or reject from
      // the notification, it takes me into the app".
      //
      // Without it the notification presents as a heads-up banner when the screen is on, and
      // as a lock-screen notification when it is not — both of which show Reject and Accept
      // and can be actioned in place. It still RINGS in every app state, because that comes
      // from incomingRingtone.js (started right below), not from the full-screen intent —
      // and it still reads as a call to Android via AndroidCategory.CALL + HIGH importance.
      //
      // The trade-off, stated plainly: a locked phone no longer wakes straight into the app.
      // It shows a ringing, actionable notification on the lock screen instead. That is the
      // behaviour that was asked for; restoring the old one means putting this line back.
      visibility: AndroidVisibility.PUBLIC, // show the buttons on the lock screen, not just the title
      // App logo in the notification's large-icon slot (top-right corner) — mipmap
      // resource already bundled for the launcher icon, no extra asset needed.
      largeIcon: 'ic_launcher',
      pressAction: { id: 'default', launchActivity: 'default' },
      actions: [
        { title: translate('common.reject'), pressAction: { id: 'reject' } },
        { title: translate('common.accept'), pressAction: { id: 'accept', launchActivity: 'default' } },
      ],
    },
  });

  activeNotificationIds.add(notificationId);
  // Only ring from JS when the app is actually alive to keep doing it. On the background/
  // killed path the channel rings instead — starting a setInterval there would ring for the
  // second or two before Android kills the process and then stop dead, which is precisely
  // the symptom this change exists to remove.
  if (foreground) startRinging();

  return notificationId;
}

// Admin broadcast/personal notifications — sent from the admin dashboard with a freeform
// title (e.g. an astrologer persona name like "Manju Ji") and body text. Distinct from the
// incoming-request notifications above: no actions, no ongoing/ CALL category, plain tap-to-open.
export async function displayGenericNotification({ title, body, image, deepLink, campaignId, type }) {
  // Silent channel: an admin broadcast must not ring like an incoming consultation.
  await ensureChannel(false);
  await notifee.displayNotification({
    title: title || 'Astrowani',
    body,
    // Carried so the PRESS handler in index.js can route the tap and attribute the
    // open. Before this, the data was dropped at display time, so a tap on an admin
    // notification opened the app and went nowhere.
    data: {
      type: type || 'admin_broadcast',
      ...(deepLink ? { deepLink: String(deepLink) } : {}),
      ...(campaignId ? { campaignId: String(campaignId) } : {}),
    },
    android: buildGenericAndroid(image),
    ...(image ? { ios: { attachments: [{ url: String(image) }] } } : {}),
  }).catch(async (e) => {
    // A rejected attachment or style must not cost the whole notification. Retry
    // with the plain shape that has been working since this function was written.
    console.log('[notifications] rich notification refused, falling back to text:', e?.message);
    await notifee.displayNotification({
      title: title || 'Astrowani',
      body,
      data: {
        type: type || 'admin_broadcast',
        ...(deepLink ? { deepLink: String(deepLink) } : {}),
        ...(campaignId ? { campaignId: String(campaignId) } : {}),
      },
      android: buildGenericAndroid(null),
    });
  });
}

/**
 * The android block for a generic notification.
 *
 * THE largeIcon KEY IS OMITTED ENTIRELY when there is a picture, never set to
 * null. notifee's validator checks `objectHasProperty(android, 'largeIcon')`,
 * which is TRUE for a null value, and then rejects anything that is not a
 * number, string or object — so `largeIcon: null` THROWS and the astrologer sees
 * nothing at all for a campaign carrying an image. Omitting it is the Android
 * convention anyway: the logo thumbnail would otherwise sit on top of the
 * expanded picture.
 */
function buildGenericAndroid(image) {
  return {
    channelId: CHANNEL_ID_SILENT,
    importance: AndroidImportance.HIGH,
    pressAction: { id: 'default', launchActivity: 'default' },
    ...(image
      ? { style: { type: AndroidStyle.BIGPICTURE, picture: String(image) } }
      : { largeIcon: 'ic_launcher' }),
  };
}

export async function cancelIncomingRequestNotification(notificationId) {
  if (!notificationId) return;
  activeNotificationIds.delete(notificationId);
  if (activeNotificationIds.size === 0) {
    stopRinging();
  }
  try {
    await notifee.cancelNotification(notificationId);
  } catch (_) {
    // best-effort
  }
}

// The customer gave up (timed out, cancelled, or the backend's own stale-request sweep
// caught it) before the vendor acted — dismiss the matching heads-up notification so it
// doesn't sit there indefinitely advertising a request nobody's waiting on anymore.
export async function cancelIncomingRequestForKey(payload) {
  const key = idKeyFor(payload);
  if (!key) return;
  await cancelIncomingRequestNotification(`incoming_${key}`);
}
