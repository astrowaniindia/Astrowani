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
  RTCView,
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
import {createRemoteVideoWatchdog} from './remoteVideoWatchdog';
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

// The relay list comes from the backend (utils/iceServers.js) so a TURN server
// can be repaired, rotated or added without a store release; it falls back to a
// bundled list whenever the backend cannot be reached, so call setup is never
// blocked by that fetch. The OpenRelay entries that used to be hardcoded here
// were removed on 2026-10-01 — that service is dead (its ports accept a
// connection but it never answers the STUN/TURN protocol), so they only added
// ICE gathering latency while looking like a backup relay.

const EnxScreenVideo: React.FC<Props> = ({route, navigation}) => {
  const {t} = useContext(LanguageContext);
  const {
    sessionId = '',
    callerName = 'Customer',
    perMinuteCharge = 0,
  } = route.params || {};

  const [isConnected, setIsConnected] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  // Elapsed time is computed from a fixed start timestamp (not accumulated tick-by-tick)
  // so it can't drift/stick if the JS thread is throttled — see useElapsedSeconds.
  const [callStartMs, setCallStartMs] = useState<number | null>(null);
  const [timerActive, setTimerActive] = useState(false);
  const callDuration = useElapsedSeconds(callStartMs, timerActive);
  const [localStreamURL, setLocalStreamURL] = useState<string | null>(null);
  const [remoteStreamURL, setRemoteStreamURL] = useState<string | null>(null);
  // Disabling a video track sends no signal of its own, so without this the
  // remote view just holds its last frame and looks like a frozen call.
  const [remoteVideoPaused, setRemoteVideoPaused] = useState(false);
  // Bumped by the remote-video watchdog. Changing an RTCView's key is what forces a
  // fresh renderer underneath it; see utils/remoteVideoWatchdog.js for why that is
  // the recovery for a picture that has gone black while the call is still alive.
  const [remoteViewEpoch, setRemoteViewEpoch] = useState(0);
  const remoteWatchdogRef = useRef<any>(null);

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
    if (remoteWatchdogRef.current) { remoteWatchdogRef.current.stop(); remoteWatchdogRef.current = null; }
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
      call_type: 'video',
      session_id: sessionId,
      duration_seconds: callDurationRef.current,
      connected: callDurationRef.current > 0,
    });
    // FIRE AND FORGET, then leave at once — see EnxScreenVoice for why this must not be
    // awaited, and why not waiting does not delay the customer.
    (async () => {
      try {
        const jwt = await AsyncStorage.getItem('token');
        await axios.post(
          `${SOCKET_URL}/api/call/end`,
          {sessionId, duration: Math.ceil(callDurationRef.current / 60), rating: 5, feedback: 'Call ended'},
          {headers: {Authorization: `Bearer ${jwt}`}, timeout: 15000},
        );
      } catch (e) {
        console.log('[Vendor/Video] doEndCall error:', e);
      }
    })();
    // Back to a live they paused for this call, if there is one (utils/liveControl.js).
    if (!returnToLive(navigation)) navigation.reset({index: 0, routes: [{name: 'DrawerNavigator'}]});
  }, [sessionId, stopCallTimer, stopRipple, cleanupWebRTC, navigation]);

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

  const toggleVideo = useCallback(() => {
    const next = !videoMuted;
    setVideoMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((t: any) => { t.enabled = !next; });
    }
    // Tell the other side, so they see "paused" rather than a frozen frame.
    if (socketRef.current && sessionId) {
      socketRef.current.emit('video_paused', {sessionId, paused: next});
    }
  }, [videoMuted, sessionId]);

  const flipCamera = useCallback(() => {
    if (localStreamRef.current) {
      const videoTracks = localStreamRef.current.getVideoTracks();
      if (videoTracks.length > 0) {
        try { (videoTracks[0] as any)._switchCamera(); } catch (e) { console.log('[Vendor/Video] switchCamera error:', e); }
      }
    }
  }, []);

  const handleSpeakerToggle = useCallback(() => {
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
          const perms = await PermissionsAndroid.requestMultiple([
            PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
            PermissionsAndroid.PERMISSIONS.CAMERA,
          ]);
          const audioOk = perms[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === PermissionsAndroid.RESULTS.GRANTED;
          const cameraOk = perms[PermissionsAndroid.PERMISSIONS.CAMERA] === PermissionsAndroid.RESULTS.GRANTED;
          if (!audioOk || !cameraOk) {
            Alert.alert(t('call.permissionRequired'), t('call.micCameraPermissionMsg'), [
              {text: t('common.ok'), onPress: () => navigation.goBack()},
            ]);
            return;
          }
        } catch (e) { console.warn('[Vendor/Video] Permission error:', e); }
      }
      if (cancelled) return;

      // A live this astrologer is broadcasting must let go of the camera/mic first, and
      // BEFORE this screen sets up its own audio: pausing stops the live's audio session.
      await pauseLive('video');
      if (cancelled) return;

      // Video calls default to loudspeaker. Use the force- variant on iOS so the
      // route survives InCallManager's own updateAudioRoute() recomputations
      // (see the toggleSpeaker comment above).
      // See the matching comment in EnxScreenVoice.tsx: when CallKit answered the call,
      // iOS has already activated the audio session and InCallManager.start() would
      // reconfigure it underneath WebRTC. The speaker route is still ours to set either
      // way — that is a route change, not a session activation.
      const callKitAudio = await awaitCallKitAudioSession();
      // Same ringtone-teardown race as in EnxScreenVoice.tsx — see awaitRingtoneTeardown()
      // in incomingRingtone.js. Awaited before the try because the crash it guards against
      // is thrown on the native module thread, where a JS catch never sees it.
      if (!callKitAudio) {
        await awaitRingtoneTeardown();
        if (cancelled) return;
      }
      try {
        if (!callKitAudio) {
          InCallManager.start({media: 'video'});
        }
        if (Platform.OS === 'ios') {
          InCallManager.setForceSpeakerphoneOn(true);
        } else {
          InCallManager.setSpeakerphoneOn(true);
        }
      } catch (_) {}
      startRipple();

      const stream = await (mediaDevices as any).getUserMedia({
        audio: true,
        video: {facingMode: 'user', width: 640, height: 480},
      });
      if (cancelled) { stream.getTracks().forEach((t: any) => t.stop()); return; }
      localStreamRef.current = stream;
      mediaReadyRef.current = true;
      setLocalStreamURL((stream as any).toURL());

      const pc = new RTCPeerConnection(await getIceServers());
      pcRef.current = pc;
      stream.getTracks().forEach((track: any) => (pc as any).addTrack(track, stream));

      (pc as any).ontrack = (event: any) => {
        if (event.streams && event.streams[0]) {
          setRemoteStreamURL((event.streams[0] as any).toURL());
        }
      };

      (pc as any).onicecandidate = (event: any) => {
        if (event.candidate && socketRef.current && sessionId) {
          socketRef.current.emit('webrtc_ice_candidate', {sessionId, candidate: event.candidate});
        }
      };

      (pc as any).oniceconnectionstatechange = () => {
        const state = (pc as any).iceConnectionState;
        console.log('[Vendor/Video] ICE state:', state);
        if (state === 'connected' || state === 'completed') {
          if (!isConnectedRef.current) {
            isConnectedRef.current = true;
            setIsConnected(true);
            captureEvent('call_connected', {call_type: 'video', session_id: sessionId});
            // Audio recording for the contact-detail audit (no-op unless an admin enabled it).
            startCallRecording(sessionId, 'video');
            // Android silences the mic AND stops the camera for a backgrounded app (from
            // API 34 only a camera|microphone-type foreground service prevents it — the
            // 'video' mode). Started HERE because the screen is guaranteed foregrounded
            // and RECORD_AUDIO/CAMERA already granted — Android rejects starting this
            // type of service from the background.
            startCallForegroundService(
              t('call.inProgress'),
              callerName ? t('call.onCallWith', {name: callerName}) : t('call.tapToReturn'),
              'video',
            );
            stopRipple();
            startCallTimer();
            if (!remoteWatchdogRef.current) {
              remoteWatchdogRef.current = createRemoteVideoWatchdog({
                label: 'Vendor/Video',
                getPeer: () => pcRef.current,
                onStalled: () => setRemoteViewEpoch((n) => n + 1),
              });
              remoteWatchdogRef.current.start();
            }
            if (socketRef.current && sessionId) {
              socketRef.current.emit('signal_connection', {sessionId});
              console.log('[Vendor/Video] Emitted signal_connection for session:', sessionId);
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
              label: 'Vendor/Video',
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
        sessionJoinRef.current = joinSessionWithRetry(socket, sessionId, {label: 'Vendor/Video'});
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
        } catch (e) { console.log('[Vendor/Video] offer/answer error:', e); }
      });

      socket.on('webrtc_ice_candidate', async (data: any) => {
        if (!pcRef.current || !data.candidate) return;
        if ((pcRef.current as any).remoteDescription) {
          try { await (pcRef.current as any).addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (_) {}
        } else {
          iceCandidateBufferRef.current.push(data.candidate);
        }
      });

      socket.on('video_paused', (data: any) => {
        if (data?.sessionId && sessionId && data.sessionId !== sessionId) return;
        setRemoteVideoPaused(!!data?.paused);
      });

      socket.on('session_ended', (data: any) => {
        if (data.sessionId && sessionId && data.sessionId !== sessionId) return;
        if (!isEndingRef.current) {
          console.log('[Vendor/Video] session_ended:', data.reason);
          isEndingRef.current = true;
          doEndCall();
        }
      });
    };

    // setupWebRTC() had no rejection handler. getUserMedia rejects when the
    // astrologer denies the mic/camera prompt - on iOS the ONLY place a denial
    // surfaces, since the PermissionsAndroid pre-check above is Android-only.
    // The result was an unhandled rejection and a screen stuck on "connecting",
    // which for the astrologer means a silently dead consultation they are
    // being rated on.
    setupWebRTC().catch((err: any) => {
      console.warn('[Vendor/Video] WebRTC setup failed:', err);
      if (cancelled) return;
      const detail = `${err?.name || ''} ${err?.message || ''}`;
      const isPermission = /NotAllowed|Permission|denied/i.test(detail);
      Alert.alert(
        isPermission ? t('call.permissionRequired') : t('call.setupFailed'),
        isPermission ? t('call.micCameraPermissionMsg') : t('call.setupFailedMsg'),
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
      label: 'Vendor/Video',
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
          overlays can never sit on top of each other. */}
      <SessionIntroBanner style={{position: 'absolute', top: 170, left: 0, right: 0, zIndex: 40}} />

      {/* Remote video full-screen background */}
      {isConnected && remoteStreamURL && !remoteVideoPaused ? (
        <RTCView
          key={`remote-${remoteViewEpoch}`}
          streamURL={remoteStreamURL}
          style={StyleSheet.absoluteFillObject}
          objectFit="cover"
          zOrder={0}
        />
      ) : (
        <View style={[StyleSheet.absoluteFillObject, styles.bgOverlay]} />
      )}

      {/* The customer turned their camera off. Showing this instead of their last
          frame, which reads as a frozen call. Audio and controls keep working. */}
      {isConnected && remoteVideoPaused && (
        <View style={[StyleSheet.absoluteFillObject, styles.videoPausedOverlay]}>
          {/* avatarFallback is flex:1 and only sizes correctly inside avatarOuter. */}
          <View style={styles.avatarOuter}>
            <View style={styles.avatarFallback}>
              <Text style={styles.avatarInitial}>{avatarInitial}</Text>
            </View>
          </View>
          <Text style={styles.callerName}>{callerName}</Text>
          <View style={styles.statusPill}>
            <Ionicons name="videocam-off-outline" size={15} color={COLORS.AstroSoftOrange} />
            <Text style={styles.statusText}>{t('call.remoteVideoPaused')}</Text>
          </View>
        </View>
      )}

      {/* Connecting overlay shown before connected */}
      {!isConnected && (
        <View style={styles.connectingOverlay}>
          <View style={styles.header}>
            <Text style={styles.headerLabel}>{t('call.videoCall')}</Text>
            {perMinuteCharge > 0 && <Text style={styles.rateLabel}>{t('call.customerRate', {amount: perMinuteCharge})}</Text>}
          </View>
          <View style={styles.centerContent}>
            <Animated.View style={[styles.ring, {transform: [{scale: ring1Scale}], opacity: ring1Opacity}]} />
            <Animated.View style={[styles.ring, {transform: [{scale: ring2Scale}], opacity: ring2Opacity}]} />
            <Animated.View style={[styles.avatarOuter, {transform: [{scale: pulseAnim}]}]}>
              <View style={styles.avatarFallback}>
                <Text style={styles.avatarInitial}>{avatarInitial}</Text>
              </View>
            </Animated.View>
            <Text style={styles.callerName}>{callerName}</Text>
            <View style={styles.statusPill}>
              <View style={styles.statusDot} />
              <Text style={styles.statusText}>{t('call.connecting')}</Text>
            </View>
          </View>
        </View>
      )}

      {/* Connected header overlay */}
      {isConnected && (
        <View style={styles.connectedHeader}>
          <Text style={styles.connectedName}>{callerName}</Text>
          <View style={styles.statusPillSmall}>
            <View style={styles.statusDotGreen} />
            <Text style={styles.statusTextSmall}>{formatTime(billableSeconds(callStartMs, conn))}</Text>
          </View>
          {perMinuteCharge > 0 && (
            <View style={styles.billingBadge}>
              <Ionicons name="timer-outline" size={13} color={COLORS.AstroGold} />
              <Text style={styles.billingText}>{t('call.customerRate', {amount: perMinuteCharge})} • {t('call.billingActive')}</Text>
            </View>
          )}
        </View>
      )}

      {/* Local video PiP — plain container, no overflow/borderRadius/elevation */}
      {localStreamURL && (
        <View style={styles.localVideoPiP}>
          <RTCView
            streamURL={localStreamURL}
            style={styles.localStream}
            objectFit="cover"
            mirror={true}
            zOrder={1}
          />
        </View>
      )}
      {/* Decorative border overlay — separate from RTCView container */}
      <View style={styles.localVideoPiPBorder} pointerEvents="none" />

      {/* Controls bar */}
      <View style={styles.controlsBar}>
        <TouchableOpacity style={[styles.ctrlBtn, audioMuted && styles.ctrlBtnRed]} onPress={toggleMute} activeOpacity={0.75}>
          <MaterialIcons name={audioMuted ? 'mic-off' : 'mic'} size={26} color={audioMuted ? '#FF3B30' : '#fff'} />
          <Text style={[styles.ctrlLabel, audioMuted && styles.ctrlLabelRed]}>{audioMuted ? t('call.unmute') : t('call.mute')}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={[styles.ctrlBtn, videoMuted && styles.ctrlBtnRed]} onPress={toggleVideo} activeOpacity={0.75}>
          <MaterialIcons name={videoMuted ? 'videocam-off' : 'videocam'} size={26} color={videoMuted ? '#FF3B30' : '#fff'} />
          <Text style={[styles.ctrlLabel, videoMuted && styles.ctrlLabelRed]}>{videoMuted ? t('call.videoOff') : t('call.video')}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.endBtn} onPress={confirmEnd} activeOpacity={0.8}>
          <MaterialIcons name="call-end" size={34} color="#fff" />
        </TouchableOpacity>

        <TouchableOpacity style={styles.ctrlBtn} onPress={flipCamera} activeOpacity={0.75}>
          <MaterialIcons name="flip-camera-android" size={26} color="#fff" />
          <Text style={styles.ctrlLabel}>{t('call.flip')}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={[styles.ctrlBtn, speakerOn && styles.ctrlBtnGold]} onPress={handleSpeakerToggle} activeOpacity={0.75}>
          <MaterialIcons name={speakerOn ? 'volume-up' : 'volume-down'} size={26} color={speakerOn ? COLORS.AstroGold : '#fff'} />
          <Text style={[styles.ctrlLabel, speakerOn && styles.ctrlLabelGold]}>{speakerOn ? t('call.speaker') : t('call.earpiece')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const AVATAR_SIZE = 140;
const RING_BASE = AVATAR_SIZE + 40;
const PIP_WIDTH = 110;
const PIP_HEIGHT = 160;

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#000'},
  bgOverlay: {backgroundColor: '#1A0B05'},
  connectingOverlay: {flex: 1},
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
  videoPausedOverlay: {
    backgroundColor: '#2b140c',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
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
  statusText: {fontSize: 15, color: COLORS.AstroSoftOrange, fontWeight: '500'},

  connectedHeader: {
    // Above videoPausedOverlay (zIndex 1) — otherwise the timer and billing badge vanish
    // whenever the customer turns their camera off.
    zIndex: 12,
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingTop: Platform.OS === 'ios' ? 58 : 44,
    paddingHorizontal: 16,
    paddingBottom: 12,
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  connectedName: {fontSize: 20, fontWeight: '700', color: '#fff'},
  statusPillSmall: {flexDirection: 'row', alignItems: 'center', gap: 6},
  statusDotGreen: {width: 7, height: 7, borderRadius: 4, backgroundColor: '#34C759'},
  statusTextSmall: {fontSize: 14, color: '#fff', fontWeight: '500', fontVariant: ['tabular-nums']},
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
  // Plain container — NO overflow, NO borderRadius, NO elevation (ENX rule preserved for RTCView)
  localVideoPiP: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 130 : 120,
    right: 16,
    width: PIP_WIDTH,
    height: PIP_HEIGHT,
    zIndex: 10,
  },
  localStream: {width: PIP_WIDTH, height: PIP_HEIGHT},
  // Separate border overlay — does NOT wrap RTCView container
  localVideoPiPBorder: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 130 : 120,
    right: 16,
    width: PIP_WIDTH,
    height: PIP_HEIGHT,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.6)',
    zIndex: 11,
  },

  controlsBar: {
    // Above videoPausedOverlay (zIndex 1): with the customer's camera off the overlay used
    // to cover these, so the astrologer could not see or tap End/Mute/Flip.
    zIndex: 12,
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 8,
    paddingTop: 18,
    paddingBottom: Platform.OS === 'ios' ? 44 : 32,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.15)',
  },
  ctrlBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 50,
    backgroundColor: 'rgba(255,255,255,0.12)',
    minWidth: 60,
    gap: 5,
  },
  ctrlBtnRed: {backgroundColor: 'rgba(255,59,48,0.2)'},
  ctrlBtnGold: {backgroundColor: 'rgba(255,215,0,0.12)'},
  ctrlLabel: {fontSize: 10, color: 'rgba(255,255,255,0.8)', fontWeight: '500'},
  ctrlLabelRed: {color: '#FF3B30'},
  ctrlLabelGold: {color: COLORS.AstroGold},
  endBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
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

export default EnxScreenVideo;
