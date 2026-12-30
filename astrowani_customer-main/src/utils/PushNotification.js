
import messaging from '@react-native-firebase/messaging';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform, PermissionsAndroid, AppState } from 'react-native';
import PushNotification from 'react-native-push-notification';
import Instance from '../api/ApiCall';
import { navigate, navigationRef } from './NavigationService';
import { openLive } from './openLive';
import { showAppUpdatePrompt } from '../components/AppUpdatePrompt';
import { showRateAstrowani } from '../components/RateAstrowaniPrompt';
import { openFreeCallFromInvite } from './freeCallInvite';
import {
  syncNotificationDevice, trackNotification, campaignIdOf, resolveDeepLink,
} from './notificationDevice';

const CHANNEL_ID = 'astrowani-default';

// Tracks which astrologer's chat (if any) the customer currently has open, so a chat-message
// push for that same conversation can be suppressed while they're already looking at it live
// via Supabase Realtime — set/cleared by ChatSessionScreen.js on mount/unmount. Still shows the
// notification normally for any other conversation, or once this chat is closed/backgrounded.
let activeChatAstrologerId = null;
export function setActiveChatAstrologerId(id) {
  activeChatAstrologerId = id || null;
}

PushNotification.configure({
  // Local notifications built by showLocalNotification() (including the ones raised from
  // setBackgroundMessageHandler below) fire this on tap instead of FCM's own
  // onNotificationOpenedApp/getInitialNotification — those only cover notifications the OS
  // auto-displayed, not ones our own JS constructed. userInfo carries the original data payload.
  onNotification: function (notification) {
    handleNotificationTap({ data: notification?.userInfo || {} });
  },
  popInitialNotification: true,
  requestPermissions: false, // permission is requested explicitly via requestUserPermission()
});

PushNotification.createChannel(
  {
    channelId: CHANNEL_ID,
    channelName: 'Astrowani Notifications',
    importance: 4, // IMPORTANCE_HIGH
    vibrate: true,
  },
  () => {},
);

function showLocalNotification(remoteMessage) {
  const title = remoteMessage?.notification?.title || remoteMessage?.data?.title;
  const message = remoteMessage?.notification?.body || remoteMessage?.data?.body;
  if (!message) return;
  // A picture, when the campaign carries one. Every notification this app has ever
  // sent has been two lines of grey text.
  //
  // `data.image` rather than a notification field: the backend puts the url in all
  // three places it can (data, android.notification.imageUrl, apns.fcm_options),
  // because each covers a state the others cannot — and THIS branch is the one that
  // runs while the app is foregrounded, where the OS renders nothing itself.
  //
  // `bigLargeIcon: ''` collapses the logo thumbnail while the big picture is
  // expanded, which is the Android convention; without it the logo sits on top of
  // the image.
  const image = remoteMessage?.data?.image || null;
  PushNotification.localNotification({
    channelId: CHANNEL_ID,
    smallIcon: 'ic_notification',
    // App logo in the notification's large-icon slot (top-right corner) — mipmap resource
    // already bundled for the launcher icon, no extra asset needed.
    largeIcon: 'ic_launcher',
    title,
    message,
    ...(image ? { bigPictureUrl: image, bigLargeIcon: '' } : {}),
    userInfo: remoteMessage?.data || {},
  });
}

// Sends the current FCM token to the backend so it can push to this device later.
// Silently no-ops if the user isn't logged in yet — OTP verification also sends the
// token directly as part of its own request.
async function syncTokenWithBackend(token) {
  try {
    const authToken = await AsyncStorage.getItem('token');
    if (!authToken || !token) return;
    await Instance.post(
      '/api/users/fcm-token',
      { fcmToken: token },
      { headers: { Authorization: `Bearer ${authToken}` } },
    );
    // The per-device record, which is what carries the permission state, the
    // platform and the app's language. The legacy call above stays because
    // twenty-five backend push sites still read `customers.fcm_token`.
    syncNotificationDevice({ token, force: true }).catch(() => {});
  } catch (_) {
    // best-effort — a missed sync just means push arrives once the token next refreshes
  }
}

