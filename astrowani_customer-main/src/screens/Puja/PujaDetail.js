// One puja's own page. Image first, words in layers (owner, 2026-12-14: "less text
// heavy, more visuals"):
//   photo gallery (swipe) → name + three quick facts → why it is done (3 icon points)
//   → about (one paragraph, the rest behind "Read more") → how it is done (timeline)
//   → what is included (chips) → reviews → questions (all collapsed) → Book button.
//
// The long words come from pujaDetails.js (GENERATED from the website's puja-content.js),
// the three "why" points from pujaWhy.js, the photos from pujaImages.js. Ratings come
// from GET /api/puja/reviews and the block stays hidden when there are none.
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Image, useWindowDimensions } from 'react-native';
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
import PUJA_IMAGES from './pujaPictures';
import FastImage from 'react-native-fast-image';
import PUJA_WHY from './pujaWhy';
import { CATEGORY_ICON, pujaName, pujaAltName, hoursText, pick, monthYear, GOLD, CREAM } from './pujaHelpers';

// The part of the photo the rounded sheet below covers.
const SHEET_OVERLAP = verticalScale(20);

export const stars = (n) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);

const MAROON = COLORS.AstroMaroon;
const INK = '#3a2318';
const SOFT = '#6b5a52';

const PujaDetail = ({ navigation, route }) => {
  const { t, language } = useContext(LanguageContext);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const slug = route?.params?.pujaSlug;
  const [catalog, setCatalog] = useState(FALLBACK);
  const [reviews, setReviews] = useState(null);
  const [openFaq, setOpenFaq] = useState(-1);
  const [more, setMore] = useState(false);
  const [photo, setPhoto] = useState(0);
  const galleryRef = useRef(null);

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
  const photos = PUJA_IMAGES[slug]?.photos || [];
  const why = PUJA_WHY[slug] || [];
  // Each photo is shown WHOLE, never cropped (owner, 2026-12-15: they were zoomed and
  // cut). The box is square, below the status bar, because most of the photos are
  // square; a wide one sits in the middle over a blurred copy of itself. The extra
  // SHEET_OVERLAP is the part the rounded sheet below covers.
  const photoTop = insets.top;
  const galleryH = photoTop + width + SHEET_OVERLAP;

  // People did not realise the photos swipe (owner, 2026-12-14). So: arrows on both
  // sides, a "1/3" count with a swipe icon, and a short peek of the next photo when
  // the page opens, which is the motion that says "this moves".
  useEffect(() => {
    if (photos.length < 2) return undefined;
    const a = setTimeout(() => galleryRef.current?.scrollTo({ x: width * 0.22, animated: true }), 700);
    const b = setTimeout(() => galleryRef.current?.scrollTo({ x: 0, animated: true }), 1300);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [photos.length, width]);
  const goPhoto = (i) => {
    const n = (i + photos.length) % photos.length;
    galleryRef.current?.scrollTo({ x: n * width, animated: true });
    setPhoto(n);
  };
  const liveCities = (catalog.cities || []).filter((c) => c.live).map((c) => c.name);

  const book = () => {
    captureEvent('puja_book_tap', { puja: slug, surface: 'app_puja_page' });
    navigation.navigate('PujaBooking', { pujaSlug: slug });
  };
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeScreen'));

  if (!puja || !d) {
    return (
      <View style={[styles.page, styles.center, { paddingTop: insets.top }]}>
        <Text style={styles.para}>{t('puja.pageMissing')}</Text>
        <TouchableOpacity style={[styles.bookBtn, styles.inlineBtn]} onPress={() => navigation.navigate('PujaBooking', {})}>
          <Text style={styles.bookTxt}>{t('puja.bookNow')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const otherName = pujaAltName(puja, language);
  const facts = [
    ['schedule', hoursText(puja.hours, t)],
    ['payments', t('puja.trustPayAfter')],
    ['verified', t('puja.trustVerified')],
  ];

  return (
    <View style={styles.page}>
      <ScrollView contentContainerStyle={{ paddingBottom: verticalScale(84) + insets.bottom }} showsVerticalScrollIndicator={false}>
        {/* ── gallery ──────────────────────────────────────────────────────── */}
        <View style={{ height: galleryH }}>
          {photos.length ? (
            <ScrollView
              ref={galleryRef}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={(e) => setPhoto(Math.round(e.nativeEvent.contentOffset.x / width))}>
              {photos.map((src, i) => (
                <View key={i} style={{ width, height: galleryH }}>
                  <Image source={src} style={StyleSheet.absoluteFill} resizeMode="cover" blurRadius={18} />
                  <View style={[StyleSheet.absoluteFill, styles.backdropDim]} />
                  <FastImage source={src} style={{ position: 'absolute', top: photoTop, left: 0, width, height: width }} resizeMode="contain" />
                </View>
              ))}
            </ScrollView>
          ) : (
            <View style={[styles.noPhoto, { height: galleryH }]}>
              <MCIcon name={CATEGORY_ICON[puja.category] || 'flower'} size={moderateScale(56)} color={GOLD} />
            </View>
          )}
          <View style={[styles.topShade, { height: insets.top + verticalScale(56) }]} pointerEvents="none" />
          {photos.length > 1 ? (
            <>
              <TouchableOpacity style={[styles.arrow, styles.arrowL, { top: photoTop + width / 2 }]} onPress={() => goPhoto(photo - 1)} hitSlop={8} accessibilityLabel={t('puja.prevPhoto')}>
                <Icon name="chevron-left" size={moderateScale(28)} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity style={[styles.arrow, styles.arrowR, { top: photoTop + width / 2 }]} onPress={() => goPhoto(photo + 1)} hitSlop={8} accessibilityLabel={t('puja.nextPhoto')}>
                <Icon name="chevron-right" size={moderateScale(28)} color="#fff" />
              </TouchableOpacity>
              <View style={styles.dots} pointerEvents="none">
                {photos.map((_, i) => <View key={i} style={[styles.dot, i === photo && styles.dotOn]} />)}
              </View>
              <View style={styles.count} pointerEvents="none">
                <MCIcon name="gesture-swipe-horizontal" size={moderateScale(15)} color="#fff" />
                <Text style={styles.countTxt}>{photo + 1}/{photos.length}</Text>
              </View>
            </>
          ) : null}
        </View>

        {/* ── name and quick facts ─────────────────────────────────────────── */}
        <View style={styles.sheet}>
          <Text style={styles.title}>{pujaName(puja, language)}</Text>
          {otherName ? <Text style={styles.alt}>{otherName}</Text> : null}
          {reviews && reviews.count ? (
            <Text style={styles.rating}>
              <Text style={styles.starTxt}>★</Text> {Number(reviews.average).toFixed(1)}
              <Text style={styles.ratingSoft}>  ·  {t(reviews.count === 1 ? 'puja.reviewsOne' : 'puja.reviewsMany', { n: reviews.count })}</Text>
            </Text>
          ) : null}

          <View style={styles.facts}>
            {facts.map(([icon, label]) => (
              <View key={icon} style={styles.fact}>
                <View style={styles.factIcon}><Icon name={icon} size={moderateScale(20)} color={MAROON} /></View>
                <Text style={styles.factTxt} numberOfLines={2}>{label}</Text>
              </View>
            ))}
          </View>
          {liveCities.length ? (
            <View style={styles.cityRow}>
              <Icon name="place" size={moderateScale(14)} color="#b07a2a" />
              <Text style={styles.cityTxt}>{liveCities.join(', ')}</Text>
            </View>
          ) : null}
        </View>

        {/* ── why it is done ───────────────────────────────────────────────── */}
        {why.length ? (
          <Block title={t('puja.whyDoneTitle')}>
            {why.map((w, i) => (
              <View key={i} style={[styles.whyRow, i ? styles.whyGap : null]}>
                <View style={styles.whyIcon}><MCIcon name={w.icon} size={moderateScale(20)} color={GOLD} /></View>
                <Text style={styles.whyTxt}>{L(w.text)}</Text>
              </View>
            ))}
          </Block>
        ) : null}

        {/* ── about ────────────────────────────────────────────────────────── */}
        <Block title={t('puja.aboutTitle', { name: pujaName(puja, language) })}>
          {(more ? d.about : d.about.slice(0, 1)).map((p, i) => (
            <Text key={i} style={[styles.para, i ? styles.paraGap : null]}>{L(p)}</Text>
          ))}
          {d.about.length > 1 ? (
            <TouchableOpacity onPress={() => setMore((v) => !v)} hitSlop={8}>
              <Text style={styles.more}>{more ? t('profile.readLess') : t('home.readMore')}</Text>
            </TouchableOpacity>
          ) : null}
        </Block>

        {/* ── how it is done ───────────────────────────────────────────────── */}
        <Block title={t('puja.vidhiTitle')}>
          {d.vidhi.map((v, i) => (
            <View key={i} style={styles.stepRow}>
              <View style={styles.stepRail}>
                <View style={styles.stepDot}><Text style={styles.stepNum}>{i + 1}</Text></View>
                {i < d.vidhi.length - 1 ? <View style={styles.stepLine} /> : null}
              </View>
              <Text style={styles.stepTxt}>{L(v)}</Text>
            </View>
          ))}
        </Block>

        {/* ── included ─────────────────────────────────────────────────────── */}
        <Block title={t('puja.includesTitle')}>
          <View style={styles.chips}>
            {d.includes.map((x, i) => (
              <View key={i} style={styles.chip}>
                <Icon name="check" size={moderateScale(14)} color="#2e7d32" />
                <Text style={styles.chipTxt}>{L(x)}</Text>
              </View>
            ))}
          </View>
        </Block>

        {/* ── reviews ──────────────────────────────────────────────────────── */}
        {reviews && reviews.count ? (
          <Block title={t('puja.reviewsTitle', { name: pujaName(puja, language) })}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {reviews.reviews.map((r, i) => (
                <View key={i} style={styles.review}>
                  <Text style={styles.starTxt}>{stars(r.rating)}</Text>
                  {r.comment ? <Text style={styles.reviewTxt} numberOfLines={4}>“{r.comment}”</Text> : null}
                  <Text style={styles.reviewBy} numberOfLines={1}>
                    {r.name || t('puja.aCustomer')}{r.city ? `, ${r.city}` : ''} · {monthYear(r.date, language)}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </Block>
        ) : null}

        {/* ── questions ────────────────────────────────────────────────────── */}
        <Block title={t('puja.faqTitle')}>
          {d.faqs.map((f, i) => {
            const open = openFaq === i;
            return (
              <View key={i} style={[styles.faq, i ? styles.faqGap : null]}>
                <TouchableOpacity style={styles.faqQ} activeOpacity={0.8} onPress={() => setOpenFaq(open ? -1 : i)}>
                  <Text style={styles.faqQTxt}>{L(f.q)}</Text>
                  <Icon name={open ? 'expand-less' : 'expand-more'} size={moderateScale(22)} color={MAROON} />
                </TouchableOpacity>
                {open ? <Text style={styles.faqA}>{L(f.a)}</Text> : null}
              </View>
            );
          })}
        </Block>
      </ScrollView>

      {/* Pinned, so the way back stays on screen however far the page is scrolled. */}
      <TouchableOpacity style={[styles.backBtn, { top: insets.top + verticalScale(8) }]} onPress={back} hitSlop={10} accessibilityLabel={t('common.back')}>
        <Icon name="arrow-back" size={moderateScale(22)} color="#fff" />
      </TouchableOpacity>

      <View style={[styles.bar, { paddingBottom: verticalScale(10) + insets.bottom }]}>
        <TouchableOpacity style={styles.bookBtn} activeOpacity={0.85} onPress={book}>
          <Text style={styles.bookTxt} numberOfLines={1}>{t('puja.bookThis', { name: pujaName(puja, language) })}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const Block = ({ title, children }) => (
  <View style={styles.block}>
    <Text style={styles.blockTitle}>{title}</Text>
    {children}
  </View>
);

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: CREAM },
  center: { alignItems: 'center', justifyContent: 'center', padding: scale(20) },

  noPhoto: { backgroundColor: MAROON, alignItems: 'center', justifyContent: 'center' },
  backdropDim: { backgroundColor: 'rgba(40,16,8,0.35)' },
  topShade: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: 'rgba(0,0,0,0.18)' },
  backBtn: {
    position: 'absolute', left: scale(14), width: moderateScale(38), height: moderateScale(38), borderRadius: moderateScale(19),
    backgroundColor: 'rgba(0,0,0,0.38)', alignItems: 'center', justifyContent: 'center',
  },
  arrow: {
    position: 'absolute', marginTop: -moderateScale(20), width: moderateScale(40), height: moderateScale(40), borderRadius: moderateScale(20),
    backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center',
  },
  arrowL: { left: scale(10) },
  arrowR: { right: scale(10) },
  count: {
    position: 'absolute', right: scale(12), bottom: verticalScale(30), flexDirection: 'row', alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: moderateScale(14), paddingHorizontal: scale(9), paddingVertical: verticalScale(3),
  },
  countTxt: { marginLeft: scale(4), color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },
  dots: { position: 'absolute', bottom: verticalScale(30), left: 0, right: 0, flexDirection: 'row', justifyContent: 'center' },
  dot: { width: moderateScale(7), height: moderateScale(7), borderRadius: moderateScale(4), backgroundColor: 'rgba(255,255,255,0.55)', marginHorizontal: scale(3) },
  dotOn: { width: moderateScale(18), backgroundColor: '#fff' },

  sheet: {
    marginTop: -SHEET_OVERLAP, backgroundColor: CREAM, borderTopLeftRadius: moderateScale(24), borderTopRightRadius: moderateScale(24),
    paddingHorizontal: scale(18), paddingTop: verticalScale(18),
  },
  title: { color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(24), lineHeight: moderateScale(30) },
  alt: { marginTop: verticalScale(2), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(14) },
  rating: { marginTop: verticalScale(6), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  ratingSoft: { color: SOFT, fontFamily: 'Lato-Regular' },
  starTxt: { color: '#e0a100', fontSize: moderateScale(15), letterSpacing: 1 },

  facts: { flexDirection: 'row', marginTop: verticalScale(16) },
  fact: { flex: 1, alignItems: 'center', paddingHorizontal: scale(4) },
  factIcon: {
    width: moderateScale(42), height: moderateScale(42), borderRadius: moderateScale(21), backgroundColor: '#f6e3c6',
    alignItems: 'center', justifyContent: 'center',
  },
  factTxt: { marginTop: verticalScale(6), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(12), textAlign: 'center', lineHeight: moderateScale(16) },
  cityRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: verticalScale(12) },
  cityTxt: { marginLeft: scale(4), color: '#b07a2a', fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5) },

  block: { marginTop: verticalScale(22), paddingHorizontal: scale(18) },
  blockTitle: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(18), marginBottom: verticalScale(12) },

  whyRow: { flexDirection: 'row', alignItems: 'center' },
  whyGap: { marginTop: verticalScale(12) },
  whyIcon: {
    width: moderateScale(40), height: moderateScale(40), borderRadius: moderateScale(12), backgroundColor: MAROON,
    alignItems: 'center', justifyContent: 'center', marginRight: scale(12),
  },
  whyTxt: { flex: 1, color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5), lineHeight: moderateScale(20) },

  para: { color: '#4a3429', fontFamily: 'Lato-Regular', fontSize: moderateScale(14), lineHeight: moderateScale(21) },
  paraGap: { marginTop: verticalScale(8) },
  more: { marginTop: verticalScale(6), color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(13.5) },

  stepRow: { flexDirection: 'row' },
  stepRail: { alignItems: 'center', marginRight: scale(12) },
  stepDot: {
    width: moderateScale(26), height: moderateScale(26), borderRadius: moderateScale(13), backgroundColor: GOLD,
    alignItems: 'center', justifyContent: 'center',
  },
  stepNum: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5) },
  stepLine: { flex: 1, width: 2, backgroundColor: 'rgba(176,122,42,0.35)', marginVertical: verticalScale(2) },
  stepTxt: { flex: 1, paddingBottom: verticalScale(14), paddingTop: verticalScale(3), color: INK, fontFamily: 'Lato-Regular', fontSize: moderateScale(14), lineHeight: moderateScale(20) },

  chips: { flexDirection: 'row', flexWrap: 'wrap' },
  chip: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderWidth: 1, borderColor: 'rgba(89,42,25,0.12)',
    borderRadius: moderateScale(18), paddingHorizontal: scale(11), paddingVertical: verticalScale(6),
    marginRight: scale(7), marginBottom: verticalScale(7),
  },
  chipTxt: { marginLeft: scale(4), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5) },

  review: {
    width: scale(240), marginRight: scale(10), padding: scale(12), backgroundColor: '#fff', borderRadius: moderateScale(14),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)',
  },
  reviewTxt: { marginTop: verticalScale(4), color: INK, fontFamily: 'Lato-Regular', fontSize: moderateScale(13.5), lineHeight: moderateScale(19) },
  reviewBy: { marginTop: verticalScale(6), color: SOFT, fontFamily: 'Lato-Bold', fontSize: moderateScale(12) },

  faq: { backgroundColor: '#fff', borderWidth: 1, borderColor: 'rgba(89,42,25,0.1)', borderRadius: moderateScale(12) },
  faqGap: { marginTop: verticalScale(8) },
  faqQ: { flexDirection: 'row', alignItems: 'center', padding: scale(12) },
  faqQTxt: { flex: 1, marginRight: scale(6), color: INK, fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  faqA: { paddingHorizontal: scale(12), paddingBottom: verticalScale(12), color: SOFT, fontFamily: 'Lato-Regular', fontSize: moderateScale(13.5), lineHeight: moderateScale(20) },

  bar: {
    position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: scale(16), paddingTop: verticalScale(10),
    backgroundColor: CREAM, borderTopWidth: 1, borderTopColor: 'rgba(89,42,25,0.1)',
  },
  bookBtn: { backgroundColor: MAROON, borderRadius: moderateScale(26), paddingVertical: verticalScale(13), paddingHorizontal: scale(16), alignItems: 'center' },
  inlineBtn: { marginTop: verticalScale(14), paddingHorizontal: scale(24) },
  bookTxt: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(15.5) },
});

export default PujaDetail;
