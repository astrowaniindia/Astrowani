// My Pujas: the customer's own puja booking requests, newest first. The app's version of
// the website's my-pujas.html, with the same three extras:
//   - "Share Astrowani, get a gift": the customer's code and link, and the friends who
//     booked with it (backend src/pujaReferrals.js);
//   - photos and video of the puja once our team shares them (src/pujaFeedback.js);
//   - 1 to 5 stars and a few words for a COMPLETED puja (rating again updates it).
//
// Read-only otherwise, on purpose. A customer can NEVER cancel a puja booking (owner's
// rule, 2026-12-13); only the team changes a booking, from the admin. To change or
// cancel one, the customer talks to our team (the Support link below).
import React, { useCallback, useContext, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator, RefreshControl,
  Image, Modal, TextInput, Linking, Share, Clipboard, Alert, ToastAndroid, Platform,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { LanguageContext } from '../../context/LanguageContext';
import { getPujaCatalog, listMyPujaBookings, getMyPujaReferrals, ratePujaBooking } from '../../api/PujaApi';
import { captureEvent } from '../../utils/Analytics';
import FALLBACK from './pujaCatalogFallback';
import { pujaName, prettyDate } from './pujaHelpers';

const STATUS_COLOR = {
  requested: '#b26a00',
  assigned: '#1565c0',
  confirmed: '#2e7d32',
  completed: '#2e7d32',
  cancelled: '#8a766c',
};

// Same labels and meaning as the website's REF_STATUS.
const REF_STATUS = {
  pending: ['puja.refPending', '#b26a00'],
  earned: ['puja.refEarned', '#2e7d32'],
  gift_sent: ['puja.refGiftSent', '#1565c0'],
  void: ['puja.refVoid', '#8a766c'],
};

// 3100 -> "3,100", 125000 -> "1,25,000" (Indian grouping, as the admin shows it).
// Done by hand: Intl number formatting is not dependable on every Android build.
function rupees(n) {
  const [whole, frac] = String(Math.round(Number(n) * 100) / 100).split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return (rest ? `${rest},${last3}` : last3) + (frac ? `.${frac}` : '');
}

function say(msg) {
  if (Platform.OS === 'android') ToastAndroid.show(msg, ToastAndroid.SHORT);
  else Alert.alert(msg);
}

// ── Share Astrowani, get a gift ─────────────────────────────────────────────────────
const ReferCard = ({ r, t }) => {
  if (!r || !r.code) return null;
  const text = t('puja.shareText', { link: r.link });
  const whatsapp = () => {
    captureEvent('puja_referral_share', { channel: 'whatsapp', surface: 'app' });
    Linking.openURL(`whatsapp://send?text=${encodeURIComponent(text)}`).catch(() => say(t('refer.whatsappNotInstalled')));
  };
  const share = async () => {
    captureEvent('puja_referral_share', { channel: 'system', surface: 'app' });
    try { await Share.share({ message: text }); } catch (_) { /* closed */ }
  };
  const copy = () => {
    Clipboard.setString(r.link);
    captureEvent('puja_referral_share', { channel: 'copy', surface: 'app' });
    say(t('puja.linkCopied'));
  };
  const list = r.referrals || [];
  return (
    <View style={styles.refCard}>
      <View style={styles.refHead}>
        <Icon name="card-giftcard" size={moderateScale(22)} color={COLORS.AstroMaroon} />
        <Text style={styles.refTitle}>{t('puja.refTitle')}</Text>
      </View>
      <Text style={styles.refText}>{t('puja.refText')}</Text>
      <View style={styles.refCode}>
        <Text style={styles.refCodeLabel}>{t('puja.yourCode')}</Text>
        <Text style={styles.refCodeVal} selectable>{r.code}</Text>
      </View>
      <View style={styles.refBtns}>
        <TouchableOpacity style={[styles.refBtn, styles.refBtnWa]} activeOpacity={0.85} onPress={whatsapp}>
          <Icon name="chat" size={moderateScale(16)} color="#fff" />
          <Text style={styles.refBtnWaTxt}>{t('puja.shareWhatsapp')}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.refBtn} activeOpacity={0.85} onPress={share} accessibilityLabel={t('puja.share')}>
          <Icon name="share" size={moderateScale(16)} color={COLORS.AstroMaroon} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.refBtn} activeOpacity={0.85} onPress={copy} accessibilityLabel={t('puja.copyLink')}>
          <Icon name="content-copy" size={moderateScale(16)} color={COLORS.AstroMaroon} />
        </TouchableOpacity>
      </View>
      {list.length ? (
        <>
          <Text style={styles.refSub}>{t('puja.refFriends')}</Text>
          {list.map((x) => {
            const [label, color] = REF_STATUS[x.status] || REF_STATUS.pending;
            return (
              <View key={x.id} style={styles.refRow}>
                <Text style={styles.refFriend} numberOfLines={1}>{x.friend || t('puja.aFriend')}</Text>
                <Text style={[styles.refStatus, { color }]}>{t(label)}</Text>
              </View>
            );
          })}
        </>
      ) : null}
    </View>
  );
};

