// One puja's own page, the app's version of the website's <puja>.html.
//
// The words come from src/screens/Puja/pujaDetails.js, which is GENERATED from the
// website's aw/puja-content.js (node scripts/syncPujaDetails.js), so the app and the
// site always say the same thing. Ratings come from GET /api/puja/reviews and the block
// stays hidden when there are none, or when the request fails, exactly as on the site.
// Nothing is paid here: the button opens the booking screen with this puja chosen.
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/MaterialIcons';
import MCIcon from 'react-native-vector-icons/MaterialCommunityIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { LanguageContext } from '../../context/LanguageContext';
import { getPujaCatalog, getPujaReviews } from '../../api/PujaApi';
import { captureEvent } from '../../utils/Analytics';
import FALLBACK from './pujaCatalogFallback';
import PUJA_DETAILS from './pujaDetails';
import { CATEGORY_ICON, pujaName, pujaAltName, categoryName, hoursText, pick, monthYear, GOLD, CREAM } from './pujaHelpers';

export const stars = (n) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);

const PujaDetail = ({ navigation, route }) => {
  const { t, language } = useContext(LanguageContext);
  const insets = useSafeAreaInsets();
  const slug = route?.params?.pujaSlug;
  const [catalog, setCatalog] = useState(FALLBACK);
  const [reviews, setReviews] = useState(null);
  const [openFaq, setOpenFaq] = useState(0);

  useEffect(() => {
    let alive = true;
    getPujaCatalog().then((c) => { if (alive) setCatalog(c); });
    if (slug) getPujaReviews(slug).then((r) => { if (alive) setReviews(r); });
    captureEvent('puja_page_view', { puja: slug, surface: 'app' });
    return () => { alive = false; };
  }, [slug]);

  const puja = useMemo(() => (catalog.pujas || []).find((p) => p.slug === slug)
    || (FALLBACK.pujas || []).find((p) => p.slug === slug), [catalog, slug]);
  const d = PUJA_DETAILS[slug];
  const L = (o) => pick(o, language);

  useEffect(() => {
    if (puja) navigation.setOptions({ title: pujaName(puja, language) });
  }, [navigation, puja, language]);

  const liveCities = (catalog.cities || []).filter((c) => c.live).map((c) => c.name);

  const book = () => {
    captureEvent('puja_book_tap', { puja: slug, surface: 'app_puja_page' });
    navigation.navigate('PujaBooking', { pujaSlug: slug });
  };

  if (!puja || !d) {
    return (
      <View style={[styles.page, styles.center]}>
        <Text style={styles.para}>{t('puja.pageMissing')}</Text>
        <TouchableOpacity style={[styles.bookBtn, styles.inlineBtn]} onPress={() => navigation.navigate('PujaBooking', {})}>
          <Text style={styles.bookTxt}>{t('puja.bookNow')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const otherName = pujaAltName(puja, language);

  return (
    <View style={styles.page}>
      <ScrollView contentContainerStyle={{ paddingBottom: verticalScale(90) + insets.bottom }}>
        <View style={styles.hero}>
          <View style={styles.heroTop}>
            <View style={styles.iconBubble}>
              <MCIcon name={CATEGORY_ICON[puja.category] || 'flower'} size={moderateScale(26)} color={GOLD} />
            </View>
            <View style={styles.heroNames}>
              <Text style={styles.heroTitle}>{pujaName(puja, language)}</Text>
              {otherName ? <Text style={styles.heroAlt}>{otherName}</Text> : null}
            </View>
          </View>
          <Text style={styles.heroShort}>{L(d.short)}</Text>
          <View style={styles.metaRow}>
            <View style={styles.metaChip}><Text style={styles.metaTxt}>{categoryName(puja.category, language)}</Text></View>
            <View style={styles.metaChip}>
              <Icon name="schedule" size={moderateScale(13)} color={GOLD} />
              <Text style={[styles.metaTxt, styles.metaTxtIcon]}>{hoursText(puja.hours, t)}</Text>
            </View>
          </View>
          {reviews && reviews.count ? (
            <Text style={styles.heroRating}>
              <Text style={styles.starTxt}>{stars(Math.round(reviews.average))}</Text>
              {'  '}{Number(reviews.average).toFixed(1)} · {t(reviews.count === 1 ? 'puja.reviewsOne' : 'puja.reviewsMany', { n: reviews.count })}
            </Text>
          ) : null}
          <View style={styles.trustRow}>
            {['puja.trustNothingNow', 'puja.trustVerified', 'puja.trustPayAfter'].map((k) => (
              <View key={k} style={styles.trustItem}>
                <Icon name="check-circle" size={moderateScale(14)} color={GOLD} />
                <Text style={styles.trustTxt}>{t(k)}</Text>
              </View>
            ))}
          </View>
          {liveCities.length ? (
            <View style={styles.cityRow}>
              <Icon name="place" size={moderateScale(15)} color={GOLD} />
              <Text style={styles.cityTxt}>{t('puja.homeVisitsIn', { cities: liveCities.join(', ') })}</Text>
            </View>
          ) : null}
        </View>

        <Section title={t('puja.aboutTitle', { name: pujaName(puja, language) })}>
          {d.about.map((p, i) => <Text key={i} style={[styles.para, i ? styles.paraGap : null]}>{L(p)}</Text>)}
        </Section>

        <Section title={t('puja.includesTitle')}>
          <View style={styles.chips}>
            {d.includes.map((x, i) => (
              <View key={i} style={styles.chip}>
                <Icon name="check" size={moderateScale(13)} color="#2e7d32" />
                <Text style={styles.chipTxt}>{L(x)}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.note}>{t('puja.samagriNote')}</Text>
        </Section>

        <Section title={t('puja.vidhiTitle')}>
          {d.vidhi.map((v, i) => (
            <View key={i} style={styles.stepRow}>
              <View style={styles.stepNum}><Text style={styles.stepNumTxt}>{i + 1}</Text></View>
              <Text style={styles.stepTxt}>{L(v)}</Text>
            </View>
          ))}
        </Section>

        {reviews && reviews.count ? (
          <Section title={t('puja.reviewsTitle', { name: pujaName(puja, language) })}>
            {reviews.reviews.map((r, i) => (
              <View key={i} style={[styles.review, i ? styles.reviewGap : null]}>
                <Text style={styles.starTxt}>{stars(r.rating)}</Text>
                {r.comment ? <Text style={styles.reviewTxt}>“{r.comment}”</Text> : null}
                <Text style={styles.reviewBy}>
                  {r.name || t('puja.aCustomer')}{r.city ? `, ${r.city}` : ''} · {monthYear(r.date, language)}
                </Text>
              </View>
            ))}
          </Section>
        ) : null}

        <Section title={t('puja.faqTitle')}>
          {d.faqs.map((f, i) => {
            const open = openFaq === i;
            return (
              <View key={i} style={[styles.faq, i ? styles.faqGap : null]}>
                <TouchableOpacity style={styles.faqQ} activeOpacity={0.8} onPress={() => setOpenFaq(open ? -1 : i)}>
                  <Text style={styles.faqQTxt}>{L(f.q)}</Text>
                  <Icon name={open ? 'expand-less' : 'expand-more'} size={moderateScale(22)} color={COLORS.AstroMaroon} />
                </TouchableOpacity>
                {open ? <Text style={styles.faqA}>{L(f.a)}</Text> : null}
              </View>
            );
          })}
        </Section>

        <Section title={t('puja.howTitle')}>
          {['puja.how1', 'puja.how2', 'puja.how3', 'puja.how4'].map((k, i) => (
            <View key={k} style={styles.stepRow}>
              <View style={styles.stepNum}><Text style={styles.stepNumTxt}>{i + 1}</Text></View>
              <Text style={styles.stepTxt}>{t(k)}</Text>
            </View>
          ))}
        </Section>
      </ScrollView>

      <View style={[styles.bar, { paddingBottom: verticalScale(10) + insets.bottom }]}>
        <TouchableOpacity style={styles.bookBtn} activeOpacity={0.85} onPress={book}>
          <Text style={styles.bookTxt}>{t('puja.bookThis', { name: pujaName(puja, language) })}</Text>
        </TouchableOpacity>
        <Text style={styles.barNote}>{t('puja.barNote')}</Text>
      </View>
    </View>
  );
};

const Section = ({ title, children }) => (
  <View style={styles.section}>
    <Text style={styles.sectionTitle}>{title}</Text>
    {children}
  </View>
);

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: CREAM },
  center: { alignItems: 'center', justifyContent: 'center', padding: scale(20) },
  hero: {
    marginBottom: verticalScale(14), padding: scale(18), paddingTop: verticalScale(16), backgroundColor: COLORS.AstroMaroon,
    borderBottomLeftRadius: moderateScale(26), borderBottomRightRadius: moderateScale(26),
  },
  heroTop: { flexDirection: 'row', alignItems: 'center' },
  iconBubble: {
    width: moderateScale(50), height: moderateScale(50), borderRadius: moderateScale(25),
    backgroundColor: 'rgba(242,196,109,0.18)', alignItems: 'center', justifyContent: 'center', marginRight: scale(12),
  },
  heroNames: { flex: 1 },
  heroTitle: { fontSize: moderateScale(22), fontFamily: 'Lato-Bold', color: '#fff4e6' },
  heroAlt: { marginTop: verticalScale(2), fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: 'rgba(255,244,230,0.75)' },
  heroShort: { marginTop: verticalScale(10), fontSize: moderateScale(14), fontFamily: 'Lato-Regular', color: 'rgba(255,244,230,0.9)', lineHeight: moderateScale(20) },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', marginTop: verticalScale(10) },
  metaChip: {
    flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: 'rgba(242,196,109,0.5)', borderRadius: moderateScale(12),
    paddingHorizontal: scale(10), paddingVertical: verticalScale(4), marginRight: scale(8), marginTop: verticalScale(4),
  },
  metaTxt: { fontSize: moderateScale(12), fontFamily: 'Lato-Bold', color: '#fff4e6' },
  metaTxtIcon: { marginLeft: scale(4) },
  heroRating: { marginTop: verticalScale(10), fontSize: moderateScale(13), fontFamily: 'Lato-Bold', color: '#fff4e6' },
  starTxt: { color: '#e0a100', fontSize: moderateScale(15), letterSpacing: 1 },
  trustRow: { flexDirection: 'row', flexWrap: 'wrap', marginTop: verticalScale(10) },
  trustItem: { flexDirection: 'row', alignItems: 'center', marginRight: scale(12), marginTop: verticalScale(4) },
  trustTxt: { marginLeft: scale(4), fontSize: moderateScale(12), fontFamily: 'Lato-Bold', color: '#fff4e6' },
  cityRow: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(10) },
  cityTxt: { marginLeft: scale(4), flex: 1, fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: GOLD },
  section: {
    marginHorizontal: scale(15), marginBottom: verticalScale(12), padding: scale(14), backgroundColor: '#fff',
    borderRadius: moderateScale(14), borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  sectionTitle: { fontSize: moderateScale(16), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon, marginBottom: verticalScale(8) },
  para: { fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: '#3a2318', lineHeight: moderateScale(20) },
  paraGap: { marginTop: verticalScale(8) },
  chips: { flexDirection: 'row', flexWrap: 'wrap' },
  chip: {
    flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: 'rgba(46,125,50,0.3)', backgroundColor: '#f1f8f1',
    borderRadius: moderateScale(14), paddingHorizontal: scale(10), paddingVertical: verticalScale(5),
    marginRight: scale(6), marginBottom: verticalScale(6),
  },
  chipTxt: { marginLeft: scale(4), fontSize: moderateScale(12.5), fontFamily: 'Lato-Bold', color: '#2e4d2f' },
  note: { marginTop: verticalScale(4), fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: '#7a6a62', lineHeight: moderateScale(17) },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: verticalScale(10) },
  stepNum: {
    width: moderateScale(24), height: moderateScale(24), borderRadius: moderateScale(12),
    backgroundColor: COLORS.AstroMaroon, alignItems: 'center', justifyContent: 'center', marginRight: scale(10),
  },
  stepNumTxt: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },
  stepTxt: { flex: 1, fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: '#3a2318', lineHeight: moderateScale(20) },
  review: { padding: scale(10), backgroundColor: '#fdf7f1', borderRadius: moderateScale(10) },
  reviewGap: { marginTop: verticalScale(8) },
  reviewTxt: { marginTop: verticalScale(4), fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: '#3a2318', lineHeight: moderateScale(19) },
  reviewBy: { marginTop: verticalScale(6), fontSize: moderateScale(12), fontFamily: 'Lato-Bold', color: '#7a6a62' },
  faq: { borderWidth: 1, borderColor: 'rgba(89,42,25,0.12)', borderRadius: moderateScale(10) },
  faqGap: { marginTop: verticalScale(8) },
  faqQ: { flexDirection: 'row', alignItems: 'center', padding: scale(10) },
  faqQTxt: { flex: 1, marginRight: scale(6), fontSize: moderateScale(13.5), fontFamily: 'Lato-Bold', color: '#3a2318' },
  faqA: {
    paddingHorizontal: scale(10), paddingBottom: verticalScale(10), fontSize: moderateScale(13),
    fontFamily: 'Lato-Regular', color: '#5b4a42', lineHeight: moderateScale(19),
  },
  bar: {
    position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: scale(15), paddingTop: verticalScale(10),
    backgroundColor: COLORS.AstroMaroon,
  },
  bookBtn: {
    backgroundColor: GOLD, borderRadius: moderateScale(24), paddingVertical: verticalScale(12), alignItems: 'center',
  },
  inlineBtn: { marginTop: verticalScale(14), paddingHorizontal: scale(24) },
  bookTxt: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(15) },
  barNote: { marginTop: verticalScale(5), textAlign: 'center', fontSize: moderateScale(11.5), fontFamily: 'Lato-Regular', color: 'rgba(255,244,230,0.75)' },
});

export default PujaDetail;
