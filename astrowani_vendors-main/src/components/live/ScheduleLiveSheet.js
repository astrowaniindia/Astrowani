// Opens from the dashboard's "Schedule live" button (GO LIVE itself is one tap, with no
// sheet). Pick a day and time, optionally a title; followers are told now and reminded a
// few minutes before. When the astrologer taps GO LIVE around that time, the live takes
// this title. Upcoming lives are listed here and can be cancelled.

import React, { useCallback, useContext, useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, ScrollView,
  StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Ionicons from 'react-native-vector-icons/Ionicons';
import Instance from '../../api/ApiCall';
import { COLORS } from '../../Theme/Colors';
import { LanguageContext } from '../../context/LanguageContext';
import { captureEvent } from '../../utils/Analytics';

const whenText = (iso, lang) => {
  try {
    return new Date(iso).toLocaleString((lang === 'hi' || lang === 'Hindi') ? 'hi-IN' : 'en-IN', {
      timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
    });
  } catch (_) {
    return new Date(iso).toLocaleString();
  }
};

const defaultWhen = () => {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
  return d;
};

export default function ScheduleLiveSheet({ visible, onClose }) {
  const { t, language } = useContext(LanguageContext);
  const [title, setTitle] = useState('');
  const [when, setWhen] = useState(defaultWhen());
  const [picker, setPicker] = useState(null); // 'date' | 'time' | null
  const [busy, setBusy] = useState(false);
  const [upcoming, setUpcoming] = useState([]);

  const headers = async () => {
    const token = await AsyncStorage.getItem('token');
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const loadUpcoming = useCallback(async () => {
    try {
      const res = await Instance.get('/api/vendor/live-schedules', { headers: await headers() });
      setUpcoming(res?.data?.data || []);
    } catch (_) {}
  }, []);

  useEffect(() => {
    if (visible) {
      setWhen(defaultWhen());
      setPicker(null);
      loadUpcoming();
    }
  }, [visible, loadUpcoming]);

  const schedule = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await Instance.post('/api/vendor/live-schedules', { title: title.trim(), startsAt: when.toISOString() }, { headers: await headers() });
      captureEvent('live_scheduled', { minutes_ahead: Math.round((when.getTime() - Date.now()) / 60000), has_title: !!title.trim() });
      setTitle('');
      await loadUpcoming();
      Alert.alert(t('goLiveSheet.scheduledTitle'), t('goLiveSheet.scheduledMsg', { when: whenText(when.toISOString(), language) }));
    } catch (e) {
      captureEvent('live_schedule_failed', { code: e?.response?.data?.code || String(e?.response?.status || 'network') });
      Alert.alert(t('login.error'), e?.response?.data?.message || t('goLiveSheet.scheduleFailed'));
    } finally {
      setBusy(false);
    }
  };

  const cancel = (s) => {
    Alert.alert(t('goLiveSheet.cancelTitle'), whenText(s.startsAt, language), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('goLiveSheet.cancelConfirm'), style: 'destructive',
        onPress: async () => {
          try {
            await Instance.post(`/api/vendor/live-schedules/${s.id}/cancel`, {}, { headers: await headers() });
            captureEvent('live_schedule_cancelled');
          } catch (_) {}
          loadUpcoming();
        },
      },
    ]);
  };

  const onPicked = (event, date) => {
    const mode = picker;
    setPicker(Platform.OS === 'ios' ? picker : null);
    if (event?.type === 'dismissed' || !date) return;
    const next = new Date(when);
    if (mode === 'date') next.setFullYear(date.getFullYear(), date.getMonth(), date.getDate());
    else next.setHours(date.getHours(), date.getMinutes(), 0, 0);
    setWhen(next);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={onClose}>
          <TouchableOpacity activeOpacity={1} style={styles.sheet}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.heading}>{t('goLiveSheet.scheduleIt')}</Text>
              <Text style={styles.label}>{t('goLiveSheet.titleLabel')}</Text>
              <TextInput
                style={styles.input}
                placeholder={t('goLiveSheet.titlePlaceholder')}
                placeholderTextColor="#999"
                value={title}
                onChangeText={setTitle}
                maxLength={80}
              />

              <Text style={styles.label}>{t('goLiveSheet.whenLabel')}</Text>
              <View style={styles.whenRow}>
                <TouchableOpacity style={styles.whenBtn} onPress={() => setPicker('date')}>
                  <Ionicons name="calendar-outline" size={16} color={COLORS.AstroMaroon} />
                  <Text style={styles.whenText}>{when.toLocaleDateString(language === 'Hindi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', weekday: 'short' })}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.whenBtn} onPress={() => setPicker('time')}>
                  <Ionicons name="time-outline" size={16} color={COLORS.AstroMaroon} />
                  <Text style={styles.whenText}>{when.toLocaleTimeString(language === 'Hindi' ? 'hi-IN' : 'en-IN', { hour: 'numeric', minute: '2-digit' })}</Text>
                </TouchableOpacity>
              </View>
              {!!picker && (
                <DateTimePicker
                  value={when}
                  mode={picker}
                  minimumDate={new Date()}
                  maximumDate={new Date(Date.now() + 14 * 24 * 3600 * 1000)}
                  onChange={onPicked}
                />
              )}
              <Text style={styles.hint}>{t('goLiveSheet.followersHint')}</Text>
              <TouchableOpacity style={[styles.primary, busy && { opacity: 0.6 }]} disabled={busy} onPress={schedule}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{t('goLiveSheet.scheduleIt')}</Text>}
              </TouchableOpacity>
              <TouchableOpacity style={styles.secondary} onPress={onClose}>
                <Text style={styles.secondaryText}>{t('common.cancel')}</Text>
              </TouchableOpacity>

              {upcoming.length > 0 && (
                <View style={{ marginTop: 16 }}>
                  <Text style={styles.label}>{t('goLiveSheet.yourUpcoming')}</Text>
                  {upcoming.map((s) => (
                    <View key={s.id} style={styles.upRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.upWhen}>{whenText(s.startsAt, language)}</Text>
                        {!!s.title && <Text style={styles.upTitle} numberOfLines={1}>{s.title}</Text>}
                      </View>
                      <TouchableOpacity onPress={() => cancel(s)}>
                        <Ionicons name="close-circle-outline" size={22} color="#C0392B" />
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}
            </ScrollView>
          </TouchableOpacity>
        </TouchableOpacity>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 32, maxHeight: '85%' },
  heading: { fontSize: 18, fontWeight: 'bold', color: COLORS.AstroMaroon, marginBottom: 12 },
  label: { fontSize: 13, color: '#555', marginBottom: 6, marginTop: 4 },
  input: { borderWidth: 1, borderColor: '#ddd', borderRadius: 12, paddingHorizontal: 12, height: 46, color: '#222' },
  primary: { flexDirection: 'row', backgroundColor: '#C0392B', borderRadius: 24, height: 48, justifyContent: 'center', alignItems: 'center', marginTop: 16 },
  primaryText: { color: '#fff', fontWeight: 'bold', fontSize: 15, marginLeft: 6 },
  secondary: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', height: 44, marginTop: 6 },
  secondaryText: { color: COLORS.AstroMaroon, fontWeight: 'bold', fontSize: 14, marginLeft: 6 },
  whenRow: { flexDirection: 'row' },
  whenBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#ddd', borderRadius: 12, height: 44, paddingHorizontal: 10, marginRight: 8 },
  whenText: { color: COLORS.AstroMaroon, fontWeight: '600', marginLeft: 6 },
  hint: { fontSize: 12, color: '#777', marginTop: 10 },
  upRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#ddd' },
  upWhen: { fontSize: 14, fontWeight: '600', color: COLORS.AstroMaroon },
  upTitle: { fontSize: 12, color: '#555', marginTop: 2 },
});
