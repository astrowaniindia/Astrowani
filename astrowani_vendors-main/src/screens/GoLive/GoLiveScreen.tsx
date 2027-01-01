import React, {useState, useEffect, useRef, useCallback, useContext} from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Alert,
  Platform,
  PermissionsAndroid,
  FlatList,
  StatusBar,
  BackHandler,
  Modal,
  TextInput,
  KeyboardAvoidingView,
} from 'react-native';
import {
  RTCPeerConnection,
  RTCSessionDescription,
  RTCIceCandidate,
  RTCView,
  mediaDevices,
} from 'react-native-webrtc';
import InCallManager from 'react-native-incall-manager';
import {awaitRingtoneTeardown} from '../../utils/incomingRingtone';
import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';
import io from 'socket.io-client';
import {SOCKET_URL} from '../../config/api';
import {captureEvent} from '../../utils/Analytics';
import {COLORS} from '../../Theme/Colors';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import {LanguageContext} from '../../context/LanguageContext';
import LanguageToggle from '../../components/LanguageToggle';
import ReportCustomerSheet from '../../components/ReportCustomerSheet';
import { showStatusPopup } from '../../components/StatusPopup';
import {showOngoingSession, hideOngoingSession} from '../../utils/ongoingSession';
import {getIceServers} from '../../utils/iceServers';
import {useFocusEffect} from '@react-navigation/native';
import IncomingRequestCard from '../../components/IncomingRequestCard';
import {registerLive, currentIncoming, subscribeIncoming} from '../../utils/liveControl';
import FloatingReactionsJs from '../../components/live/FloatingReactions';

// Plain JS component; its props are not inferred through forwardRef.
const FloatingReactions: any = FloatingReactionsJs;

const SLOW_MODE_STEPS = [0, 5, 15, 30];

const CAMERA_CONSTRAINTS = {audio: true, video: {facingMode: 'user', width: 720, height: 1280}};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Kind of a transceiver's media. sender.track is null while paused, the receiver's never is.
const transceiverKind = (tr: any) => tr?.sender?.track?.kind || tr?.receiver?.track?.kind || null;

// The relay list comes from the backend (utils/iceServers.js) so a TURN server
// can be repaired, rotated or added without a store release; it falls back to a
// bundled list whenever the backend cannot be reached, so call setup is never
// blocked by that fetch. The OpenRelay entries that used to be hardcoded here
// were removed on 2026-10-01 — that service is dead (its ports accept a
// connection but it never answers the STUN/TURN protocol), so they only added
// ICE gathering latency while looking like a backup relay.