// Called from App.js's startup, which AWAITS it before leaving the splash screen --
// so this must never throw. It used to: PermissionsAndroid.request rejects with
// "Tried to use permissions API while not attached to an Activity" when it runs
// before MainActivity is attached, or while the app is in the background (a cold
// start from a push, or the customer switching away during the splash). Sentry
// REACT-NATIVE-W, build 42, two customers. That rejection propagated into App.js's
// bootstrap, so setIsLoading(false) never ran and the app could sit on the splash.
//
// Now: never throws, and if Android refused because there was no Activity, it asks
// once more the next time the app is in the foreground.
let permissionRetryArmed = false;

function retryPermissionWhenActive() {
  if (permissionRetryArmed) return;
  permissionRetryArmed = true;
  const retry = () => {
    permissionRetryArmed = false;
    askNotificationPermission().catch(() => {});
  };
  if (AppState.currentState === 'active') {
    // Already foregrounded: the Activity was simply not attached yet.
    setTimeout(retry, 1500);
    return;
  }
  const sub = AppState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    sub.remove();
    retry();
  });
}

async function askNotificationPermission() {
  // ── REPORT THE ANSWER, WHATEVER IT IS ──────────────────────────────────────
  // This is the only moment a REFUSAL can ever be recorded. Until 2026-11-07 the
  // denial branches below did nothing but console.log, so a customer who tapped
  // "Don't allow" was indistinguishable in the database from one who had never
  // been asked and one who had uninstalled — 4,568 of 4,857 customers sat in that
  // single undifferentiated bucket.
  //
  // `force: true` bypasses the sync throttle: an answer is exactly the event the
  // throttle must not swallow.
  if (Platform.OS == 'android' && Platform.Version >= 33) {
    const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    syncNotificationDevice({ force: true, asked: true }).catch(() => {});
    if (granted == PermissionsAndroid.RESULTS.GRANTED) {
      getFCMToken()
    } else {
      console.log('Permission Denied');
    }
  } else {
    const authStatus = await messaging().requestPermission();
    const enabled = authStatus === messaging.AuthorizationStatus.AUTHORIZED || authStatus === messaging.AuthorizationStatus.PROVISIONAL;
    syncNotificationDevice({ force: true, asked: true }).catch(() => {});
    if (enabled) {
      console.log('Authorization status:', authStatus);
      getFCMToken()
    }
  }
}

/**
 * Has the OS already been asked, with no further dialog to show? Never prompts.
 *
 * Added 2026-10-04 because `requestUserPermission()` doing exactly what it should —
 * `PermissionsAndroid.request()` resolving instantly with the existing answer, with
 * no dialog, whenever Android has already decided — read from the outside as a
 * broken button: tap "Yes, notify me" and nothing visibly happens. Callers that show
 * their own explainer before asking (notifyMe.js) check this FIRST, so that explainer
 * only appears when there is an OS prompt left for it to lead into.
 */
export async function hasNotificationPermission() {
  try {
    if (Platform.OS === 'android') {
      if (Platform.Version >= 33) {
        return await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      }
      // Pre-13 Android has no runtime notification permission to ask for — notifications
      // just work once the FCM token exists, so there is never an OS dialog to lead into.
      return true;
    }
    const status = await messaging().hasPermission();
    return status === messaging.AuthorizationStatus.AUTHORIZED
      || status === messaging.AuthorizationStatus.PROVISIONAL;
  } catch (_) {
    // Unknown fails toward "not granted" — worst case we show an explainer for a
    // permission that turns out already settled, which is harmless. The opposite
    // failure (silently skipping a real ask) is the one worth avoiding.
    return false;
  }
}

export async function requestUserPermission() {
  const isAndroidPrompt = Platform.OS == 'android' && Platform.Version >= 33;
  // A permission dialog needs a foreground Activity. Don't even try from the
  // background -- wait for the customer to come back.
  if (isAndroidPrompt && (AppState.currentState === 'background' || AppState.currentState === 'inactive')) {
    retryPermissionWhenActive();
    return;
  }
  try {
    await askNotificationPermission();
  } catch (e) {
    console.log('Notification permission request failed; will retry when active:', e?.message);
    if (isAndroidPrompt) retryPermissionWhenActive();
  }
}
/**
 * iOS ONLY, and it is what makes push work there at all.
 *
 * On iOS an FCM token cannot exist until APNs has handed the device its own token,
 * and that arrives asynchronously some time after the permission dialog is answered.
 * Call `getToken()` before then and firebase-messaging throws
 * "You must be running on a physical device and your device must be registered for
 * remote messages" -- which this function used to catch, log, and give up on. The
 * result was a phone that had granted notifications, had a working connection, and
 * had simply never told the backend a token existed, so nothing was ever pushed to
 * it. Exactly what was reported from the first TestFlight round (2026-10-24): the
 * in-app notification list filled up normally while nothing appeared outside the app.
 *
 * `registerDeviceForRemoteMessages()` is the documented way to wait for that
 * registration; it is idempotent and resolves immediately once it has happened.
 * Android registers as part of Play Services and needs none of this.
 */
