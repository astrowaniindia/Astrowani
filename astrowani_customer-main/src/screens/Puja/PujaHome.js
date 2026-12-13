// The Pujas side of Home (the "Astrology | Pujas" switch in the top bar).
//
// The app's version of the website's book-pandit.html, in the same order:
//   hero with search and badges → category filters and puja cards → how it works (4 steps)
//   → cities (open now / coming soon) → why book with Astrowani → the comparison
//   → coming soon → online puja abroad → questions → book now.
// Nothing is paid here: our team calls back and the customer pays Pandit Ji after the
// puja. A city or country that is not open yet offers "Notify me" (POST /api/puja/waitlist).
import React, { useContext, useEffect, useMemo, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, TextInput, ScrollView, Image, Modal, ActivityIndicator,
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
import { CATEGORY_ICON, pujaName, pujaAltName, pujaShort, categoryName, hoursText, searchText, GOLD, CREAM } from './pujaHelpers';

const CATEGORIES = ['home', 'festival', 'shiva', 'hanuman', 'dosha', 'sanskar'];

const PujaHome = ({ navigation }) => {
  const { t, language } = useContext(LanguageContext);
  const [catalog, setCatalog] = useState(FALLBACK);
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [openFaq, setOpenFaq] = useState(0);
  const [notify, setNotify] = useState(null); // { kind, slug, name }
  const [credits, setCredits] = useState(false);

  useEffect(() => {
    let alive = true;
    getPujaCatalog().then((c) => { if (alive) setCatalog(c); });
    return () => { alive = false; };
  }, []);

  const pujas = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (catalog.pujas || []).filter((p) => (!cat || p.category === cat)
      && (!needle || searchText(p).includes(needle)));
  }, [catalog, cat, q]);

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
  const countries = catalog.countries || [];

  return (
    <View style={styles.page}>
      {/* ── hero ───────────────────────────────────────────────────────────── */}
      <View style={styles.hero}>
        <Text style={styles.heroTitle}>{t('puja.heroTitle')}</Text>
        <Text style={styles.heroLead}>{t('puja.heroLead')}</Text>
        <View style={styles.search}>
          <Icon name="search" size={moderateScale(22)} color={COLORS.AstroMaroon} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('puja.searchPlaceholder')}
            placeholderTextColor="rgba(89,42,25,0.7)"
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
          {['puja.badgePayAfter', 'puja.badgeLanguage', 'puja.badgeMuhurat'].map((k) => (
            <View key={k} style={styles.badge}>
              <Icon name="check" size={moderateScale(13)} color={GOLD} />
              <Text style={styles.badgeTxt}>{t(k)}</Text>
            </View>
          ))}
        </View>
        <TouchableOpacity style={styles.myPujas} activeOpacity={0.85} onPress={() => navigation.navigate('MyPujas')}>
          <Icon name="event-note" size={moderateScale(16)} color={GOLD} />
          <Text style={styles.myPujasTxt}>{t('puja.myPujas')}</Text>
          <Icon name="chevron-right" size={moderateScale(18)} color={GOLD} />
        </TouchableOpacity>
      </View>

      {/* ── pujas ──────────────────────────────────────────────────────────── */}
      <Eyebrow>{t('puja.eyebrowPopular')}</Eyebrow>
      <Title>{t('puja.choosePuja')}</Title>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
        {['', ...CATEGORIES].map((c) => {
          const on = cat === c;
          return (
            <TouchableOpacity key={c || 'all'} style={[styles.filter, on && styles.filterOn]} activeOpacity={0.85} onPress={() => setCat(c)}>
              <Text style={[styles.filterTxt, on && styles.filterTxtOn]}>{c ? categoryName(c, language) : t('puja.allPujas')}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <View style={styles.cards}>
        {pujas.map((p) => {
          const alt = pujaAltName(p, language);
          return (
            <TouchableOpacity key={p.slug} style={styles.card} activeOpacity={0.88} onPress={() => openPuja(p.slug)}>
              <View style={styles.om}>
                <MCIcon name={CATEGORY_ICON[p.category] || 'om'} size={moderateScale(26)} color={GOLD} />
              </View>
              <View style={styles.cardBody}>
                <Text style={styles.cardCat}>{categoryName(p.category, language)}</Text>
                <Text style={styles.cardTitle}>{pujaName(p, language)}</Text>
                {alt ? <Text style={styles.cardAlt}>{alt}</Text> : null}
                <Text style={styles.cardDesc}>{pujaShort(p.slug, language)}</Text>
                <View style={styles.cardFoot}>
                  <Text style={styles.cardHours}>{hoursText(p.hours, t)}</Text>
                  <Text style={styles.cardGo}>{t('puja.book')} →</Text>
                </View>
              </View>
            </TouchableOpacity>
          );
        })}
        {pujas.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyTxt}>{t('puja.noMatch')}</Text>
            <TouchableOpacity onPress={() => book({ pujaSlug: 'other' }, 'app_search_empty')}>
              <Text style={styles.link}>{t('puja.requestOther')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        <TouchableOpacity style={[styles.card, styles.otherCard]} activeOpacity={0.88} onPress={() => book({ pujaSlug: 'other' }, 'app_other_card')}>
          <View style={[styles.om, styles.omOther]}>
            <Icon name="add" size={moderateScale(26)} color={COLORS.AstroMaroon} />
          </View>
          <View style={styles.cardBody}>
            <Text style={styles.cardTitle}>{t('puja.otherPuja')}</Text>
            <Text style={styles.cardDesc}>{t('puja.otherPujaSub')}</Text>
            <View style={styles.cardFoot}>
              <Text style={styles.cardHours} />
              <Text style={styles.cardGo}>{t('puja.book')} →</Text>
            </View>
          </View>
        </TouchableOpacity>
      </View>

      {/* ── how it works ───────────────────────────────────────────────────── */}
      <Band tint>
        <Eyebrow>{t('puja.howTitle')}</Eyebrow>
        <Title>{t('puja.howSteps')}</Title>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
          {[1, 2, 3, 4].map((n) => (
            <View key={n} style={styles.step}>
              <Image source={STEP_PHOTOS[n - 1].image} style={styles.stepImg} resizeMode="cover" />
              <View style={styles.stepBody}>
                <Text style={styles.stepLabel}>{t('puja.stepN', { n })}</Text>
                <Text style={styles.stepTitle}>{t(`puja.step${n}Title`)}</Text>
                <Text style={styles.stepDesc}>{t(`puja.step${n}Desc`)}</Text>
              </View>
            </View>
          ))}
        </ScrollView>
      </Band>

      {/* ── cities ─────────────────────────────────────────────────────────── */}
      <Title>{t('puja.citiesTitle')}</Title>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
        {[...cities].sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0)).map((c) => (
          <TouchableOpacity key={c.slug} style={styles.city} activeOpacity={0.88} onPress={() => openCity(c)}>
            {CITY_PHOTOS[c.slug] ? <Image source={CITY_PHOTOS[c.slug].image} style={styles.cityImg} resizeMode="cover" /> : <View style={[styles.cityImg, styles.imgBlank]} />}
            <View style={styles.cityShade} />
            <View style={[styles.cityBadge, c.live && styles.cityBadgeLive]}>
              <Text style={[styles.cityBadgeTxt, c.live && styles.cityBadgeTxtLive]}>{c.live ? t('puja.openNow') : t('puja.comingSoonBadge')}</Text>
            </View>
            <Text style={styles.cityName}>{c.name}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* ── why book with Astrowani ────────────────────────────────────────── */}
      <Band dark>
        <Eyebrow light>{t('puja.whyEyebrow')}</Eyebrow>
        <Title light>{t('puja.whyTitle')}</Title>
        <View style={styles.trust}>
          {[
            ['verified-user', 'puja.trust1Title', 'puja.trust1Desc'],
            ['payments', 'puja.trust2Title', 'puja.trust2Desc'],
            ['translate', 'puja.trust3Title', 'puja.trust3Desc'],
            ['support-agent', 'puja.trust4Title', 'puja.trust4Desc'],
          ].map(([icon, a, b]) => (
            <View key={a} style={styles.trustItem}>
              <View style={styles.trustIcon}><Icon name={icon} size={moderateScale(22)} color={COLORS.AstroMaroon} /></View>
              <Text style={styles.trustTitle}>{t(a)}</Text>
              <Text style={styles.trustDesc}>{t(b)}</Text>
            </View>
          ))}
        </View>
      </Band>

      {/* ── the difference ─────────────────────────────────────────────────── */}
      <Eyebrow>{t('puja.diffEyebrow')}</Eyebrow>
      <Title>{t('puja.diffTitle')}</Title>
      <View style={styles.compare}>
        {[1, 2, 3, 4, 5].map((n) => (
          <View key={n} style={[styles.cmpRow, n > 1 && styles.cmpRowGap]}>
            <Text style={styles.cmpHead}>{t(`puja.cmp${n}`)}</Text>
            <View style={styles.cmpCols}>
              <View style={[styles.cmpCol, styles.cmpNo]}>
                <Text style={styles.cmpColLabel}>{t('puja.cmpYourself')}</Text>
                <Text style={styles.cmpNoTxt}>{t(`puja.cmp${n}No`)}</Text>
              </View>
              <View style={[styles.cmpCol, styles.cmpYes]}>
                <Text style={[styles.cmpColLabel, styles.cmpYesLabel]}>{t('puja.cmpAstrowani')}</Text>
                <Text style={styles.cmpYesTxt}>{t(`puja.cmp${n}Yes`)}</Text>
              </View>
            </View>
          </View>
        ))}
      </View>

      {/* ── coming soon ────────────────────────────────────────────────────── */}
      <Eyebrow>{t('puja.soonEyebrow')}</Eyebrow>
      <Title>{t('puja.comingSoonBadge')}</Title>
      <View style={styles.soonWrap}>
        {[['inventory-2', 'puja.soon1Title', 'puja.soon1Desc'], ['groups', 'puja.soon2Title', 'puja.soon2Desc']].map(([icon, a, b]) => (
          <View key={a} style={styles.soon}>
            <View style={styles.soonTop}>
              <Icon name={icon} size={moderateScale(22)} color={COLORS.AstroMaroon} />
              <View style={styles.soonBadge}><Text style={styles.soonBadgeTxt}>{t('puja.comingSoonBadge')}</Text></View>
            </View>
            <Text style={styles.soonTitle}>{t(a)}</Text>
            <Text style={styles.soonDesc}>{t(b)}</Text>
          </View>
        ))}
      </View>

      {/* ── abroad ─────────────────────────────────────────────────────────── */}
      <Band dark>
        <Eyebrow light>{t('puja.abroadEyebrow')}</Eyebrow>
        <Title light>{t('puja.abroadTitle')}</Title>
        <Text style={styles.abroadLead}>{t('puja.abroadLead')}</Text>
        <View style={styles.abroadPoints}>
          {['puja.abroad1', 'puja.abroad2', 'puja.abroad3'].map((k) => (
            <View key={k} style={styles.abroadPoint}>
              <Icon name="check-circle" size={moderateScale(15)} color={GOLD} />
              <Text style={styles.abroadPointTxt}>{t(k)}</Text>
            </View>
          ))}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScrollTight}>
          {countries.map((c) => (
            <TouchableOpacity key={c.slug} style={styles.country} activeOpacity={0.88} onPress={() => openCountry(c)}>
              {COUNTRY_PHOTOS[c.slug] ? <Image source={COUNTRY_PHOTOS[c.slug].image} style={styles.countryImg} resizeMode="cover" /> : <View style={[styles.countryImg, styles.imgBlank]} />}
              <View style={styles.countryShade} />
              <View style={styles.countryBody}>
                <Text style={styles.countryName}>{c.name}</Text>
                {COUNTRY_PHOTOS[c.slug] ? <Text style={styles.countryPlace}>{COUNTRY_PHOTOS[c.slug].place}</Text> : null}
                <Text style={styles.countryGo}>{c.live ? t('puja.openNow') : t('puja.comingSoonBadge')}</Text>
              </View>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </Band>

      {/* ── questions ──────────────────────────────────────────────────────── */}
      <Eyebrow>{t('puja.faqEyebrow')}</Eyebrow>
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
        <Text style={styles.ctaLead}>{t('puja.ctaLead')}</Text>
        <TouchableOpacity style={styles.ctaBtn} activeOpacity={0.85} onPress={() => book({}, 'app_home_cta')}>
          <Text style={styles.ctaBtnTxt}>{t('puja.ctaButton')}</Text>
        </TouchableOpacity>
        <Text style={styles.ctaNote}>{t('puja.ctaNote')}</Text>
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
const NotifySheet = ({ target, onClose, t }) => {
  const [state, setState] = useState('idle'); // idle | busy | done | error
  useEffect(() => { if (target) setState('idle'); }, [target]);
  if (!target) return null;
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
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.sheetBack} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity style={styles.sheet} activeOpacity={1}>
          <Text style={styles.sheetTitle}>{t('puja.soonIn', { place: target.name })}</Text>
          <Text style={styles.sheetTxt}>{state === 'done' ? t('puja.notifyDone', { place: target.name }) : t('puja.soonBody', { place: target.name })}</Text>
          {state === 'error' ? <Text style={styles.sheetErr}>{t('puja.errGeneric')}</Text> : null}
          {state === 'done' ? (
            <TouchableOpacity style={styles.ctaBtn} onPress={onClose}><Text style={styles.ctaBtnTxt}>{t('puja.close')}</Text></TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.ctaBtn} disabled={state === 'busy'} onPress={send}>
              {state === 'busy' ? <ActivityIndicator color={COLORS.AstroMaroon} /> : <Text style={styles.ctaBtnTxt}>{t('puja.notifyMe')}</Text>}
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
};

const Eyebrow = ({ children, light }) => <Text style={[styles.eyebrow, light && styles.eyebrowLight]}>{children}</Text>;
const Title = ({ children, light }) => <Text style={[styles.title, light && styles.titleLight]}>{children}</Text>;
const Band = ({ children, tint, dark }) => <View style={[styles.band, tint && styles.bandTint, dark && styles.bandDark]}>{children}</View>;

const MAROON = COLORS.AstroMaroon;
const INK = '#3a2318';
const SOFT = '#6b5a52';

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: CREAM, paddingBottom: verticalScale(30) },

  hero: {
    backgroundColor: MAROON, paddingHorizontal: scale(18), paddingTop: verticalScale(14), paddingBottom: verticalScale(22),
    borderBottomLeftRadius: moderateScale(26), borderBottomRightRadius: moderateScale(26),
  },
  heroTitle: { color: '#fff4e6', fontSize: moderateScale(24), fontFamily: 'Lato-Bold', textAlign: 'center', lineHeight: moderateScale(31) },
  heroLead: {
    marginTop: verticalScale(8), color: 'rgba(255,244,230,0.85)', fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular',
    textAlign: 'center', lineHeight: moderateScale(20),
  },
  search: {
    flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(16), backgroundColor: '#fff8ee',
    borderRadius: moderateScale(28), borderWidth: 2, borderColor: 'rgba(242,196,109,0.6)',
    paddingHorizontal: scale(14), paddingVertical: verticalScale(2),
  },
  searchInput: {
    flex: 1, marginLeft: scale(8), paddingVertical: verticalScale(10), fontSize: moderateScale(14.5),
    fontFamily: 'Lato-Bold', color: MAROON,
  },
  badges: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', marginTop: verticalScale(12) },
  badge: {
    flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: 'rgba(242,196,109,0.5)', borderRadius: moderateScale(14),
    paddingHorizontal: scale(9), paddingVertical: verticalScale(4), margin: scale(3),
  },
  badgeTxt: { marginLeft: scale(4), color: '#fff4e6', fontSize: moderateScale(11.5), fontFamily: 'Lato-Bold' },
  myPujas: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'center', marginTop: verticalScale(12),
    paddingHorizontal: scale(14), paddingVertical: verticalScale(7), borderRadius: moderateScale(20),
    backgroundColor: 'rgba(255,244,230,0.1)',
  },
  myPujasTxt: { marginHorizontal: scale(6), color: GOLD, fontFamily: 'Lato-Bold', fontSize: moderateScale(13.5) },

  eyebrow: {
    marginTop: verticalScale(22), textAlign: 'center', color: '#b07a2a', fontFamily: 'Lato-Bold',
    fontSize: moderateScale(11.5), letterSpacing: 1.5, textTransform: 'uppercase',
  },
  eyebrowLight: { color: GOLD, marginTop: 0 },
  title: {
    marginTop: verticalScale(4), marginBottom: verticalScale(12), marginHorizontal: scale(18), textAlign: 'center',
    color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(20), lineHeight: moderateScale(27),
  },
  titleLight: { color: '#fff4e6' },

  filters: { paddingHorizontal: scale(14), paddingBottom: verticalScale(6) },
  filter: {
    borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.25)', borderRadius: moderateScale(20), backgroundColor: '#fff',
    paddingHorizontal: scale(14), paddingVertical: verticalScale(7), marginRight: scale(8),
  },
  filterOn: { backgroundColor: MAROON, borderColor: MAROON },
  filterTxt: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
  filterTxtOn: { color: '#fff4e6' },

  cards: { paddingHorizontal: scale(14), marginTop: verticalScale(8) },
  card: {
    flexDirection: 'row', backgroundColor: '#fff', borderRadius: moderateScale(16), padding: scale(12),
    marginBottom: verticalScale(10), borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
    shadowColor: '#592a19', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 2,
  },
  otherCard: { borderStyle: 'dashed', borderColor: 'rgba(89,42,25,0.35)', shadowOpacity: 0, elevation: 0 },
  om: {
    width: moderateScale(54), height: moderateScale(54), borderRadius: moderateScale(14), backgroundColor: MAROON,
    alignItems: 'center', justifyContent: 'center', marginRight: scale(12),
  },
  omOther: { backgroundColor: '#fbeee0' },
  cardBody: { flex: 1 },
  cardCat: { color: '#b07a2a', fontFamily: 'Lato-Bold', fontSize: moderateScale(11), letterSpacing: 0.6, textTransform: 'uppercase' },
  cardTitle: { marginTop: verticalScale(2), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(16) },
  cardAlt: { color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(12.5) },
  cardDesc: { marginTop: verticalScale(4), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(13), lineHeight: moderateScale(18) },
  cardFoot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: verticalScale(8) },
  cardHours: { color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(12) },
  cardGo: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
  emptyBox: { alignItems: 'center', paddingVertical: verticalScale(14) },
  emptyTxt: { color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(13.5), textAlign: 'center' },
  link: { marginTop: verticalScale(6), color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(13.5), textDecorationLine: 'underline' },

  band: { marginTop: verticalScale(14), paddingVertical: verticalScale(4) },
  bandTint: { backgroundColor: '#f8ead9', paddingBottom: verticalScale(18) },
  bandDark: { backgroundColor: MAROON, paddingTop: verticalScale(22), paddingBottom: verticalScale(22) },
  hScroll: { paddingHorizontal: scale(14), paddingBottom: verticalScale(4) },
  hScrollTight: { paddingHorizontal: scale(14), marginTop: verticalScale(14) },

  step: {
    width: scale(250), marginRight: scale(12), backgroundColor: '#fff', borderRadius: moderateScale(16), overflow: 'hidden',
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  stepImg: { width: '100%', height: verticalScale(130) },
  stepBody: { padding: scale(12) },
  stepLabel: { color: '#b07a2a', fontFamily: 'Lato-Bold', fontSize: moderateScale(11.5), letterSpacing: 1, textTransform: 'uppercase' },
  stepTitle: { marginTop: verticalScale(2), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(16) },
  stepDesc: { marginTop: verticalScale(4), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(13), lineHeight: moderateScale(18) },

  city: { width: scale(150), height: verticalScale(110), marginRight: scale(10), borderRadius: moderateScale(14), overflow: 'hidden' },
  cityImg: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  imgBlank: { backgroundColor: '#d8c2b5' },
  cityShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(40,14,6,0.35)' },
  cityBadge: {
    position: 'absolute', top: scale(8), left: scale(8), backgroundColor: 'rgba(255,248,238,0.92)',
    borderRadius: moderateScale(10), paddingHorizontal: scale(7), paddingVertical: verticalScale(2),
  },
  cityBadgeLive: { backgroundColor: '#2e7d32' },
  cityBadgeTxt: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(10.5) },
  cityBadgeTxtLive: { color: '#fff' },
  cityName: { position: 'absolute', left: scale(10), bottom: verticalScale(8), color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(16) },

  trust: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: scale(10) },
  trustItem: { width: '50%', padding: scale(8), alignItems: 'center' },
  trustIcon: {
    width: moderateScale(46), height: moderateScale(46), borderRadius: moderateScale(23), backgroundColor: GOLD,
    alignItems: 'center', justifyContent: 'center',
  },
  trustTitle: { marginTop: verticalScale(8), color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(14), textAlign: 'center' },
  trustDesc: {
    marginTop: verticalScale(3), color: 'rgba(255,244,230,0.78)', fontFamily: 'Lato-Regular', fontSize: moderateScale(12.5),
    textAlign: 'center', lineHeight: moderateScale(17),
  },

  compare: { marginHorizontal: scale(14) },
  cmpRow: { backgroundColor: '#fff', borderRadius: moderateScale(14), padding: scale(12), borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)' },
  cmpRowGap: { marginTop: verticalScale(8) },
  cmpHead: { color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5), marginBottom: verticalScale(8) },
  cmpCols: { flexDirection: 'row' },
  cmpCol: { flex: 1, borderRadius: moderateScale(10), padding: scale(9) },
  cmpNo: { backgroundColor: '#f5efeb', marginRight: scale(6) },
  cmpYes: { backgroundColor: '#eaf5ea' },
  cmpColLabel: { color: SOFT, fontFamily: 'Lato-Bold', fontSize: moderateScale(10.5), textTransform: 'uppercase', letterSpacing: 0.5 },
  cmpYesLabel: { color: '#2e7d32' },
  cmpNoTxt: { marginTop: verticalScale(3), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(12.5), lineHeight: moderateScale(17) },
  cmpYesTxt: { marginTop: verticalScale(3), color: '#244d26', fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5), lineHeight: moderateScale(17) },

  soonWrap: { paddingHorizontal: scale(14) },
  soon: {
    backgroundColor: '#fff', borderRadius: moderateScale(14), padding: scale(14), marginBottom: verticalScale(10),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  soonTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  soonBadge: { backgroundColor: '#fbeee0', borderRadius: moderateScale(10), paddingHorizontal: scale(8), paddingVertical: verticalScale(2) },
  soonBadgeTxt: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(11) },
  soonTitle: { marginTop: verticalScale(8), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(15) },
  soonDesc: { marginTop: verticalScale(3), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(13), lineHeight: moderateScale(18) },

  abroadLead: {
    marginHorizontal: scale(18), textAlign: 'center', color: 'rgba(255,244,230,0.85)', fontFamily: 'Lato-Regular',
    fontSize: moderateScale(13.5), lineHeight: moderateScale(20),
  },
  abroadPoints: { marginTop: verticalScale(10), alignItems: 'center' },
  abroadPoint: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(4) },
  abroadPointTxt: { marginLeft: scale(6), color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
  country: { width: scale(130), height: verticalScale(170), marginRight: scale(10), borderRadius: moderateScale(14), overflow: 'hidden' },
  countryImg: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  countryShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(30,10,4,0.4)' },
  countryBody: { position: 'absolute', left: scale(10), right: scale(10), bottom: verticalScale(10) },
  countryName: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(17) },
  countryPlace: { color: 'rgba(255,255,255,0.85)', fontFamily: 'Lato-Regular', fontSize: moderateScale(11) },
  countryGo: { marginTop: verticalScale(4), color: GOLD, fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },

  faqs: { marginHorizontal: scale(14) },
  faq: { backgroundColor: '#fff', borderWidth: 1, borderColor: 'rgba(89,42,25,0.12)', borderRadius: moderateScale(12) },
  faqGap: { marginTop: verticalScale(8) },
  faqQ: { flexDirection: 'row', alignItems: 'center', padding: scale(12) },
  faqQTxt: { flex: 1, marginRight: scale(6), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  faqA: {
    paddingHorizontal: scale(12), paddingBottom: verticalScale(12), color: SOFT, fontFamily: 'Lato-Regular',
    fontSize: moderateScale(13.5), lineHeight: moderateScale(20),
  },

  cta: {
    marginTop: verticalScale(22), marginHorizontal: scale(14), padding: scale(18), borderRadius: moderateScale(18),
    backgroundColor: MAROON, alignItems: 'center',
  },
  ctaTitle: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(19), textAlign: 'center' },
  ctaLead: {
    marginTop: verticalScale(6), color: 'rgba(255,244,230,0.85)', fontFamily: 'Lato-Regular', fontSize: moderateScale(13.5),
    textAlign: 'center', lineHeight: moderateScale(19),
  },
  ctaBtn: {
    marginTop: verticalScale(14), backgroundColor: GOLD, borderRadius: moderateScale(26), paddingVertical: verticalScale(12),
    paddingHorizontal: scale(28), alignItems: 'center', alignSelf: 'stretch',
  },
  ctaBtnTxt: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(15.5) },
  ctaNote: { marginTop: verticalScale(8), color: 'rgba(255,244,230,0.75)', fontFamily: 'Lato-Regular', fontSize: moderateScale(12), textAlign: 'center' },

  creditsBtn: { alignSelf: 'center', marginTop: verticalScale(14), padding: scale(6) },
  creditsBtnTxt: { color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(11.5), textDecorationLine: 'underline' },
  credits: { marginHorizontal: scale(16), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(10.5), lineHeight: moderateScale(15), textAlign: 'center' },

  sheetBack: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: MAROON, borderTopLeftRadius: moderateScale(22), borderTopRightRadius: moderateScale(22),
    padding: scale(20), paddingBottom: verticalScale(30),
  },
  sheetTitle: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(18) },
  sheetTxt: { marginTop: verticalScale(6), color: 'rgba(255,244,230,0.85)', fontFamily: 'Lato-Regular', fontSize: moderateScale(14), lineHeight: moderateScale(20) },
  sheetErr: { marginTop: verticalScale(8), color: '#ffb4a8', fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
});

export default PujaHome;
