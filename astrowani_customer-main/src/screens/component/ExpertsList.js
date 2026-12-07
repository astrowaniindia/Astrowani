import React, { useState, useEffect, useContext, useRef } from 'react';
import {
  View,
  Text,
  Image,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  Alert,
  TextInput,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import io from 'socket.io-client';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { COLORS } from '../../Theme/Colors';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { useNavigation } from '@react-navigation/native';
import { supabase } from '../../api/SupabaseClient';
import { markRequestStatus } from '../../api/RequestsApi';
import { SOCKET_URL } from '../../config/api';
import useChatRequest from '../../hooks/useChatRequest';
import RequestingPopup from '../../components/RequestingPopup';
import { showStatusPopup } from '../../components/StatusPopup';
import { captureEvent } from '../../utils/Analytics';
import {
  unreachableState,
  unreachableLabelKey,
  unreachableIcon,
  unreachableAlertKey,
  unreachableReason,
} from '../../utils/astrologerAvailability';
import { getWalletBalance } from '../../utils/wallet';
import { showInsufficientBalanceAlert } from '../../utils/insufficientBalanceAlert';
import StarRating from '../../components/StarRating';
import StrikePrice from '../../components/StrikePrice';
import AstrologerBadge from '../../components/AstrologerBadge';
import { ensureProfileComplete } from '../../utils/profileGate';
import { formatBusyLabel } from '../../utils/busyLabel';
import { requestNotifyMe } from '../../utils/notifyMe';
import { LanguageContext } from '../../context/LanguageContext';
import { experienceLabel, specialtyLabel, spokenLanguages } from '../../utils/catalogLabels';
import { REQUEST_RING_TIMEOUT_MS } from '../../utils/requestTimeouts';
import { awaitRequestOutcome } from '../../utils/awaitRequestOutcome';
import { ensureCallPermissions } from '../../utils/callPermissions';

// Shared detailed astrologer card used by the category screens. Shows the full
// profile (avatar, rating, name, specialty, languages, experience, price) plus
// THREE vertical action buttons (Chat / Call / Video) reflecting service toggles.
//
// Each button fires its request DIRECTLY (no profile redirect): chat via the
// shared useChatRequest hook, audio/video via a self-contained call flow (same
// proven pattern as AstrologerInfo — fresh socket per call, wallet check,
// call_requests insert, Realtime backup, 45s timeout, vendor-cancel sync).
const ExpertsList = ({ data, refreshing, onRefresh, showSearch = true }) => {
  const navigation = useNavigation();
  const { t, language } = useContext(LanguageContext);
  const [searchQuery, setSearchQuery] = useState('');

  // Chat flow (shared hook owns its own RequestingPopup state)
  const { requesting, requestAstro, sendChatRequest, cancelRequest } = useChatRequest(navigation);

  // Audio/Video call flow (self-contained)
  const [isCallWaiting, setIsCallWaiting] = useState(false);
  const [waitingAstro, setWaitingAstro] = useState(null);
  const callSocketRef = useRef(null);
  // Server-polled outcome for the in-flight request — the backstop behind the socket and
  // Realtime paths (utils/awaitRequestOutcome.js). Stopped by teardown().
  const outcomePollerRef = useRef(null);
  const activeCallRef = useRef(null); // { requestId, astrologerId, roomId } while a call is pending

  const filteredData = React.useMemo(() => {
    if (!searchQuery || !data) return data;
    const q = searchQuery.toLowerCase();
    return data.filter(item => {
      const nameMatch = item.name?.toLowerCase().includes(q);
      const specMatch = item.specialties?.[0]?.name?.toLowerCase().includes(q);
      return nameMatch || specMatch;
    });
  }, [data, searchQuery]);

  // Card body tap → view profile (no auto-action)
  const goProfile = item => navigation.navigate('AstrologerInfo', { person: item });

  const UNAVAILABLE_KEY = { chat: 'alerts.notAvailableChat', call: 'alerts.notAvailableCall', video: 'alerts.notAvailableVideo' };
  const showUnavailable = (item, label) => {
    // These paths use a plain Alert rather than StatusPopup, so they aren't covered by
    // the central consult_blocked hook in StatusPopup.js — captured explicitly here.
    captureEvent('consult_blocked', { reason: 'service_off', intent: label || 'unknown', astrologer_id: item.userId });
    Alert.alert(t('alerts.unavailable'), t(UNAVAILABLE_KEY[label] || 'alerts.notAvailableChat', { name: item.name || t('common.astrologer') }));
  };

  // Signed out reads as "Unavailable", switched off reads as "Offline" — one rule,
  // shared with every other card surface (utils/astrologerAvailability).
  const showUnreachable = (item, state) => {
    captureEvent('consult_blocked', { reason: unreachableReason(state), intent: 'unknown', astrologer_id: item.userId });
    Alert.alert(t('alerts.unavailable'), t(unreachableAlertKey(state), { name: item.name || t('common.astrologer') }));
  };

  // Tell the vendor the customer abandoned the pending request (dismisses their popup).
  const notifyVendorCancelled = (status = 'cancelled') => {
    const active = activeCallRef.current;
    activeCallRef.current = null;
    if (!active?.requestId) return;
    if (status !== 'rejected') {
      markRequestStatus('call', active.requestId, status);
    }
    callSocketRef.current?.emit('cancel_call', {
      astrologer_id: active.astrologerId,
      requestId: active.requestId,
      roomId: active.roomId,
    });
  };

  const cancelCallRequest = () => {
    notifyVendorCancelled();
    setIsCallWaiting(false);
    if (callSocketRef.current) {
      callSocketRef.current.removeAllListeners();
      callSocketRef.current.disconnect();
      callSocketRef.current = null;
    }
  };

  // If the user leaves the screen with a pending call, dismiss the vendor's popup.
  useEffect(() => () => {
    if (activeCallRef.current) {
      notifyVendorCancelled();
      if (callSocketRef.current) {
        callSocketRef.current.disconnect();
        callSocketRef.current = null;
      }
    }
  }, []);

  // Self-contained audio/video initiation (type = 'audio' | 'video').
  const initiateCall = async (item, type) => {
    try {
      if (!(await ensureProfileComplete(navigation, type === 'video' ? 'video_call' : 'audio_call'))) return;
      const token = await AsyncStorage.getItem('token');
      const userDataStr = await AsyncStorage.getItem('userData');
      if (!userDataStr || !token) {
        Alert.alert(t('common.error'), t('call.pleaseLogin'));
        return;
      }
      const userEntireData = JSON.parse(userDataStr);

      const pricePerMin = type === 'video'
        ? (item.videoPrice || item.chargePerMinute || item.pricing || 15)
        : (item.chargePerMinute || item.pricing || 15);
      const minRequired = pricePerMin * 5;

      let balance;
      try {
        balance = await getWalletBalance();
      } catch (walletErr) {
        Alert.alert(t('common.error'), t('alerts.failedWalletCheck'));
        return;
      }
      if (balance < minRequired) {
        showInsufficientBalanceAlert({ navigation, minRequired, balance, intent: type === 'video' ? 'video' : 'call' });
        return;
      }

      // The microphone is settled BEFORE the astrologer's phone rings. The call screen used
      // to ask on mount, where the dialog raced its own 45s connect watchdog and lost — see
      // src/utils/callPermissions.js. Placed after the wallet check so nobody is asked for a
      // permission they need only for a call they cannot afford.
      const wantsVideo = type === 'video';
      if (!(await ensureCallPermissions({video: wantsVideo, label: 'ExpertsList'}))) {
        Alert.alert(
          t('call.permissionRequired'),
          wantsVideo ? t('call.micCameraPermissionMsg') : t('call.micPermissionMsg'),
        );
        return;
      }

      setWaitingAstro(item);
      setIsCallWaiting(true);

      const response = await axios.post(
        `${SOCKET_URL}/api/call/initiate`,
        { receiverId: item.userId, callType: type, callerRole: 'customer' },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (response.status !== 200) {
        setIsCallWaiting(false);
        Alert.alert(t('common.error'), t('alerts.failedInitiateCall'));
        return;
      }
      captureEvent('call_initiated', {call_type: type, astrologer_id: item.userId});

      const callerToken = response.data.data?.token?.token || response.data.token?.token || response.data.token;
      const vendorToken = response.data.data?.vendorToken || response.data.vendorToken;
      const roomId = response.data.data?.roomId || response.data.roomId;
      const backendSessionId = response.data.data?.sessionId || response.data.sessionId;

      // Row is created server-side now, not by the client — see
      // DATABASE_HARDENING_HANDOFF.md STEP 3. /api/call/initiate above already inserted
      // it and returns its id.
      const requestId = response.data.data?.requestId || response.data.requestId;
      if (!requestId) {
        setIsCallWaiting(false);
        Alert.alert(t('common.error'), t('expertsList.failedSendCallRequest'));
        return;
      }
      const requestData = {id: requestId};

      activeCallRef.current = { requestId: requestData.id, astrologerId: item.userId, roomId };

      const sock = io(SOCKET_URL, { auth: { token } });
      callSocketRef.current = sock;
      sock.on('connect', () => {
        sock.emit('join_room', userEntireData.id);
        sock.emit('initiate_call', {
          astrologer_id: item.userId,
          callType: type,
          callerName: userEntireData.name || 'Customer',
          callerId: userEntireData.id,
          roomId,
          vendorToken,
          requestId: requestData.id,
        });
      });

      let navigated = false;
      const screen = type === 'video' ? 'VideoCallScreen' : 'VoiceCallScreen';
      const teardown = () => {
        try { supabase.removeChannel(channel); } catch (_) {}
        if (outcomePollerRef.current) { outcomePollerRef.current.stop(); outcomePollerRef.current = null; }
        sock.removeAllListeners();
        sock.disconnect();
        callSocketRef.current = null;
      };
      const goToCall = dbSessionId => {
        if (navigated) return;
        navigated = true;
        activeCallRef.current = null;
        teardown();
        setIsCallWaiting(false);
        navigation.navigate(screen, {
          token: callerToken,
          sessionId: dbSessionId || backendSessionId,
          recieverName: item.name,
          recieverImage: item.profileImage || '',
          recieverId: item.userId || item._id,
          // One screen handles both here, so the rate follows the call type.
          perMinuteCharge:
            type === 'video'
              ? Number(item.videoPrice) || 0
              : Number(item.chargePerMinute ?? item.pricing) || 0,
        });
      };
      const declineCleanup = msg => {
        if (navigated) return;
        navigated = true;
        activeCallRef.current = null;
        teardown();
        setIsCallWaiting(false);
        if (msg) showStatusPopup({ variant: 'busy', title: t('status.astrologerBusyTitle'), message: msg });
      };

      sock.once('call_accepted', d => goToCall(d.sessionId));
      sock.on('call_rejected', () => declineCleanup(t('alerts.astrologerBusy')));

      const channel = supabase
        .channel(`experts_call_${requestData.id}`)
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'call_requests', filter: `id=eq.${requestData.id}` },
          payload => {
            if (payload.new.status === 'accepted') goToCall(payload.new.session_id);
            else if (payload.new.status === 'rejected') declineCleanup(t('alerts.astrologerBusy'));
          },
        )
        .subscribe();

      // Third path: poll the server. Covers a missed socket/Realtime message and the
      // astrologer accepting from the notification or the draw-over-other-apps overlay.
      // See utils/awaitRequestOutcome.js.
      outcomePollerRef.current = awaitRequestOutcome({
        kind: 'call',
        requestId: requestData.id,
        label: `category ${type} call`,
        onAccepted: (sid) => goToCall(sid),
        onClosed: (status) => {
          if (status === 'rejected') declineCleanup(t('alerts.astrologerBusy'));
          else if (status === 'missed') {
            if (navigated) return;
            navigated = true;
            activeCallRef.current = null;
            teardown();
            setIsCallWaiting(false);
            showStatusPopup({ variant: 'missed', title: t('status.notAnsweredTitle'), message: type === 'video' ? t('alerts.notPickedUpVideo') : t('alerts.notPickedUpAudio') });
          }
        },
      });

      // Auto-cancel after 1 minute if the vendor doesn't respond → missed call
      setTimeout(() => {
        if (!navigated) {
          navigated = true;
          notifyVendorCancelled('missed');
          teardown();
          setIsCallWaiting(false);
          showStatusPopup({ variant: 'missed', title: t('status.notAnsweredTitle'), message: type === 'video' ? t('alerts.notPickedUpVideo') : t('alerts.notPickedUpAudio') });
        }
      }, REQUEST_RING_TIMEOUT_MS);
    } catch (err) {
      setIsCallWaiting(false);
      if (err?.response?.status === 409) {
        showStatusPopup({ variant: 'busy', title: t('status.astrologerBusyTitle'), message: t('alerts.astrologerBusy') });
        return;
      }
      console.error('[ExpertsList] initiateCall error:', err);
      Alert.alert(t('common.error'), t('alerts.failedInitiateCall'));
    }
  };

  const handlers = {
    chat: item => sendChatRequest(item),
    call: item => initiateCall(item, 'audio'),
    video: item => initiateCall(item, 'video'),
  };

  const ActionButton = ({ item, kind }) => {
    const config = {
      chat: { enabled: item.isChatEnabled, icon: 'chat', offIcon: 'speaker-notes-off', label: t('common.chat'), key: 'chat', color: COLORS.AstroMaroon },
      call: { enabled: item.isCallEnabled, icon: 'call', offIcon: 'phone-disabled', label: t('common.call'), key: 'call', color: COLORS.green },
      video: { enabled: item.isVideoEnabled, icon: 'videocam', offIcon: 'videocam-off', label: t('common.video'), key: 'video', color: '#2D6CDF' },
    }[kind];

    return (
      <TouchableOpacity
        activeOpacity={0.85}
        style={[styles.actionBtn, { backgroundColor: config.enabled ? config.color : '#C0392B' }]}
        onPress={() => (config.enabled ? handlers[kind](item) : showUnavailable(item, config.key))}
      >
        <MaterialIcons name={config.enabled ? config.icon : config.offIcon} size={moderateScale(16)} color="#fff" />
        <Text style={styles.actionBtnText} numberOfLines={2}>{config.enabled ? config.label : t('profile.off')}</Text>
      </TouchableOpacity>
    );
  };

  const renderItem = ({ item }) => {
    const languages = spokenLanguages(item.language, language, t);
    return (
      <TouchableOpacity style={styles.card} activeOpacity={0.9} onPress={() => goProfile(item)}>
        <View style={styles.row}>
          <View style={styles.imageCol}>
            <View style={styles.avatarWrap} pointerEvents={item.isLive ? 'auto' : 'none'}>
              {item.isLive ? (
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    captureEvent('home_screen_click', {section: 'live_avatar', label: item.name});
                    navigation.navigate('Live');
                    navigation.navigate('LiveViewerScreen', {sessionId: item.liveSessionId, astrologer: item});
                  }}>
                  <View style={styles.liveRing} />
                  <Image
                    source={{ uri: item.profileImage || 'https://th.bing.com/th/id/OIP.xHU435DrZMf0aN-ri48zEAHaJQ?w=126&h=180&c=7&r=0&o=5&pid=1.7' }}
                    style={styles.avatar}
                  />
                  <AstrologerBadge type={item.badgeType} size={scale(64)} />
                  <View style={styles.liveTag}>
                    <Text style={styles.liveTagText}>{t('common.live') || 'LIVE'}</Text>
                  </View>
                </TouchableOpacity>
              ) : (
                <>
                  <Image
                    source={{ uri: item.profileImage || 'https://th.bing.com/th/id/OIP.xHU435DrZMf0aN-ri48zEAHaJQ?w=126&h=180&c=7&r=0&o=5&pid=1.7' }}
                    style={styles.avatar}
                  />
                  <AstrologerBadge type={item.badgeType} size={scale(64)} />
                </>
              )}
            </View>
            <StarRating
              rating={item?.rating}
              totalReviews={item?.totalReviews}
              size={12}
              style={styles.starsContainer}
            />
          </View>

          <View style={styles.details}>
            <Text style={styles.name} numberOfLines={1}>{item.name || t('common.astrologer')}</Text>
            <Text style={styles.specialization} numberOfLines={1}>
              {specialtyLabel(item, language, t)}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              <MaterialIcons name="language" size={moderateScale(11)} color={COLORS.AstroMaroon} /> {languages}
            </Text>
            <Text style={styles.meta}>
              <MaterialIcons name="work-outline" size={moderateScale(11)} color={COLORS.AstroMaroon} /> {experienceLabel(item.experience, language, t)}
            </Text>
            <StrikePrice
              item={item}
              service="call"
              price={Number(item.pricing) || 0}
              style={styles.offer}
              label={item.pricing ? `₹${item.pricing}/min` : t('common.free')}
            />
          </View>

          <View style={styles.actionsCol}>
            {unreachableState(item) ? (
              <TouchableOpacity
                activeOpacity={0.85}
                style={[styles.actionBtn, styles.offlineBtn]}
                onPress={() => showUnreachable(item, unreachableState(item))}
              >
                <MaterialIcons name={unreachableIcon(unreachableState(item))} size={moderateScale(16)} color="#fff" />
                <Text style={styles.actionBtnText} numberOfLines={2}>{t(unreachableLabelKey(unreachableState(item)))}</Text>
              </TouchableOpacity>
            ) : item.isBusy === true && item.busyReason === 'live' ? (
              <TouchableOpacity
                activeOpacity={0.85}
                style={[styles.actionBtn, styles.liveBtn]}
                onPress={async () => {
                  if (!(await ensureProfileComplete(navigation, 'live'))) return;
                  if (item.liveSessionId) {
                    navigation.navigate('LiveViewerScreen', { sessionId: item.liveSessionId, astrologer: item });
                  } else {
                    navigation.navigate('Live');
                  }
                }}
              >
                <MaterialIcons name="live-tv" size={moderateScale(16)} color="#fff" />
                <Text style={styles.actionBtnText} numberOfLines={2}>{t('expertsList.liveNow')}</Text>
              </TouchableOpacity>
            ) : item.isBusy === true ? (
              <TouchableOpacity
                activeOpacity={0.85}
                style={[styles.actionBtn, styles.busyBtn]}
                onPress={async () => {
                  const { ok } = await requestNotifyMe(item.userId || item._id, 'chat');
                  Alert.alert(
                    ok ? t('expertsList.notifyTitle') : t('common.error'),
                    ok ? t('expertsList.notifyMsg', { name: item.name || t('common.astrologer') }) : t('expertsList.notifyFailed')
                  );
                }}
              >
                <MaterialIcons name="schedule" size={moderateScale(16)} color="#fff" />
                <Text style={styles.actionBtnText} numberOfLines={2}>
                  {formatBusyLabel(item.busySince ? Math.max(0, Math.floor((Date.now() - new Date(item.busySince).getTime()) / 1000)) : 0)}
                </Text>
              </TouchableOpacity>
            ) : (
              <>
                <ActionButton item={item} kind="chat" />
                <ActionButton item={item} kind="call" />
                <ActionButton item={item} kind="video" />
              </>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.AstroSoftOrange }}>
      {showSearch && (
        <View style={styles.searchContainer}>
          <MaterialIcons name="search" size={moderateScale(22)} color={COLORS.AstroMaroon} />
          <TextInput
            style={styles.searchInput}
            placeholder={t('common.searchAstrologer')}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholderTextColor={COLORS.AshGray}
          />
        </View>
      )}
      <FlatList
        data={filteredData}
        keyExtractor={item => String(item._id)}
        renderItem={renderItem}
        contentContainerStyle={styles.container}
        refreshing={refreshing}
        onRefresh={onRefresh}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <MaterialIcons name="person-search" size={moderateScale(34)} color={COLORS.AstroMaroon} />
            <Text style={styles.emptyTxt}>{t('expertsList.noneFound')}</Text>
          </View>
        }
      />

      {/* Chat request popup (driven by useChatRequest) */}
      <RequestingPopup context="experts_list_chat" visible={requesting} astro={requestAstro} onCancel={cancelRequest} />

      {/* Audio/Video call waiting popup */}
      <RequestingPopup context="experts_list_call" visible={isCallWaiting} astro={waitingAstro} onCancel={cancelCallRequest} />
    </View>
  );
};

