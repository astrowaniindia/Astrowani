// The "Book a Pandit" side of Home (the switch at the top: HomeModeToggle).
//
// Lists every puja in the catalogue. Tapping one opens the booking screen with it
// already chosen. Nothing is paid here: our team calls back and the customer pays
// Pandit Ji after the puja, the same as on the website.
import React, { useContext, useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import MCIcon from 'react-native-vector-icons/MaterialCommunityIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { LanguageContext } from '../../context/LanguageContext';
import { getPujaCatalog } from '../../api/PujaApi';
import { captureEvent } from '../../utils/Analytics';
import FALLBACK from './pujaCatalogFallback';
import { CATEGORY_ICON, pujaName, hoursText } from './pujaHelpers';

const PujaHome = ({ navigation }) => {
  const { t, language } = useContext(LanguageContext);
  const [catalog, setCatalog] = useState(FALLBACK);

  useEffect(() => {
    let alive = true;
    getPujaCatalog().then((c) => { if (alive) setCatalog(c); });
    return () => { alive = false; };
  }, []);

  const liveCities = (catalog.cities || []).filter((c) => c.live);
  const cityLine = liveCities.length
    ? t('puja.liveIn', { cities: liveCities.map((c) => c.name).join(', ') })
    : t('puja.comingSoon');

  const openBooking = (slug) => {
    captureEvent('puja_card_tap', { puja: slug, surface: 'app_home' });
    navigation.navigate('PujaBooking', { pujaSlug: slug });
  };

  return (
    <View style={styles.page}>
      <View style={styles.hero}>
        <Text style={styles.heroTitle}>{t('puja.heroTitle')}</Text>
        <Text style={styles.heroSub}>{t('puja.heroSub')}</Text>
        <View style={styles.trustRow}>
          {['puja.trustNothingNow', 'puja.trustVerified', 'puja.trustPayAfter'].map((k) => (
            <View key={k} style={styles.trustItem}>
              <Icon name="check-circle" size={moderateScale(14)} color="#2e7d32" />
              <Text style={styles.trustTxt}>{t(k)}</Text>
            </View>
          ))}
        </View>
        <View style={styles.cityRow}>
          <Icon name="place" size={moderateScale(15)} color={COLORS.AstroMaroon} />
          <Text style={styles.cityTxt}>{cityLine}</Text>
        </View>
        <View style={styles.heroBtns}>
          <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.85} onPress={() => openBooking(null)}>
            <Text style={styles.primaryTxt}>{t('puja.bookNow')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.ghostBtn} activeOpacity={0.85} onPress={() => navigation.navigate('MyPujas')}>
            <Icon name="event-note" size={moderateScale(16)} color={COLORS.AstroMaroon} />
            <Text style={styles.ghostTxt}>{t('puja.myPujas')}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <Text style={styles.sectionTitle}>{t('puja.choosePuja')}</Text>
      <View style={styles.grid}>
        {(catalog.pujas || []).map((p) => (
          <TouchableOpacity key={p.slug} style={styles.card} activeOpacity={0.85} onPress={() => openBooking(p.slug)}>
            <View style={styles.iconBubble}>
              <MCIcon name={CATEGORY_ICON[p.category] || 'flower'} size={moderateScale(22)} color={COLORS.AstroMaroon} />
            </View>
            <Text style={styles.cardName} numberOfLines={2}>{pujaName(p, language)}</Text>
            <Text style={styles.cardHours}>{hoursText(p.hours, t)}</Text>
            <Text style={styles.cardCta}>{t('puja.book')} ›</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity style={styles.card} activeOpacity={0.85} onPress={() => openBooking('other')}>
          <View style={styles.iconBubble}>
            <MCIcon name="dots-horizontal" size={moderateScale(22)} color={COLORS.AstroMaroon} />
          </View>
          <Text style={styles.cardName} numberOfLines={2}>{t('puja.otherPuja')}</Text>
          <Text style={styles.cardHours}>{t('puja.otherPujaSub')}</Text>
          <Text style={styles.cardCta}>{t('puja.book')} ›</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.sectionTitle}>{t('puja.howTitle')}</Text>
      <View style={styles.howBox}>
        {['puja.how1', 'puja.how2', 'puja.how3', 'puja.how4'].map((k, i) => (
          <View key={k} style={styles.howRow}>
            <View style={styles.howNum}><Text style={styles.howNumTxt}>{i + 1}</Text></View>
            <Text style={styles.howTxt}>{t(k)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.AstroSoftOrange, paddingBottom: verticalScale(30) },
  hero: {
    margin: scale(15),
    padding: scale(16),
    backgroundColor: '#fff',
    borderRadius: moderateScale(16),
    borderWidth: 1,
    borderColor: 'rgba(89,42,25,0.12)',
  },
  heroTitle: { fontSize: moderateScale(20), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon },
  heroSub: { marginTop: verticalScale(4), fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: '#5b4a42', lineHeight: moderateScale(19) },
  trustRow: { flexDirection: 'row', flexWrap: 'wrap', marginTop: verticalScale(10) },
  trustItem: { flexDirection: 'row', alignItems: 'center', marginRight: scale(12), marginTop: verticalScale(4) },
  trustTxt: { marginLeft: scale(4), fontSize: moderateScale(12), fontFamily: 'Lato-Bold', color: '#2e4d2f' },
  cityRow: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(10) },
  cityTxt: { marginLeft: scale(4), flex: 1, fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: COLORS.AstroMaroon },
  heroBtns: { flexDirection: 'row', marginTop: verticalScale(14) },
  primaryBtn: {
    flex: 1, backgroundColor: COLORS.AstroMaroon, borderRadius: moderateScale(22),
    paddingVertical: verticalScale(11), alignItems: 'center', marginRight: scale(8),
  },
  primaryTxt: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  ghostBtn: {
    flex: 1, flexDirection: 'row', borderRadius: moderateScale(22), borderWidth: 1.5, borderColor: COLORS.AstroMaroon,
    paddingVertical: verticalScale(10), alignItems: 'center', justifyContent: 'center',
  },
  ghostTxt: { marginLeft: scale(5), color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  sectionTitle: {
    marginHorizontal: scale(15), marginTop: verticalScale(6), marginBottom: verticalScale(8),
    fontSize: moderateScale(16), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: scale(10) },
  card: {
    width: '46%', marginHorizontal: '2%', marginBottom: verticalScale(12),
    backgroundColor: '#fff', borderRadius: moderateScale(14), padding: scale(12),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  iconBubble: {
    width: moderateScale(40), height: moderateScale(40), borderRadius: moderateScale(20),
    backgroundColor: '#fbeee0', alignItems: 'center', justifyContent: 'center', marginBottom: verticalScale(8),
  },
  cardName: { fontSize: moderateScale(14), fontFamily: 'Lato-Bold', color: '#3a2318', minHeight: moderateScale(36) },
  cardHours: { marginTop: verticalScale(2), fontSize: moderateScale(11.5), fontFamily: 'Lato-Regular', color: '#7a6a62' },
  cardCta: { marginTop: verticalScale(8), fontSize: moderateScale(12.5), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon },
  howBox: {
    marginHorizontal: scale(15), padding: scale(14), backgroundColor: '#fff', borderRadius: moderateScale(14),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  howRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: verticalScale(10) },
  howNum: {
    width: moderateScale(24), height: moderateScale(24), borderRadius: moderateScale(12),
    backgroundColor: COLORS.AstroMaroon, alignItems: 'center', justifyContent: 'center', marginRight: scale(10),
  },
  howNumTxt: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },
  howTxt: { flex: 1, fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: '#3a2318', lineHeight: moderateScale(19) },
});

export default PujaHome;
