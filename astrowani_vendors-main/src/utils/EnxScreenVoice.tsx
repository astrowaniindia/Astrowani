import React, {useState, useEffect, useCallback, useContext, useRef} from 'react';
import {
  StyleSheet,
  Text,
  Alert,
  TouchableOpacity,
  View,
  StatusBar,
  BackHandler,
  Platform,
  Animated,
  Easing,
  PermissionsAndroid,
} from 'react-native';
import {
  RTCPeerConnection,
  RTCSessionDescription,
  RTCIceCandidate,
  mediaDevices,
} from 'react-native-webrtc';
import InCallManager from 'react-native-incall-manager';
import {awaitRingtoneTeardown} from './incomingRingtone';
import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';
import io from 'socket.io-client';
import {SOCKET_URL} from '../config/api';
import {COLORS} from '../Theme/Colors';
import Ionicons from 'react-native-vector-icons/Ionicons';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import useElapsedSeconds from './useElapsedSeconds';
import {captureEvent} from './Analytics';
import {startCallForegroundService, stopCallForegroundService} from './callForegroundService';
import {endCallKitCall, awaitCallKitAudioSession} from './callKeep';
import { showStatusPopup } from '../components/StatusPopup';
import {LanguageContext} from '../context/LanguageContext';
import {startCallRecording, setCallRecordingMuted, stopAndUploadCallRecording} from './callRecording';
import {createIceRecovery} from './iceRecovery';
import {joinSessionWithRetry} from './sessionRoom';
import SessionConnectionNotice, {useSessionConnection, billableSeconds} from '../components/SessionConnectionNotice';
import SessionIntroBanner from '../components/SessionIntroBanner';
import {createPreConnectWatchdog} from './preConnectWatchdog';
import useSessionAppState, {reportSessionAppState} from './sessionAppState';
import {getIceServers} from './iceServers';
import {pauseLive, returnToLive} from './liveControl';

interface Props {
  route: any;
  navigation: any;
}

const AVATAR_SIZE = 140;
const RING_BASE = AVATAR_SIZE + 40;

// The relay list comes from the backend (utils/iceServers.js) so a TURN server
// can be repaired, rotated or added without a store release; it falls back to a
// bundled list whenever the backend cannot be reached, so call setup is never
// blocked by that fetch. The OpenRelay entries that used to be hardcoded here
// were removed on 2026-10-01 — that service is dead (its ports accept a
// connection but it never answers the STUN/TURN protocol), so they only added
// ICE gathering latency while looking like a backup relay.

