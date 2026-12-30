// The Pujas side of Home (the "Astrology | Pujas" switch in the top bar).
//
// Image first, little text (owner, 2026-12-14: "less text heavy, more visuals, don't
// fill things up"):
//   hero with search → cities → category chips → a 2-column grid of puja photo tiles
//   → how it works (4 photo steps) → why book (4 icons) → online abroad → questions → book.
// The comparison table and the coming-soon cards were dropped from the app on purpose.
// Nothing is paid here: our team calls back and the customer pays Pandit Ji after the
// puja. A city or country that is not open yet offers "Notify me" (POST /api/puja/waitlist).
import React, { useContext, useEffect, useMemo, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, TextInput, ScrollView, Image, Modal, ActivityIndicator, useWindowDimensions,
} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import MCIcon from 'react-native-vector-icons/MaterialCommunityIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { LanguageContext } from '../../context/LanguageContext';
import { getPujaCatalog, joinPujaWaitlist } from '../../api/PujaApi';
import { captureEvent } from '../../utils/Analytics';
import FALLBACK from './pujaCatalogFallback';
import { CITY_PHOTOS, COUNTRY_PHOTOS, STEP_PHOTOS } from './pujaPhotos';
import PUJA_IMAGES from './pujaPictures';
import FastImage from 'react-native-fast-image';
import { searchPujas } from './pujaSearch';
import { CATEGORY_ICON, pujaName, pujaAltName, categoryName, hoursText, searchText, GOLD, CREAM } from './pujaHelpers';

const CATEGORIES = ['home', 'festival', 'shiva', 'hanuman', 'devi', 'dosha', 'nakshatra', 'homa', 'sanskar', 'pitru', 'business'];

