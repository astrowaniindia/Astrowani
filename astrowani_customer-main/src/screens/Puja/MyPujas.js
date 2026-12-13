// My Pujas: the customer's own puja booking requests, newest first.
//
// Read-only on purpose. A customer can NEVER cancel a puja booking (owner's rule,
// 2026-12-13); only the team changes a booking, from the admin. To change or
// cancel one, the customer talks to our team (the Support button below).
import React, { useCallback, useContext, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { LanguageContext } from '../../context/LanguageContext';
import { getPujaCatalog, listMyPujaBookings } from '../../api/PujaApi';
import FALLBACK from './pujaCatalogFallback';
import { pujaName, prettyDate } from './pujaHelpers';

const STATUS_COLOR = {
  requested: '#b26a00',
  assigned: '#1565c0',
  confirmed: '#2e7d32',
  completed: '#2e7d32',
  cancelled: '#8a766c',
};

const MyPujas = ({ navigation }) => {
  const { t, language } = useContext(LanguageContext);
  const [catalog, setCatalog] = useState(FALLBACK);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [c, list] = await Promise.all([getPujaCatalog(), listMyPujaBookings()]);
      setCatalog(c);
      setRows(list);
      setError('');
    } catch (err) {
      setError(err?.message || t('puja.errGeneric'));
      setRows((prev) => prev || []);
    }
  }, [t]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const nameOf = (b) => {
    if (b.puja_slug === 'other') return b.other_puja || t('puja.otherPuja');
    return pujaName((catalog.pujas || []).find((p) => p.slug === b.puja_slug), language) || b.puja_slug;
  };

  const renderItem = ({ item: b }) => {
    const when = b.pandit_decides ? t('puja.panditSuggests') : prettyDate(b.preferred_date, language);
    const where = b.mode === 'online' ? t('puja.modeOnline') : [b.locality, b.city_name].filter(Boolean).join(', ');
    return (
      <View style={styles.card}>
        <View style={styles.cardTop}>
          <Text style={styles.name} numberOfLines={2}>{nameOf(b)}</Text>
          <View style={[styles.badge, { borderColor: STATUS_COLOR[b.status] || '#8a766c' }]}>
            <Text style={[styles.badgeTxt, { color: STATUS_COLOR[b.status] || '#8a766c' }]}>{t(`puja.status_${b.status}`)}</Text>
          </View>
        </View>
        <Text style={styles.ref}>{t('puja.bookingNumber')} {b.reference}</Text>
        <View style={styles.line}><Icon name="event" size={moderateScale(15)} color={COLORS.AstroMaroon} /><Text style={styles.lineTxt}>{when}</Text></View>
        {where ? <View style={styles.line}><Icon name="place" size={moderateScale(15)} color={COLORS.AstroMaroon} /><Text style={styles.lineTxt}>{where}</Text></View> : null}
        {b.pandit_name ? (
          <View style={styles.line}><Icon name="person" size={moderateScale(15)} color={COLORS.AstroMaroon} /><Text style={styles.lineTxt}>{t('puja.panditName', { name: b.pandit_name })}</Text></View>
        ) : null}
        {b.final_price != null ? (
          <View style={styles.line}><Icon name="currency-rupee" size={moderateScale(15)} color={COLORS.AstroMaroon} /><Text style={styles.lineTxt}>{t('puja.agreedPrice', { price: b.final_price })}</Text></View>
        ) : null}
        {b.status === 'requested' ? <Text style={styles.hint}>{t('puja.requestedHint')}</Text> : null}
      </View>
    );
  };

  if (rows === null) {
    return <View style={styles.center}><ActivityIndicator color={COLORS.AstroMaroon} size="large" /></View>;
  }

  return (
    <FlatList
      style={styles.page}
      contentContainerStyle={rows.length ? styles.list : styles.emptyWrap}
      data={rows}
      keyExtractor={(b) => b.id}
      renderItem={renderItem}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[COLORS.AstroMaroon]} />}
      ListHeaderComponent={error ? <Text style={styles.err}>{error}</Text> : null}
      ListEmptyComponent={(
        <View style={styles.empty}>
          <Icon name="event-note" size={moderateScale(46)} color="#c9b5ab" />
          <Text style={styles.emptyTitle}>{t('puja.noBookings')}</Text>
          <TouchableOpacity style={styles.btn} onPress={() => navigation.navigate('PujaBooking')}>
            <Text style={styles.btnTxt}>{t('puja.bookNow')}</Text>
          </TouchableOpacity>
        </View>
      )}
      ListFooterComponent={rows.length ? (
        <TouchableOpacity style={styles.help} onPress={() => navigation.navigate('SupportScreen')}>
          <Icon name="support-agent" size={moderateScale(18)} color={COLORS.AstroMaroon} />
          <Text style={styles.helpTxt}>{t('puja.changeHelp')}</Text>
        </TouchableOpacity>
      ) : null}
    />
  );
};

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.AstroSoftOrange },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.AstroSoftOrange },
  list: { padding: scale(14), paddingBottom: verticalScale(30) },
  card: {
    backgroundColor: '#fff', borderRadius: moderateScale(14), padding: scale(14), marginBottom: verticalScale(12),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start' },
  name: { flex: 1, fontSize: moderateScale(15.5), fontFamily: 'Lato-Bold', color: '#3a2318', marginRight: scale(8) },
  badge: { borderWidth: 1, borderRadius: moderateScale(12), paddingHorizontal: scale(9), paddingVertical: verticalScale(2) },
  badgeTxt: { fontSize: moderateScale(11.5), fontFamily: 'Lato-Bold' },
  ref: { marginTop: verticalScale(2), fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: '#8a766c' },
  line: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(6) },
  lineTxt: { marginLeft: scale(6), flex: 1, fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: '#3a2318' },
  hint: { marginTop: verticalScale(8), fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: '#7a6a62' },
  err: { color: '#c62828', fontSize: moderateScale(13), marginBottom: verticalScale(10), fontFamily: 'Lato-Regular' },
  emptyWrap: { flexGrow: 1, justifyContent: 'center', padding: scale(20) },
  empty: { alignItems: 'center' },
  emptyTitle: { marginTop: verticalScale(10), fontSize: moderateScale(15), fontFamily: 'Lato-Bold', color: '#5b4a42', textAlign: 'center' },
  btn: {
    marginTop: verticalScale(14), backgroundColor: COLORS.AstroMaroon, borderRadius: moderateScale(22),
    paddingVertical: verticalScale(10), paddingHorizontal: scale(24),
  },
  btnTxt: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  help: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: verticalScale(10) },
  helpTxt: { marginLeft: scale(6), color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(13), textDecorationLine: 'underline' },
});

export default MyPujas;