export default ExpertsList;

const styles = StyleSheet.create({
  container: { padding: scale(15), paddingBottom: verticalScale(85) },
  searchContainer: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff',
    margin: scale(15), marginBottom: scale(5), borderRadius: moderateScale(25),
    paddingHorizontal: scale(15), elevation: 4, shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.15, shadowRadius: 8,
    borderWidth: 1, borderColor: 'rgba(89, 42, 25, 0.1)',
  },
  searchInput: {
    flex: 1, height: verticalScale(45), marginLeft: scale(10),
    color: COLORS.AstroMaroon, fontFamily: 'Lato-Regular', fontSize: moderateScale(15),
  },
  card: {
    backgroundColor: '#fff', borderRadius: moderateScale(16), padding: scale(12),
    marginBottom: verticalScale(15), elevation: 5, shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.1, shadowRadius: 10,
    borderWidth: 1, borderColor: 'rgba(244, 216, 188, 0.5)',
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  imageCol: { alignItems: 'center', width: scale(72), marginRight: scale(6) },
  avatarWrap: { position: 'relative' },
  avatar: {
    width: scale(64), height: scale(64), borderRadius: scale(32),
    borderWidth: 1, borderColor: COLORS.AstroMaroon,
  },
  liveRing: {
    position: 'absolute', top: -5, left: -5,
    width: scale(64) + 10, height: scale(64) + 10, borderRadius: (scale(64) + 10) / 2,
    borderWidth: 3, borderColor: '#E53935',
  },
  liveTag: {
    position: 'absolute', bottom: -10, alignSelf: 'center',
    backgroundColor: '#E53935', borderRadius: moderateScale(8),
    paddingHorizontal: scale(9), paddingVertical: verticalScale(3),
    borderWidth: 1.5, borderColor: '#fff',
    elevation: 3, shadowColor: '#000', shadowOffset: {width: 0, height: 1}, shadowOpacity: 0.3, shadowRadius: 2,
  },
  liveTagText: {
    color: '#fff', fontSize: moderateScale(11), fontFamily: 'Lato-Bold', fontWeight: 'bold', letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  starsContainer: { flexDirection: 'row', marginTop: verticalScale(4) },
  details: { flex: 1, justifyContent: 'center' },
  name: { fontSize: moderateScale(16), color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontWeight: '700' },
  specialization: { fontSize: moderateScale(12.5), color: COLORS.ARSENIC, fontFamily: 'Lato-Regular', marginBottom: verticalScale(3) },
  meta: { fontSize: moderateScale(11.5), fontFamily: 'Lato-Regular', color: '#666', marginBottom: verticalScale(2) },
  offer: { fontSize: moderateScale(13), color: COLORS.green, fontFamily: 'Lato-Bold', fontWeight: 'bold', marginTop: verticalScale(3) },
  actionsCol: { justifyContent: 'center', marginLeft: scale(6), maxWidth: '36%', flexShrink: 0 },
  actionBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    borderRadius: moderateScale(20), paddingHorizontal: scale(9), paddingVertical: verticalScale(7),
    marginVertical: verticalScale(3), minWidth: scale(86),
  },
  actionBtnText: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5), fontWeight: 'bold', marginLeft: scale(4), flexShrink: 1, textAlign: 'center' },
  // Icon above the label: 'offline' / 'unavailable' run long in some languages.
  offlineBtn: { backgroundColor: '#C0392B', minWidth: scale(86), flexDirection: 'column' },
  busyBtn: { backgroundColor: '#E67E22', minWidth: scale(86) },
  liveBtn: { backgroundColor: '#C0392B', minWidth: scale(86) },
  emptyBox: { alignItems: 'center', marginTop: verticalScale(60) },
  emptyTxt: { color: COLORS.AstroMaroon, fontSize: moderateScale(15), marginTop: verticalScale(10), fontFamily: 'Lato-Regular' },
});