async function ensureRegisteredForRemoteMessages() {
  if (Platform.OS !== 'ios') return;
  try {
    if (!messaging().isDeviceRegisteredForRemoteMessages) {
      await messaging().registerDeviceForRemoteMessages();
    }
  } catch (e) {
    // Non-fatal: getToken below retries, and its own failure is handled there.
    console.log('registerDeviceForRemoteMessages failed:', e?.message);
  }
}

// Retried, with a widening gap, because the first attempt legitimately loses the race
// with APNs on a cold start. Giving up after one try is what broke iOS push; giving up
// after ~30s of trying means something is actually wrong, and `onTokenRefresh` below is
// still there as the long-stop.
const TOKEN_RETRY_DELAYS_MS = [0, 1500, 4000, 10000, 15000];

const getFCMToken = async (attempt = 0) => {
  try {
    await ensureRegisteredForRemoteMessages();
    let token = await messaging().getToken();
    if (!token) throw new Error('empty token');
    await AsyncStorage.setItem('fcmToken', token);
    console.log('FCM Token:', token);
    await syncTokenWithBackend(token);
  } catch (error) {
    const next = attempt + 1;
    if (next < TOKEN_RETRY_DELAYS_MS.length) {
      console.log(`FCM token not ready (${error?.message}) — retry ${next}`);
      setTimeout(() => { getFCMToken(next).catch(() => {}); }, TOKEN_RETRY_DELAYS_MS[next]);
      return;
    }
    console.error('Error fetching FCM Token:', error);
  }
};

messaging().onTokenRefresh(async token => {
  await AsyncStorage.setItem('fcmToken', token);
  await syncTokenWithBackend(token);
});

// ── RE-SYNC ON EVERY FOREGROUND ───────────────────────────────────────────────
// A token can stop being the right one without this app ever being told. Deleting
// and reinstalling an iOS app invalidates its APNs token, so the phone comes back
// with a NEW FCM token while the backend still holds the old one -- and a send to a
// known-but-dead token is ACCEPTED by FCM and reported as a success, then dropped
// silently by Apple. Nothing appears on the phone and nothing looks wrong anywhere:
// push_success 1, push_failure 0, no error. That is exactly the state this app was
// found in on 2026-10-26, after the tester reinstalled to escape a stuck screen.
//
// `onTokenRefresh` above is not enough on its own: it fires when Firebase decides the
// token changed, which it cannot do for the launch where the app is brand new to the
// device and has already read its token before anything was listening.
//
// So the token is re-sent whenever the app comes back to the foreground. It is a
// cheap idempotent write on a path the customer is not waiting for, and it converts
// "push silently stopped working" into "push works again the next time they open the
// app", which is the behaviour anyone would assume it already had.
let lastTokenSyncAt = 0;
AppState.addEventListener('change', (state) => {
  if (state !== 'active') return;
  // Not on every single foreground -- a customer flicking between apps should not
  // generate a write per switch. A minute is far below how often a token changes and
  // far above how often this can be triggered by hand.
  if (Date.now() - lastTokenSyncAt < 60000) return;
  lastTokenSyncAt = Date.now();
  getFCMToken().catch(() => {});
  // Also re-report the permission state. Somebody can switch notifications off in
  // system settings without this app being told anything at all, and a foreground
  // is the only chance we get to notice.
  syncNotificationDevice().catch(() => {});
});