const EnxScreenVoice: React.FC<Props> = ({route, navigation}) => {
  const {t} = useContext(LanguageContext);
  const {
    sessionId = '',
    callerName = 'Customer',
    perMinuteCharge = 0,
    // Free 7-minute introductory call (see freeCallRoutes.js). The session is
    // real, but marked is_free server-side and priced at 0 -- nothing about this
    // screen bills anyone, it only changes what is shown and adds the hard stop.
    freeCall = false,
    freeCallSeconds = 0,
  } = route.params || {};

  const [isConnected, setIsConnected] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(false);
  // Elapsed time is computed from a fixed start timestamp (not accumulated tick-by-tick)
  // so it can't drift/stick if the JS thread is throttled — see useElapsedSeconds.
  const [callStartMs, setCallStartMs] = useState<number | null>(null);
  const [timerActive, setTimerActive] = useState(false);
  const callDuration = useElapsedSeconds(callStartMs, timerActive);

  const isEndingRef = useRef(false);
  // True once getUserMedia has actually handed us a stream, i.e. the microphone prompt is
  // answered and the mic is open. The pre-connect watchdog's deadline runs from here, never
  // from mount — see utils/preConnectWatchdog.js.
  const mediaReadyRef = useRef(false);
  const isConnectedRef = useRef(false);
  const callDurationRef = useRef(0);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const sessionJoinRef = useRef<any>(null);
  const watchdogRef = useRef<any>(null);
  const iceRecoveryRef = useRef<any>(null);
  const localStreamRef = useRef<any>(null);
  const iceCandidateBufferRef = useRef<any[]>([]);
  const readyRetryRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const socketRef = useRef<any>(null);
  // Connection state for the on-screen notice. No sessionId filter is needed: these events
  // are only ever emitted into the session room this socket is in.
  const conn = useSessionConnection(socketRef);
  // 5-minute background allowance — see sessionAppState.js.
  useSessionAppState(sessionId, socketRef, isEndingRef);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const ring1Anim = useRef(new Animated.Value(0)).current;
  const ring2Anim = useRef(new Animated.Value(0)).current;

  useEffect(() => { callDurationRef.current = callDuration; }, [callDuration]);

  // ─── Animations ────────────────────────────────────────────────────────────
  const startRipple = useCallback(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {toValue: 1.06, duration: 800, easing: Easing.ease, useNativeDriver: true}),
        Animated.timing(pulseAnim, {toValue: 1, duration: 800, easing: Easing.ease, useNativeDriver: true}),
      ]),
    ).start();
    const animRing = (anim: Animated.Value, delay: number) => {
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(anim, {toValue: 1, duration: 1600, easing: Easing.out(Easing.ease), useNativeDriver: true}),
          Animated.timing(anim, {toValue: 0, duration: 0, useNativeDriver: true}),
        ]),
      ).start();
    };
    animRing(ring1Anim, 0);
    animRing(ring2Anim, 800);
  }, [pulseAnim, ring1Anim, ring2Anim]);

  const stopRipple = useCallback(() => {
    pulseAnim.stopAnimation(); ring1Anim.stopAnimation(); ring2Anim.stopAnimation();
    pulseAnim.setValue(1); ring1Anim.setValue(0); ring2Anim.setValue(0);
  }, [pulseAnim, ring1Anim, ring2Anim]);

  // ─── Timer ──────────────────────────────────────────────────────────────────
  const startCallTimer = useCallback(() => {
    setCallStartMs(Date.now());
    setTimerActive(true);
  }, []);

  const stopCallTimer = useCallback(() => {
    setTimerActive(false);
  }, []);

  const formatTime = useCallback((secs: number) => {
    const m = Math.floor(secs / 60).toString().padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  }, []);

  // ─── WebRTC cleanup ─────────────────────────────────────────────────────────
  const cleanupWebRTC = useCallback(() => {
    if (sessionJoinRef.current) { sessionJoinRef.current.stop(); sessionJoinRef.current = null; }
    if (watchdogRef.current) { watchdogRef.current.stop(); watchdogRef.current = null; }
    if (readyRetryRef.current) { clearInterval(readyRetryRef.current); readyRetryRef.current = null; }
    if (iceRecoveryRef.current) {
      iceRecoveryRef.current.dispose();
      iceRecoveryRef.current = null;
    }
    if (pcRef.current) {
      try { pcRef.current.close(); } catch (_) {}
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t: any) => t.stop());
      try { (localStreamRef.current as any).release(); } catch (_) {}
      localStreamRef.current = null;
    }
    try { InCallManager.stop(); } catch (_) {}
  }, []);

  // ─── End Call ───────────────────────────────────────────────────────────────
  const doEndCall = useCallback(async () => {
    stopCallTimer();
    stopRipple();
    // Drop the mic privilege and its notification promptly — a foreground service
    // left running would hold the microphone open after the call ended.
    stopCallForegroundService();
    stopAndUploadCallRecording();
    // End the CallKit call too, or iOS keeps showing this consultation as an active
    // call in its own UI and system call log after our screens have torn down - the
    // astrologer would look permanently stuck on a call. No-op on Android and when the
    // call did not arrive via CallKit. See utils/callKeep.js.
    endCallKitCall();
    cleanupWebRTC();
    captureEvent('call_ended', {
      call_type: 'voice',
      session_id: sessionId,
      duration_seconds: callDurationRef.current,
      connected: callDurationRef.current > 0,
    });
    // FIRE AND FORGET, then leave at once. Awaiting this held the astrologer on a dead
    // call screen for the whole round trip. It does NOT delay the customer either way:
    // the server ends the session (and notifies them) when it HANDLES this request, not
    // when we finish reading the response — so not waiting costs nothing and the
    // astrologer is back on their dashboard, available, immediately.
    (async () => {
      try {
        const jwt = await AsyncStorage.getItem('token');
        await axios.post(
          `${SOCKET_URL}/api/call/end`,
          {sessionId, duration: Math.ceil(callDurationRef.current / 60), rating: 5, feedback: 'Call ended'},
          {headers: {Authorization: `Bearer ${jwt}`}, timeout: 15000},
        );
      } catch (e) {
        console.log('[Vendor/Voice] doEndCall error:', e);
      }
    })();
    // Back to a live they paused for this call, if there is one (utils/liveControl.js).
    if (!returnToLive(navigation)) navigation.reset({index: 0, routes: [{name: 'DrawerNavigator'}]});
  }, [sessionId, stopCallTimer, stopRipple, cleanupWebRTC, navigation]);

  // The 7 minutes is the entire promise of the offer, so it ends itself rather
  // than relying on either person to watch a clock. The backend sweeps overdue free
  // sessions too (sessionManager.endOverdueFreeCalls) -- this is the clean path, that
  // is the backstop for a killed app.
  useEffect(() => {
    if (!freeCall || !freeCallSeconds || !isConnected) return;
    if (callDuration < freeCallSeconds) return;
    if (isEndingRef.current) return;
    isEndingRef.current = true;
    doEndCall();
  }, [freeCall, freeCallSeconds, isConnected, callDuration, doEndCall]);

  const onPressDisconnect = useCallback(() => {
    if (isEndingRef.current) return;
    isEndingRef.current = true;
    doEndCall();
  }, [doEndCall]);

  // The red End button and Android back both ask here, through the themed popup rather
  // than the default Alert — a reflex press must not drop a paying customer.
  const confirmEnd = useCallback(() => {
    showStatusPopup({
      variant: 'missed',
      title: t('call.endCallTitle'),
      message: t('call.endCallMsg'),
      confirmText: t('call.end'),
      cancelText: t('common.cancel'),
      onConfirm: () => onPressDisconnect(),
    });
  }, [onPressDisconnect, t]);

  // ─── Controls ───────────────────────────────────────────────────────────────
  const toggleMute = useCallback(() => {
    const next = !audioMuted;
    setAudioMuted(next);
    setCallRecordingMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t: any) => { t.enabled = !next; });
    }
  }, [audioMuted]);

  const toggleSpeaker = useCallback(() => {
    const next = !speakerOn;
    setSpeakerOn(next);
    // Both methods exist on iOS, but setSpeakerphoneOn() reconfigures
    // AVAudioSession without updating InCallManager's own _forceSpeakerOn state,
    // so the library's updateAudioRoute() (which runs on route changes and audio
    // interruptions) later recomputes from stale state and silently reverts the
    // astrologer's choice mid-call. setForceSpeakerphoneOn() records the intent
    // and routes THROUGH updateAudioRoute(), so it sticks. Verified against
    // react-native-incall-manager 4.2.1 ios/RNInCallManager/RNInCallManager.m.
    try {
      if (Platform.OS === 'ios') {
        InCallManager.setForceSpeakerphoneOn(next);
      } else {
        InCallManager.setSpeakerphoneOn(next);
      }
    } catch (_) {}
  }, [speakerOn]);

  // ─── Mount ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;

    const setupWebRTC = async () => {
      if (Platform.OS === 'android') {
        try {
          const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
          if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
            Alert.alert(t('call.permissionRequired'), t('call.micPermissionMsg'), [
              {text: t('common.ok'), onPress: () => navigation.goBack()},
            ]);
            return;
          }
        } catch (e) { console.warn('[Vendor/Voice] Permission error:', e); }
      }
      if (cancelled) return;

      // A live this astrologer is broadcasting must let go of the camera/mic first, and
      // BEFORE this screen sets up its own audio: pausing stops the live's audio session.
      await pauseLive('audio');
      if (cancelled) return;

      // WHO CONFIGURES THE AUDIO SESSION, and it must be exactly one of us.
      //
      // Answered through CallKit, iOS activates AVAudioSession itself and tells us via
      // didActivateAudioSession. Calling InCallManager.start() in that window reconfigures
      // and re-activates the same session underneath WebRTC, which is what produced a
      // connected call with no audio either way. So on a CallKit call we wait for the
      // system's activation and then leave the session alone.
      //
      // awaitCallKitAudioSession resolves false on timeout as well as when CallKit is not
      // involved at all (Android, or an answer from the in-app popup), and both of those
      // fall through to the original behaviour — which is the path the working video call
      // was already taking.
      if (await awaitCallKitAudioSession()) {
        console.log('[Vendor/Voice] CallKit owns the audio session; not starting InCallManager');
      } else {
        // The incoming ringtone was stopped a moment ago when this call was answered, and
        // its native teardown races start() — see awaitRingtoneTeardown() in
        // incomingRingtone.js. The try/catch below cannot cover that; the throw is on the
        // native module thread.
        await awaitRingtoneTeardown();
        if (cancelled) return;
        try { InCallManager.start({media: 'audio'}); } catch (_) {}
      }
      if (cancelled) return;
      startRipple();

      const stream = await (mediaDevices as any).getUserMedia({audio: true, video: false});
      if (cancelled) { stream.getTracks().forEach((t: any) => t.stop()); return; }
      localStreamRef.current = stream;
      mediaReadyRef.current = true;

      const pc = new RTCPeerConnection(await getIceServers());
      pcRef.current = pc;
      stream.getTracks().forEach((track: any) => (pc as any).addTrack(track, stream));

      (pc as any).onicecandidate = (event: any) => {
        if (event.candidate && socketRef.current && sessionId) {
          socketRef.current.emit('webrtc_ice_candidate', {sessionId, candidate: event.candidate});
        }
      };

      (pc as any).oniceconnectionstatechange = () => {
        const state = (pc as any).iceConnectionState;
        console.log('[Vendor/Voice] ICE state:', state);
        if (state === 'connected' || state === 'completed') {
          if (!isConnectedRef.current) {
            isConnectedRef.current = true;
            setIsConnected(true);
            captureEvent('call_connected', {call_type: 'voice', session_id: sessionId});
            // Audio recording for the contact-detail audit (no-op unless an admin enabled it).
            startCallRecording(sessionId, 'voice');
            // Android silences the mic for a backgrounded app (and from API 34 only a
            // microphone-type foreground service prevents it). Started HERE because the
            // screen is guaranteed foregrounded and RECORD_AUDIO already granted —
            // Android rejects starting this type of service from the background.
            startCallForegroundService(
              t('call.inProgress'),
              callerName ? t('call.onCallWith', {name: callerName}) : t('call.tapToReturn'),
            );
            stopRipple();
            startCallTimer();
            if (socketRef.current && sessionId) {
              socketRef.current.emit('signal_connection', {sessionId});
              console.log('[Vendor/Voice] Emitted signal_connection for session:', sessionId);
            }
          }
        } else {
          // 'failed' no longer ends the call outright. The customer is the offerer
          // and may be sending an ICE-restart offer at this very moment, which the
          // webrtc_offer handler below already answers correctly (it re-runs
          // setRemoteDescription + createAnswer with no once-only guard). Hold the
          // line until the recovery window expires — see utils/iceRecovery.js.
          if (!iceRecoveryRef.current) {
            iceRecoveryRef.current = createIceRecovery({
              label: 'Vendor/Voice',
              onGiveUp: () => {
                if (!isEndingRef.current) { isEndingRef.current = true; doEndCall(); }
              },
            });
          }
          iceRecoveryRef.current.handleState(state);
        }
      };
    };

    const setupSocket = async () => {
      const authToken = await AsyncStorage.getItem('token');
      const socket = io(SOCKET_URL, { auth: { token: authToken } });
      socketRef.current = socket;

      // Join session room only — HomeScreen socket owns the personal room.
      //
      // Retried until the server acks (see utils/sessionRoom.js): this room is the media
      // path — `webrtc_ready` out, `webrtc_offer` in, `webrtc_answer` back — so a join that
      // silently failed meant the customer rang out and the session was never even
      // activated, with nothing logged to say why.
      if (sessionId) {
        sessionJoinRef.current = joinSessionWithRetry(socket, sessionId, {label: 'Vendor/Voice'});
      }

      // Re-state foreground/background on every reconnect: a reconnect while the app is in
      // another app must keep the 5-minute background allowance, not lose it. (Re-joining
      // the room on reconnect is handled inside joinSessionWithRetry.)
      socket.on('connect', () => {
        reportSessionAppState(socket, sessionId);
      });

      // Emit webrtc_ready periodically until offer arrives
      const emitReady = () => {
        if (socketRef.current && sessionId && !isEndingRef.current) {
          socketRef.current.emit('webrtc_ready', {sessionId});
        }
      };
      emitReady();
      readyRetryRef.current = setInterval(emitReady, 2000);

      socket.on('webrtc_offer', async (data: any) => {
        if (readyRetryRef.current) { clearInterval(readyRetryRef.current); readyRetryRef.current = null; }
        if (!pcRef.current || !data.offer) return;
        try {
          await (pcRef.current as any).setRemoteDescription(new RTCSessionDescription(data.offer));
          for (const c of iceCandidateBufferRef.current) {
            try { await (pcRef.current as any).addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
          }
          iceCandidateBufferRef.current = [];
          const answer = await (pcRef.current as any).createAnswer();
          await (pcRef.current as any).setLocalDescription(answer);
          socket.emit('webrtc_answer', {sessionId, answer: (pcRef.current as any).localDescription});
        } catch (e) { console.log('[Vendor/Voice] offer/answer error:', e); }
      });

      socket.on('webrtc_ice_candidate', async (data: any) => {
        if (!pcRef.current || !data.candidate) return;
        if ((pcRef.current as any).remoteDescription) {
          try { await (pcRef.current as any).addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (_) {}
        } else {
          iceCandidateBufferRef.current.push(data.candidate);
        }
      });

      socket.on('session_ended', (data: any) => {
        if (data.sessionId && sessionId && data.sessionId !== sessionId) return;
        if (!isEndingRef.current) {
          console.log('[Vendor/Voice] session_ended:', data.reason);
          isEndingRef.current = true;
          doEndCall();
        }
      });
    };

    // setupWebRTC() had no rejection handler. getUserMedia rejects when the
    // astrologer denies the microphone prompt - on iOS the ONLY place a denial
    // surfaces, since the PermissionsAndroid pre-check above is Android-only.
    // The result was an unhandled rejection and a screen stuck on "connecting",
    // which for the astrologer means a silently dead consultation they are
    // being rated on.
    setupWebRTC().catch((err: any) => {
      console.warn('[Vendor/Voice] WebRTC setup failed:', err);
      if (cancelled) return;
      const detail = `${err?.name || ''} ${err?.message || ''}`;
      const isPermission = /NotAllowed|Permission|denied/i.test(detail);
      Alert.alert(
        isPermission ? t('call.permissionRequired') : t('call.setupFailed'),
        isPermission ? t('call.micPermissionMsg') : t('call.setupFailedMsg'),
        [{text: t('common.ok'), onPress: () => navigation.goBack()}],
      );
    });
    setupSocket();

    // Nothing may sit on "Connecting…" forever. This screen is the WORSE of the two sides:
    // it joins the session room only (HomeScreen owns the personal room) and HomeScreen has
    // no session_ended listener, so a customer hanging up before media started reached this
    // app nowhere at all. See utils/preConnectWatchdog.js.
    watchdogRef.current = createPreConnectWatchdog({
      isMediaReady: () => mediaReadyRef.current,
      label: 'Vendor/Voice',
      getSessionId: () => sessionId,
      isConnected: () => isConnectedRef.current,
      isEnding: () => isEndingRef.current,
      onGiveUp: ({reason}) => {
        if (isEndingRef.current) return;
        isEndingRef.current = true;
        showStatusPopup({
          variant: 'info',
          title: t('call.notConnectedTitle'),
          message: reason === 'ended_by_other' ? t('call.customerEndedBeforeConnect') : t('call.couldNotConnect'),
        });
        doEndCall();
      },
    });

    const bh = BackHandler.addEventListener('hardwareBackPress', () => {
      confirmEnd();
      return true;
    });

    return () => {
      cancelled = true;
      bh.remove();
      stopCallTimer();
      stopRipple();
      if (socketRef.current) {
        socketRef.current.removeAllListeners();
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      cleanupWebRTC();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Derived ────────────────────────────────────────────────────────────────
  // Memoized, NOT recomputed per render. Animated.Value.interpolate() is not a
  // pure getter -- each call mints a new native animated node, and this screen
  // re-renders every second (useElapsedSeconds drives the duration display), so
  // recomputing these inline churned ~4 native nodes/second: ~2,400 create+destroy
  // cycles over a ten-minute call, each one a chance for the teardown batch to
  // race the view and kill the call mid-session. Same root cause as the Home
  // carousel crash family -- see MD files/recurring-bugs-playbook.md #8.
  //
  // Component-lifetime memoization is correct HERE (unlike inside a virtualized
  // list, where it is not): the ripple rings mount once while the call is
  // ringing/connecting and unmount permanently when it connects -- that state
  // transition is one-way -- so these nodes are created once, attached once, and
  // destroyed on unmount. They are never reconnected after the native node is
  // dropped, which is the failure mode a cache would otherwise introduce
  // (connectAnimatedNodes: node with tag (child) [N] does not exist).
  const {ring1Scale, ring1Opacity, ring2Scale, ring2Opacity} = React.useMemo(
    () => ({
      ring1Scale: ring1Anim.interpolate({inputRange: [0, 1], outputRange: [1, 1.9]}),
      ring1Opacity: ring1Anim.interpolate({inputRange: [0, 0.5, 1], outputRange: [0.45, 0.15, 0]}),
      ring2Scale: ring2Anim.interpolate({inputRange: [0, 1], outputRange: [1, 1.9]}),
      ring2Opacity: ring2Anim.interpolate({inputRange: [0, 0.5, 1], outputRange: [0.45, 0.15, 0]}),
    }),
    [ring1Anim, ring2Anim],
  );

  const freeRemaining = freeCall && freeCallSeconds
    ? Math.max(0, freeCallSeconds - callDuration)
    : 0;
  // Frozen while either side is disconnected — see billableSeconds(). Display only; the
  // raw callDuration still drives the free-call cutoff, duration_seconds and call history.
  const statusLabel = isConnected ? formatTime(billableSeconds(callStartMs, conn)) : t('call.connecting');
  const avatarInitial = callerName.charAt(0).toUpperCase();

  // ─── Render ─────────────────────────────────────────────────────────────────
  return (
    <View style={styles.container}>
      <StatusBar translucent backgroundColor="transparent" barStyle="light-content" />

      {/* Call media is peer-to-peer, so the server cannot cut it — the 30s timer is the only
          control here. The least we can do is say what is happening and who dropped. */}
      <SessionConnectionNotice
        conn={conn}
        t={t}
        mode="call"
        style={{position: 'absolute', top: 96, left: 10, right: 10, zIndex: 50}}
      />

      {/* Self-hides after 25s. Deliberately BELOW the network notice's slot so the two
          overlays can never sit on top of each other.

          PAID SESSIONS ONLY. It explains when the customer's billing starts ("you will
          not be credited for the first minute"), which is meaningless on a free intro
          call — nobody is billed and the astrologer's payout is a flat milestone, not
          per-minute. On a free call it is just a confusing claim about money. */}
      {!freeCall && (
        <SessionIntroBanner style={{position: 'absolute', top: 170, left: 0, right: 0, zIndex: 40}} />
      )}
      <View style={[StyleSheet.absoluteFillObject, styles.bgOverlay]} />

      <View style={styles.header}>
        <Text style={styles.headerLabel}>{freeCall ? t('call.freeIntro') : t('call.audioCall')}</Text>
        {freeCall
          ? <Text style={styles.rateLabel}>{t('common.free')}</Text>
          : perMinuteCharge > 0 && <Text style={styles.rateLabel}>{t('call.customerRate', {amount: perMinuteCharge})}</Text>}
      </View>

      <View style={styles.centerContent}>
        {!isConnected && (
          <>
            <Animated.View style={[styles.ring, {transform: [{scale: ring1Scale}], opacity: ring1Opacity}]} />
            <Animated.View style={[styles.ring, {transform: [{scale: ring2Scale}], opacity: ring2Opacity}]} />
          </>
        )}

        <Animated.View style={[styles.avatarOuter, {transform: [{scale: !isConnected ? pulseAnim : 1}]}]}>
          <View style={styles.avatarFallback}>
            <Text style={styles.avatarInitial}>{avatarInitial}</Text>
          </View>
        </Animated.View>

        <Text style={styles.callerName}>{callerName}</Text>

        <View style={styles.statusPill}>
          <View style={[styles.statusDot, isConnected && styles.statusDotGreen]} />
          <Text style={styles.statusText}>{statusLabel}</Text>
        </View>

        {isConnected && freeCall && (
          <View style={styles.billingBadge}>
            <Ionicons name="timer-outline" size={13} color={COLORS.AstroGold} />
            <Text style={styles.billingText}>{formatTime(freeRemaining)} left of the free call</Text>
          </View>
        )}

        {isConnected && !freeCall && perMinuteCharge > 0 && (
          <View style={styles.billingBadge}>
            <Ionicons name="timer-outline" size={13} color={COLORS.AstroGold} />
            <Text style={styles.billingText}>{t('call.customerRate', {amount: perMinuteCharge})} • {t('call.billingActive')}</Text>
          </View>
        )}
      </View>

      <View style={styles.controlsBar}>
        <TouchableOpacity style={[styles.ctrlBtn, audioMuted && styles.ctrlBtnRed]} onPress={toggleMute} activeOpacity={0.75}>
          <MaterialIcons name={audioMuted ? 'mic-off' : 'mic'} size={26} color={audioMuted ? '#FF3B30' : '#fff'} />
          <Text style={[styles.ctrlLabel, audioMuted && styles.ctrlLabelRed]}>{audioMuted ? t('call.unmute') : t('call.mute')}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.endBtn} onPress={confirmEnd} activeOpacity={0.8}>
          <MaterialIcons name="call-end" size={34} color="#fff" />
        </TouchableOpacity>

        <TouchableOpacity style={[styles.ctrlBtn, speakerOn && styles.ctrlBtnGold]} onPress={toggleSpeaker} activeOpacity={0.75}>
          <MaterialIcons name={speakerOn ? 'volume-up' : 'volume-down'} size={26} color={speakerOn ? COLORS.AstroGold : '#fff'} />
          <Text style={[styles.ctrlLabel, speakerOn && styles.ctrlLabelGold]}>{speakerOn ? t('call.speaker') : t('call.earpiece')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#1A0B05'},
  bgOverlay: {backgroundColor: 'rgba(26,11,5,0.6)'},
  header: {paddingTop: Platform.OS === 'ios' ? 58 : 44, alignItems: 'center', paddingBottom: 8, gap: 4},
  headerLabel: {fontSize: 11, fontWeight: '700', color: 'rgba(244,216,188,0.5)', letterSpacing: 3},
  rateLabel: {fontSize: 13, color: COLORS.AstroGold, fontWeight: '600', letterSpacing: 0.3},
  centerContent: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  ring: {
    position: 'absolute',
    width: RING_BASE,
    height: RING_BASE,
    borderRadius: RING_BASE / 2,
    borderWidth: 2,
    borderColor: COLORS.AstroSoftOrange,
  },
  avatarOuter: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    borderWidth: 3,
    borderColor: COLORS.AstroSoftOrange,
    overflow: 'hidden',
    marginBottom: 28,
    shadowColor: COLORS.AstroSoftOrange,
    shadowOffset: {width: 0, height: 0},
    shadowOpacity: 0.5,
    shadowRadius: 20,
    elevation: 12,
  },
  avatarFallback: {flex: 1, backgroundColor: '#592a19', alignItems: 'center', justifyContent: 'center'},
  avatarInitial: {fontSize: 58, fontWeight: '700', color: COLORS.AstroSoftOrange},
  callerName: {fontSize: 28, fontWeight: '700', color: '#fff', marginBottom: 14, letterSpacing: 0.3},
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 24,
    gap: 8,
    marginBottom: 12,
  },
  statusDot: {width: 7, height: 7, borderRadius: 4, backgroundColor: COLORS.AstroSoftOrange},
  statusDotGreen: {backgroundColor: '#34C759'},
  statusText: {fontSize: 15, color: COLORS.AstroSoftOrange, fontWeight: '500', fontVariant: ['tabular-nums']},
  billingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,215,0,0.1)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,215,0,0.2)',
  },
  billingText: {fontSize: 12, color: COLORS.AstroGold, fontWeight: '500'},
  controlsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 32,
    paddingTop: 28,
    paddingBottom: Platform.OS === 'ios' ? 52 : 44,
    backgroundColor: 'rgba(89,42,25,0.55)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(244,216,188,0.2)',
  },
  ctrlBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 50,
    backgroundColor: 'rgba(255,255,255,0.1)',
    minWidth: 72,
    gap: 6,
  },
  ctrlBtnRed: {backgroundColor: 'rgba(255,59,48,0.15)'},
  ctrlBtnGold: {backgroundColor: 'rgba(255,215,0,0.12)'},
  ctrlLabel: {fontSize: 11, color: 'rgba(255,255,255,0.8)', fontWeight: '500'},
  ctrlLabelRed: {color: '#FF3B30'},
  ctrlLabelGold: {color: COLORS.AstroGold},
  endBtn: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: '#FF3B30',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 10,
    shadowColor: '#FF3B30',
    shadowOffset: {width: 0, height: 6},
    shadowOpacity: 0.55,
    shadowRadius: 14,
  },
});

export default EnxScreenVoice;