// ── Photos and video of the puja ────────────────────────────────────────────────────
// The links are signed and expire in an hour; pulling to refresh gets fresh ones.
const Proof = ({ items, t, onOpenPhoto }) => {
  if (!items || !items.length) return null;
  return (
    <View style={styles.proof}>
      <Text style={styles.blockTitle}>{t('puja.proofTitle')}</Text>
      <View style={styles.proofGrid}>
        {items.map((x) => (x.kind === 'video' ? (
          <TouchableOpacity key={x.id || x.url} style={[styles.proofItem, styles.proofVideo]} activeOpacity={0.85}
            onPress={() => { captureEvent('puja_proof_opened', { kind: 'video', surface: 'app' }); Linking.openURL(x.url).catch(() => say(t('puja.errGeneric'))); }}>
            <Icon name="play-circle-filled" size={moderateScale(34)} color="#fff" />
            <Text style={styles.proofVideoTxt}>{t('puja.playVideo')}</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity key={x.id || x.url} activeOpacity={0.85} onPress={() => { captureEvent('puja_proof_opened', { kind: 'photo', surface: 'app' }); onOpenPhoto(x.url); }}>
            <Image source={{ uri: x.url }} style={styles.proofItem} resizeMode="cover" accessibilityLabel={t('puja.proofPhoto')} />
          </TouchableOpacity>
        )))}
      </View>
    </View>
  );
};

// ── Rate a completed puja ───────────────────────────────────────────────────────────
const RateBox = ({ booking, t, onSaved }) => {
  const r = booking.review;
  const [editing, setEditing] = useState(!r);
  const [rating, setRating] = useState(r ? r.rating : 0);
  const [comment, setComment] = useState(r && r.comment ? r.comment : '');
  const [busy, setBusy] = useState(false);

  if (r && !editing) {
    return (
      <View style={styles.rate}>
        <View style={styles.rateDoneRow}>
          <Text style={styles.rateLabel}>{t('puja.yourRating')}</Text>
          <Text style={styles.stars}>{'★★★★★'.slice(0, r.rating)}{'☆☆☆☆☆'.slice(0, 5 - r.rating)}</Text>
          <TouchableOpacity onPress={() => setEditing(true)}>
            <Text style={styles.link}>{t('puja.change')}</Text>
          </TouchableOpacity>
        </View>
        {r.comment ? <Text style={styles.rateComment}>{r.comment}</Text> : null}
      </View>
    );
  }

  const submit = async () => {
    if (!rating) { say(t('puja.errStars')); return; }
    setBusy(true);
    try {
      const saved = await ratePujaBooking(booking.id, { rating, comment: comment.trim() });
      captureEvent('puja_rated', { rating, surface: 'app' });
      setEditing(false);
      onSaved(booking.id, saved || { rating, comment: comment.trim() || null });
      say(t('puja.thanksRating'));
    } catch (err) {
      say(err?.message || t('puja.errGeneric'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.rate}>
      <Text style={styles.rateLabel}>{t('puja.howWasIt')}</Text>
      <View style={styles.starPick}>
        {[1, 2, 3, 4, 5].map((n) => (
          <TouchableOpacity key={n} onPress={() => setRating(n)} accessibilityRole="radio"
            accessibilityState={{ checked: n === rating }} accessibilityLabel={`${n}`} hitSlop={6}>
            <Icon name={n <= rating ? 'star' : 'star-border'} size={moderateScale(32)} color="#e0a100" />
          </TouchableOpacity>
        ))}
      </View>
      <TextInput
        value={comment}
        onChangeText={setComment}
        style={styles.rateInput}
        placeholder={t('puja.ratePlaceholder')}
        placeholderTextColor="#a8978f"
        maxLength={600}
        multiline
      />
      <TouchableOpacity style={[styles.btn, styles.rateBtn, busy && styles.btnBusy]} disabled={busy} onPress={submit}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnTxt}>{t('puja.submitRating')}</Text>}
      </TouchableOpacity>
    </View>
  );
};

