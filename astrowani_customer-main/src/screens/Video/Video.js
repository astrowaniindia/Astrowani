import React, {useState, useEffect, useRef, useCallback} from 'react';
import {useFocusEffect} from '@react-navigation/native';
import {
  StyleSheet,
  View,
  Text,
  ActivityIndicator,
  Modal,
  Alert,
} from 'react-native';
import ReusableList from '../component/ReusableList';
import Instance from '../../api/ApiCall';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import {moderateScale, scale, verticalScale} from '../../utils/Scaling';
import {captureEvent} from '../../utils/Analytics';
import {COLORS} from '../../Theme/Colors';
import {SOCKET_URL} from '../../config/api';
import {supabase} from '../../api/SupabaseClient';
import { markRequestStatus } from '../../api/RequestsApi';
import {showStatusPopup} from '../../components/StatusPopup';
import {ensureProfileComplete} from '../../utils/profileGate';
import PlacementBanner from '../../components/PlacementBanner';
import {getWalletBalance} from '../../utils/wallet';
import {showInsufficientBalanceAlert} from '../../utils/insufficientBalanceAlert';
import { describeBlockError } from '../../utils/blockedAstrologers';
import io from 'socket.io-client';
import {LanguageContext} from '../../context/LanguageContext';
import useAstrologerListSync from '../../hooks/useAstrologerListSync';
import { sortReachableFirst } from '../../utils/astrologerAvailability';
import {useModalPresence} from '../../utils/modalPresentation';
import { REQUEST_RING_TIMEOUT_MS } from '../../utils/requestTimeouts';
import { awaitRequestOutcome } from '../../utils/awaitRequestOutcome';
import { ensureCallPermissions } from '../../utils/callPermissions';

