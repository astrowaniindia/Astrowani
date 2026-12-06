// HomeScreen.js — Vendor side
// Listens via Supabase Realtime for incoming chat/call requests
// Shows IncomingRequestCard inline at the top of the dashboard (NOT a modal — see that
// component) → Accept navigates to session screen, Reject updates status
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Image,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  Alert,
  BackHandler,
  Animated,
  Pressable,
  RefreshControl,
  AppState,
  DeviceEventEmitter,
  Platform,
  PermissionsAndroid,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { scale, verticalScale, moderateScale } from '../../utils/Scaling';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { COLORS } from '../../Theme/Colors';
import Instance from '../../api/ApiCall';
import AsyncStorage from '@react-native-async-storage/async-storage';
import IncomingRequestCard from '../../components/IncomingRequestCard';
import { getFreeIntroCallState, setFreeIntroCall } from '../../api/FreeIntroCallApi';
import showToast from '../../utils/showToast';
import { supabase } from '../../api/SupabaseClient';
import { getPendingRequests } from '../../api/SessionApi';
import io from 'socket.io-client';
import { SOCKET_URL } from '../../config/api';
import MissedSessionsHome from '../../components/MissedSessionsHome';
import HomeBanner from '../../components/HomeBanner';
import OngoingSessionBar from '../../components/OngoingSessionBar';
import OverlayPermissionModal from '../../components/OverlayPermissionModal';
import { isVendorProfileComplete, ensureVendorProfileComplete, fetchAstrologerRow } from '../../utils/vendorProfile';
import { requestUserPermission } from '../../utils/Firebase';
import { acceptRequest, rejectRequest } from '../../utils/incomingRequestActions';
import { endCallKitCallForRequest, REQUEST_RESOLVED_EVENT } from '../../utils/callKeep';
import { startRinging, stopRinging } from '../../utils/incomingRingtone';
import { stopRingingService } from '../../utils/ringingForegroundService';
import { cancelIncomingRequestNotification } from '../../utils/incomingRequestNotifications';
import { LanguageContext } from '../../context/LanguageContext';
import PushDisabledBar from '../../components/PushDisabledBar';
import { captureEvent } from '../../utils/Analytics';
import { getDeviceId } from '../../utils/deviceId';
import { forceSignOutLocally, isStillSignedIn } from '../../utils/deviceSession';
import { showStatusPopup } from '../../components/StatusPopup';
import { isLiveMounted, publishIncoming } from '../../utils/liveControl';

// Same key scheme as incomingRequestNotifications.js's idKeyFor — must match so accept/reject/
// dismiss here also cancels the OS notification (and its ringtone tracking) for the same request.
const notifIdFor = (item) => {
  const key = item?.roomId || item?.callerId;
  return key ? `incoming_${key}` : null;
};

// Camera + microphone are asked for HERE, at the Go Live tap, rather than letting
// GoLiveScreen's own setup() raise the dialog as it mounts.
//
// Android's Activity.requestPermissions() walks the whole view tree
// (cancelInputsAndStartExitTransition -> ViewGroup.dispatchCancelPendingInputEvents) and
// React Native's PermissionsModule calls it from the native-modules thread, not the UI
// thread. Asking mid-navigation therefore reads that tree while the UI thread is still
// mutating it to mount the new screen, and a null child slot crashes the app with an
// uncaught NullPointerException on a background thread. Asked on a settled screen, there
// is no concurrent mutation to race.
//
// GoLiveScreen keeps its own check as the backstop, for the resume path that reaches it
// without a tap (activeSessionResume). That is not a second dialog: PermissionsModule
// resolves already-granted permissions without going near requestPermissions().
//
// FAILS OPEN, like the customer app's ensureCallPermissions: only an explicit denial
// returns false. A thrown bridge error proceeds and lets GoLiveScreen ask again, so the
// worst case is today's behaviour rather than a broadcast blocked by a misfiring probe.
// Android only — iOS has no PermissionsAndroid and its prompt comes from getUserMedia.
const ensureBroadcastPermissions = async () => {
  if (Platform.OS !== 'android') return true;
  const wanted = [
    PermissionsAndroid.PERMISSIONS.CAMERA,
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  ];
  try {
    const held = await Promise.all(wanted.map((p) => PermissionsAndroid.check(p)));
    if (held.every(Boolean)) return true;
    const res = await PermissionsAndroid.requestMultiple(wanted);
    return wanted.every((p) => res[p] === PermissionsAndroid.RESULTS.GRANTED);
  } catch (e) {
    console.log('[goLive] permission pre-check failed, continuing:', e?.message || e);
    return true;
  }
};

// On-brand animated toggle (replaces the default RN Switch for a cleaner look).
const ServiceToggle = ({ value, onValueChange }) => {
  const anim = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: value ? 1 : 0, duration: 200, useNativeDriver: false }).start();
  }, [value, anim]);

  const trackColor = anim.interpolate({ inputRange: [0, 1], outputRange: ['#E2E2E6', COLORS.green] });
  const thumbTranslate = anim.interpolate({ inputRange: [0, 1], outputRange: [3, 25] });

  return (
    <Pressable onPress={() => onValueChange(!value)} hitSlop={8}>
      <Animated.View style={[toggleStyles.track, { backgroundColor: trackColor }]}>
        <Animated.View style={[toggleStyles.thumb, { transform: [{ translateX: thumbTranslate }] }]} />
      </Animated.View>
    </Pressable>
  );
};

const toggleStyles = StyleSheet.create({
  track: {
    width: scale(52),
    height: verticalScale(30),
    borderRadius: moderateScale(16),
    justifyContent: 'center',
  },
  thumb: {
    width: scale(24),
    height: scale(24),
    borderRadius: scale(12),
    backgroundColor: '#fff',
    position: 'absolute',
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 2,
  },
});