const MyPujas = ({ navigation }) => {
  const { t, language } = useContext(LanguageContext);
  const [catalog, setCatalog] = useState(FALLBACK);
  const [rows, setRows] = useState(null);
  const [refer, setRefer] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [photo, setPhoto] = useState(null);

  const load = useCallback(async () => {
    // The referral card must never take the bookings down with it (it never throws).
    const referP = getMyPujaReferrals();
    try {
      const [c, list] = await Promise.all([getPujaCatalog(), listMyPujaBookings()]);
      setCatalog(c);
      setRows(list);
      captureEvent('my_pujas_viewed', { bookings: (list || []).length, with_photos: (list || []).filter((b) => (b.proof || []).length).length, to_rate: (list || []).filter((b) => b.status === 'completed' && !b.review).length, surface: 'app' });
      setError('');
    } catch (err) {
      setError(err?.message || t('puja.errGeneric'));
      setRows((prev) => prev || []);
    }
    setRefer(await referP);
  }, [t]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const onRated = (id, review) => {
    setRows((prev) => (prev || []).map((b) => (b.id === id ? { ...b, review } : b)));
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
          <View style={styles.line}><Icon name="currency-rupee" size={moderateScale(15)} color={COLORS.AstroMaroon} /><Text style={styles.lineTxt}>{t('puja.agreedPrice', { price: rupees(b.final_price) })}</Text></View>
        ) : null}
        {b.status === 'requested' ? <Text style={styles.hint}>{t('puja.requestedHint')}</Text> : null}
        <Proof items={b.proof} t={t} onOpenPhoto={setPhoto} />
        {b.status === 'completed' ? <RateBox key={`${b.id}:${b.review ? b.review.rating : 0}`} booking={b} t={t} onSaved={onRated} /> : null}
      </View>
    );
  };

  if (rows === null) {
    return <View style={styles.center}><ActivityIndicator color={COLORS.AstroMaroon} size="large" /></View>;
  }

  return (
    <>
      <FlatList
        style={styles.page}
        contentContainerStyle={styles.list}
        data={rows}
        keyExtractor={(b) => b.id}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[COLORS.AstroMaroon]} />}
        ListHeaderComponent={(
          <>
            {error ? <Text style={styles.err}>{error}</Text> : null}
            <ReferCard r={refer} t={t} />
            {rows.length ? (
              <TouchableOpacity style={[styles.btn, styles.topBtn]} onPress={() => navigation.navigate('PujaBooking')}>
                <Text style={styles.btnTxt}>{t('puja.bookAnother')}</Text>
              </TouchableOpacity>
            ) : null}
          </>
        )}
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
      <Modal visible={!!photo} transparent animationType="fade" onRequestClose={() => setPhoto(null)}>
        <View style={styles.viewer}>
          {photo ? <Image source={{ uri: photo }} style={styles.viewerImg} resizeMode="contain" /> : null}
          <TouchableOpacity style={styles.viewerClose} onPress={() => setPhoto(null)} accessibilityLabel={t('puja.close')}>
            <Icon name="close" size={moderateScale(28)} color="#fff" />
          </TouchableOpacity>
        </View>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.AstroSoftOrange },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.AstroSoftOrange },
  list: { flexGrow: 1, padding: scale(14), paddingBottom: verticalScale(30) },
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
  empty: { alignItems: 'center', paddingTop: verticalScale(30) },
  emptyTitle: { marginTop: verticalScale(10), fontSize: moderateScale(15), fontFamily: 'Lato-Bold', color: '#5b4a42', textAlign: 'center' },
  btn: {
    marginTop: verticalScale(14), backgroundColor: COLORS.AstroMaroon, borderRadius: moderateScale(22),
    paddingVertical: verticalScale(10), paddingHorizontal: scale(24), alignItems: 'center',
  },
  btnBusy: { opacity: 0.7 },
  btnTxt: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  topBtn: { marginTop: 0, marginBottom: verticalScale(12) },
  help: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: verticalScale(10) },
  helpTxt: { marginLeft: scale(6), color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(13), textDecorationLine: 'underline' },

  refCard: {
    backgroundColor: '#fff8ee', borderRadius: moderateScale(14), padding: scale(14), marginBottom: verticalScale(12),
    borderWidth: 1, borderColor: 'rgba(224,161,0,0.45)',
  },
  refHead: { flexDirection: 'row', alignItems: 'center' },
  refTitle: { marginLeft: scale(8), flex: 1, fontSize: moderateScale(16), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon },
  refText: { marginTop: verticalScale(6), fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: '#3a2318', lineHeight: moderateScale(19) },
  refCode: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: verticalScale(10),
    paddingHorizontal: scale(12), paddingVertical: verticalScale(8), borderRadius: moderateScale(10),
    borderWidth: 1, borderStyle: 'dashed', borderColor: COLORS.AstroMaroon, backgroundColor: '#fff',
  },
  refCodeLabel: { fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: '#7a6a62' },
  refCodeVal: { fontSize: moderateScale(17), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon, letterSpacing: 1.5 },
  refBtns: { flexDirection: 'row', marginTop: verticalScale(10) },
  refBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(20), paddingVertical: verticalScale(8), paddingHorizontal: scale(14), marginLeft: scale(8),
  },
  refBtnWa: { flex: 1, marginLeft: 0, backgroundColor: '#25a244', borderColor: '#25a244' },
  refBtnWaTxt: { marginLeft: scale(6), color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(13.5) },
  refSub: { marginTop: verticalScale(12), fontSize: moderateScale(13), fontFamily: 'Lato-Bold', color: '#3a2318' },
  refRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: verticalScale(6),
    paddingTop: verticalScale(6), borderTopWidth: 1, borderTopColor: 'rgba(89,42,25,0.08)',
  },
  refFriend: { flex: 1, marginRight: scale(8), fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: '#3a2318' },
  refStatus: { fontSize: moderateScale(12), fontFamily: 'Lato-Bold' },

  blockTitle: { fontSize: moderateScale(13.5), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon, marginBottom: verticalScale(6) },
  proof: { marginTop: verticalScale(12) },
  proofGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  proofItem: {
    width: moderateScale(92), height: moderateScale(92), borderRadius: moderateScale(10),
    marginRight: scale(8), marginBottom: verticalScale(8), backgroundColor: '#eee',
  },
  proofVideo: { backgroundColor: '#3a2318', alignItems: 'center', justifyContent: 'center' },
  proofVideoTxt: { marginTop: verticalScale(2), color: '#fff', fontSize: moderateScale(11), fontFamily: 'Lato-Bold' },

  rate: {
    marginTop: verticalScale(12), padding: scale(10), backgroundColor: '#fdf7f1', borderRadius: moderateScale(10),
  },
  rateDoneRow: { flexDirection: 'row', alignItems: 'center' },
  rateLabel: { fontSize: moderateScale(13.5), fontFamily: 'Lato-Bold', color: '#3a2318', marginRight: scale(8) },
  stars: { color: '#e0a100', fontSize: moderateScale(16), letterSpacing: 1, flex: 1 },
  link: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(13), textDecorationLine: 'underline' },
  rateComment: { marginTop: verticalScale(6), fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: '#5b4a42', lineHeight: moderateScale(18) },
  starPick: { flexDirection: 'row', marginTop: verticalScale(4) },
  rateInput: {
    marginTop: verticalScale(8), minHeight: verticalScale(60), borderWidth: 1, borderColor: 'rgba(89,42,25,0.2)',
    borderRadius: moderateScale(10), backgroundColor: '#fff', padding: scale(10), textAlignVertical: 'top',
    fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: '#3a2318',
  },
  rateBtn: { marginTop: verticalScale(10) },

  viewer: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center' },
  viewerImg: { width: '100%', height: '80%' },
  viewerClose: { position: 'absolute', top: verticalScale(40), right: scale(16), padding: scale(8) },
});

export default MyPujas;