// Vendor live broadcaster — WebRTC mesh: keeps one RTCPeerConnection per viewer.
const GoLiveScreen = ({route, navigation}: any) => {
  const {t} = useContext(LanguageContext);
  const [localStreamURL, setLocalStreamURL] = useState<string | null>(null);
  const [viewerCount, setViewerCount] = useState(0);
  const liveStartedAtRef = useRef(0);
  const [feed, setFeed] = useState<any[]>([]); // comments + gift toasts
  const [muted, setMuted] = useState(false);
  const [isLive, setIsLive] = useState(false);
  // Tapped comment -> report / block sheet (App Store 1.2, Play UGC policy).
  const [reportComment, setReportComment] = useState<any>(null);
  const [hiddenSenders, setHiddenSenders] = useState<Set<string>>(new Set());
  // Paused while the astrologer takes a chat / call / video (see utils/liveControl.js).
  const [paused, setPaused] = useState(false);
  const [incoming, setIncoming] = useState<any>(currentIncoming());
  // Host controls (backend: src/liveExtras.js). Nothing is strict unless turned on.
  // Two independent pins: the host's own announcement (top banner) and a viewer's
  // comment the host chose to feature (its own spot above the comment box).
  const [pinnedAnnouncement, setPinnedAnnouncement] = useState<any>(null);
  const [pinnedComment, setPinnedComment] = useState<any>(null);
  const [slowSeconds, setSlowSeconds] = useState(0);
  const [mutedIds, setMutedIds] = useState<Set<string>>(new Set());
  // Name for each muted id, so the "Muted viewers" list reads as a name, not a uuid.
  // Once someone is muted their comments stop arriving at all (see liveModeration.js),
  // so this is the only record of who they were, it has to be kept here, not re-derived
  // from the feed, or a reopened muted-viewers list would just show blank entries.
  const [mutedNames, setMutedNames] = useState<Record<string, string>>({});
  const [mutedListOpen, setMutedListOpen] = useState(false);
  const [commentMenu, setCommentMenu] = useState<any>(null);
  const [announceOpen, setAnnounceOpen] = useState(false);
  const [announceText, setAnnounceText] = useState('');
  // Paid questions pinned by customers, oldest first.
  const [questions, setQuestions] = useState<any[]>([]);
  const reactionsRef = useRef<any>(null);

  const astroIdRef = useRef<string>(route?.params?.astrologerId || '');
  // Read once: the setup effect must never re-run (it would restart the broadcast).
  const titleRef = useRef<string>(route?.params?.title || '');
  const sessionIdRef = useRef<string>('');
  const socketRef = useRef<any>(null);
  const localStreamRef = useRef<any>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const endingRef = useRef(false);
  const pausedRef = useRef(false);
  const resumingRef = useRef(false);
  const mutedRef = useRef(false);

  const pushFeed = (item: any) =>
    setFeed(prev => [...prev.slice(-40), {...item, key: `${Date.now()}_${Math.random()}`}]);

  useEffect(() => subscribeIncoming(setIncoming), []);
  useEffect(() => { if (mutedIds.size === 0) setMutedListOpen(false); }, [mutedIds]);

  // Create a peer connection for one viewer and send them an offer.
  const addViewer = useCallback(async (viewerId: string) => {
    if (peersRef.current.has(viewerId)) return;
    if (!localStreamRef.current && !pausedRef.current) return;
    const pc = new RTCPeerConnection(await getIceServers());
    peersRef.current.set(viewerId, pc);
    setViewerCount(peersRef.current.size);

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t: any) => (pc as any).addTrack(t, localStreamRef.current));
    } else {
      // Joined while paused: empty senders now, filled by replaceTrack on resume.
      (pc as any).addTransceiver('audio', {direction: 'sendonly'});
      (pc as any).addTransceiver('video', {direction: 'sendonly'});
    }

    (pc as any).onicecandidate = (e: any) => {
      if (e.candidate) {
        socketRef.current?.emit('live_ice', {
          to: viewerId, viewerId, candidate: e.candidate, role: 'broadcaster',
          sessionId: sessionIdRef.current,
        });
      }
    };
    (pc as any).oniceconnectionstatechange = () => {
      const st = (pc as any).iceConnectionState;
      if (st === 'failed' || st === 'closed' || st === 'disconnected') removeViewer(viewerId);
    };

    try {
      const offer = await pc.createOffer({});
      await pc.setLocalDescription(offer);
      socketRef.current?.emit('live_offer', {
        viewerId, astrologerId: astroIdRef.current, sessionId: sessionIdRef.current, offer,
      });
    } catch (e) {
      console.log('[GoLive] offer error', e);
    }
  }, []);

  const removeViewer = useCallback((viewerId: string) => {
    const pc = peersRef.current.get(viewerId);
    if (pc) {
      try { pc.close(); } catch (_) {}
      peersRef.current.delete(viewerId);
      setViewerCount(peersRef.current.size);
    }
  }, []);

  const unregisterLiveRef = useRef<null | (() => void)>(null);

  const cleanup = useCallback(() => {
    if (unregisterLiveRef.current) { unregisterLiveRef.current(); unregisterLiveRef.current = null; }
    peersRef.current.forEach(pc => { try { pc.close(); } catch (_) {} });
    peersRef.current.clear();
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t: any) => t.stop());
      localStreamRef.current = null;
    }
    try { InCallManager.stop(); } catch (_) {}
    if (socketRef.current) {
      socketRef.current.removeAllListeners();
      socketRef.current.disconnect();
      socketRef.current = null;
    }
  }, []);

  // A consultation is starting: hand the camera and mic over. Viewers stay connected; their
  // senders go empty and the server shows them a "back soon" overlay.
  const pauseLive = useCallback(async () => {
    if (pausedRef.current || endingRef.current) return;
    pausedRef.current = true;
    setPaused(true);
    const senders: any[] = [];
    peersRef.current.forEach(pc => (pc as any).getSenders().forEach((s: any) => senders.push(s)));
    await Promise.all(senders.map(s => s.replaceTrack(null).catch(() => {})));
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t: any) => t.stop());
      localStreamRef.current = null;
    }
    setLocalStreamURL(null);
    // Android only. On iPhone a call answered through CallKit owns the audio session, and
    // touching it underneath WebRTC is what produced calls with no audio (EnxScreenVoice).
    if (Platform.OS === 'android') { try { InCallManager.stop(); } catch (_) {} }
    // Let the camera driver actually release before the call screen opens it.
    await sleep(300);
  }, []);
  const pauseLiveRef = useRef(pauseLive);
  pauseLiveRef.current = pauseLive;

  // Back from the consultation: take the camera again and put it into every viewer's
  // existing connection (replaceTrack, no renegotiation). The consultation screen may
  // still be releasing the camera, hence the retries.
  const resumeLive = useCallback(async () => {
    if (!pausedRef.current || resumingRef.current || endingRef.current) return;
    resumingRef.current = true;
    try {
      let stream: any = null;
      for (let i = 0; i < 4 && !stream; i++) {
        await sleep(i === 0 ? 400 : 1000);
        try { stream = await (mediaDevices as any).getUserMedia(CAMERA_CONSTRAINTS); } catch (_) {}
      }
      if (!stream) {
        Alert.alert(t('call.setupFailed'), t('call.setupFailedMsg'));
        return;
      }
      if (endingRef.current) { stream.getTracks().forEach((tr: any) => tr.stop()); return; }
      stream.getAudioTracks().forEach((tr: any) => { tr.enabled = !mutedRef.current; });
      localStreamRef.current = stream;
      setLocalStreamURL(stream.toURL());
      try {
        InCallManager.start({media: 'video'});
        if (Platform.OS === 'ios') InCallManager.setForceSpeakerphoneOn(true);
        else InCallManager.setSpeakerphoneOn(true);
      } catch (_) {}
      const audio = stream.getAudioTracks()[0] || null;
      const video = stream.getVideoTracks()[0] || null;
      const swaps: Promise<any>[] = [];
      peersRef.current.forEach(pc => {
        (pc as any).getTransceivers().forEach((tr: any) => {
          const kind = transceiverKind(tr);
          const track = kind === 'audio' ? audio : kind === 'video' ? video : null;
          if (track) swaps.push(tr.sender.replaceTrack(track).catch(() => {}));
        });
      });
      await Promise.all(swaps);
      pausedRef.current = false;
      setPaused(false);
      // The consultation's own ongoing notification / foreground service replaced the
      // live's (one slot, utils/ongoingSession.js) and was cleared when it ended. Without
      // this the live stops capturing the moment the astrologer switches apps.
      showOngoingSession({
        kind: 'live',
        sessionId: sessionIdRef.current,
        title: t('ongoing.liveTitle'),
        body: t('ongoing.liveBody'),
      });
      socketRef.current?.emit('live_resume', {sessionId: sessionIdRef.current});
    } finally {
      resumingRef.current = false;
    }
  }, [t]);

  // Returning to this screen is "back from the consultation".
  useFocusEffect(useCallback(() => { if (pausedRef.current) resumeLive(); }, [resumeLive]));

  const authHeaders = useCallback(async () => {
    const token = await AsyncStorage.getItem('token');
    return token ? {Authorization: `Bearer ${token}`} : {};
  }, []);

  const endLive = useCallback(async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    const sessionId = sessionIdRef.current;
    socketRef.current?.emit('end_live', {sessionId, astrologerId: astroIdRef.current});
    captureEvent('live_ended', {
      duration_seconds: liveStartedAtRef.current ? Math.round((Date.now() - liveStartedAtRef.current) / 1000) : 0,
    });
    try {
      const headers = await authHeaders();
      await axios.post(`${SOCKET_URL}/api/live/${sessionId}/end`, {}, {headers});
    } catch (_) {}
    hideOngoingSession(sessionId);
    cleanup();
    navigation.goBack();
  }, [cleanup, navigation, authHeaders]);

  // Back (arrow, hardware button) used to end the broadcast the instant the screen
  // unmounted. Ask first — the red End button stays immediate. Kept in a ref so the
  // one-time listener always calls the current endLive.
  const endLiveRef = useRef(endLive);
  endLiveRef.current = endLive;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (endingRef.current) return false;
      showStatusPopup({
        variant: 'missed',
        title: t('goLive.endTitle'),
        message: t('goLive.endMsg'),
        confirmText: t('goLive.end'),
        cancelText: t('common.cancel'),
        onConfirm: () => endLiveRef.current(),
      });
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    const setup = async () => {
      // Resolve astrologer id
      if (!astroIdRef.current) {
        astroIdRef.current = (await AsyncStorage.getItem('astroId')) || '';
      }
      if (!astroIdRef.current) {
        Alert.alert(t('login.error'), t('goLive.sessionMissing'));
        navigation.goBack();
        return;
      }

      if (Platform.OS === 'android') {
        const perms = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.CAMERA,
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        ]);
        if (
          perms['android.permission.CAMERA'] !== 'granted' ||
          perms['android.permission.RECORD_AUDIO'] !== 'granted'
        ) {
          Alert.alert(t('goLive.permissionsRequired'), t('goLive.cameraMicRequired'));
          navigation.goBack();
          return;
        }
      }

      // Live broadcast defaults to loudspeaker. Use the force- variant on iOS so
      // the route survives InCallManager's own updateAudioRoute() recomputations,
      // which otherwise revert it from stale _forceSpeakerOn state on any audio
      // interruption mid-broadcast.
      // Going live never follows a ringtone, so this resolves immediately — it is here to
      // cover declining a call and going live in the same breath. See awaitRingtoneTeardown()
      // in incomingRingtone.js.
      await awaitRingtoneTeardown();
      if (cancelled) return;
      try {
        InCallManager.start({media: 'video'});
        if (Platform.OS === 'ios') {
          InCallManager.setForceSpeakerphoneOn(true);
        } else {
          InCallManager.setSpeakerphoneOn(true);
        }
      } catch (_) {}

      const stream = await (mediaDevices as any).getUserMedia({
        audio: true,
        video: {facingMode: 'user', width: 720, height: 1280},
      });
      if (cancelled) { stream.getTracks().forEach((t: any) => t.stop()); return; }
      localStreamRef.current = stream;
      setLocalStreamURL((stream as any).toURL());

      // Start the live session on the backend
      let sessionId = '';
      try {
        const headers = await authHeaders();
        const resp = await axios.post(
          `${SOCKET_URL}/api/live/start`,
          {astrologerId: astroIdRef.current, title: titleRef.current},
          {headers},
        );
        sessionId = resp.data?.sessionId;
      } catch (e: any) {
        const serverMsg = e?.response?.data?.message;
        captureEvent('live_start_failed', {code: e?.response?.data?.code || String(e?.response?.status || 'network')});
        Alert.alert(t('login.error'), serverMsg || t('goLive.couldNotStart'));
        navigation.goBack();
        return;
      }
      if (!sessionId) { navigation.goBack(); return; }
      sessionIdRef.current = sessionId;
      setIsLive(true);
      liveStartedAtRef.current = Date.now();
      captureEvent('live_started', {has_title: !!(titleRef.current && String(titleRef.current).trim())});
      // Consultation screens pause this broadcast through utils/liveControl.js.
      unregisterLiveRef.current = registerLive({pause: () => pauseLiveRef.current()});

      // "You are live" in the notification bar + (on a current build) a camera+mic
      // foreground service, so the broadcast keeps capturing when the astrologer switches
      // apps and the notification takes them back. Cleared by endLive, or by the server's
      // session_ended push if the stream is ended while the app is away.
      showOngoingSession({
        kind: 'live',
        sessionId,
        title: t('ongoing.liveTitle'),
        body: t('ongoing.liveBody'),
      });

      // Socket — broadcaster joins its personal room (for targeted signalling) + the live room.
      const socketToken = await AsyncStorage.getItem('token');
      const socket = io(SOCKET_URL, { auth: { token: socketToken } });
      socketRef.current = socket;
      socket.on('connect', () => {
        socket.emit('join_room', astroIdRef.current);
        socket.emit('live_join', {
          sessionId, astrologerId: astroIdRef.current, viewerId: astroIdRef.current, viewerName: 'host',
        });
      });

      socket.on('live_viewer_joined', (d: any) => { if (d?.viewerId && d.viewerId !== astroIdRef.current) addViewer(d.viewerId); });
      socket.on('live_answer', async (d: any) => {
        const pc = peersRef.current.get(d.viewerId);
        if (pc && d.answer) { try { await pc.setRemoteDescription(new RTCSessionDescription(d.answer)); } catch (_) {} }
      });
      socket.on('live_ice', async (d: any) => {
        if (d?.role === 'viewer') {
          const pc = peersRef.current.get(d.viewerId);
          if (pc && d.candidate) { try { await pc.addIceCandidate(new RTCIceCandidate(d.candidate)); } catch (_) {} }
        }
      });
      socket.on('live_viewer_left', (d: any) => d?.viewerId && removeViewer(d.viewerId));
      socket.on('live_comment', (d: any) => pushFeed({
        type: 'comment', name: d.name, message: d.message, senderId: d.senderId, isHost: !!d.isHost,
      }));
      socket.on('live_gift', (d: any) => pushFeed({type: 'gift', name: d.name, giftName: d.giftName, amount: d.amount}));
      const mine = (d: any) => !d?.sessionId || String(d.sessionId) === String(sessionIdRef.current);
      socket.on('live_state', (d: any) => {
        if (!mine(d)) return;
        setPinnedAnnouncement(d.pinnedAnnouncement || null);
        setPinnedComment(d.pinnedComment || null);
        setSlowSeconds(Number(d.slowSeconds) || 0);
        setQuestions(Array.isArray(d.questions) ? d.questions : []);
      });
      socket.on('live_pinned', (d: any) => {
        if (!mine(d)) return;
        if (d.kind === 'comment') setPinnedComment(d.pinned || null);
        else setPinnedAnnouncement(d.pinned || null);
      });
      socket.on('live_slow_mode', (d: any) => { if (mine(d)) setSlowSeconds(Number(d.seconds) || 0); });
      socket.on('live_mute_ack', (d: any) => {
        if (!mine(d) || !d.customerId) return;
        setMutedIds(prev => {
          const next = new Set(prev);
          if (d.muted) next.add(String(d.customerId)); else next.delete(String(d.customerId));
          return next;
        });
      });
      socket.on('live_reactions', (d: any) => {
        if (!mine(d) || !d.counts) return;
        Object.keys(d.counts).forEach(emoji => reactionsRef.current?.add(emoji, Number(d.counts[emoji]) || 1));
      });
      socket.on('live_question', (d: any) => {
        if (!mine(d) || !d.question) return;
        setQuestions(prev => (prev.some(q => q.id === d.question.id) ? prev : [...prev, d.question].slice(-30)));
      });
      socket.on('live_question_done', (d: any) => {
        if (mine(d)) setQuestions(prev => prev.filter(q => q.id !== d.id));
      });
    };

    // setup() had no rejection handler: it awaits getUserMedia (the astrologer
    // publishes both camera and mic when going live), which rejects on an iOS
    // permission denial - the only place a denial surfaces there, since the
    // PermissionsAndroid pre-check is Android-only. Left unhandled it was an
    // unhandled rejection plus a broadcast that never starts and never says why.
    setup().catch((err: any) => {
      console.warn('[GoLive] setup failed:', err);
      if (cancelled) return;
      const detail = `${err?.name || ''} ${err?.message || ''}`;
      const isPermission = /NotAllowed|Permission|denied/i.test(detail);
      Alert.alert(
        // Reuses this screen's own permission strings rather than the call.*
        // ones, so the wording matches the Android pre-check alert above.
        isPermission ? t('goLive.permissionsRequired') : t('call.setupFailed'),
        isPermission ? t('goLive.cameraMicRequired') : t('call.setupFailedMsg'),
        [{text: t('common.ok'), onPress: () => navigation.goBack()}],
      );
    });
    return () => {
      cancelled = true;
      // Deliberately does NOT end the broadcast. Ending on purpose goes through endLive()
      // (End button, or back after the confirm), which sets endingRef. Reaching here without
      // it means the screen was torn down under the astrologer — Android destroying the
      // activity, a forced sign-out. Ending the stream then cut it whenever they merely
      // switched apps. Leave it: the server ends it if the host stays gone for 5 minutes
      // (sweepLiveSessions), and reopening the app offers to resume it.
      cleanup();
    };
  }, [addViewer, removeViewer, cleanup, navigation, authHeaders, t]);

  const toggleMic = () => {
    const next = !muted;
    setMuted(next);
    mutedRef.current = next;
    localStreamRef.current?.getAudioTracks().forEach((t: any) => { t.enabled = !next; });
    captureEvent('live_mic_toggled', {muted: next});
  };
  // Every host control (pin, unpin, slow mode, mute a viewer) goes through here, so one
  // event covers them all. Never the pinned text itself.
  const emitHost = (event: string, payload: any) => {
    const p = payload || {};
    captureEvent('live_host_action', {
      action: event,
      ...(p.kind ? {kind: p.kind} : {}),
      ...('text' in p ? {pinned: p.text != null} : {}),
      ...(typeof p.seconds === 'number' ? {seconds: p.seconds} : {}),
      ...(typeof p.muted === 'boolean' ? {muted: p.muted} : {}),
    });
    return socketRef.current?.emit(event, {sessionId: sessionIdRef.current, ...payload});
  };

  const pinText = (text: string, kind: 'announcement' | 'comment', name?: string) =>
    emitHost('live_pin', {text, kind, name: name || null});
  const unpinAnnouncement = () => emitHost('live_pin', {text: null, kind: 'announcement'});
  const unpinComment = () => emitHost('live_pin', {text: null, kind: 'comment'});

  const cycleSlowMode = () => {
    const idx = SLOW_MODE_STEPS.indexOf(slowSeconds);
    const next = SLOW_MODE_STEPS[(idx + 1) % SLOW_MODE_STEPS.length];
    emitHost('live_slow_mode', {seconds: next});
  };

  const toggleMute = (customerId: string, name?: string) => {
    const id = String(customerId);
    if (name) setMutedNames(prev => (prev[id] === name ? prev : {...prev, [id]: name}));
    emitHost('live_mute', {customerId, muted: !mutedIds.has(id)});
  };

  const markAnswered = async (id: string) => {
    setQuestions(prev => prev.filter(q => q.id !== id));
    captureEvent('live_question_answered');
    try {
      const headers = await authHeaders();
      await axios.post(`${SOCKET_URL}/api/live/questions/${id}/answered`, {}, {headers});
    } catch (_) {}
  };

  const flipCamera = () => {
    const vt = localStreamRef.current?.getVideoTracks?.();
    if (vt && vt.length) { try { (vt[0] as any)._switchCamera(); } catch (_) {} }
    captureEvent('live_camera_flipped');
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      {localStreamURL && (
        <RTCView streamURL={localStreamURL} style={StyleSheet.absoluteFillObject} objectFit="cover" mirror zOrder={0} />
      )}
      <View style={styles.scrim} pointerEvents="none" />
      <LanguageToggle dark style={styles.languageToggle} />

      {/* Top bar: LIVE + viewers + close */}
      <View style={styles.topBar}>
        <View style={styles.liveBadge}>
          <View style={styles.liveDot} />
          <Text style={styles.liveText}>{isLive ? t('goLive.live') : t('goLive.starting')}</Text>
        </View>
        <View style={styles.viewerPill}>
          <MaterialIcons name="visibility" size={16} color="#fff" />
          <Text style={styles.viewerText}>{viewerCount}</Text>
        </View>
        <TouchableOpacity style={styles.endBtn} onPress={() => {
          if (endingRef.current) return;
          showStatusPopup({
            variant: 'missed',
            title: t('goLive.endTitle'),
            message: t('goLive.endMsg'),
            confirmText: t('goLive.end'),
            cancelText: t('common.cancel'),
            onConfirm: () => endLiveRef.current(),
          });
        }}>
          <Text style={styles.endBtnText}>{t('goLive.end')}</Text>
        </TouchableOpacity>
      </View>

      {/* Requests reach a live astrologer here: the dashboard card is underneath this screen. */}
      <View style={styles.incomingWrap} pointerEvents="box-none">
        <IncomingRequestCard
          data={incoming?.data || null}
          onAccept={() => incoming?.onAccept?.()}
          onCancel={() => incoming?.onCancel?.()}
          queueCount={incoming?.queueCount || 0}
        />
      </View>

      {paused && (
        <View style={styles.pausedBox}>
          <MaterialIcons name="pause-circle-filled" size={40} color="#fff" />
          <Text style={styles.pausedTitle}>{t('goLive.pausedTitle')}</Text>
          <Text style={styles.pausedBody}>{t('goLive.pausedBody')}</Text>
          <TouchableOpacity style={styles.resumeBtn} onPress={() => resumeLive()}>
            <Text style={styles.resumeBtnText}>{t('goLive.resumeNow')}</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Pinned announcement (the host's own) + paid questions, at the top. */}
      {/* Hidden while a request card is up: they share the same spot. */}
      {!incoming?.data && (!!pinnedAnnouncement || questions.length > 0) && (
        <View style={styles.pinnedWrap}>
          {!!pinnedAnnouncement && (
            <TouchableOpacity style={styles.pinnedCard} onPress={unpinAnnouncement}>
              <MaterialIcons name="push-pin" size={14} color={COLORS.AstroMaroon} />
              <Text style={styles.pinnedText} numberOfLines={2}>{pinnedAnnouncement.text}</Text>
              <MaterialIcons name="close" size={16} color={COLORS.AstroMaroon} />
            </TouchableOpacity>
          )}
          {questions.slice(0, 3).map(q => (
            <View key={q.id} style={styles.questionCard}>
              <View style={{flex: 1}}>
                <Text style={styles.questionMeta}>❓ {q.name || t('goLive.someone')} · ₹{q.amount}</Text>
                <Text style={styles.questionText} numberOfLines={3}>{q.question}</Text>
              </View>
              <TouchableOpacity style={styles.answeredBtn} onPress={() => markAnswered(q.id)}>
                <MaterialIcons name="check" size={16} color="#fff" />
                <Text style={styles.answeredText}>{t('goLive.answered')}</Text>
              </TouchableOpacity>
            </View>
          ))}
          {questions.length > 3 && (
            <Text style={styles.moreQuestions}>{(t as any)('goLive.moreQuestions', {count: questions.length - 3})}</Text>
          )}
        </View>
      )}

      {/* A viewer's comment the host chose to feature, its own spot at the bottom
          left, separate from the host's own announcement above. */}
      {!!pinnedComment && (
        <TouchableOpacity style={styles.pinnedCommentWrap} onPress={unpinComment}>
          <MaterialIcons name="push-pin" size={13} color={COLORS.AstroMaroon} />
          <Text style={styles.pinnedText} numberOfLines={2}>
            {pinnedComment.name ? `${pinnedComment.name}: ` : ''}{pinnedComment.text}
          </Text>
          <MaterialIcons name="close" size={15} color={COLORS.AstroMaroon} />
        </TouchableOpacity>
      )}

      <FloatingReactions ref={reactionsRef} style={{bottom: 300}} />

      {/* Comment / gift feed */}
      <FlatList
        style={styles.feed}
        data={feed.filter(i => !(i.senderId && hiddenSenders.has(i.senderId)))}
        keyExtractor={i => i.key}
        renderItem={({item}) =>
          item.type === 'gift' ? (
            <View style={styles.giftRow}>
              <MaterialIcons name="card-giftcard" size={16} color={COLORS.AstroGold} />
              <Text style={styles.giftText}>{item.name || t('goLive.someone')} {t('goLive.sent')} {item.giftName} (₹{item.amount})</Text>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.commentRow}
              activeOpacity={0.7}
              disabled={!item.senderId || item.isHost}
              onPress={() => setCommentMenu(item)}>
              <Text style={styles.commentName}>{item.name || t('goLive.guest')}: </Text>
              <Text style={styles.commentText}>{item.message}</Text>
              {!!item.senderId && !item.isHost && (
                <MaterialIcons name="more-vert" size={14} color="rgba(255,255,255,0.7)" style={{marginLeft: 4, alignSelf: 'center'}} />
              )}
            </TouchableOpacity>
          )
        }
      />

      {/* Controls */}
      <View style={styles.controls}>
        <TouchableOpacity style={styles.ctrlBtn} onPress={toggleMic}>
          <MaterialIcons name={muted ? 'mic-off' : 'mic'} size={26} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity style={styles.ctrlBtn} onPress={flipCamera}>
          <MaterialIcons name="flip-camera-android" size={26} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity style={styles.ctrlBtn} onPress={() => setAnnounceOpen(true)}>
          <MaterialIcons name="push-pin" size={24} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity style={[styles.ctrlBtn, slowSeconds > 0 && styles.ctrlBtnOn]} onPress={cycleSlowMode}>
          <MaterialIcons name="slow-motion-video" size={24} color="#fff" />
          {slowSeconds > 0 && <Text style={styles.ctrlBadge}>{slowSeconds}s</Text>}
        </TouchableOpacity>
        {mutedIds.size > 0 && (
          <TouchableOpacity style={[styles.ctrlBtn, styles.ctrlBtnOn]} onPress={() => setMutedListOpen(true)}>
            <MaterialIcons name="volume-off" size={24} color="#fff" />
            <Text style={styles.ctrlBadge}>{mutedIds.size}</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Tapped comment: pin, mute for this live, or report / block */}
      <Modal visible={!!commentMenu} transparent animationType="fade" onRequestClose={() => setCommentMenu(null)}>
        <TouchableOpacity style={styles.menuBackdrop} activeOpacity={1} onPress={() => setCommentMenu(null)}>
          <View style={styles.menu}>
            <Text style={styles.menuTitle} numberOfLines={2}>{commentMenu?.name || t('goLive.guest')}: {commentMenu?.message}</Text>
            <TouchableOpacity style={styles.menuRow} onPress={() => {
              pinText(commentMenu.message, 'comment', commentMenu.name);
              setCommentMenu(null);
            }}>
              <MaterialIcons name="push-pin" size={20} color={COLORS.AstroMaroon} />
              <Text style={styles.menuText}>{t('goLive.pinComment')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.menuRow} onPress={() => {
              toggleMute(commentMenu.senderId, commentMenu.name || t('goLive.guest'));
              setCommentMenu(null);
            }}>
              <MaterialIcons name={mutedIds.has(String(commentMenu?.senderId)) ? 'volume-up' : 'volume-off'} size={20} color={COLORS.AstroMaroon} />
              <Text style={styles.menuText}>
                {mutedIds.has(String(commentMenu?.senderId)) ? t('goLive.unmuteViewer') : t('goLive.muteViewer')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.menuRow} onPress={() => {
              setReportComment(commentMenu);
              setCommentMenu(null);
            }}>
              <MaterialIcons name="outlined-flag" size={20} color="#C0392B" />
              <Text style={[styles.menuText, {color: '#C0392B'}]}>{t('goLive.reportOrBlock')}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Everyone muted for this live, with an Unmute button each, the only way back
          once a muted viewer's comments have stopped arriving to tap on. */}
      <Modal visible={mutedListOpen} transparent animationType="fade" onRequestClose={() => setMutedListOpen(false)}>
        <TouchableOpacity style={styles.menuBackdrop} activeOpacity={1} onPress={() => setMutedListOpen(false)}>
          <View style={styles.menu}>
            <Text style={styles.menuTitle}>{t('goLive.mutedViewersTitle')}</Text>
            {[...mutedIds].map(id => (
              <View key={id} style={[styles.menuRow, {justifyContent: 'space-between'}]}>
                <Text style={styles.menuText} numberOfLines={1}>{mutedNames[id] || t('goLive.guest')}</Text>
                <TouchableOpacity onPress={() => toggleMute(id, mutedNames[id])}>
                  <Text style={[styles.menuText, {color: COLORS.AstroMaroon, fontWeight: 'bold'}]}>
                    {t('goLive.unmuteViewer')}
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Pin an announcement */}
      <Modal visible={announceOpen} transparent animationType="fade" onRequestClose={() => setAnnounceOpen(false)}>
        <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <TouchableOpacity style={styles.menuBackdrop} activeOpacity={1} onPress={() => setAnnounceOpen(false)}>
            <TouchableOpacity activeOpacity={1} style={styles.menu}>
              <Text style={styles.menuTitle}>{t('goLive.announceTitle')}</Text>
              <TextInput
                style={styles.announceInput}
                placeholder={t('goLive.announcePlaceholder')}
                placeholderTextColor="#999"
                value={announceText}
                onChangeText={setAnnounceText}
                multiline
                maxLength={200}
              />
              <View style={{flexDirection: 'row', justifyContent: 'flex-end', marginTop: 10}}>
                {!!pinnedAnnouncement && (
                  <TouchableOpacity style={styles.menuBtnGhost} onPress={() => { unpinAnnouncement(); setAnnounceOpen(false); }}>
                    <Text style={styles.menuBtnGhostText}>{t('goLive.unpin')}</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[styles.menuBtn, !announceText.trim() && {opacity: 0.5}]}
                  disabled={!announceText.trim()}
                  onPress={() => { pinText(announceText.trim(), 'announcement'); setAnnounceText(''); setAnnounceOpen(false); }}>
                  <Text style={styles.menuBtnText}>{t('goLive.pin')}</Text>
                </TouchableOpacity>
              </View>
            </TouchableOpacity>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      <ReportCustomerSheet
        visible={!!reportComment}
        customer={reportComment ? {id: reportComment.senderId, name: reportComment.name} : null}
        liveComment={reportComment ? {sessionId: sessionIdRef.current, message: reportComment.message} : null}
        onClose={() => setReportComment(null)}
        onBlocked={(c: any) => {
          if (!c?.id) return;
          setHiddenSenders(prev => new Set(prev).add(c.id));
          // Also clears this person's comments from every viewer's screen.
          socketRef.current?.emit('live_hide_sender', {sessionId: sessionIdRef.current, senderId: c.id});
        }}
      />
    </View>
  );
};

export default GoLiveScreen;

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#000'},
  scrim: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.15)'},
  languageToggle: {top: 90},
  topBar: {
    position: 'absolute', top: 40, left: 16, right: 16, flexDirection: 'row', alignItems: 'center',
  },
  liveBadge: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#C0392B',
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20,
  },
  liveDot: {width: 8, height: 8, borderRadius: 4, backgroundColor: '#fff', marginRight: 6},
  liveText: {color: '#fff', fontWeight: 'bold', fontSize: 12, letterSpacing: 1},
  viewerPill: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.5)',
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, marginLeft: 10,
  },
  viewerText: {color: '#fff', marginLeft: 4, fontWeight: 'bold'},
  endBtn: {
    marginLeft: 'auto', backgroundColor: COLORS.AstroMaroon, paddingHorizontal: 18, paddingVertical: 8, borderRadius: 20,
  },
  endBtnText: {color: '#fff', fontWeight: 'bold'},
  feed: {position: 'absolute', left: 16, right: 80, bottom: 110, maxHeight: 240},
  commentRow: {flexDirection: 'row', backgroundColor: 'rgba(0,0,0,0.35)', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5, marginTop: 6, alignSelf: 'flex-start', maxWidth: '100%'},
  commentName: {color: COLORS.AstroGold, fontWeight: 'bold', fontSize: 13},
  commentText: {color: '#fff', fontSize: 13, flexShrink: 1},
  giftRow: {flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(107,31,42,0.85)', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 6, marginTop: 6, alignSelf: 'flex-start'},
  giftText: {color: '#fff', fontSize: 13, marginLeft: 6, fontWeight: '600'},
  controls: {position: 'absolute', bottom: 36, right: 16, alignItems: 'center'},
  incomingWrap: {position: 'absolute', top: 130, left: 12, right: 12},
  pausedBox: {
    position: 'absolute', top: '35%', left: 32, right: 32, alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 16, padding: 20,
  },
  pausedTitle: {color: '#fff', fontWeight: 'bold', fontSize: 18, marginTop: 8},
  pausedBody: {color: '#eee', fontSize: 13, textAlign: 'center', marginTop: 6},
  resumeBtn: {marginTop: 14, backgroundColor: '#C0392B', paddingHorizontal: 20, paddingVertical: 9, borderRadius: 20},
  resumeBtnText: {color: '#fff', fontWeight: 'bold'},
  pinnedWrap: {position: 'absolute', top: 130, left: 12, right: 80},
  pinnedCard: {flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,236,179,0.95)', borderRadius: 12, padding: 8, marginBottom: 6},
  pinnedText: {color: COLORS.AstroMaroon, fontSize: 13, fontWeight: '600', marginHorizontal: 6, flex: 1},
  pinnedCommentWrap: {
    // Below the comment feed (which starts at bottom 110), so the two never overlap.
    position: 'absolute', bottom: 40, left: 12, right: 90,
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: 'rgba(255,236,179,0.95)', borderRadius: 12, padding: 8,
  },
  questionCard: {flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.6)', borderLeftWidth: 3, borderLeftColor: COLORS.AstroGold, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, marginBottom: 6},
  questionMeta: {color: COLORS.AstroGold, fontSize: 11, fontWeight: 'bold'},
  questionText: {color: '#fff', fontSize: 13, marginTop: 2},
  answeredBtn: {flexDirection: 'row', alignItems: 'center', backgroundColor: '#28A745', borderRadius: 14, paddingHorizontal: 8, paddingVertical: 5, marginLeft: 8},
  answeredText: {color: '#fff', fontSize: 11, fontWeight: 'bold', marginLeft: 2},
  moreQuestions: {color: COLORS.AstroGold, fontSize: 12, fontWeight: 'bold'},
  ctrlBtnOn: {backgroundColor: COLORS.AstroMaroon},
  ctrlBadge: {position: 'absolute', bottom: 2, color: '#fff', fontSize: 9, fontWeight: 'bold'},
  menuBackdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24},
  menu: {backgroundColor: '#fff', borderRadius: 16, padding: 16},
  menuTitle: {fontSize: 14, color: '#333', marginBottom: 8},
  menuRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#ddd'},
  menuText: {fontSize: 15, color: COLORS.AstroMaroon, fontWeight: '600', marginLeft: 12},
  announceInput: {borderWidth: 1, borderColor: '#ddd', borderRadius: 12, minHeight: 80, padding: 10, color: '#222', textAlignVertical: 'top'},
  menuBtn: {backgroundColor: COLORS.AstroMaroon, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 9},
  menuBtnText: {color: '#fff', fontWeight: 'bold'},
  menuBtnGhost: {paddingHorizontal: 14, paddingVertical: 9, marginRight: 8},
  menuBtnGhostText: {color: COLORS.AstroMaroon, fontWeight: 'bold'},
  ctrlBtn: {
    width: 50, height: 50, borderRadius: 25, backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center', alignItems: 'center', marginVertical: 8,
  },
});
