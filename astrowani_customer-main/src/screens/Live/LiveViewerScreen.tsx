import React, {useState, useEffect, useRef, useCallback, useContext} from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Keyboard,
  TextInput,
  FlatList,
  Image,
  Alert,
  Platform,
  PermissionsAndroid,
  KeyboardAvoidingView,
  StatusBar,
} from 'react-native';
import {
  RTCPeerConnection,
  RTCSessionDescription,
  RTCIceCandidate,
  RTCView,
  mediaDevices,
} from 'react-native-webrtc';
import AsyncStorage from '@react-native-async-storage/async-storage';
import io from 'socket.io-client';
import {SOCKET_URL} from '../../config/api';
import {COLORS} from '../../Theme/Colors';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import GiftModal from '../../Component/Modal';
import {LanguageContext} from '../../context/LanguageContext';
import {captureEvent} from '../../utils/Analytics';
import {DIGITAL_PURCHASES_ENABLED} from '../../utils/payments';
import LiveReportSheet from '../../components/LiveReportSheet';
import {getLiveBlocked, addLiveBlocked} from '../../utils/liveBlockList';
import {getIceServers} from '../../utils/iceServers';

// The relay list comes from the backend (utils/iceServers.js) so a TURN server
// can be repaired, rotated or added without a store release; it falls back to a
// bundled list whenever the backend cannot be reached, so call setup is never
// blocked by that fetch. The OpenRelay entries that used to be hardcoded here
// were removed on 2026-10-01 — that service is dead (its ports accept a
// connection but it never answers the STUN/TURN protocol), so they only added
// ICE gathering latency while looking like a backup relay.

