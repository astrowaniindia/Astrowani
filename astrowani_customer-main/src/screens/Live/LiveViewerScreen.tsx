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
  Modal,
  ActivityIndicator,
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
import Instance from '../../api/ApiCall';
import FloatingReactions from '../../components/live/FloatingReactions';
import {shareLive} from '../../utils/openLive';
import {ensureProfileComplete} from '../../utils/profileGate';

const REACTIONS = ['❤️', '🙏', '🔥', '👏', '✨', '😮'];
const newRequestId = () => `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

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
  // Follow (= favourite): followers are told when this astrologer goes live.
  const [following, setFollowing] = useState<boolean | null>(null);
  // Host controls and paid questions, kept in step by live_state / live_* events.
  // Two independent pins: the host's own announcement (top banner) and a viewer's
  // comment the host chose to feature (its own spot above the comment box).
  const [pinnedAnnouncement, setPinnedAnnouncement] = useState<any>(null);
  const [pinnedComment, setPinnedComment] = useState<any>(null);
  const [questions, setQuestions] = useState<any[]>([]);
  const [questionPrice, setQuestionPrice] = useState<number | null>(null);
  const [showAllQuestions, setShowAllQuestions] = useState(false);
  const [slowSeconds, setSlowSeconds] = useState(0);
  // The bottom block grows with the pinned comment, tray, notice and slow-mode note,
  // so the feed sits on its measured top instead of a fixed offset.
  const [bottomH, setBottomH] = useState(130);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<any>(null);
  const [consultOpen, setConsultOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askText, setAskText] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const askRequestId = useRef<string>(newRequestId());
  const [trayOpen, setTrayOpen] = useState(false);
  const reactionsRef = useRef<any>(null);
  // Our own taps are drawn at once; the server's batch includes them, so they are
  // subtracted when it arrives instead of being drawn twice.
  const ownReactions = useRef<Record<string, number>>({});

  const viewerIdRef = useRef<string>('');
  const viewerNameRef = useRef<string>(t('live.guest'));
  const socketRef = useRef<any>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const leftRef = useRef(false);

  const pushFeed = (item: any) =>
    setFeed(prev => [...prev.slice(-40), {...item, key: `${Date.now()}_${Math.random()}`}]);

  const flashNotice = (text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 4000);
  };
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  // Am I following this astrologer?
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = await AsyncStorage.getItem('token');
        if (!token || !astrologerId) return;
        const res = await Instance.get('/api/favoriteAstrologer', {headers: {Authorization: `Bearer ${token}`}});
        const list = res?.data?.favoriteAstrologer || [];
        if (alive) setFollowing(list.some((a: any) => String(a._id) === String(astrologerId)));
      } catch (_) { if (alive) setFollowing(false); }
    })();
    return () => { alive = false; };
  }, [astrologerId]);

  const toggleFollow = async () => {
    const next = !following;
    setFollowing(next);
    captureEvent('live_follow_toggled', {astrologer_id: astrologerId, following: next});
    try {
      const token = await AsyncStorage.getItem('token');
      await Instance.post(
        next ? '/api/favoriteAstrologer/add' : '/api/favoriteAstrologer/remove',
        {astrologerId},
        {headers: {Authorization: `Bearer ${token}`}},
      );
      if (next) flashNotice(t('live.followedNotice', {name: astrologer?.name || t('live.theAstrologer')}));
    } catch (_) {
      setFollowing(!next);
    }
  };

  const sendReaction = (emoji: string) => {
    reactionsRef.current?.add(emoji, 1);
    ownReactions.current[emoji] = (ownReactions.current[emoji] || 0) + 1;
    socketRef.current?.emit('live_reaction', {sessionId, emoji});
  };

  const onShare = () => {
    captureEvent('live_share_tapped', {session_id: sessionId, astrologer_id: astrologerId});
    shareLive({astrologer, t, onEvent: captureEvent});
  };

  // Consult Now: leave the live and start the chat / call / video through the same
  // flow as the profile buttons. Accepting pauses this live for everyone else and the
  // astrologer comes back to it when the consultation ends.
  const startConsult = async (action: 'chat' | 'call' | 'video') => {
    setConsultOpen(false);
    captureEvent('live_consult_now', {session_id: sessionId, astrologer_id: astrologerId, action});
    if (!(await ensureProfileComplete(navigation, 'live'))) return;
    cleanup(true);
    navigation.navigate('AstrologerInfo', {person: astrologer, autoAction: action});
  };

  const submitQuestion = async () => {
    const q = askText.trim();
    if (q.length < 3 || askBusy) return;
    setAskBusy(true);
    try {
      const token = await AsyncStorage.getItem('token');
      const res = await Instance.post(
        `/api/live/${sessionId}/question`,
        {question: q, clientRequestId: askRequestId.current},
        {headers: {Authorization: `Bearer ${token}`}},
      );
      if (res?.data?.silent) {
        // Nothing was charged or posted; show nothing at all.
        askRequestId.current = newRequestId();
        setAskText('');
        setAskOpen(false);
        return;
      }
      captureEvent('live_question_paid', {session_id: sessionId, amount: questionPrice});
      askRequestId.current = newRequestId();
      setAskText('');
      setAskOpen(false);
      flashNotice(t('live.questionPosted'));
    } catch (e: any) {
      const code = e?.response?.data?.code;
      if (code === 'INSUFFICIENT_BALANCE') {
        Alert.alert(t('live.lowBalanceTitle'), t('live.lowBalanceMsg', {amount: questionPrice}), [
          {text: t('common.cancel'), style: 'cancel'},
          {text: t('live.recharge'), onPress: () => { setAskOpen(false); navigation.navigate('Wallet'); }},
        ]);
      } else {
        Alert.alert(t('common.error'), e?.response?.data?.message || t('live.questionFailed'));
      }
    } finally {
      setAskBusy(false);
    }
  };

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
      const mine = (d: any) => !d?.sessionId || String(d.sessionId) === String(sessionId);
      // Everything a (re)joining viewer needs: pin, slow mode, open questions, price.
      socket.on('live_state', (d: any) => {
        if (!mine(d)) return;
        setPinnedAnnouncement(d.pinnedAnnouncement || null);
        setPinnedComment(d.pinnedComment || null);
        setSlowSeconds(Number(d.slowSeconds) || 0);
        setQuestions(Array.isArray(d.questions) ? d.questions : []);
        setQuestionPrice(d.questionPrice ? Number(d.questionPrice) : null);
      });
      socket.on('live_pinned', (d: any) => {
        if (!mine(d)) return;
        if (d.kind === 'comment') setPinnedComment(d.pinned || null);
        else setPinnedAnnouncement(d.pinned || null);
      });
      socket.on('live_slow_mode', (d: any) => {
        if (!mine(d)) return;
        setSlowSeconds(Number(d.seconds) || 0);
      });
      // No 'live_muted' listener on purpose: a mute is never announced to the
      // person it targets (see src/liveExtras.js). Their own comment just never
      // comes back from the server, same as any other dropped message.
      socket.on('live_comment_refused', (d: any) => {
        if (!mine(d)) return;
        if (d.reason === 'slow') flashNotice(t('live.slowWait', {seconds: d.waitSeconds || 1}));
      });
      socket.on('live_reactions', (d: any) => {
        if (!mine(d) || !d.counts) return;
        Object.keys(d.counts).forEach((emoji) => {
          const own = ownReactions.current[emoji] || 0;
          const total = Number(d.counts[emoji]) || 0;
          ownReactions.current[emoji] = Math.max(0, own - total);
          const others = total - Math.min(own, total);
          if (others > 0) reactionsRef.current?.add(emoji, others);
        });
      });
      socket.on('live_question', (d: any) => {
        if (!mine(d) || !d.question) return;
        setQuestions(prev => (prev.some(q => q.id === d.question.id) ? prev : [...prev, d.question].slice(-30)));
      });
      socket.on('live_question_done', (d: any) => {
        if (mine(d)) setQuestions(prev => prev.filter(q => q.id !== d.id));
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
        {following !== null && (
          <TouchableOpacity
            style={[styles.followBtn, following && styles.followingBtn]}
            onPress={toggleFollow}
            accessibilityLabel={following ? t('live.following') : t('live.follow')}>
            <MaterialIcons name={following ? 'notifications-active' : 'add'} size={15} color={following ? COLORS.AstroMaroon : '#fff'} />
            <Text style={[styles.followText, following && styles.followingText]}>
              {following ? t('live.following') : t('live.follow')}
            </Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={[styles.closeBtn, {marginRight: 8}]}
          accessibilityLabel={t('live.share')}
          onPress={onShare}>
          <MaterialIcons name="share" size={19} color="#fff" />
        </TouchableOpacity>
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

      {/* The astrologer's own pinned announcement + paid questions, under the top bar */}
      {(!!pinnedAnnouncement || questions.length > 0) && (
        <View style={styles.pinnedWrap}>
          {!!pinnedAnnouncement && (
            <View style={styles.pinnedCard}>
              <MaterialIcons name="push-pin" size={14} color={COLORS.AstroMaroon} />
              <Text style={styles.pinnedText} numberOfLines={3}>{pinnedAnnouncement.text}</Text>
            </View>
          )}
          {(showAllQuestions ? questions : questions.slice(0, 2)).map(q => (
            <View key={q.id} style={styles.questionCard}>
              <Text style={styles.questionMeta}>❓ {q.name || t('live.someone')} · ₹{q.amount}</Text>
              <Text style={styles.questionText} numberOfLines={showAllQuestions ? 4 : 2}>{q.question}</Text>
            </View>
          ))}
          {questions.length > 2 && (
            <TouchableOpacity onPress={() => setShowAllQuestions(v => !v)}>
              <Text style={styles.moreQuestions}>
                {showAllQuestions ? t('live.showLess') : t('live.moreQuestions', {count: questions.length - 2})}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <FloatingReactions ref={reactionsRef} />

      {/* Feed */}
      <FlatList
        style={[styles.feed, {bottom: bottomH + 6}]}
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
        onLayout={e => setBottomH(Math.round(e.nativeEvent.layout.height))}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {!!notice && <Text style={styles.notice}>{notice}</Text>}
        {trayOpen && (
          <View style={styles.tray}>
            {REACTIONS.map(e => (
              <TouchableOpacity key={e} style={styles.trayBtn} onPress={() => sendReaction(e)}>
                <Text style={styles.trayEmoji}>{e}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
        <View style={styles.actionRow}>
          <TouchableOpacity style={styles.consultBtn} onPress={() => setConsultOpen(true)}>
            <MaterialIcons name="forum" size={18} color={COLORS.AstroGold} />
            <Text style={styles.consultText}>{t('live.consultNow')}</Text>
          </TouchableOpacity>
          {DIGITAL_PURCHASES_ENABLED && !!questionPrice && (
            <TouchableOpacity style={styles.askBtn} onPress={() => setAskOpen(true)}>
              <MaterialIcons name="help-outline" size={18} color={COLORS.AstroMaroon} />
              <Text style={styles.askText}>{t('live.askQuestion', {amount: questionPrice})}</Text>
            </TouchableOpacity>
          )}
        </View>
        {slowSeconds > 0 && (
          <Text style={styles.slowNote}>{t('live.slowModeOn', {seconds: slowSeconds})}</Text>
        )}
        {/* A viewer's comment the astrologer chose to feature, separate from their own
            announcement above, right above the comment box, bottom-left. */}
        {!!pinnedComment && (
          <View style={styles.pinnedCommentBar}>
            <MaterialIcons name="push-pin" size={13} color={COLORS.AstroMaroon} />
            <Text style={styles.pinnedText} numberOfLines={2}>
              {pinnedComment.name ? `${pinnedComment.name}: ` : ''}{pinnedComment.text}
            </Text>
          </View>
        )}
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
          <TouchableOpacity
            style={styles.heartBtn}
            onPress={() => sendReaction('❤️')}
            onLongPress={() => setTrayOpen(v => !v)}
            accessibilityLabel={t('live.react')}>
            <Text style={styles.heartEmoji}>❤️</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.moreReactBtn} onPress={() => setTrayOpen(v => !v)}>
            <MaterialIcons name={trayOpen ? 'close' : 'emoji-emotions'} size={20} color="#fff" />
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

      {/* Consult Now */}
      <Modal visible={consultOpen} transparent animationType="slide" onRequestClose={() => setConsultOpen(false)}>
        <TouchableOpacity style={styles.sheetBackdrop} activeOpacity={1} onPress={() => setConsultOpen(false)}>
          <TouchableOpacity activeOpacity={1} style={styles.sheet}>
            <Text style={styles.sheetTitle}>{t('live.consultTitle', {name: astrologer?.name || t('live.theAstrologer')})}</Text>
            <Text style={styles.sheetSub}>{t('live.consultSub')}</Text>
            {([
              {key: 'chat', icon: 'chat', label: t('live.consultChat'), price: astrologer?.chatPrice, on: astrologer?.isChatEnabled !== false},
              {key: 'call', icon: 'call', label: t('live.consultCall'), price: astrologer?.chargePerMinute, on: astrologer?.isCallEnabled !== false},
              {key: 'video', icon: 'videocam', label: t('live.consultVideo'), price: astrologer?.videoPrice, on: astrologer?.isVideoEnabled !== false},
            ] as any[]).map(o => (
              <TouchableOpacity
                key={o.key}
                style={[styles.sheetRow, !o.on && styles.sheetRowOff]}
                disabled={!o.on}
                onPress={() => startConsult(o.key)}>
                <MaterialIcons name={o.icon} size={22} color={o.on ? COLORS.AstroMaroon : '#999'} />
                <Text style={[styles.sheetRowText, !o.on && {color: '#999'}]}>{o.label}</Text>
                <Text style={[styles.sheetPrice, !o.on && {color: '#999'}]}>
                  {o.on ? (o.price ? `₹${o.price}${t('live.perMin')}` : '') : t('live.unavailable')}
                </Text>
              </TouchableOpacity>
            ))}
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Paid public question */}
      <Modal visible={askOpen} transparent animationType="slide" onRequestClose={() => !askBusy && setAskOpen(false)}>
        <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <TouchableOpacity style={styles.sheetBackdrop} activeOpacity={1} onPress={() => !askBusy && setAskOpen(false)}>
            <TouchableOpacity activeOpacity={1} style={styles.sheet}>
              <Text style={styles.sheetTitle}>{t('live.askTitle')}</Text>
              <Text style={styles.sheetSub}>{t('live.askSub', {amount: questionPrice})}</Text>
              <TextInput
                style={styles.askInput}
                placeholder={t('live.askPlaceholder')}
                placeholderTextColor="#999"
                value={askText}
                onChangeText={setAskText}
                multiline
                maxLength={200}
              />
              <Text style={styles.askCount}>{askText.length}/200</Text>
              <TouchableOpacity
                style={[styles.askPay, (askText.trim().length < 3 || askBusy) && {opacity: 0.5}]}
                disabled={askText.trim().length < 3 || askBusy}
                onPress={submitQuestion}>
                {askBusy ? <ActivityIndicator color="#fff" /> : (
                  <Text style={styles.askPayText}>{t('live.askPay', {amount: questionPrice})}</Text>
                )}
              </TouchableOpacity>
            </TouchableOpacity>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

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
  feed: {position: 'absolute', left: 12, right: 90, bottom: 130, maxHeight: 220},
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
  followBtn: {flexDirection: 'row', alignItems: 'center', backgroundColor: '#C0392B', paddingHorizontal: 10, height: 32, borderRadius: 16, marginRight: 8},
  followingBtn: {backgroundColor: COLORS.AstroGold},
  followText: {color: '#fff', fontWeight: 'bold', fontSize: 12, marginLeft: 3},
  followingText: {color: COLORS.AstroMaroon},
  pinnedWrap: {position: 'absolute', top: 92, left: 12, right: 12},
  pinnedCard: {flexDirection: 'row', alignItems: 'flex-start', backgroundColor: 'rgba(255,236,179,0.95)', borderRadius: 12, padding: 8, marginBottom: 6},
  pinnedText: {color: COLORS.AstroMaroon, fontSize: 13, fontWeight: '600', marginLeft: 6, flex: 1},
  pinnedCommentBar: {
    flexDirection: 'row', alignItems: 'flex-start', alignSelf: 'flex-start', maxWidth: '85%',
    backgroundColor: 'rgba(255,236,179,0.95)', borderRadius: 12, padding: 8,
    marginHorizontal: 12, marginBottom: 6,
  },
  questionCard: {backgroundColor: 'rgba(0,0,0,0.55)', borderLeftWidth: 3, borderLeftColor: COLORS.AstroGold, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, marginBottom: 6},
  questionMeta: {color: COLORS.AstroGold, fontSize: 11, fontWeight: 'bold'},
  questionText: {color: '#fff', fontSize: 13, marginTop: 2},
  moreQuestions: {color: COLORS.AstroGold, fontSize: 12, fontWeight: 'bold', marginBottom: 4},
  notice: {alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.7)', color: '#fff', fontSize: 12, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, marginBottom: 6, overflow: 'hidden'},
  tray: {flexDirection: 'row', alignSelf: 'flex-end', backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 24, paddingHorizontal: 6, marginRight: 12, marginBottom: 6},
  trayBtn: {padding: 6},
  trayEmoji: {fontSize: 24},
  actionRow: {flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 12, marginBottom: 16},
  consultBtn: {flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.AstroMaroon, borderWidth: 1, borderColor: COLORS.AstroGold, paddingHorizontal: 14, height: 36, borderRadius: 18, marginRight: 8},
  consultText: {color: COLORS.AstroGold, fontWeight: 'bold', fontSize: 13, marginLeft: 5},
  askBtn: {flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.AstroGold, paddingHorizontal: 14, height: 36, borderRadius: 18},
  askText: {color: COLORS.AstroMaroon, fontWeight: 'bold', fontSize: 13, marginLeft: 5},
  slowNote: {color: '#ddd', fontSize: 11, marginLeft: 16, marginBottom: 2},
  heartBtn: {width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.15)', justifyContent: 'center', alignItems: 'center', marginLeft: 8},
  heartEmoji: {fontSize: 22},
  moreReactBtn: {width: 32, height: 44, justifyContent: 'center', alignItems: 'center', marginLeft: 2},
  sheetBackdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end'},
  sheet: {backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 32},
  sheetTitle: {fontSize: 17, fontWeight: 'bold', color: COLORS.AstroMaroon},
  sheetSub: {fontSize: 13, color: '#555', marginTop: 4, marginBottom: 12},
  sheetRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#ddd'},
  sheetRowOff: {opacity: 0.7},
  sheetRowText: {flex: 1, fontSize: 15, fontWeight: '600', color: COLORS.AstroMaroon, marginLeft: 12},
  sheetPrice: {fontSize: 14, color: COLORS.AstroMaroon, fontWeight: 'bold'},
  askInput: {borderWidth: 1, borderColor: '#ddd', borderRadius: 12, minHeight: 90, padding: 12, color: '#222', textAlignVertical: 'top'},
  askCount: {alignSelf: 'flex-end', color: '#999', fontSize: 11, marginTop: 4},
  askPay: {backgroundColor: COLORS.AstroMaroon, borderRadius: 24, height: 48, justifyContent: 'center', alignItems: 'center', marginTop: 12},
  askPayText: {color: '#fff', fontWeight: 'bold', fontSize: 15},
});
