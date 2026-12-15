// "My Free Calls" — the free 7-minute introductory calls an admin has assigned
// to THIS astrologer.
//
// The astrologer rings the customer INSIDE THE APP -- the same WebRTC audio call
// the paid consultations use, not the phone dialler. It runs on a real
// chat_sessions row (which is what authorises the socket session room), but that
// row is created is_free with per_minute_charge 0 and the billing loop skips it,
// so nobody is charged and nobody is paid. See freeCallRoutes.js's ring endpoint.
//
// The list is scoped server-side by the astrologer id inside the vendor JWT
// (GET /api/vendor/free-call-bookings) — never by anything this screen sends —
// because the rows carry customers' phone numbers.
//
// Deliberately NOT here: rescheduling or cancelling. Moving a customer's
// appointment is a conversation the admin has with them, not a button here.
import React, { useCallback, useContext, useMemo, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  TouchableOpacity,
  Alert,
} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Instance from '../../api/ApiCall';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';

import { LanguageContext } from '../../context/LanguageContext';
import { captureEvent } from '../../utils/Analytics';
// Slot instants are always shown in IST, the offer's business timezone — the same
// clock time the customer was shown when they booked, regardless of the phone's
// own timezone.
// Formatted by hand rather than with Intl.DateTimeFormat's timeZone option, which
// throws "RangeError: Incorrect timeZone information provided" on iOS. Hermes there
// ships without full ICU timezone data; Android's Hermes gets ICU from the system,
// which is why this only broke on iOS — and broke it hard: these ran at module
// scope in a drawer screen, so the throw happened during startup import, before
// Sentry initialised and before AppRegistry.registerComponent, leaving a black
// screen with no error anywhere.
//
// IST is a fixed UTC+05:30 with no DST, so shifting the instant and reading its UTC
// fields is exact, not an approximation.
const IST_OFFSET_MIN = 330;
const toIst = (d) => new Date(d.getTime() + IST_OFFSET_MIN * 60000);
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');

// "3:00 pm"
const fmtTime = (d) => {
  const t = toIst(d);
  const h24 = t.getUTCHours();
  const h = h24 % 12 || 12;
  return `${h}:${pad2(t.getUTCMinutes())} ${h24 >= 12 ? 'pm' : 'am'}`;
};
// "Wed, 03 Sep"
const fmtDay = (d) => {
  const t = toIst(d);
  return `${DAY_NAMES[t.getUTCDay()]}, ${pad2(t.getUTCDate())} ${MONTH_NAMES[t.getUTCMonth()]}`;
};
// "2026-09-03" — a stable key for "is this slot today in IST"
const fmtDayKey = (d) => {
  const t = toIst(d);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
};