// Customer live viewer — one peer connection to the broadcaster (mesh node).
const LiveViewerScreen = ({route, navigation}: any) => {
  const {t} = useContext(LanguageContext);
  const {sessionId, astrologer} = route.params || {};
  const astrologerId = astrologer?.userId || astrologer?._id;

  const [remoteStreamURL, setRemoteStreamURL] = useState<string | null>(null);
  const [feed, setFeed] = useState<any[]>([]);
  const [comment, setComment] = useState('');
  const [giftVisible, setGiftVisible] = useState(false);
  const [connecting, setConnecting] = useState(true);
  // The astrologer stepped away to a chat/call; the stream resumes in this same room.
  const [paused, setPaused] = useState(false);
  // Report / block (App Store 1.2, Play UGC policy). reportTarget opens the sheet.
  const [reportTarget, setReportTarget] = useState<any>(null);
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const customerIdRef = useRef<string>('');

  const viewerIdRef = useRef<string>('');
  const viewerNameRef = useRef<string>(t('live.guest'));
  const socketRef = useRef<any>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const leftRef = useRef(false);

  const pushFeed = (item: any) =>
    setFeed(prev => [...prev.slice(-40), {...item, key: `${Date.now()}_${Math.random()}`}]);

  const cleanup = useCallback((emitLeave: boolean) => {
    if (emitLeave && !leftRef.current) {
      socketRef.current?.emit('live_leave', {sessionId, astrologerId, viewerId: viewerIdRef.current});
    }
    leftRef.current = true;
    if (pcRef.current) { try { pcRef.current.close(); } catch (_) {} pcRef.current = null; }
    if (socketRef.current) { socketRef.current.removeAllListeners(); socketRef.current.disconnect(); socketRef.current = null; }
  }, [sessionId, astrologerId]);

  useEffect(() => {
    let cancelled = false;
    const setup = async () => {
      // Viewers don't publish media, but Android needs mic permission for WebRTC to init reliably.
      if (Platform.OS === 'android') {
        try { await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO); } catch (_) {}
      }

      const userStr = await AsyncStorage.getItem('userData');
      const user = userStr ? JSON.parse(userStr) : null;
      viewerIdRef.current = user?.id || user?._id || `guest_${Date.now()}`;
      viewerNameRef.current = user?.name || user?.firstName || t('live.guest');
      customerIdRef.current = user?.id || user?._id || '';
      getLiveBlocked(customerIdRef.current).then(set => { if (!cancelled) setBlocked(set); });
      if (cancelled) return;

      const pc = new RTCPeerConnection(await getIceServers());
      pcRef.current = pc;
      (pc as any).ontrack = (e: any) => {
        if (e.streams && e.streams[0]) {
          setRemoteStreamURL((e.streams[0] as any).toURL());
          setConnecting(false);
          captureEvent('live_stream_connected', {session_id: sessionId, astrologer_id: astrologerId});
        }
      };
      (pc as any).onicecandidate = (e: any) => {
        if (e.candidate) {
          socketRef.current?.emit('live_ice', {
            to: astrologerId, viewerId: viewerIdRef.current, candidate: e.candidate, role: 'viewer', sessionId,
          });
        }
      };

      const authToken = await AsyncStorage.getItem('token');
      const socket = io(SOCKET_URL, { auth: { token: authToken } });
      socketRef.current = socket;
      socket.on('connect', () => {
        socket.emit('join_room', viewerIdRef.current);
        socket.emit('live_join', {
          sessionId, astrologerId, viewerId: viewerIdRef.current, viewerName: viewerNameRef.current,
        });
        captureEvent('live_viewer_joined', {session_id: sessionId, astrologer_id: astrologerId});
      });

      // The backend resolves the locally-cached id above against the verified JWT identity
      // and echoes back whichever one it actually used to route live_offer/live_ice — adopt
      // it here so this viewer's own filters (below) and live_answer/live_ice emits keep
      // matching what the broadcaster is targeting.
      socket.on('live_join_ack', (d: any) => {
        if (d?.viewerId) viewerIdRef.current = d.viewerId;
      });

      socket.on('live_offer', async (d: any) => {
        if (d.viewerId !== viewerIdRef.current || !d.offer) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(d.offer));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('live_answer', {astrologerId, viewerId: viewerIdRef.current, sessionId, answer});
        } catch (err) { console.log('[LiveViewer] answer error', err); }
      });
      socket.on('live_ice', async (d: any) => {
        if (d?.role === 'broadcaster' && d.viewerId === viewerIdRef.current && d.candidate) {
          try { await pc.addIceCandidate(new RTCIceCandidate(d.candidate)); } catch (_) {}
        }
      });
      socket.on('live_comment', (d: any) => pushFeed({
        type: 'comment', name: d.name, message: d.message, senderId: d.senderId, isHost: !!d.isHost,
      }));
      // The host removed everything this person said (they blocked or reported them).
      socket.on('live_comment_hidden', (d: any) => {
        if (d?.senderId) setFeed(prev => prev.filter(i => i.senderId !== d.senderId));
      });
      socket.on('live_gift', (d: any) => pushFeed({type: 'gift', name: d.name, giftName: d.giftName, amount: d.amount}));
      socket.on('live_paused', (d: any) => {
        if (!d?.sessionId || d.sessionId === sessionId) setPaused(true);
      });
      socket.on('live_resumed', (d: any) => {
        if (!d?.sessionId || d.sessionId === sessionId) setPaused(false);
      });
      socket.on('live_ended', () => {
        if (leftRef.current) return;
        Alert.alert(t('live.ended'), t('live.endedMsg', {name: astrologer?.name || t('live.theAstrologer')}));
        cleanup(false);
        navigation.goBack();
      });
    };

    // Same missing-rejection-handler defect as the call screens: setup() awaits
    // AsyncStorage/JSON.parse and constructs an RTCPeerConnection, any of which
    // can throw, leaving the viewer on a permanent "connecting" spinner with an
    // unhandled rejection in the log. Fail visibly and exit instead.
    setup().catch((err: any) => {
      console.warn('[LiveViewerScreen] setup failed:', err);
      if (cancelled) return;
      cleanup(false);
      navigation.goBack();
    });
    return () => { cancelled = true; cleanup(true); };
  }, [sessionId, astrologerId, astrologer, cleanup, navigation]);

  const sendComment = () => {
    const msg = comment.trim();
    if (msg) captureEvent('live_comment_sent', {session_id: sessionId});
    if (!msg) return;
    // No optimistic add — the backend echoes live_comment to everyone in the room
    // (including us, since we joined live_<sessionId>), so adding here would duplicate it.
    // The backend takes the name from the signed-in account, not from here.
    socketRef.current?.emit('live_comment', {sessionId, message: msg});
    setComment('');
  };

  return (
    <View
      style={styles.container}
      // Belt and braces with the app-wide handler in App.js. This is the screen the
      // stuck keyboard was actually reported on (2026-10-24): tapping the stream did
      // nothing because the video fills the screen and nothing above it was
      // dismissing. Bubbling phase, so the comment box, the send button and the
      // report/close controls still claim their own taps first.
      onStartShouldSetResponder={() => {
        Keyboard.dismiss();
        return false;
      }}>
      <StatusBar barStyle="light-content" />
      {remoteStreamURL ? (
        <RTCView streamURL={remoteStreamURL} style={StyleSheet.absoluteFillObject} objectFit="cover" zOrder={0} />
      ) : (
        <View style={[StyleSheet.absoluteFillObject, styles.placeholder]}>
          {astrologer?.profileImage ? (
            <Image source={{uri: astrologer.profileImage}} style={styles.placeholderAvatar} />
          ) : null}
          <Text style={styles.placeholderText}>{connecting ? t('live.connectingToLive') : t('live.waitingForVideo')}</Text>
        </View>
      )}
      <View style={styles.scrim} pointerEvents="none" />
      {paused && (
        <View style={[StyleSheet.absoluteFillObject, styles.placeholder]} pointerEvents="none">
          {astrologer?.profileImage ? (
            <Image source={{uri: astrologer.profileImage}} style={styles.placeholderAvatar} />
          ) : null}
          <Text style={styles.pausedTitle}>{t('live.pausedTitle')}</Text>
          <Text style={styles.pausedBody}>
            {t('live.pausedBody', {name: astrologer?.name || t('live.theAstrologer')})}
          </Text>
        </View>
      )}

      {/* Top bar */}
      <View style={styles.topBar}>
        <Image source={{uri: astrologer?.profileImage || 'https://cdn-icons-png.flaticon.com/128/3135/3135715.png'}} style={styles.avatar} />
        <View style={{marginLeft: 8, flex: 1}}>
          <Text style={styles.name} numberOfLines={1}>{astrologer?.name || t('common.astrologer')}</Text>
          <View style={styles.liveBadge}><View style={styles.liveDot} /><Text style={styles.liveText}>{t('common.live')}</Text></View>
        </View>
        <TouchableOpacity
          style={[styles.closeBtn, {marginRight: 8}]}
          accessibilityLabel={t('live.reportStream')}
          onPress={() => setReportTarget({kind: 'stream', astrologerId, name: astrologer?.name})}>
          <MaterialIcons name="outlined-flag" size={20} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity style={styles.closeBtn} onPress={() => { captureEvent('live_left', {session_id: sessionId}); cleanup(true); navigation.goBack(); }}>
          <MaterialIcons name="close" size={22} color="#fff" />
        </TouchableOpacity>
      </View>

      {/* Feed */}
      <FlatList
        style={styles.feed}
        data={feed.filter(i => !(i.senderId && blocked.has(i.senderId)))}
        keyExtractor={i => i.key}
        renderItem={({item}) =>
          item.type === 'gift' ? (
            <View style={styles.giftRow}>
              <MaterialIcons name="card-giftcard" size={16} color={COLORS.AstroGold} />
              <Text style={styles.giftText}>{item.name || t('live.someone')} {t('live.sent')} {item.giftName} (₹{item.amount})</Text>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.commentRow}
              activeOpacity={0.7}
              // Other viewers' comments can be reported or blocked. Not your own, and
              // not the astrologer's (the stream itself is reported from the flag above).
              disabled={!item.senderId || item.isHost || item.senderId === customerIdRef.current || item.senderId === viewerIdRef.current}
              onPress={() => setReportTarget({
                kind: 'comment', sessionId, senderId: item.senderId, name: item.name, message: item.message,
              })}>
              <Text style={styles.commentName}>{item.name || t('live.guest')}: </Text>
              <Text style={styles.commentText}>{item.message}</Text>
              {!!item.senderId && !item.isHost && item.senderId !== customerIdRef.current && item.senderId !== viewerIdRef.current && (
                <MaterialIcons name="more-vert" size={14} color="rgba(255,255,255,0.7)" style={styles.commentMore} />
              )}
            </TouchableOpacity>
          )
        }
      />

      {/* Bottom bar: comment input + gift */}
      <KeyboardAvoidingView
        style={styles.bottomWrap}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.bottomBar}>
          <TextInput
            style={styles.input}
            placeholder={t('live.sayPlaceholder')}
            placeholderTextColor="#ddd"
            value={comment}
            onChangeText={setComment}
            onSubmitEditing={sendComment}
            returnKeyType="send"
          />
          <TouchableOpacity style={styles.sendBtn} onPress={sendComment}>
            <MaterialIcons name="send" size={22} color="#fff" />
          </TouchableOpacity>
          {DIGITAL_PURCHASES_ENABLED && (
            <TouchableOpacity style={styles.giftBtn} onPress={() => { captureEvent('live_gift_opened', {session_id: sessionId}); setGiftVisible(true); }}>
              <MaterialIcons name="card-giftcard" size={24} color={COLORS.AstroMaroon} />
            </TouchableOpacity>
          )}
        </View>
      </KeyboardAvoidingView>

      <LiveReportSheet
        visible={!!reportTarget}
        target={reportTarget}
        onClose={() => setReportTarget(null)}
        onBlock={async (senderId: string) => {
          const next = await addLiveBlocked(customerIdRef.current, senderId);
          setBlocked(new Set(next));
        }}
      />

      <GiftModal
        visible={giftVisible}
        onClose={() => setGiftVisible(false)}
        astrologer={astrologer}
        context="live"
        sessionId={sessionId}
      />
    </View>
  );
};