messaging().onMessage(async remoteMessage => {
  console.log('Foreground remoteMessage:', remoteMessage);

  // It arrived. Reported before the suppression check below, because a chat
  // notification we deliberately do not DRAW was still delivered — recording it
  // only when something is shown would understate delivery for the one case we
  // suppress on purpose.
  const campaignId = campaignIdOf(remoteMessage);
  if (campaignId) trackNotification(campaignId, 'delivered').catch(() => {});

  // Customer is already looking at this exact conversation live via Realtime — a system
  // notification for the same message on top of that is just noise. Any other chat, or once
  // this one is closed/backgrounded, still notifies normally (setBackgroundMessageHandler
  // below is unaffected — the app can't be foregrounded on this chat while backgrounded).
  const isOpenChatMessage =
    remoteMessage?.data?.type === 'chat_message' &&
    activeChatAstrologerId &&
    remoteMessage?.data?.astrologerId === activeChatAstrologerId;
  if (isOpenChatMessage) return;

  // Android/iOS both need a manual local notification while the app is foregrounded —
  // FCM only auto-displays the system-tray notification when the app is backgrounded/killed.
  showLocalNotification(remoteMessage);

  // Handle incoming call notifications
  if (remoteMessage?.data?.type === 'incoming_call') {
    console.log('Incoming call notification received in foreground');
    // This will be handled by the VoiceCallScreen component
    // The component should listen for this message and show the incoming call UI
  }

  // updateNotificationCount();
})

messaging().setBackgroundMessageHandler(async remoteMessage => {
  console.log('Background remoteMessage:', remoteMessage);

  // Delivery, reported from the background. This handler runs for data-carrying
  // messages even when the app is killed, which is the only reason delivery can be
  // measured at all for somebody who never opens the notification.
  const bgCampaignId = campaignIdOf(remoteMessage);
  if (bgCampaignId) await trackNotification(bgCampaignId, 'delivered').catch(() => {});

  // EVERY message reaching a backgrounded app was being shown TWICE: once by the
  // OS and once by us. A push carrying a `notification` block is auto-displayed by
  // Android in the system tray, and — because it also carries `data` — this
  // handler still runs and posted a second, identical local notification. That is
  // the duplicate chat notification reported on 2026-09-02, and it applied to
  // every titled push: chat messages, order updates, delivered reports, free-call
  // reminders, referral rewards.
  //
  // Data-only pushes (admin broadcast/personal — see backend notificationRoutes.js)
  // are NOT auto-displayed, so for those this handler is the only thing that shows
  // anything, and it must still run. That is the case this handler exists for, and
  // why it cannot simply be deleted.
  //
  // So: display only what the OS will not.
  if (remoteMessage?.notification) return;

  showLocalNotification(remoteMessage);
});


// Tapping the persistent "call/chat still in progress" notification (see
// activeSessionNotification.js) must land back on the live session, not the app's normal
// start screen — the OS's default "bring app to front" only resumes the right screen if
// the app process survived the background; if Android killed it, a plain foreground-bring
// re-mounts fresh at the initial route with no memory of where the customer was. Storing
// the target here and consuming it in Navigation.js (on ready + on next foreground) covers
// both cases, same pattern as the vendor app's pendingCallNavigation for notification Accept.
async function handleActiveSessionTap(data) {
  const params = (() => { try { return JSON.parse(data.params || '{}'); } catch (_) { return {}; } })();
  if (navigationRef.isReady()) {
    navigationRef.navigate(data.screen, params);
  } else {
    await AsyncStorage.setItem('pendingSessionNavigation', JSON.stringify({ screen: data.screen, params }));
  }
}

/**
 * Route a notification tap.
 *
 * EXPORTED (2026-11-07) so the in-app list can use the SAME router as a tap on the
 * banner. Those two used to be different code: the banner had this table, and the
 * list had one branch for free-call invites and nothing else — so an order update
 * or a support reply opened the app and sat there. Keeping one router means a type
 * that works from the banner works from the list, for free.
 */