const Video = ({navigation}) => {
  const {t, language} = React.useContext(LanguageContext);
  const [astrologer, setAstrologer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isWaiting, setIsWaiting] = useState(false);
  // Declares this modal to the presentation registry so root-level popups
  // (StatusPopup / CustomAlert / ...) wait for it instead of colliding with
  // it on iOS. See utils/modalPresentation.
  useModalPresence(isWaiting);
  const [waitingAstroName, setWaitingAstroName] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  // Mount-time socket — stays connected for the component lifetime so
  // call_accepted arrives reliably even if vendor accepts within seconds.
  const socketRef = useRef(null);
  const callChannelRef = useRef(null);
  // navigatedRef prevents stale async handlers from navigating after cancel/timeout.
  const navigatedRef = useRef(false);
  // Tracks the in-flight request so cancel/back marks it cancelled + notifies the vendor
  const activeCallRef = useRef(null);
  const isInitiatingRef = useRef(false);
  const outcomePollerRef = useRef(null);

  // Notify the vendor that the customer abandoned the pending request (dismisses their popup)
  const notifyVendorCancelled = (status = 'cancelled') => {
    const active = activeCallRef.current;
    activeCallRef.current = null;
    if (!active?.requestId) return;
    if (status !== 'rejected') {
      markRequestStatus('call', active.requestId, status);
    }
    socketRef.current?.emit('cancel_call', {
      astrologer_id: active.astrologerId,
      requestId: active.requestId,
      roomId: active.roomId,
    });
  };

  useEffect(() => {
    const setup = async () => {
      const authToken = await AsyncStorage.getItem('token');
      socketRef.current = io(SOCKET_URL, { auth: { token: authToken } });
      socketRef.current.on('connect', async () => {
        console.log('[VideoScreen] Socket connected:', socketRef.current.id);
        const userStr = await AsyncStorage.getItem('userData');
        const user = userStr ? JSON.parse(userStr) : null;
        if (user?.id) {
          socketRef.current.emit('join_room', user.id);
          console.log('[VideoScreen] Joined personal room:', user.id);
        }
      });
      socketRef.current.on('connect_error', err =>
        console.error('[VideoScreen] Socket error:', err.message),
      );
    };
    setup();
    fetchAstrologers();
    return () => {
      if (callChannelRef.current) supabase.removeChannel(callChannelRef.current);
      if (outcomePollerRef.current) outcomePollerRef.current.stop();
      if (socketRef.current) socketRef.current.disconnect();
    };
  }, []);

  const fetchAstrologers = useCallback(async () => {
    try {
      const token = await AsyncStorage.getItem('token');
      if (!token) throw new Error('Token not found');
      // Show ALL astrologers — the Video button reflects is_video_call_enabled per card
      // (red "Unavailable" when off) rather than hiding the astrologer.
      const response = await Instance.get('/api/astrologers', {
        headers: {Authorization: token},
      });
      setAstrologer(sortReachableFirst(response.data.data, language));
      setError(null); // clear any stale error from a prior failed attempt
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [language]);

  // Re-fetch on focus + live sync on any astrologer change
  useFocusEffect(
    useCallback(() => {
      fetchAstrologers();
    }, [fetchAstrologers]),
  );

  // Was a per-screen Supabase Realtime subscription to the whole astrologers
  // table; now a debounced socket signal fanned out once by the backend.
  useAstrologerListSync(fetchAstrologers);

  const onRefresh = async () => {
    setRefreshing(true);
    await fetchAstrologers();
    setRefreshing(false);
  };

  const cancelCall = () => {
    navigatedRef.current = true;
    if (outcomePollerRef.current) { outcomePollerRef.current.stop(); outcomePollerRef.current = null; }
    notifyVendorCancelled();
    if (callChannelRef.current) {
      supabase.removeChannel(callChannelRef.current);
      callChannelRef.current = null;
    }
    socketRef.current?.off('call_accepted');
    socketRef.current?.off('call_rejected');
    setIsWaiting(false);
  };

  const initiateVideoCall = async item => {
    if (isWaiting || isInitiatingRef.current) return;
    isInitiatingRef.current = true;
    try {
      if (!(await ensureProfileComplete(navigation, 'video_call'))) return;
      const token = await AsyncStorage.getItem('token');
      const userDataStr = await AsyncStorage.getItem('userData');
      if (!userDataStr || !token) {
        Alert.alert(t('common.error'), t('call.pleaseLogin'));
        return;
      }
      const userEntireData = JSON.parse(userDataStr);

      const pricePerMin = item.videoPrice || item.chargePerMinute || item.pricing || 15;
      const minRequired = pricePerMin * 5;

      let balance;
      try {
        balance = await getWalletBalance();
      } catch (walletErr) {
        Alert.alert(t('common.error'), t('alerts.failedWalletCheck'));
        return;
      }
      if (balance < minRequired) {
        showInsufficientBalanceAlert({ navigation, minRequired, balance, t, intent: 'video' });
        return;
      }

      // The microphone is settled BEFORE the astrologer's phone rings. The call screen used
      // to ask on mount, where the dialog raced its own 45s connect watchdog and lost — see
      // src/utils/callPermissions.js. Placed after the wallet check so nobody is asked for a
      // permission they need only for a call they cannot afford.
      if (!(await ensureCallPermissions({video: true, label: 'Video/video'}))) {
        Alert.alert(t('call.permissionRequired'), t('call.micCameraPermissionMsg'));
        return;
      }

      setIsWaiting(true);
      setWaitingAstroName(item.name);
      navigatedRef.current = false;

      const response = await axios.post(
        `${SOCKET_URL}/api/call/initiate`,
        {receiverId: item.userId, callType: 'video', callerRole: 'customer'},
        {headers: {Authorization: `Bearer ${token}`}},
      );

      if (response.status !== 200) {
        setIsWaiting(false);
        Alert.alert(t('common.error'), t('alerts.failedInitiateVideoCall'));
        return;
      }
      captureEvent('call_initiated', {call_type: 'video', astrologer_id: item.userId});

      const callerToken =
        response.data.data?.token?.token ||
        response.data.token?.token ||
        response.data.token;
      const vendorToken =
        response.data.data?.vendorToken || response.data.vendorToken;
      const roomId = response.data.data?.roomId || response.data.roomId;
      const backendSessionId =
        response.data.data?.sessionId || response.data.sessionId;

      // Row is created server-side now, not by the client — see
      // DATABASE_HARDENING_HANDOFF.md STEP 3. /api/call/initiate above already inserted
      // it and returns its id.
      const requestId =
        response.data.data?.requestId || response.data.requestId;
      if (!requestId) {
        setIsWaiting(false);
        Alert.alert(t('common.error'), t('alerts.failedRequestAstrologer'));
        return;
      }
      const requestData = {id: requestId};

      // Remember the in-flight request so cancel/back can notify the vendor
      activeCallRef.current = {requestId: requestData.id, astrologerId: item.userId, roomId};

      // Server-polled outcome — the backstop behind the socket and Realtime paths. See
      // utils/awaitRequestOutcome.js.
      const stopOutcomePoller = () => {
        if (outcomePollerRef.current) { outcomePollerRef.current.stop(); outcomePollerRef.current = null; }
      };

      const goToCall = dbSessionId => {
        if (navigatedRef.current) return;
        navigatedRef.current = true;
        stopOutcomePoller();
        activeCallRef.current = null; // accepted → don't cancel
        if (callChannelRef.current) {
          supabase.removeChannel(callChannelRef.current);
          callChannelRef.current = null;
        }
        socketRef.current?.off('call_accepted');
        socketRef.current?.off('call_rejected');
        setIsWaiting(false);
        navigation.navigate('VideoCallScreen', {
          token: callerToken,
          sessionId: dbSessionId || backendSessionId,
          recieverName: item.name,
          recieverImage: item.profileImage || '',
          recieverId: item.userId || item._id,
          // The paying side had no idea what it was being charged: the rate and
          // the "billing active" badge existed only on the vendor's screen.
          perMinuteCharge: Number(item.videoPrice ?? item.chargePerMinute ?? item.pricing) || 0,
        });
      };

      const cleanupAndAlert = (msg, status = 'cancelled', title = 'Call Ended') => {
        if (navigatedRef.current) return;
        navigatedRef.current = true;
        stopOutcomePoller();
        notifyVendorCancelled(status); // dismiss the vendor's incoming-call popup
        if (callChannelRef.current) {
          supabase.removeChannel(callChannelRef.current);
          callChannelRef.current = null;
        }
        socketRef.current?.off('call_accepted');
        socketRef.current?.off('call_rejected');
        setIsWaiting(false);
        if (msg) {
          showStatusPopup({
            title,
            message: msg,
            variant: status === 'missed' ? 'missed' : status === 'rejected' ? 'busy' : 'info',
          });
        }
      };

      // Mount-time socket is already connected and in customer's room
      socketRef.current?.once('call_accepted', data => goToCall(data.sessionId));
      socketRef.current?.on('call_rejected', () =>
        cleanupAndAlert(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy'),
      );

      // Supabase Realtime backup
      const channel = supabase
        .channel(`call_request_videoscreen_${requestData.id}`)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'call_requests',
            filter: `id=eq.${requestData.id}`,
          },
          payload => {
            if (payload.new.status === 'accepted') {
              goToCall(payload.new.session_id);
            } else if (payload.new.status === 'rejected') {
              cleanupAndAlert('Astrologer is busy right now. Please try again after some time.', 'rejected', 'Astrologer Busy');
            }
          },
        )
        .subscribe();
      callChannelRef.current = channel;

      // Third path: poll the server. Covers a missed socket/Realtime message and the
      // astrologer accepting from the notification or the draw-over-other-apps overlay.
      outcomePollerRef.current = awaitRequestOutcome({
        kind: 'call',
        requestId: requestData.id,
        label: 'video call',
        onAccepted: (sid) => goToCall(sid),
        onClosed: (status) => {
          if (status === 'rejected') cleanupAndAlert(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy');
          else if (status === 'missed') cleanupAndAlert(t('alerts.notPickedUpVideo'), 'missed', 'Not Answered');
        },
      });

      // Auto-cancel after REQUEST_RING_TIMEOUT_MS (5 min) if nobody responds → missed call
      setTimeout(() => {
        cleanupAndAlert(t('alerts.notPickedUpVideo'), 'missed', 'Not Answered');
      }, REQUEST_RING_TIMEOUT_MS);
    } catch (err) {
      setIsWaiting(false);
      // Blocked is a refusal WITH a reason; the generic handler below has none.
      const blockMsg = describeBlockError(err, item?.userId || item?._id || item?.id);
      if (blockMsg) {
        Alert.alert(t('alerts.unavailable'), blockMsg);
        return;
      }
      if (err?.response?.status === 409) {
        const errorData = err.response.data;
        showStatusPopup({
          variant: 'busy',
          title: errorData?.selfBusy ? t('status.youAreBusyTitle') : t('status.astrologerBusyTitle'),
          message: errorData?.selfBusy ? (errorData.message || t('alerts.selfBusy')) : t('alerts.astrologerBusy'),
        });
        return;
      }
      console.error('[VideoScreen] initiateVideoCall error:', err);
      Alert.alert(t('common.error'), t('alerts.failedInitiateVideoCall'));
    } finally {
      isInitiatingRef.current = false;
    }
  };

  const handleAstrologer = item => {
    navigation.navigate('AstrologerInfo', {person: item});
  };

  if (loading) {
    return (
      <View style={styles.indicator}>
        <ActivityIndicator size="small" color={COLORS.primary} />
      </View>
    );
  }

  if (error) {
    return <Text style={styles.errorText}>{t('common.error')}: {error}</Text>;
  }

  return (
    <View style={{flex: 1}}>
      <PlacementBanner placement="video_top" navigation={navigation} height={110} borderRadius={0} />
      <ReusableList
        data={astrologer}
        handleAstrologer={handleAstrologer}
        actionButton={initiateVideoCall}
        buttonType="video"
        refreshing={refreshing}
        onRefresh={onRefresh}
      />
      <Modal transparent={true} visible={isWaiting} animationType="fade" onRequestClose={cancelCall}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <ActivityIndicator size="large" color={COLORS.AstroGold} />
            <Text style={styles.modalTitle}>{t('home.requestSent')}</Text>
            <Text style={styles.modalText}>
              {t('video.waitingFor', {name: waitingAstroName})}
            </Text>
            <Text
              style={styles.cancelBtn}
              onPress={cancelCall}>
              {t('home.cancelRequest')}
            </Text>
          </View>
        </View>
      </Modal>
    </View>
  );
};

export default Video;

const styles = StyleSheet.create({
  errorText: {
    color: 'red',
    textAlign: 'center',
    paddingVertical: verticalScale(10),
  },
  indicator: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: verticalScale(10),
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalCard: {
    width: '85%',
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(15),
    padding: scale(25),
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.AstroSoftOrange,
  },
  modalTitle: {
    fontSize: moderateScale(20),
    fontWeight: 'bold',
    color: COLORS.AstroGold,
    marginTop: verticalScale(20),
    marginBottom: verticalScale(10),
  },
  modalText: {
    fontSize: moderateScale(16),
    color: COLORS.AstroSoftOrange,
    textAlign: 'center',
    marginBottom: verticalScale(25),
    lineHeight: 22,
  },
  cancelBtn: {
    color: COLORS.AstroMaroon,
    fontWeight: 'bold',
    fontSize: moderateScale(16),
    backgroundColor: COLORS.AstroSoftOrange,
    paddingHorizontal: scale(30),
    paddingVertical: verticalScale(12),
    borderRadius: moderateScale(25),
    overflow: 'hidden',
    width: '100%',
    textAlign: 'center',
  },
});