export default LiveViewerScreen;

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#000'},
  scrim: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.18)'},
  placeholder: {backgroundColor: COLORS.AstroMaroon, justifyContent: 'center', alignItems: 'center'},
  placeholderAvatar: {width: 90, height: 90, borderRadius: 45, marginBottom: 16, borderWidth: 2, borderColor: COLORS.AstroGold},
  placeholderText: {color: '#fff', fontSize: 16},
  pausedTitle: {color: '#fff', fontSize: 18, fontWeight: 'bold'},
  pausedBody: {color: '#eee', fontSize: 14, textAlign: 'center', marginTop: 8, paddingHorizontal: 32},
  topBar: {position: 'absolute', top: 40, left: 12, right: 12, flexDirection: 'row', alignItems: 'center'},
  avatar: {width: 40, height: 40, borderRadius: 20, borderWidth: 1.5, borderColor: COLORS.AstroGold},
  name: {color: '#fff', fontWeight: 'bold', fontSize: 15},
  liveBadge: {flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', backgroundColor: '#C0392B', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, marginTop: 2},
  liveDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff', marginRight: 4},
  liveText: {color: '#fff', fontSize: 10, fontWeight: 'bold', letterSpacing: 1},
  closeBtn: {width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center'},
  feed: {position: 'absolute', left: 12, right: 12, bottom: 80, maxHeight: 260},
  commentRow: {flexDirection: 'row', backgroundColor: 'rgba(0,0,0,0.35)', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5, marginTop: 6, alignSelf: 'flex-start', maxWidth: '90%'},
  commentName: {color: COLORS.AstroGold, fontWeight: 'bold', fontSize: 13},
  commentText: {color: '#fff', fontSize: 13, flexShrink: 1},
  commentMore: {marginLeft: 4, alignSelf: 'center'},
  giftRow: {flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(107,31,42,0.85)', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 6, marginTop: 6, alignSelf: 'flex-start'},
  giftText: {color: '#fff', fontSize: 13, marginLeft: 6, fontWeight: '600'},
  bottomWrap: {position: 'absolute', left: 0, right: 0, bottom: 0},
  bottomBar: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, paddingBottom: 24, backgroundColor: 'rgba(0,0,0,0.3)'},
  input: {flex: 1, height: 44, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 22, paddingHorizontal: 16, color: '#fff'},
  sendBtn: {width: 44, height: 44, borderRadius: 22, backgroundColor: COLORS.AstroMaroon, justifyContent: 'center', alignItems: 'center', marginLeft: 8},
  giftBtn: {width: 44, height: 44, borderRadius: 22, backgroundColor: COLORS.AstroGold, justifyContent: 'center', alignItems: 'center', marginLeft: 8},
});