const PujaHome = ({ navigation }) => {
  const { t, language } = useContext(LanguageContext);
  // Square photo tiles, two per row (aspectRatio on a %-wide Image did not hold on Android).
  const tileW = (useWindowDimensions().width - scale(40)) * 0.473;
  const [catalog, setCatalog] = useState(FALLBACK);
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [openFaq, setOpenFaq] = useState(-1);
  const [notify, setNotify] = useState(null); // { kind, slug, name }
  const [credits, setCredits] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    getPujaCatalog().then((c) => { if (alive) setCatalog(c); });
    return () => { alive = false; };
  }, []);

  const pujas = useMemo(() => {
    // The forgiving search (pujaSearch.js): spelling mistakes, half words, Hinglish.
    const inCat = (catalog.pujas || []).filter((p) => !cat || p.category === cat);
    return searchPujas(inCat, q, searchText);
  }, [catalog, cat, q]);
  // 181 pujas is a long page of photos. Before a category or a search narrows it, show the
  // first ones (the most booked, which lead the catalogue) and a button for the rest.
  const FIRST = 14;
  const capped = !cat && !q.trim() && !showAll && pujas.length > FIRST + 2;
  const shown = capped ? pujas.slice(0, FIRST) : pujas;

  const openPuja = (slug) => {
    captureEvent('puja_card_tap', { puja: slug, surface: 'app_home' });
    navigation.navigate('PujaDetail', { pujaSlug: slug });
  };
  const book = (params = {}, surface = 'app_home') => {
    captureEvent('puja_book_tap', { puja: params.pujaSlug || null, surface });
    navigation.navigate('PujaBooking', params);
  };
  const openCity = (c) => {
    captureEvent('puja_city_tap', { city: c.slug, live: !!c.live });
    if (c.live) book({ citySlug: c.slug }, 'app_city_card');
    else setNotify({ kind: 'city', slug: c.slug, name: c.name });
  };
  const openCountry = (c) => {
    captureEvent('puja_country_tap', { country: c.slug, live: !!c.live });
    if (c.live) book({ countrySlug: c.slug, mode: 'online' }, 'app_country_card');
    else setNotify({ kind: 'country', slug: c.slug, name: c.name });
  };

  const cities = catalog.cities || [];
  // Only the categories that have pujas in this catalogue, so a chip never opens an empty list.
  const categories = useMemo(() => CATEGORIES.filter((c) => (catalog.pujas || []).some((p) => p.category === c)), [catalog]);
  const countries = catalog.countries || [];

  return (
    <View style={styles.page}>
      {/* ── hero ───────────────────────────────────────────────────────────── */}
      <View style={styles.hero}>
        <View style={styles.heroTop}>
          <Text style={styles.heroTitle}>{t('puja.heroTitle')}</Text>
          <TouchableOpacity style={styles.myPujas} activeOpacity={0.85} onPress={() => navigation.navigate('MyPujas')} accessibilityLabel={t('puja.myPujas')}>
            <Icon name="event-note" size={moderateScale(18)} color={GOLD} />
            <Text style={styles.myPujasTxt}>{t('puja.myPujas')}</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.search}>
          <Icon name="search" size={moderateScale(22)} color={COLORS.AstroMaroon} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('puja.searchPlaceholder')}
            placeholderTextColor="rgba(89,42,25,0.6)"
            style={styles.searchInput}
            returnKeyType="search"
            accessibilityLabel={t('puja.searchLabel')}
          />
          {q ? (
            <TouchableOpacity onPress={() => setQ('')} hitSlop={8} accessibilityLabel={t('puja.clearSearch')}>
              <Icon name="close" size={moderateScale(20)} color={COLORS.AstroMaroon} />
            </TouchableOpacity>
          ) : null}
        </View>
        <View style={styles.badges}>
          {[['payments', 'puja.badgePayAfter'], ['translate', 'puja.badgeLanguage'], ['event', 'puja.badgeMuhurat']].map(([icon, k]) => (
            <View key={k} style={styles.badge}>
              <Icon name={icon} size={moderateScale(15)} color={GOLD} />
              <Text style={styles.badgeTxt} numberOfLines={2}>{t(k)}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* Above the pujas, with no open/coming-soon label (owner, 2026-12-14): tapping a city
          is what tells you. Open goes to booking, not yet opens the Notify me sheet. */}
      {/* ── cities ─────────────────────────────────────────────────────────── */}
      <View style={styles.citiesGap} />
      <Title>{t('puja.citiesTitle')}</Title>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
        {[...cities].sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0)).map((c) => (
          <TouchableOpacity key={c.slug} style={styles.city} activeOpacity={0.88} onPress={() => openCity(c)}>
            {CITY_PHOTOS[c.slug] ? <Image source={CITY_PHOTOS[c.slug].image} style={styles.cityImg} resizeMode="cover" /> : <View style={[styles.cityImg, styles.imgBlank]} />}
            <View style={styles.cityShade} />
            <Text style={styles.cityName}>{c.name}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* ── pujas ──────────────────────────────────────────────────────────── */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
        {['', ...categories].map((c) => {
          const on = cat === c;
          return (
            <TouchableOpacity key={c || 'all'} style={[styles.filter, on && styles.filterOn]} activeOpacity={0.85} onPress={() => setCat(c)}>
              <MCIcon name={c ? (CATEGORY_ICON[c] || 'flower') : 'view-grid'} size={moderateScale(15)} color={on ? GOLD : COLORS.AstroMaroon} />
              <Text style={[styles.filterTxt, on && styles.filterTxtOn]}>{c ? categoryName(c, language) : t('puja.allPujas')}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <View style={styles.grid}>
        {shown.map((p) => {
          const img = PUJA_IMAGES[p.slug]?.cover;
          const alt = pujaAltName(p, language);
          return (
            <TouchableOpacity key={p.slug} style={styles.tile} activeOpacity={0.9} onPress={() => openPuja(p.slug)}>
              {img ? <FastImage source={img} style={[styles.tileImg, { height: tileW }]} resizeMode="cover" /> : (
                <View style={[styles.tileImg, styles.tileBlank, { height: tileW }]}>
                  <MCIcon name={CATEGORY_ICON[p.category] || 'om'} size={moderateScale(40)} color={GOLD} />
                </View>
              )}
              <View style={styles.tileBody}>
                <Text style={styles.tileName} numberOfLines={2}>{pujaName(p, language)}</Text>
                {alt ? <Text style={styles.tileAlt} numberOfLines={1}>{alt}</Text> : null}
                <View style={styles.tileFoot}>
                  <Icon name="schedule" size={moderateScale(12)} color={SOFT} />
                  <Text style={styles.tileHours} numberOfLines={1}>{hoursText(p.hours, t)}</Text>
                </View>
              </View>
            </TouchableOpacity>
          );
        })}
        <TouchableOpacity style={[styles.tile, styles.otherTile]} activeOpacity={0.9} onPress={() => book({ pujaSlug: 'other' }, 'app_other_card')}>
          <View style={styles.otherPlus}><Icon name="add" size={moderateScale(30)} color={COLORS.AstroMaroon} /></View>
          <Text style={styles.otherTxt}>{t('puja.otherPuja')}</Text>
        </TouchableOpacity>
      </View>
      {capped ? (
        <TouchableOpacity style={styles.showAll} activeOpacity={0.85} onPress={() => { setShowAll(true); captureEvent('puja_show_all', { surface: 'app_home' }); }}>
          <Text style={styles.showAllTxt}>{t('puja.showAllPujas', { n: pujas.length })}</Text>
          <Icon name="expand-more" size={moderateScale(20)} color={COLORS.AstroMaroon} />
        </TouchableOpacity>
      ) : null}
      {pujas.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyTxt}>{t('puja.noMatch')}</Text>
        </View>
      ) : null}

      {/* ── how it works ───────────────────────────────────────────────────── */}
      <Band tint>
        <Title>{t('puja.howTitle')}</Title>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
          {[1, 2, 3, 4].map((n) => (
            <View key={n} style={styles.step}>
              <Image source={STEP_PHOTOS[n - 1].image} style={styles.stepImg} resizeMode="cover" />
              <View style={styles.stepBody}>
                <View style={styles.stepNum}><Text style={styles.stepNumTxt}>{n}</Text></View>
                <Text style={styles.stepTitle} numberOfLines={2}>{t(`puja.step${n}Title`)}</Text>
              </View>
            </View>
          ))}
        </ScrollView>
      </Band>

      {/* ── why book with Astrowani ────────────────────────────────────────── */}
      <Band dark>
        <Title light>{t('puja.whyEyebrow')}</Title>
        <View style={styles.trust}>
          {[
            ['verified-user', 'puja.trust1Title', 'puja.trust1Desc'],
            ['payments', 'puja.trust2Title', 'puja.trust2Desc'],
            ['translate', 'puja.trust3Title', 'puja.trust3Desc'],
            ['support-agent', 'puja.trust4Title', 'puja.trust4Desc'],
          ].map(([icon, a]) => (
            <View key={a} style={styles.trustItem}>
              <View style={styles.trustIcon}><Icon name={icon} size={moderateScale(22)} color={COLORS.AstroMaroon} /></View>
              <Text style={styles.trustTitle}>{t(a)}</Text>
            </View>
          ))}
        </View>
      </Band>

      {/* ── abroad ─────────────────────────────────────────────────────────── */}
      <Band dark>
        <Title light>{t('puja.abroadTitle')}</Title>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScrollTight}>
          {countries.map((c) => (
            <TouchableOpacity key={c.slug} style={styles.country} activeOpacity={0.88} onPress={() => openCountry(c)}>
              {COUNTRY_PHOTOS[c.slug] ? <Image source={COUNTRY_PHOTOS[c.slug].image} style={styles.countryImg} resizeMode="cover" /> : <View style={[styles.countryImg, styles.imgBlank]} />}
              <View style={styles.countryShade} />
              <View style={styles.countryBody}>
                <Text style={styles.countryName}>{c.name}</Text>
                {COUNTRY_PHOTOS[c.slug] ? <Text style={styles.countryPlace}>{COUNTRY_PHOTOS[c.slug].place}</Text> : null}
              </View>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </Band>

      {/* ── questions ──────────────────────────────────────────────────────── */}
      <Title>{t('puja.hubFaqTitle')}</Title>
      <View style={styles.faqs}>
        {[1, 2, 3, 4, 5].map((n, i) => {
          const open = openFaq === i;
          return (
            <View key={n} style={[styles.faq, i ? styles.faqGap : null]}>
              <TouchableOpacity style={styles.faqQ} activeOpacity={0.8} onPress={() => setOpenFaq(open ? -1 : i)}>
                <Text style={styles.faqQTxt}>{t(`puja.hubFaq${n}Q`)}</Text>
                <Icon name={open ? 'expand-less' : 'expand-more'} size={moderateScale(22)} color={COLORS.AstroMaroon} />
              </TouchableOpacity>
              {open ? <Text style={styles.faqA}>{t(`puja.hubFaq${n}A`)}</Text> : null}
            </View>
          );
        })}
      </View>

      {/* ── book now ───────────────────────────────────────────────────────── */}
      <View style={styles.cta}>
        <Text style={styles.ctaTitle}>{t('puja.ctaTitle')}</Text>
        <TouchableOpacity style={styles.ctaBtn} activeOpacity={0.85} onPress={() => book({}, 'app_home_cta')}>
          <Text style={styles.ctaBtnTxt}>{t('puja.ctaButton')}</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity style={styles.creditsBtn} onPress={() => setCredits((v) => !v)}>
        <Text style={styles.creditsBtnTxt}>{t('puja.photoCredits')}</Text>
      </TouchableOpacity>
      {credits ? (
        <Text style={styles.credits}>
          {[...STEP_PHOTOS, ...Object.values(CITY_PHOTOS), ...Object.values(COUNTRY_PHOTOS)]
            .map((p) => `${p.place}: ${p.author}, ${p.license}`).join(' · ')}
          {' · Wikimedia Commons'}
        </Text>
      ) : null}

      <NotifySheet target={notify} onClose={() => setNotify(null)} t={t} />
    </View>
  );
};

// "Coming soon to <place>" with a Notify me button, for a city or country not open yet.
// A photo card of the place (owner, 2026-12-14: "make the coming soon beautiful"):
// the city's own picture on top, a gold "Coming soon" tag, then a short line and the button.
const NotifySheet = ({ target, onClose, t }) => {
  const [state, setState] = useState('idle'); // idle | busy | done | error
  useEffect(() => { if (target) setState('idle'); }, [target]);
  if (!target) return null;
  const photo = (target.kind === 'country' ? COUNTRY_PHOTOS : CITY_PHOTOS)[target.slug];
  const send = async () => {
    setState('busy');
    try {
      await joinPujaWaitlist({ kind: target.kind, place: target.slug, placeName: target.name });
      captureEvent('puja_waitlist_join', { kind: target.kind, place: target.slug, surface: 'app_home' });
      setState('done');
    } catch (_) {
      setState('error');
    }
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <TouchableOpacity style={styles.sheetBack} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity style={styles.sheet} activeOpacity={1}>
          <View style={styles.sheetHero}>
            {photo ? <Image source={photo.image} style={styles.sheetImg} resizeMode="cover" /> : <View style={[styles.sheetImg, styles.imgBlank]} />}
            <View style={styles.sheetShade} />
            <TouchableOpacity style={styles.sheetClose} onPress={onClose} hitSlop={10} accessibilityLabel={t('puja.close')}>
              <Icon name="close" size={moderateScale(20)} color="#fff" />
            </TouchableOpacity>
            <View style={styles.sheetHeroBody}>
              <View style={styles.sheetTag}>
                <MCIcon name="clock-outline" size={moderateScale(13)} color={MAROON} />
                <Text style={styles.sheetTagTxt}>{t('puja.comingSoonBadge')}</Text>
              </View>
              <Text style={styles.sheetTitle}>{t('puja.soonIn', { place: target.name })}</Text>
              {photo && photo.place ? <Text style={styles.sheetPlace}>{photo.place}</Text> : null}
            </View>
          </View>
          <View style={styles.sheetBody}>
            {state === 'done' ? (
              <View style={styles.sheetDone}>
                <Icon name="check-circle" size={moderateScale(22)} color="#2e7d32" />
                <Text style={styles.sheetDoneTxt}>{t('puja.notifyDone', { place: target.name })}</Text>
              </View>
            ) : (
              <Text style={styles.sheetTxt}>{t('puja.soonBody', { place: target.name })}</Text>
            )}
            {state === 'error' ? <Text style={styles.sheetErr}>{t('puja.errGeneric')}</Text> : null}
            {state === 'done' ? (
              <TouchableOpacity style={styles.sheetBtn} onPress={onClose} activeOpacity={0.85}>
                <Text style={styles.sheetBtnTxt}>{t('puja.close')}</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity style={styles.sheetBtn} disabled={state === 'busy'} onPress={send} activeOpacity={0.85}>
                {state === 'busy' ? <ActivityIndicator color="#fff4e6" /> : (
                  <>
                    <MCIcon name="bell-ring-outline" size={moderateScale(19)} color={GOLD} />
                    <Text style={[styles.sheetBtnTxt, styles.sheetBtnGap]}>{t('puja.notifyMe')}</Text>
                  </>
                )}
              </TouchableOpacity>
            )}
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
};

const Title = ({ children, light }) => <Text style={[styles.title, light && styles.titleLight]}>{children}</Text>;
const Band = ({ children, tint, dark }) => <View style={[styles.band, tint && styles.bandTint, dark && styles.bandDark]}>{children}</View>;

const MAROON = COLORS.AstroMaroon;
const INK = '#3a2318';
const SOFT = '#6b5a52';

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: CREAM, paddingBottom: verticalScale(30) },

  hero: {
    backgroundColor: MAROON, paddingHorizontal: scale(20), paddingTop: verticalScale(20), paddingBottom: verticalScale(26),
    borderBottomLeftRadius: moderateScale(24), borderBottomRightRadius: moderateScale(24),
  },
  heroTop: { flexDirection: 'row', alignItems: 'center' },
  heroTitle: { flex: 1, color: '#fff4e6', fontSize: moderateScale(21), fontFamily: 'Lato-Bold', lineHeight: moderateScale(29) },
  search: {
    flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(20), backgroundColor: '#fff8ee',
    borderRadius: moderateScale(26), paddingHorizontal: scale(14), paddingVertical: verticalScale(1),
  },
  searchInput: {
    flex: 1, marginLeft: scale(8), paddingVertical: verticalScale(10), fontSize: moderateScale(14.5),
    fontFamily: 'Lato-Bold', color: MAROON,
  },
  badges: { flexDirection: 'row', marginTop: verticalScale(20) },
  badge: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: scale(3) },
  badgeTxt: { flexShrink: 1, marginLeft: scale(5), color: '#fff4e6', fontSize: moderateScale(11.5), fontFamily: 'Lato-Bold' },
  myPujas: {
    flexDirection: 'row', alignItems: 'center', marginLeft: scale(10),
    paddingHorizontal: scale(11), paddingVertical: verticalScale(6), borderRadius: moderateScale(18),
    borderWidth: 1, borderColor: 'rgba(242,196,109,0.45)',
  },
  myPujasTxt: { marginLeft: scale(5), color: GOLD, fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5) },

  title: {
    marginTop: verticalScale(4), marginBottom: verticalScale(16), marginHorizontal: scale(20), textAlign: 'center',
    color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(20), lineHeight: moderateScale(27),
  },
  titleLight: { color: '#fff4e6' },
  citiesGap: { height: verticalScale(24) },

  filters: { paddingHorizontal: scale(20), paddingTop: verticalScale(30), paddingBottom: verticalScale(4) },
  filter: {
    flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: 'rgba(89,42,25,0.2)', borderRadius: moderateScale(20),
    backgroundColor: '#fff', paddingHorizontal: scale(14), paddingVertical: verticalScale(8), marginRight: scale(10),
  },
  filterOn: { backgroundColor: MAROON, borderColor: MAROON },
  filterTxt: { marginLeft: scale(5), color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
  filterTxtOn: { color: '#fff4e6' },

  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', paddingHorizontal: scale(20), marginTop: verticalScale(20) },
  tile: {
    width: '47.3%', marginBottom: verticalScale(20), backgroundColor: '#fff', borderRadius: moderateScale(16), overflow: 'hidden',
    shadowColor: '#592a19', shadowOpacity: 0.1, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 2,
  },
  tileImg: { width: '100%' },
  tileBlank: { backgroundColor: MAROON, alignItems: 'center', justifyContent: 'center' },
  tileBody: { paddingHorizontal: scale(12), paddingTop: verticalScale(11), paddingBottom: verticalScale(14) },
  tileName: { color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5), lineHeight: moderateScale(19) },
  tileAlt: { marginTop: verticalScale(3), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(12) },
  tileFoot: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(9) },
  tileHours: { marginLeft: scale(4), flexShrink: 1, color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(11.5) },
  otherTile: {
    alignItems: 'center', justifyContent: 'center', minHeight: verticalScale(180), backgroundColor: '#fbf1e4',
    borderWidth: 1.5, borderStyle: 'dashed', borderColor: 'rgba(89,42,25,0.3)', shadowOpacity: 0, elevation: 0,
  },
  otherPlus: {
    width: moderateScale(52), height: moderateScale(52), borderRadius: moderateScale(26), backgroundColor: '#fff',
    alignItems: 'center', justifyContent: 'center',
  },
  otherTxt: { marginTop: verticalScale(8), paddingHorizontal: scale(10), color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(14), textAlign: 'center' },
  showAll: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', alignSelf: 'center', marginTop: verticalScale(4), marginBottom: verticalScale(8), paddingVertical: verticalScale(10), paddingHorizontal: scale(22), borderRadius: moderateScale(22), borderWidth: 1.5, borderColor: COLORS.AstroMaroon, backgroundColor: '#fff' },
  showAllTxt: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(14), marginRight: scale(4) },
  emptyBox: { alignItems: 'center', paddingVertical: verticalScale(6) },
  emptyTxt: { color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(13.5), textAlign: 'center' },

  band: { marginTop: verticalScale(26), paddingVertical: verticalScale(8) },
  bandTint: { backgroundColor: '#f8ead9', paddingTop: verticalScale(22), paddingBottom: verticalScale(24) },
  bandDark: { backgroundColor: MAROON, paddingTop: verticalScale(28), paddingBottom: verticalScale(28) },
  hScroll: { paddingHorizontal: scale(20), paddingBottom: verticalScale(4) },
  hScrollTight: { paddingHorizontal: scale(20), marginTop: verticalScale(14) },

  step: {
    width: scale(190), marginRight: scale(12), backgroundColor: '#fff', borderRadius: moderateScale(16), overflow: 'hidden',
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  stepImg: { width: '100%', height: verticalScale(110) },
  stepBody: { padding: scale(12) },
  stepNum: {
    width: moderateScale(24), height: moderateScale(24), borderRadius: moderateScale(12), backgroundColor: GOLD,
    alignItems: 'center', justifyContent: 'center',
  },
  stepNumTxt: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },
  stepTitle: { marginTop: verticalScale(6), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5), lineHeight: moderateScale(19) },

  city: { width: scale(150), height: verticalScale(110), marginRight: scale(12), borderRadius: moderateScale(14), overflow: 'hidden' },
  cityImg: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  imgBlank: { backgroundColor: '#d8c2b5' },
  cityShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(40,14,6,0.35)' },
  cityName: { position: 'absolute', left: scale(10), bottom: verticalScale(8), color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(16) },

  trust: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: scale(10) },
  trustItem: { width: '50%', padding: scale(12), alignItems: 'center' },
  trustIcon: {
    width: moderateScale(46), height: moderateScale(46), borderRadius: moderateScale(23), backgroundColor: GOLD,
    alignItems: 'center', justifyContent: 'center',
  },
  trustTitle: { marginTop: verticalScale(8), color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(14), textAlign: 'center' },



  country: { width: scale(130), height: verticalScale(170), marginRight: scale(10), borderRadius: moderateScale(14), overflow: 'hidden' },
  countryImg: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  countryShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(30,10,4,0.4)' },
  countryBody: { position: 'absolute', left: scale(10), right: scale(10), bottom: verticalScale(10) },
  countryName: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(17) },
  countryPlace: { color: 'rgba(255,255,255,0.85)', fontFamily: 'Lato-Regular', fontSize: moderateScale(11) },

  faqs: { marginHorizontal: scale(14) },
  faq: { backgroundColor: '#fff', borderWidth: 1, borderColor: 'rgba(89,42,25,0.12)', borderRadius: moderateScale(12) },
  faqGap: { marginTop: verticalScale(10) },
  faqQ: { flexDirection: 'row', alignItems: 'center', padding: scale(12) },
  faqQTxt: { flex: 1, marginRight: scale(6), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  faqA: {
    paddingHorizontal: scale(12), paddingBottom: verticalScale(12), color: SOFT, fontFamily: 'Lato-Regular',
    fontSize: moderateScale(13.5), lineHeight: moderateScale(20),
  },

  cta: {
    marginTop: verticalScale(30), marginHorizontal: scale(20), padding: scale(20), borderRadius: moderateScale(18),
    backgroundColor: MAROON, alignItems: 'center',
  },
  ctaTitle: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(19), textAlign: 'center' },
  ctaBtn: {
    marginTop: verticalScale(14), backgroundColor: GOLD, borderRadius: moderateScale(26), paddingVertical: verticalScale(12),
    paddingHorizontal: scale(28), alignItems: 'center', alignSelf: 'stretch',
  },
  ctaBtnTxt: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(15.5) },

  creditsBtn: { alignSelf: 'center', marginTop: verticalScale(14), padding: scale(6) },
  creditsBtnTxt: { color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(11.5), textDecorationLine: 'underline' },
  credits: { marginHorizontal: scale(16), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(10.5), lineHeight: moderateScale(15), textAlign: 'center' },

  sheetBack: { flex: 1, backgroundColor: 'rgba(20,8,4,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: CREAM, borderTopLeftRadius: moderateScale(26), borderTopRightRadius: moderateScale(26), overflow: 'hidden' },
  sheetHero: { height: verticalScale(230) },
  sheetImg: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  sheetShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(40,12,4,0.45)' },
  sheetClose: {
    position: 'absolute', top: scale(14), right: scale(14), width: moderateScale(34), height: moderateScale(34), borderRadius: moderateScale(17),
    backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center',
  },
  sheetHeroBody: { position: 'absolute', left: scale(20), right: scale(20), bottom: verticalScale(18) },
  sheetTag: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', backgroundColor: GOLD,
    borderRadius: moderateScale(12), paddingHorizontal: scale(9), paddingVertical: verticalScale(3),
  },
  sheetTagTxt: { marginLeft: scale(4), color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(11.5) },
  sheetTitle: { marginTop: verticalScale(10), color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(23), lineHeight: moderateScale(29) },
  sheetPlace: { marginTop: verticalScale(3), color: 'rgba(255,244,230,0.85)', fontFamily: 'Lato-Regular', fontSize: moderateScale(12.5) },
  sheetBody: { paddingHorizontal: scale(22), paddingTop: verticalScale(20), paddingBottom: verticalScale(30) },
  sheetTxt: { color: '#4a3429', fontFamily: 'Lato-Regular', fontSize: moderateScale(14.5), lineHeight: moderateScale(21) },
  sheetDone: { flexDirection: 'row', alignItems: 'center' },
  sheetDoneTxt: { flex: 1, marginLeft: scale(10), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5), lineHeight: moderateScale(21) },
  sheetErr: { marginTop: verticalScale(8), color: '#c62828', fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
  sheetBtn: {
    flexDirection: 'row', marginTop: verticalScale(20), backgroundColor: MAROON, borderRadius: moderateScale(26),
    paddingVertical: verticalScale(14), alignItems: 'center', justifyContent: 'center',
  },
  sheetBtnTxt: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(15.5) },
  sheetBtnGap: { marginLeft: scale(8) },
});

export default PujaHome;