const HomeScreen = () => {
  const navigation = useNavigation();
  // Declared FIRST: the forced-sign-out hook below lists `t` in its deps, and it
  // used to be declared ~30 lines later. Release builds compile const to var, so
  // that read `undefined` instead of throwing — no crash, but a stale language.
  const { t } = useContext(LanguageContext);

  // Ends this session when another device has taken the account over. Shared by the
  // live socket event and the on-foreground re-check below, so both routes behave
  // identically no matter which notices first.
  const forcedOutRef = useRef(false);
  const handleForcedSignOut = useCallback(async () => {
    if (forcedOutRef.current) return;   // one popup, one reset — never a pile-up
    forcedOutRef.current = true;
    try { stopRinging(); } catch (_) {}
    await forceSignOutLocally();
    showStatusPopup({
      variant: 'info',
      title: t('device.signedOutTitle'),
      message: t('device.signedOutBody'),
      buttonText: t('device.signedOutOk'),
      onClose: () => navigation.reset({ index: 0, routes: [{ name: 'Login' }] }),
    });
  }, [navigation, t]);

  // A device that was backgrounded or killed never receives the live
  // force_signed_out event, so re-check whenever the app comes back to the
  // foreground. isStillSignedIn fails OPEN — only an explicit "your device row is
  // gone" ends the session, never a network blip.
  useEffect(() => {
    const sub = AppState.addEventListener('change', async (next) => {
      if (next !== 'active' || forcedOutRef.current) return;
      const ok = await isStillSignedIn();
      if (!ok) handleForcedSignOut();
    });
    return () => sub.remove();
  }, [handleForcedSignOut]);

  const socketRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [callEnabled, setCallEnabled] = useState(true);
  const [videoCallEnabled, setVideoCallEnabled] = useState(true);
  const [chatEnabled, setChatEnabled] = useState(true);
  const [data, setData] = useState(null);
  const [charges, setCharges] = useState(null);
  const [isLive, setIsLive] = useState(false);
  // Master online/offline switch — independent of GO LIVE (isLive) and the service toggles below.
  const [isOnline, setIsOnline] = useState(true);
  const [user, setUser] = useState(null);
  // Profile-completion gate: when false the dashboard's actions are locked.
  const [profileComplete, setProfileComplete] = useState(true);

  // Popup state — a QUEUE, not a single value. A single popupData object used to mean a
  // second incoming request (different customer, or a socket/Realtime race for the same
  // one) silently overwrote/dropped the first — that request's row was left pending until
  // the 75s backend sweep flipped it to missed, with no popup ever shown for it. Now every
  // incoming request is queued and shown one at a time, advancing on accept/reject/dismiss.
  const [popupQueue, setPopupQueue] = useState([]);
  // Seconds left on the "customer is deciding whether to buy more minutes" reservation.
  // null when not held. Anchored to a deadline rather than decremented, so a throttled
  // JS thread cannot leave a dead banner on screen (the timer-drift rule in CLAUDE.md).
  // The astrologer's own free-introductory-call switch. `null` until the first read;
  // { available:false } hides the card entirely (pre-migration, or the read failed —
  // one optional card must not be able to break the dashboard).
  const [introCall, setIntroCall] = useState(null);
  const [introSaving, setIntroSaving] = useState(false);
  const [holdUntil, setHoldUntil] = useState(null);
  const [holdLeft, setHoldLeft] = useState(0);

  // Read the switch once on mount. Resolves to {available:false} on any failure.
  useEffect(() => {
    let dead = false;
    getFreeIntroCallState().then((st) => { if (!dead) setIntroCall(st); });
    return () => { dead = true; };
  }, []);

  const toggleIntroCall = useCallback(async (next) => {
    if (introSaving || !introCall?.available || introCall.managedByAdmin) return;

    // Turning OFF is the gated direction. Warn BEFORE the request when we can already
    // see it will be refused, so the switch never flips to a state the server will not
    // accept — same posture as the availability toggles.
    if (!next && introCall.canDisable === false) {
      Alert.alert(
        t('home.introCallLockedTitle'),
        t('home.introCallLockedBody', {
          remaining: introCall.remaining ?? 0,
          required: introCall.required ?? 0,
        }),
      );
      return;
    }

    setIntroSaving(true);
    // Optimistic, then reverted from the server's own answer if it refuses — a switch
    // that shows a state the backend rejected is worse than one that moves late.
    setIntroCall((prev) => (prev ? { ...prev, enabled: next } : prev));
    try {
      const res = await setFreeIntroCall(next);
      setIntroCall((prev) => ({ ...(prev || {}), ...res, available: true }));
      showToast(next ? t('home.introCallOn') : t('home.introCallOff'));
    } catch (err) {
      setIntroCall((prev) => ({
        ...(prev || {}),
        ...(err.state && err.state.available ? err.state : {}),
        enabled: !next,
      }));
      Alert.alert(t('common.error'), err.message);
    } finally {
      setIntroSaving(false);
    }
  }, [introCall, introSaving, t]);

  // Recomputed from the deadline each tick, never decremented.
  useEffect(() => {
    if (!holdUntil) { setHoldLeft(0); return undefined; }
    const tick = () => {
      const left = Math.ceil((holdUntil - Date.now()) / 1000);
      if (left <= 0) { setHoldUntil(null); setHoldLeft(0); return; }
      setHoldLeft(left);
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [holdUntil]);
  const popupData = popupQueue[0] || null;
  const popupVisible = popupQueue.length > 0;
  const scrollRef = useRef(null);

  // The request card lives at the TOP of the dashboard, so it is only any use if the
  // astrologer is actually looking at the top of the dashboard. A request can land while
  // they are scrolled down, or on another screen pushed over this one (Wallet, Profile,
  // Session History) — this stack keeps HomeScreen mounted underneath, so the card is
  // sitting there unseen. Bring them to it: pop back to the dashboard and scroll to top.
  // Runs on the 0 -> non-empty transition only, so it cannot fight the astrologer's own
  // scrolling while a request is already on screen.
  const hadRequestRef = useRef(false);
  useEffect(() => {
    const hasRequest = popupQueue.length > 0;
    if (hasRequest && !hadRequestRef.current) {
      try {
        // Not while live: popping would unmount GoLiveScreen and end the broadcast. The
        // live screen shows this request itself (publishIncoming below).
        if (navigation.canGoBack() && !isLiveMounted()) navigation.popToTop();
      } catch (_) { /* best effort — never let navigation break the ring */ }
      // After the pop, so the ScrollView we scroll is the one now on screen.
      setTimeout(() => scrollRef.current?.scrollTo({ y: 0, animated: true }), 120);
    }
    hadRequestRef.current = hasRequest;
  }, [popupQueue.length, navigation]);

  // Ring continuously (re-triggered ringtone + vibration, see incomingRingtone.js) for as long
  // as there's anything in the queue and the app is in the FOREGROUND (active).
  // When backgrounded / in recent apps, RingingCallService (native foreground service) is the
  // sole authority for ringing and overlay banner — avoiding double ringing.
  useEffect(() => {
    const handleAppState = (next) => {
      if (next === 'active' && popupQueue.length > 0) {
        stopRingingService().catch(() => {});
        startRinging();
      } else if (next !== 'active') {
        stopRinging();
      }
    };
    const sub = AppState.addEventListener('change', handleAppState);

    if (popupQueue.length > 0) {
      if (AppState.currentState === 'active') {
        startRinging();
        stopRingingService().catch(() => {});
      }
    } else {
      stopRinging();
      stopRingingService().catch(() => {});
    }

    return () => {
      sub.remove();
      stopRinging();
    };
  }, [popupQueue.length]);

  // Add an incoming request to the queue, de-duped by requestId/roomId (the same request
  // can arrive via both the socket fast-path and the Supabase Realtime INSERT).
  const enqueuePopup = (item) => {
    setPopupQueue((prev) => {
      const exists = prev.some(
        (p) =>
          (item.requestId && p.requestId === item.requestId) ||
          (item.roomId && p.roomId === item.roomId)
      );
      if (exists) return prev;
      // receivedAt stamps when the request actually reached this device, so
      // incomingRequestActions.js can report how long the astrologer took to decide.
      // Set here (not at accept time) because this is the only point that knows when
      // the popup started ringing.
      return [...prev, { ...item, receivedAt: Date.now() }];
    });
  };

  /**
   * Ask the server what is still pending and queue it.
   *
   * THE SOCKET IS NOT A RELIABLE DELIVERY CHANNEL ON iOS. The moment the app is
   * backgrounded the OS suspends it and the socket drops, so an `incoming_chat` /
   * `incoming_call` emitted in that window reaches nobody — Socket.io does not replay
   * events to a client that was absent when they fired. Coming back to the foreground
   * reconnects the socket, but the request that arrived meanwhile is simply gone.
   *
   * This ran exactly ONCE, inside initRequestListener's mount effect, which covers only a
   * COLD start. The reported case is the other one and is far more common: the astrologer
   * taps the notification, the app was already mounted and merely backgrounded, so nothing
   * re-fetches — and they arrive at a dashboard with no card on it, for a customer who is
   * still waiting. "I click on notification it brings me to dashboard but it is not even
   * present there too."
   *
   * enqueuePopup de-dupes on requestId/roomId, so running this alongside a socket event
   * for the same row is a harmless no-op.
   */
  const refreshPendingRequests = useCallback(async () => {
    try {
      const pending = await getPendingRequests();
      if (pending?.call) enqueuePopup(pending.call);
      if (pending?.chat) enqueuePopup(pending.chat);
    } catch (e) {
      console.warn('[Vendor] pending-request catch-up fetch failed:', e?.message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every return to the foreground, not just the first mount. This is the half that was
  // missing; see refreshPendingRequests above for why the socket cannot cover it.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') refreshPendingRequests();
    });
    return () => sub.remove();
  }, [refreshPendingRequests]);

  // A request answered or declined on the CallKit screen never touched this queue, because
  // nothing on that path goes through handleAccept or a socket cancellation. The entry
  // stayed, and since the ringtone is driven by `popupQueue.length > 0` the phone went on
  // ringing after the chat had already opened — and the card sat rendering underneath
  // whatever screen was on top, which is what "the popup gets invisible" was.
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(REQUEST_RESOLVED_EVENT, (data) => {
      dismissPopupIfMatches(data || {});
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  useEffect(() => {
    let cancelled = false;
    (async () => {
      const authToken = await AsyncStorage.getItem('token');
      if (cancelled) return;
      console.log('[Vendor] Connecting socket to:', SOCKET_URL);
      socketRef.current = io(SOCKET_URL, { auth: { token: authToken } });
      socketRef.current.on('connect', () => {
        console.log('[Vendor] Socket connected:', socketRef.current.id);
      });
      socketRef.current.on('connect_error', (err) => {
        // Transient (e.g. backend waking up) — log as warning so it doesn't throw a dev redbox.
        console.log('[Vendor] Socket connection error (will retry):', err.message);
      });
    })();
    return () => {
      cancelled = true;
      if (socketRef.current) socketRef.current.disconnect();
    };
  }, []);

  // Re-sync the FCM token on every Home mount (app open) — Registration.js only ever
  // saved it once, at signup, so long-lived sessions and token rotation were never reflected.
  useEffect(() => {
    requestUserPermission();
  }, []);

  // ─── Back handler ──────────────────────────────────────────────────────────
  useFocusEffect(
    useCallback(() => {
      const onBackPress = () => true;
      const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => subscription.remove();
    }, [])
  );

  // Dismiss the incoming-call popup if the cancellation/update refers to the request
  // currently being shown. Uses a functional updater so it never reads stale popup state.
  const dismissPopupIfMatches = (data) => {
    // iOS: dismiss the native CallKit incoming-call screen too, not just our in-app
    // popup. Called unconditionally and BEFORE the queue filter below, because on iOS the
    // ringing call may not be in this queue at all — a VoIP push can wake a killed app
    // straight into a CallKit ring with HomeScreen not yet mounted. No-op on Android and
    // when the request did not arrive via CallKit.
    //
    // Known gap, accepted: if HomeScreen is not mounted at all there is no socket here to
    // receive the cancel, so the CallKit screen keeps ringing until iOS times it out
    // (~30-60s) and reports it unanswered. That self-resolves and the request row is
    // swept to 'missed' by sessionManager's 75s pass either way, so it is a cosmetic
    // late-ring rather than a stuck call. Fixing it properly means a socket owned outside
    // HomeScreen, which is a bigger refactor than this phase warrants.
    endCallKitCallForRequest(data);

    // Accept both camelCase (Realtime-derived) and snake_case (socket payload) keys.
    // A cancellation can refer to any entry in the queue, not just the one on screen.
    const reqId = data.requestId || data.request_id;
    const roomId = data.roomId || data.room_id;
    const callerId = data.callerId || data.caller_id;
    setPopupQueue((prev) => {
      const next = prev.filter((p) => {
        const matches =
          (reqId && p.requestId && reqId === p.requestId) ||
          (roomId && p.roomId && roomId === p.roomId) ||
          (callerId && p.callerId && callerId === p.callerId);
        if (matches) cancelIncomingRequestNotification(notifIdFor(p));
        return !matches;
      });
      if (next.length !== prev.length) {
        showToast(t('home.callerCancelled'));
      }
      return next;
    });
  };

  // ─── Supabase Realtime listener for incoming requests ─────────────────────
  const initRequestListener = async () => {
    const astroId = await AsyncStorage.getItem('astroId');
    if (!astroId) return;

    // Socket setup is now async (it fetches the auth token before connecting) — this
    // effect can otherwise run before socketRef.current lands.
    let waited = 0;
    while (!socketRef.current && waited < 5000) {
      await new Promise((r) => setTimeout(r, 100));
      waited += 100;
    }

    if (socketRef.current) {
      // Join with THIS device's id. The backend puts the socket in a device-scoped
      // room as well as the account room, and rings only the newest device — without
      // the id it falls back to the account room and every signed-in phone rings.
      const myDeviceId = await getDeviceId();
      console.log('Emitting join_room for vendor/astrologer:', astroId, 'device:', myDeviceId);
      socketRef.current.emit('join_room', astroId, myDeviceId);

      // Another device took the account over. The row for this device is already
      // gone server-side, so this session can no longer be rung — say so plainly
      // instead of leaving a dead "You are Online" screen up.
      socketRef.current.off('force_signed_out');
      socketRef.current.on('force_signed_out', () => {
        console.log('[Vendor] force_signed_out received — another device took over');
        handleForcedSignOut();
      });

      // Socket path: fast notification for the popup (does NOT navigate directly — handleAccept does that)
      socketRef.current.off('incoming_call'); // prevent duplicate listeners on re-init
      socketRef.current.on('incoming_call', (data) => {
        console.log('[Vendor] Socket incoming_call received:', data);
        enqueuePopup({
          requestId: data.requestId || null,
          callType: data.callType || 'audio',
          callerName: data.callerName || 'Customer',
          callerId: data.callerId,
          token: data.vendorToken,
          table: 'call_requests',
          roomId: data.roomId,
          sessionId: data.sessionId || null, // pre-generated by backend — same UUID customer has
          // Free intro call. Decided server-side from call_requests.is_free. The
          // Realtime INSERT that used to race this socket event is gone, so this and the
          // catch-up fetch are the two places that must carry it — miss either and the
          // astrologer sees an ordinary "Incoming Call" for unpaid work.
          isFree: data.isFree === true,
          freeMinutes: data.freeMinutes || null,
        });
      });

      // Customer cancelled/abandoned the pending call → dismiss the popup if it's the one showing.
      socketRef.current.off('call_cancelled');
      // The astrologer has just been reserved for ~90s while the customer decides
      // whether to buy more minutes. Tell them, or they simply stop getting requests
      // with no explanation and assume the app has broken.
      socketRef.current.off('astrologer_hold_started');
      socketRef.current.on('astrologer_hold_started', (data) => {
        const secs = Math.max(0, Number(data?.seconds) || 0);
        if (!secs) return;
        setHoldUntil(Date.now() + secs * 1000);
      });
      socketRef.current.off('astrologer_hold_ended');
      socketRef.current.on('astrologer_hold_ended', () => setHoldUntil(null));

      socketRef.current.on('call_cancelled', (data) => {
        console.log('[Vendor] Socket call_cancelled received:', data);
        dismissPopupIfMatches(data);
      });

      // Incoming CHAT request. New in 2026-10-21, and it is the reason the Realtime
      // subscriptions below could go: /api/chat/initiate emitted nothing at all until
      // now, so a chat request reached a foregrounded astrologer only through a Supabase
      // Realtime INSERT on chat_requests — a table whose anon SELECT grant is being
      // revoked and which cannot keep that subscription once RLS is on.
      socketRef.current.off('incoming_chat');
      socketRef.current.on('incoming_chat', (data) => {
        console.log('[Vendor] Socket incoming_chat received:', data);
        enqueuePopup({
          requestId: data.requestId || null,
          callType: data.callType || 'chat',
          callerName: data.callerName || 'Customer',
          callerId: data.callerId,
          table: 'chat_requests',
        });
      });

      // The customer cancelled, or their ring timed out, for EITHER kind. Emitted by
      // /api/requests/:kind/:id/status, i.e. by the status change itself rather than by
      // whichever client made it — same reasoning as /api/session/accept. This replaces
      // the two Realtime UPDATE backups that used to sit below.
      socketRef.current.off('request_cancelled');
      socketRef.current.on('request_cancelled', (data) => {
        console.log('[Vendor] Socket request_cancelled received:', data);
        dismissPopupIfMatches(data);
      });
    }

    // THE FOUR SUPABASE REALTIME SUBSCRIPTIONS THAT USED TO LIVE HERE ARE GONE
    // (2026-10-21): INSERT on chat_requests and call_requests, and the UPDATE
    // cancellation backup on each. chat_requests is one of the last two tables readable
    // with the publishable key in this APK, and none of these can survive RLS being
    // enabled on it.
    //
    // NOTHING HERE LOST ITS DELIVERY PATH — that was checked before removing them, and
    // the chat INSERT genuinely had no replacement until today:
    //   incoming call   -> socket 'incoming_call' from /api/call/initiate (already the
    //                      primary path; this was only its backup) + the FCM data push +
    //                      the catch-up below
    //   incoming chat   -> socket 'incoming_chat', ADDED to /api/chat/initiate in this
    //                      change because that route emitted nothing at all, plus the
    //                      existing /api/push/notify-chat-request fallback and the
    //                      catch-up below
    //   cancellation    -> socket 'call_cancelled' (calls, unchanged) and the new
    //                      'request_cancelled' from /api/requests/:kind/:id/status, which
    //                      covers BOTH kinds and fires on the status change itself
    //
    // Removing them also drops a second websocket per astrologer to Supabase.


    // Catch-up fetch — covers a cold start triggered by the notification's fullScreenAction
    // (e.g. app was killed): the listeners above only see requests that arrive *after* they
    // subscribe, so without this, a cold-launched app wouldn't show/ring for the very request
    // that woke it up. Only the newest pending request per table is enough — enqueuePopup's
    // de-dupe means a subsequent Realtime/socket event for the same row is a harmless no-op.
    // Catch-up fetch — covers a cold start triggered by the notification's
    // fullScreenAction (e.g. the app was killed): the socket listeners above only see
    // requests that arrive AFTER they connect, so without this a cold-launched app would
    // not show or ring for the very request that woke it. One request now instead of two
    // direct reads, already shaped the way enqueuePopup wants it, and the astrologer comes
    // from the token. enqueuePopup de-dupes, so a socket event for the same row afterwards
    // is a harmless no-op.
    await refreshPendingRequests();
  };

  // ─── Accept ───────────────────────────────────────────────────────────────
  // Supabase-mutation core lives in utils/incomingRequestActions.js, shared with the
  // notification Accept/Reject buttons (which fire from a background/killed-app context with
  // no live socket or navigation of their own). This handler layers the socket emit +
  // navigation on top, since HomeScreen has both.
  const handleAccept = async () => {
    const req = popupData;
    setPopupQueue((prev) => prev.slice(1)); // dismiss this one; the rest of the queue stays
    if (!req) return;
    cancelIncomingRequestNotification(notifIdFor(req));

    // Safety net: an incomplete profile shouldn't be visible to customers, but
    // guard acceptance too so a stray request can't start a session.
    if (!profileComplete) { ensureVendorProfileComplete(navigation); return; }

    try {
      const result = await acceptRequest(req);
      if (!result.ok) {
        showToast(t('home.callerCancelled'));
        return;
      }

      // Notify customer via socket (belt-and-suspenders alongside Supabase Realtime)
      if (socketRef.current) {
        socketRef.current.emit('accept_call', {
          customer_id: req.callerId,
          requestId: result.resolvedRequestId,
          sessionId: result.sessionId,
          room_token: req.token,
        });
      }

      if (req.callType === 'audio' || req.callType === 'voice') {
        navigation.navigate('AudioCall', result.navigationParams);
      } else if (req.callType === 'video') {
        navigation.navigate('VideoCall', result.navigationParams);
      } else {
        navigation.navigate('VendorChatSession', result.navigationParams);
      }
    } catch (e) {
      console.warn('handleAccept error:', e);
      Alert.alert(t('common.error'), t('home.acceptFailed'));
    }
  };

  // ─── Reject ───────────────────────────────────────────────────────────────
  const handleCancel = async () => {
    const req = popupData;
    setPopupQueue((prev) => prev.slice(1));
    if (!req) return;
    cancelIncomingRequestNotification(notifIdFor(req));
    await rejectRequest(req);
  };

  // The live screen sits on top of this one while broadcasting, so the inline card above
  // cannot be seen. Hand the front request to it. Refs, so the published callbacks always
  // run the current handlers against the current popupData.
  const handleAcceptRef = useRef(handleAccept);
  const handleCancelRef = useRef(handleCancel);
  handleAcceptRef.current = handleAccept;
  handleCancelRef.current = handleCancel;
  useEffect(() => {
    publishIncoming(popupData ? {
      data: popupData,
      queueCount: Math.max(0, popupQueue.length - 1),
      onAccept: () => handleAcceptRef.current(),
      onCancel: () => handleCancelRef.current(),
    } : null);
  }, [popupData, popupQueue.length]);
  useEffect(() => () => publishIncoming(null), []);

  // ─── Data fetchers ────────────────────────────────────────────────────────
  const getUserDetails = async () => {
    // Via the backend, not a direct `astrologers` read — see
    // DATABASE_HARDENING_HANDOFF.md §3.1/§3.2, sql/hardening_02_access_control.sql.
    const astroData = await fetchAstrologerRow();
    if (astroData) {
      setIsLive(astroData.is_available);
      setIsOnline(astroData.is_online !== false);
      setUser(astroData);
      setProfileComplete(isVendorProfileComplete(astroData));
    }
  };

  // Block service toggles / GO LIVE until the profile is complete.
  const guardedToggle = (setter, field, v) => {
    if (!profileComplete) { ensureVendorProfileComplete(navigation); return; }
    setter(v);
    updateToggleStatus(field, v).then((ok) => {
      if (!ok) { setter(!v); showToast(t('home.availabilityFailed')); }
    });
  };

  const fetchData = async () => {
    setLoading(false);
  };

  const rateData = async () => {
    const astroId = await AsyncStorage.getItem('astroId');
    if (!astroId) return;
    const { data: rData } = await supabase
      .from('astrologers')
      .select('call_charge_per_minute, chat_charge_per_minute, video_charge_per_minute, is_call_enabled, is_chat_enabled, is_video_call_enabled')
      .eq('id', astroId)
      .single();
    if (rData) {
      setCharges({
        callChargePerMinute: rData.call_charge_per_minute,
        chatChargePerMinute: rData.chat_charge_per_minute,
        videoChargePerMinute: rData.video_charge_per_minute,
      });
      setCallEnabled(rData.is_call_enabled);
      setChatEnabled(rData.is_chat_enabled);
      setVideoCallEnabled(rData.is_video_call_enabled);
    }
  };

  // Single choke point for the master online switch AND the three per-service toggles,
  // so one captureEvent here covers all four. Supply availability is usually the
  // binding constraint on marketplace revenue, and none of it was measured: a drop in
  // connect rates caused by astrologers going offline looked identical to one caused by
  // customers losing interest.
  //
  // Goes through the backend (2026-09-11), never Supabase directly: a direct write needed
  // the public key to be able to change these columns on ANY astrologer. Returns whether
  // the change stuck, so callers can put the switch back when the server refuses (e.g. a
  // suspended account trying to go online) instead of showing a state that is not real.
  const updateToggleStatus = async (field, status, { track = true } = {}) => {
    try {
      const token = await AsyncStorage.getItem('token');
      if (!token) return false;
      await Instance.post(
        '/api/vendor/availability',
        { field, enabled: !!status },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (track) captureEvent('availability_toggled', { field, enabled: !!status });
      return true;
    } catch (e) {
      console.log('[availability] toggle failed —', e?.message);
      return false;
    }
  };

  // Master online/offline switch — makes the astrologer show as offline everywhere in the
  // customer app (profile, Home, and every list screen), independent of GO LIVE and the
  // individual chat/call/video toggles.
  const toggleOnlineStatus = (v) => {
    if (!profileComplete) { ensureVendorProfileComplete(navigation); return; }
    setIsOnline(v);
    updateToggleStatus('is_online', v).then((ok) => {
      if (ok) {
        showToast(v ? t('home.nowOnline') : t('home.nowOffline'));
      } else {
        setIsOnline(!v);
        showToast(t('home.availabilityFailed'));
      }
    });
  };

  const toggleLiveStatus = async () => {
    const newStatus = !isLive;
    // track:false — GO LIVE has its own go_live_toggled event below; counting it as an
    // availability_toggled too would skew the admin's availability analytics.
    const ok = await updateToggleStatus('is_available', newStatus, { track: false });
    if (!ok) {
      showToast(t('home.availabilityFailed'));
      return;
    }
    setIsLive(newStatus);
    // Separate from availability_toggled: GO LIVE gates the Live section only, and
    // is a different decision from being reachable for calls and chats.
    captureEvent('go_live_toggled', { live: newStatus });
    showToast(newStatus ? t('home.nowLive') : t('home.nowNotLive'));
  };

  useFocusEffect(
    useCallback(() => {
      fetchData();
      rateData();
      getUserDetails();
    }, [])
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([fetchData(), rateData(), getUserDetails()]);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    initRequestListener();
  }, []);

  const featuredItems = [
    { name: 'Notifications', icon: 'notifications-outline', screen: 'Notification' },
    { name: 'Customers', icon: 'people-outline', screen: 'MyCustomers' },
  ];

  return (
    <View style={styles.container}>
      {/* Pinned above the ScrollView (not inside it) so it never scrolls away — an
          active call/chat/live is time-sensitive enough to stay visible regardless of
          scroll position. Renders nothing when there's nothing active. */}
      <OngoingSessionBar navigation={navigation} />
      {/* Pinned for the same reason, and it renders nothing in the normal case: an
          astrologer whose notifications are off never goes looking for a settings
          page about it — they just see fewer requests and assume demand is low. */}
      <PushDisabledBar />
      {/*
        style={{flex: 1}} is what PINS the bottom bar below. Without it the
        ScrollView sizes to its own content instead of claiming the space above
        the bar, so the bar sits wherever the content happens to end — and with
        content taller than the screen it is pushed off entirely. Android's
        ScrollView measurement fills the parent regardless; iOS does not.

        The style is literally named fixedBottomBar, so pinning is the intent.
        Same defect the customer app's Register screen had.
      */}
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[COLORS.AstroMaroon]} tintColor={COLORS.AstroMaroon} />
        }>
      {/* Incoming chat/call request — INLINE, at the very top of the dashboard, never a
          Modal. See IncomingRequestCard for why: as a Modal this could be dismissed by a
          stray tap/back press and then never shown again, so astrologers were losing
          consultations they never even got to decline. */}
      {holdLeft > 0 && (
        <View style={styles.holdBanner}>
          <Ionicons name="time-outline" size={18} color="#8a5a00" />
          <View style={styles.holdBannerText}>
            <Text style={styles.holdBannerTitle}>{t('home.holdTitle')}</Text>
            <Text style={styles.holdBannerBody}>
              {t('home.holdBody', { seconds: holdLeft })}
            </Text>
          </View>
        </View>
      )}

      <IncomingRequestCard
        data={popupData}
        onAccept={handleAccept}
        onCancel={handleCancel}
        queueCount={Math.max(0, popupQueue.length - 1)}
      />

      {/* Banner — admin-managed, rotates on the admin-set interval */}
      <HomeBanner />

      {/* Suspended notice.
          Suspension is otherwise completely silent from inside this app: the backend
          drops a suspended astrologer from /api/astrologers and /liveAstrologers, so
          their dashboard keeps working, their toggles keep flipping, and no request
          ever arrives — indistinguishable from a quiet day. This is the only place
          they are told. Tapping opens Support, because unlike an incomplete profile
          there is nothing they can do about it on their own. */}
      {user && user.is_suspended === true && (
        <TouchableOpacity
          style={styles.suspendedBanner}
          activeOpacity={0.85}
          onPress={() => navigation.navigate('Support')}>
          <Ionicons name="warning" size={24} color="#fff" />
          <View style={styles.profileBannerTextWrap}>
            <Text style={styles.profileBannerTitle}>{t('home.suspended')}</Text>
            <Text style={styles.profileBannerSub}>{t('home.suspendedSub')}</Text>
          </View>
          <Ionicons name="chevron-forward" size={22} color="#fff" />
        </TouchableOpacity>
      )}

      {/* TEMPORARY: pending-approval notice. Suppressed while suspended — the banner
          above is the more urgent and more accurate explanation of the same silence. */}
      {user && user.approval_status !== 'approved' && !user.is_suspended && (
        <View style={styles.pendingApprovalBanner}>
          <Ionicons name="time-outline" size={22} color="#fff" />
          <Text style={styles.pendingApprovalText}>
            {t('home.pendingApproval')}
          </Text>
        </View>
      )}

      {/* Profile-incomplete notice — locks services until the profile is filled */}
      {!profileComplete && (
        <TouchableOpacity
          style={styles.incompleteProfileBanner}
          activeOpacity={0.85}
          onPress={() => navigation.navigate('EditProfile')}>
          <Ionicons name="alert-circle" size={24} color="#fff" />
          <View style={styles.profileBannerTextWrap}>
            <Text style={styles.profileBannerTitle}>{t('home.completeProfile')}</Text>
            <Text style={styles.profileBannerSub}>
              {t('home.completeProfileSub')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={22} color="#fff" />
        </TouchableOpacity>
      )}

      {/* Master Online/Offline switch — overrides everything in the customer app */}
      <View style={styles.cardContainer}>
        <View style={styles.availabilityRow}>
          <View style={styles.availabilityLeft}>
            <View style={[styles.statusDot, { backgroundColor: isOnline ? COLORS.green : '#C0392B' }]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.availabilityTitle}>{isOnline ? t('home.youAreOnline') : t('home.youAreOffline')}</Text>
              <Text style={styles.availabilitySub}>
                {isOnline ? t('home.youAreOnlineSub') : t('home.youAreOfflineSub')}
              </Text>
            </View>
          </View>
          <ServiceToggle value={isOnline} onValueChange={toggleOnlineStatus} />
        </View>
      </View>

      {/* Free introductory calls — the astrologer's own opt-in. Deliberately its OWN
          card above Service Settings, not a fourth row inside it: the three below are
          paid services with a per-minute rate, this one is unpaid-by-the-customer work
          the platform pays a fixed amount for. Filing it with the rates would imply it
          has one. Hidden entirely when the server says it is unavailable. */}
      {introCall?.available ? (
        <View style={styles.cardContainer}>
          <Text style={styles.sectionTitle}>{t('home.introCallTitle')}</Text>
          <View style={styles.toggleRow}>
            <View style={styles.toggleLeft}>
              <Ionicons name="gift-outline" size={22} color={COLORS.AstroMaroon} />
              <Text style={styles.toggleLabel}>{t('home.introCallLabel')}</Text>
            </View>
            <View style={styles.toggleRight}>
              {introCall.managedByAdmin ? (
                <View style={styles.introLock}>
                  <Ionicons name="lock-closed" size={14} color="#8a5a00" />
                </View>
              ) : (
                <ServiceToggle value={!!introCall.enabled} onValueChange={toggleIntroCall} />
              )}
            </View>
          </View>
          <Text style={styles.introHint}>
            {introCall.managedByAdmin
              ? t('home.introCallManaged')
              : introCall.enabled
                ? (introCall.canDisable
                    ? t('home.introCallOnHint')
                    : t('home.introCallCommitHint', {
                        remaining: introCall.remaining ?? 0,
                        required: introCall.required ?? 0,
                      }))
                : t('home.introCallOffHint')}
          </Text>
        </View>
      ) : null}

      {/* Toggles inside a unified premium card */}
      <View style={styles.cardContainer}>
        <Text style={styles.sectionTitle}>{t('home.serviceSettings')}</Text>
        <View style={styles.toggleRow}>
          <View style={styles.toggleLeft}>
            <Ionicons name="call" size={22} color={COLORS.AstroMaroon} />
            <Text style={styles.toggleLabel}>{t('home.call')}</Text>
          </View>
          <Text style={styles.rate}>₹{charges?.callChargePerMinute}{t('common.perMin')}</Text>
          <View style={styles.toggleRight}>
            <ServiceToggle
              value={callEnabled}
              onValueChange={(v) => guardedToggle(setCallEnabled, 'is_call_enabled', v)}
            />
          </View>
        </View>
        
        <View style={styles.divider} />
        
        <View style={styles.toggleRow}>
          <View style={styles.toggleLeft}>
            <Ionicons name="videocam" size={22} color={COLORS.AstroMaroon} />
            <Text style={styles.toggleLabel}>{t('home.video')}</Text>
          </View>
          <Text style={styles.rate}>₹{charges?.videoChargePerMinute}{t('common.perMin')}</Text>
          <View style={styles.toggleRight}>
            <ServiceToggle
              value={videoCallEnabled}
              onValueChange={(v) => guardedToggle(setVideoCallEnabled, 'is_video_call_enabled', v)}
            />
          </View>
        </View>

        <View style={styles.divider} />

        <View style={styles.toggleRow}>
          <View style={styles.toggleLeft}>
            <Ionicons name="chatbubble" size={22} color={COLORS.AstroMaroon} />
            <Text style={styles.toggleLabel}>{t('home.chat')}</Text>
          </View>
          <Text style={styles.rate}>₹{charges?.chatChargePerMinute}{t('common.perMin')}</Text>
          <View style={styles.toggleRight}>
            <ServiceToggle
              value={chatEnabled}
              onValueChange={(v) => guardedToggle(setChatEnabled, 'is_chat_enabled', v)}
            />
          </View>
        </View>
      </View>

      <TouchableOpacity
        style={styles.liveButton}
        activeOpacity={0.8}
        onPress={async () => {
          if (!profileComplete) { ensureVendorProfileComplete(navigation); return; }
          const astroId = await AsyncStorage.getItem('astroId');
          if (!astroId) {
            showToast(t('common.sessionMissing'));
            return;
          }
          if (!(await ensureBroadcastPermissions())) {
            Alert.alert(t('goLive.permissionsRequired'), t('goLive.cameraMicRequired'));
            return;
          }
          navigation.navigate('GoLiveScreen', { astrologerId: astroId });
        }}>
        <Ionicons name="radio-button-on" size={24} color={COLORS.AstroMaroon} />
        <Text style={styles.liveButtonText}>{t('home.goLive')}</Text>
      </TouchableOpacity>

      {/* Missed sessions with time filters (Today default / Yesterday / This Month / All) */}
      <MissedSessionsHome />

      </ScrollView>

      {/* Fixed Bottom Bar */}
      <View style={styles.fixedBottomBar}>
        <TouchableOpacity style={styles.historyBtn} onPress={() => navigation.navigate('SessionHistory')} activeOpacity={0.8}>
          <Ionicons name="time-outline" size={20} color="#fff" />
          <Text style={styles.historyBtnText}>{t('home.sessionHistoryBtn')}</Text>
        </TouchableOpacity>
      </View>

      {/* Persistent Overlay (SYSTEM_ALERT_WINDOW) Permission Prompt */}
      <OverlayPermissionModal />
    </View>
  );
};

const styles = StyleSheet.create({
  introHint: {
    fontSize: moderateScale(11.5), color: '#7a6a5e',
    marginTop: verticalScale(8), lineHeight: moderateScale(17),
  },
  introLock: {
    width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#FFF4D6', borderWidth: 1, borderColor: '#E8C766',
  },
  holdBanner: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#FFF4D6', borderColor: '#E8C766', borderWidth: 1,
    borderRadius: 14, padding: 12, marginHorizontal: 16, marginBottom: 10,
  },
  holdBannerText: { flex: 1, marginLeft: 10 },
  holdBannerTitle: { fontSize: 14, fontWeight: '800', color: '#7a4e00' },
  holdBannerBody: { fontSize: 12, color: '#8a5a00', marginTop: 2 },
  container: { flex: 1, backgroundColor: '#F8F9FA' },
  scrollContent: { padding: scale(15), paddingBottom: verticalScale(30) },
  pendingApprovalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#b45309',
    borderRadius: moderateScale(14),
    padding: scale(14),
    marginBottom: verticalScale(14),
    elevation: 3,
    gap: scale(10),
  },
  pendingApprovalText: {
    flex: 1,
    color: '#fff',
    fontWeight: 'bold',
    fontSize: moderateScale(14),
  },
  suspendedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    // Deliberately a harder red than the maroon profile banner — this is not a
    // "finish setting up" nudge, it is an account the astrologer cannot work from.
    backgroundColor: '#9B1C1C',
    borderRadius: moderateScale(14),
    padding: scale(14),
    marginBottom: verticalScale(14),
    elevation: 3,
  },
  incompleteProfileBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(14),
    padding: scale(14),
    marginBottom: verticalScale(14),
    elevation: 3,
  },
  profileBannerTextWrap: { flex: 1, marginHorizontal: scale(12) },
  profileBannerTitle: { color: '#fff', fontWeight: 'bold', fontSize: moderateScale(15), fontFamily: 'Lato-Bold' },
  profileBannerSub: { color: 'rgba(255,255,255,0.85)', fontSize: moderateScale(12), marginTop: verticalScale(2), fontFamily: 'Lato-Regular' },
  topSection: { flexDirection: 'row', justifyContent: 'space-between', paddingBottom: verticalScale(15) },
  statCard: { 
    width: '48%', 
    backgroundColor: COLORS.white, 
    borderRadius: moderateScale(16), 
    padding: scale(16), 
    alignItems: 'flex-start', 
    elevation: 3,
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
  },
  statIconContainer: {
    width: scale(36),
    height: scale(36),
    borderRadius: scale(18),
    backgroundColor: 'rgba(255, 165, 0, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: verticalScale(8),
  },
  statNumber: { fontSize: moderateScale(22), fontWeight: 'bold', color: COLORS.orange, fontFamily: 'Lato-Bold' },
  statLabel: { fontSize: moderateScale(12), color: '#888', marginTop: verticalScale(4), fontFamily: 'Lato-Regular' },
  profileBanner: { 
    borderRadius: moderateScale(16), 
    marginBottom: verticalScale(15), 
    overflow: 'hidden',
    elevation: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  profileImage: { width: '100%', height: verticalScale(160) },
  cardContainer: {
    backgroundColor: COLORS.white,
    borderRadius: moderateScale(16),
    padding: scale(16),
    marginBottom: verticalScale(15),
    elevation: 3,
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.1,
    shadowRadius: 5,
  },
  sectionTitle: {
    fontSize: moderateScale(16),
    fontWeight: 'bold',
    color: '#333',
    marginBottom: verticalScale(12),
    fontFamily: 'Lato-Bold',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: verticalScale(8)
  },
  availabilityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  availabilityLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: scale(12),
  },
  statusDot: {
    width: scale(10),
    height: scale(10),
    borderRadius: scale(5),
    marginRight: scale(10),
  },
  availabilityTitle: {
    fontSize: moderateScale(16),
    fontWeight: 'bold',
    color: '#333',
    fontFamily: 'Lato-Bold',
  },
  availabilitySub: {
    fontSize: moderateScale(12),
    color: '#777',
    marginTop: verticalScale(2),
    fontFamily: 'Lato-Regular',
  },
  divider: { height: 1, backgroundColor: '#F0F0F0', marginVertical: verticalScale(4) },
  toggleLeft: { flexDirection: 'row', alignItems: 'center', flex: 1.2, minWidth: scale(80), paddingRight: scale(6) },
  toggleLabel: { fontSize: moderateScale(15), color: '#444', fontWeight: 'bold', marginLeft: scale(8), flexShrink: 1 },
  rate: { fontSize: moderateScale(14), color: '#666', flex: 1, textAlign: 'center' },
  toggleRight: { width: scale(56), alignItems: 'flex-end' },
  liveButton: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    justifyContent: 'center', 
    backgroundColor: COLORS.white, 
    paddingVertical: verticalScale(14), 
    borderRadius: moderateScale(25), 
    marginBottom: verticalScale(15),
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    elevation: 2,
  },
  liveButtonActive: { 
    backgroundColor: COLORS.green,
    borderColor: COLORS.green,
    elevation: 4,
  },
  liveButtonText: { marginLeft: 10, fontWeight: 'bold', fontSize: moderateScale(15), color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold' },
  fixedBottomBar: {
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: '#EEEEEE',
    paddingVertical: verticalScale(10),
    paddingHorizontal: scale(16),
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
  },
  historyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.AstroMaroon,
    paddingVertical: verticalScale(13),
    borderRadius: moderateScale(25),
    gap: scale(8),
  },
  historyBtnText: {
    fontSize: moderateScale(15),
    fontWeight: 'bold',
    color: '#fff',
    fontFamily: 'Lato-Bold',
  },
});

export default HomeScreen;