export function handleNotificationTap(remoteMessage) {
  const type = remoteMessage?.data?.type;

  // They tapped it. Recorded before anything can go wrong with the navigation, so
  // a destination that fails still counts as a tap — otherwise a routing bug would
  // read as nobody being interested.
  const campaignId = campaignIdOf(remoteMessage);
  if (campaignId) trackNotification(campaignId, 'clicked').catch(() => {});

  // ── A CAMPAIGN'S OWN DESTINATION WINS ─────────────────────────────────────
  // The table below maps a fixed `type` to a fixed screen, which is why an admin
  // broadcast has always landed on the notification list and nowhere else. A
  // `deepLink` set on the campaign overrides that, and `resolveDeepLink` is an
  // ALLOWLIST — a name no navigator knows falls through to the table rather than
  // navigating nowhere, which is what a typo would otherwise do.
  // "X is live now": straight into that live, not just the Live tab. Needs a
  // navigator; a cold start falls through to the Live tab via the deep link below.
  const liveSessionId = remoteMessage?.data?.liveSessionId;
  if (liveSessionId && navigationRef.isReady()) {
    openLive({ sessionId: liveSessionId, astrologerId: remoteMessage?.data?.astrologerId }).catch(() => {});
    return;
  }

  const deepLink = resolveDeepLink(remoteMessage?.data?.deepLink);
  if (deepLink) {
    // The player with no video asked for means today's katha. `id: undefined` is
    // deliberate: without it, a player already open would keep its old video.
    const params = deepLink === 'VideoPlayer' ? { id: undefined } : undefined;
    if (navigationRef.isReady()) {
      navigationRef.navigate(deepLink, params);
    } else {
      // Tapped while the app was closed: there is no navigator yet. Navigation.js
      // picks this up as soon as it is ready.
      AsyncStorage.setItem('pendingSessionNavigation', JSON.stringify({ screen: deepLink, params })).catch(() => {});
    }
    return;
  }

  if (type === 'admin_broadcast' || type === 'admin_personal' || type === 'automation' || type === 'campaign') {
    navigate('NotificationScreen');
  } else if (type === 'free_call_invite') {
    // Admin invite to the free 7-minute call: open the booking on Home.
    openFreeCallFromInvite();
  } else if (type === 'astrologer_free') {
    // "They're free now!" from the notify-me waitlist (src/waitlist.js). This push has
    // existed since the waitlist was built but nothing handled the tap, so it opened
    // the app's home screen and the customer had to go and find the astrologer
    // themselves — which is most of the value of the notification gone. Land them on
    // the profile, where every action button is.
    const astrologerId = remoteMessage?.data?.astrologerId;
    if (astrologerId) {
      // AstrologerInfo needs a `person`; the push carries only an id, so give it the
      // minimum it can render and let the screen fetch the rest. No autoAction — being
      // told someone is free is not consent to start a paid call.
      navigate('AstrologerInfo', { person: { userId: astrologerId, _id: astrologerId } });
    } else {
      navigate('NotificationScreen');
    }
  } else if (type === 'voice_note') {
    navigate('VoiceNotes');
  } else if (type === 'puja_update' || type === 'puja_referral') {
    // Book a Pandit progress (pandit assigned, confirmed, ...) and puja referral gifts.
    // Both are about a puja booking, and My Pujas is where bookings are listed. Routed by
    // type rather than a deep link so rows written before this screen existed also land.
    navigate('MyPujas');
  } else if (type === 'report_delivered' || type === 'order_update') {
    // 'order_update' is the shipped / out-for-delivery / delivered / cancelled push sent
    // from the admin Orders page (adminRoutes.js STATUS_PUSH). Same destination as a
    // delivered report — My Orders is where the tracking timeline lives.
    navigate('MyOrders');
  } else if (type === 'support_reply') {
    // A support reply is only useful if tapping it lands in the conversation it
    // belongs to — a push that opens the app's home screen makes the person hunt
    // for the answer they were just told about.
    const conversationId = remoteMessage?.data?.conversationId;
    navigate('SupportChat', conversationId ? { conversationId } : undefined);
  } else if (type === 'active_session') {
    handleActiveSessionTap(remoteMessage.data);
  } else if (type === 'app_update' || type === 'app_review') {
    // Tapping a store-prompt push raises the matching in-app popup rather than
    // jumping straight to the Play Store: the popup carries the reason and the
    // "Later" option, and — for app_update — re-checks with the server first, so a
    // push that arrives after the user has already updated shows nothing at all.
    if (type === 'app_update') {
      showAppUpdatePrompt();
    } else {
      showRateAstrowani({ context: 'push' });
    }
  }
}

messaging().getInitialNotification().then(remoteMessage => {
  if (remoteMessage) {
    console.log('Initial remoteMessage:', remoteMessage);
    handleNotificationTap(remoteMessage);
  }
})

// Handle incoming call notifications
messaging().onNotificationOpenedApp(remoteMessage => {
  console.log('Notification opened from background:', remoteMessage);
  if (remoteMessage?.data?.type === 'incoming_call') {
    console.log('Incoming call notification opened');
  } else {
    handleNotificationTap(remoteMessage);
  }
});