const FreeCalls = () => {
  const navigation = useNavigation();
  const { t } = useContext(LanguageContext);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      const token = await AsyncStorage.getItem('token');
      const res = await Instance.get('/api/vendor/free-call-bookings', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.data?.success) setBookings(res.data.bookings || []);
    } catch (e) {
      console.log('[FreeCalls] load failed:', e.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  // Start the call. The server mints the session and rings the customer's app; we
  // then walk onto the normal audio call screen and wait for them to accept, exactly
  // as an incoming paid call does -- so there is one call screen in this app, not two.
  const callNow = async (item) => {
    setBusyId(item.id);
    try {
      const token = await AsyncStorage.getItem('token');
      const res = await Instance.post(
        `/api/vendor/free-call-bookings/${item.id}/ring`,
        {},
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.data?.success || !res.data.sessionId) {
        captureEvent('free_call_booking_start_failed', { reason: 'refused' });
        Alert.alert(t('freeCalls.startFailed'), res.data?.message || t('common.tryAgain'));
        return;
      }
      captureEvent('free_call_booking_started');
      const minutes = res.data.durationMinutes || item.durationMinutes || 7;
      navigation.navigate('AudioCall', {
        sessionId: res.data.sessionId,
        callerName: res.data.customerName || item.customerName || t('common.customer'),
        perMinuteCharge: 0,
        freeCall: true,
        freeCallSeconds: minutes * 60,
      });
    } catch (e) {
      captureEvent('free_call_booking_start_failed', { reason: e?.response?.data?.code || String(e?.response?.status || 'network') });
      // The server refuses for reasons the astrologer can act on (the customer is
      // already on another call, they themselves are mid-session), so show what it
      // said rather than a generic failure.
      Alert.alert(
        t('freeCalls.startFailed'),
        e.response?.data?.message || e.message || t('common.tryAgain'),
      );
    } finally {
      setBusyId(null);
    }
  };

  const mark = (item, status) => {
    const isDone = status === 'completed';
    Alert.alert(
      isDone ? t('freeCalls.markDoneTitle') : t('freeCalls.markMissedTitle'),
      `${item.customerName || t('freeCalls.thisCustomer')} — ${fmtTime(new Date(item.slotStart))}`,
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: isDone ? t('freeCalls.yesDone') : t('freeCalls.yesMissed'),
          onPress: async () => {
            setBusyId(item.id);
            try {
              const token = await AsyncStorage.getItem('token');
              await Instance.patch(
                `/api/vendor/free-call-bookings/${item.id}`,
                { status },
                { headers: { Authorization: `Bearer ${token}` } },
              );
              captureEvent('free_call_booking_marked', { status });
              setBookings((prev) => prev.map((b) => (b.id === item.id ? { ...b, status } : b)));
            } catch (e) {
              Alert.alert(t('freeCalls.updateFailed'), e.response?.data?.message || e.message);
            } finally {
              setBusyId(null);
            }
          },
        },
      ],
    );
  };

  // Upcoming calls are the job; everything else is history. Split rather than
  // sorted, so a call that is due in 20 minutes can never be buried under a week
  // of completed ones.
  const { upcoming, history } = useMemo(() => {
    const up = [];
    const hist = [];
    bookings.forEach((b) => {
      if (b.status === 'booked' && !b.isPast) up.push(b);
      else hist.push(b);
    });
    hist.sort((a, b) => new Date(b.slotStart) - new Date(a.slotStart));
    return { upcoming: up, history: hist };
  }, [bookings]);

  const todayKey = fmtDayKey(new Date());

  const renderCard = (item) => {
    const start = new Date(item.slotStart);
    const isToday = fmtDayKey(start) === todayKey;
    const done = item.status === 'completed';
    const missed = item.status === 'missed';
    const overdue = item.status === 'booked' && item.isPast;

    return (
      <View style={[styles.card, overdue && styles.cardOverdue]}>
        <View style={styles.cardTop}>
          <View style={styles.when}>
            <Text style={styles.time}>{fmtTime(start)}</Text>
            <Text style={styles.day}>
              {isToday ? t('freeCalls.today') : fmtDay(start)}
            </Text>
          </View>
          <View style={styles.tags}>
            <View style={styles.freeTag}>
              <Text style={styles.freeTagTxt}>{t('freeCalls.minFree', { n: item.durationMinutes })}</Text>
            </View>
            {done && <Text style={[styles.state, styles.stateDone]}>{t('freeCalls.done')}</Text>}
            {missed && <Text style={[styles.state, styles.stateMissed]}>{t('freeCalls.missed')}</Text>}
            {overdue && <Text style={[styles.state, styles.stateOverdue]}>{t('freeCalls.timePassed')}</Text>}
          </View>
        </View>

        <Text style={styles.name}>{item.customerName || t('common.customer')}</Text>
        <Text style={styles.phone}>
          {item.customerPhone ? t('freeCalls.ringsInAppWithPhone', { phone: item.customerPhone }) : t('freeCalls.ringsInApp')}
        </Text>
        {!!item.adminNote && <Text style={styles.note}>{t('freeCalls.note')}: {item.adminNote}</Text>}

        {item.status === 'booked' && (
          <View style={styles.actions}>
            <TouchableOpacity
              style={[styles.callBtn, busyId === item.id && styles.callBtnBusy]}
              activeOpacity={0.85}
              disabled={busyId === item.id}
              onPress={() => callNow(item)}>
              <Icon name="call" size={moderateScale(17)} color="#fff" />
              <Text style={styles.callTxt}>
                {busyId === item.id ? t('freeCalls.calling') : t('freeCalls.callNow')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.secBtn}
              activeOpacity={0.85}
              disabled={busyId === item.id}
              onPress={() => mark(item, 'completed')}>
              <Text style={styles.secTxt}>{t('freeCalls.markDone')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.secBtn}
              activeOpacity={0.85}
              disabled={busyId === item.id}
              onPress={() => mark(item, 'missed')}>
              <Text style={styles.secTxt}>{t('freeCalls.noAnswer')}</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.AstroMaroon} />
      </View>
    );
  }

  const sections = [
    { key: 'upcoming', title: t('freeCalls.upcoming'), data: upcoming },
    { key: 'history', title: t('freeCalls.earlier'), data: history },
  ].filter((s) => s.data.length > 0);

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={sections}
      keyExtractor={(s) => s.key}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => { setRefreshing(true); load(); }}
          colors={[COLORS.AstroMaroon]}
        />
      }
      ListHeaderComponent={
        <Text style={styles.intro}>
          {t('freeCalls.intro')}
        </Text>
      }
      ListEmptyComponent={
        <View style={styles.empty}>
          <Icon name="event-available" size={moderateScale(40)} color="#C9B2A2" />
          <Text style={styles.emptyTxt}>{t('freeCalls.empty')}</Text>
        </View>
      }
      renderItem={({ item: section }) => (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {section.title} ({section.data.length})
          </Text>
          {section.data.map((b) => (
            <View key={b.id}>{renderCard(b)}</View>
          ))}
        </View>
      )}
    />
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FBF6F1' },
  content: { padding: scale(14), paddingBottom: verticalScale(30), flexGrow: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FBF6F1' },
  intro: {
    fontSize: moderateScale(12.5),
    color: '#7A6055',
    lineHeight: moderateScale(18),
    marginBottom: verticalScale(12),
  },
  section: { marginBottom: verticalScale(8) },
  sectionTitle: {
    fontSize: moderateScale(11),
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: '#A98A72',
    marginBottom: verticalScale(6),
  },
  card: {
    backgroundColor: '#fff',
    borderRadius: moderateScale(14),
    padding: scale(14),
    marginBottom: verticalScale(10),
    borderWidth: 1,
    borderColor: '#EEE2D8',
    elevation: 1,
  },
  cardOverdue: { borderColor: '#E5B4A8' },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  when: { flex: 1 },
  time: { fontSize: moderateScale(20), fontWeight: '800', color: COLORS.AstroMaroon },
  day: { fontSize: moderateScale(12), color: '#8A6A55', marginTop: verticalScale(1) },
  tags: { alignItems: 'flex-end', gap: verticalScale(4) },
  freeTag: {
    backgroundColor: COLORS.AstroSoftOrange,
    borderRadius: moderateScale(8),
    paddingHorizontal: scale(8),
    paddingVertical: verticalScale(3),
  },
  freeTagTxt: {
    fontSize: moderateScale(9),
    fontWeight: '800',
    color: COLORS.AstroMaroon,
    letterSpacing: 0.5,
  },
  state: { fontSize: moderateScale(10.5), fontWeight: '700' },
  stateDone: { color: '#2E7D32' },
  stateMissed: { color: '#B3261E' },
  stateOverdue: { color: '#C0392B' },
  name: {
    fontSize: moderateScale(15),
    fontWeight: '700',
    color: '#2E1A10',
    marginTop: verticalScale(10),
  },
  phone: { fontSize: moderateScale(13), color: '#6B5347', marginTop: verticalScale(2) },
  note: {
    fontSize: moderateScale(12),
    color: '#8A6A55',
    marginTop: verticalScale(6),
    fontStyle: 'italic',
  },
  actions: { flexDirection: 'row', gap: scale(8), marginTop: verticalScale(12), flexWrap: 'wrap' },
  callBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: scale(5),
    backgroundColor: '#2E7D32',
    borderRadius: moderateScale(10),
    paddingHorizontal: scale(14),
    paddingVertical: verticalScale(9),
    flexShrink: 1,
  },
  callBtnBusy: { opacity: 0.6 },
  callTxt: { color: '#fff', fontWeight: '700', fontSize: moderateScale(13), flexShrink: 1 },
  secBtn: {
    borderWidth: 1,
    borderColor: '#E2D3C7',
    borderRadius: moderateScale(10),
    paddingHorizontal: scale(11),
    paddingVertical: verticalScale(9),
    justifyContent: 'center',
  },
  secTxt: { color: COLORS.AstroMaroon, fontWeight: '600', fontSize: moderateScale(12), textAlign: 'center' },
  empty: { alignItems: 'center', paddingTop: verticalScale(70), gap: verticalScale(10) },
  emptyTxt: { fontSize: moderateScale(13.5), color: '#8A6A55' },
});

export default FreeCalls;
