import React, {useState, useRef, useCallback} from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  Alert,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  TouchableWithoutFeedback,
  InputAccessoryView,
  Image,
  ScrollView,
  Animated,
  Easing,
} from 'react-native';
import RazorpayCheckout from 'react-native-razorpay';
import SwipeToConfirm from '../../../components/SwipeToConfirm';
import { describeRazorpayError } from '../../../utils/razorpayError';
import { showStatusPopup } from '../../../components/StatusPopup';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import FontAwesome5 from 'react-native-vector-icons/FontAwesome5';
import {moderateScale, scale, verticalScale} from '../../../utils/Scaling';
import { COLORS } from '../../../Theme/Colors';
import { LanguageContext } from '../../../context/LanguageContext';
import { SOCKET_URL } from '../../../config/api';
import { captureEvent, openPaymentSheet } from '../../../utils/Analytics';
import { razorpayPrefill } from '../../../utils/customerIdentity';

// Real card/wallet network marks only -- FontAwesome5's bundled Brands font has
// genuine Visa/Google Pay glyphs (single-color simplified renditions, not the full
// official multi-color logo artwork, but the standard way apps show "these payment
// methods are accepted"). UPI has no logo asset anywhere in this project or any
// bundled font, so it is the plain word "UPI" -- a label, not a fabricated logo.
//
// Paytm and PhonePe replaced Mastercard and American Express (owner, 2026-10-17):
// they are what customers here actually pay with, and Amex in particular is barely
// used in India. Neither has a glyph in FontAwesome5's Brands font, so both are
// real logo artwork shipped as assets (kind: 'image') at three densities.
// The PhonePe asset is the roundel ALONE, deliberately: the full lockup puts the
// "PhonePe" wordmark under the mark, and inside a 48dp circle that text renders as
// unreadable mush. Its white background is left in rather than keyed out -- the
// badge behind it is exactly #fff, and keying white out of an anti-aliased logo
// leaves a visible fringe around the curve. The Paytm asset is the app tile with
// its corners rounded (22%, the platform app-icon radius): rendered square it read
// as a hard box sitting inside a row of circles, which looked like a broken image
// rather than a logo.
const TRUST_BADGES = [
  { key: 'visa', kind: 'icon', name: 'cc-visa', color: '#1A1F71' },
  { key: 'paytm', kind: 'image', source: require('../../../assets/images/paytm.png') },
  // Owner-supplied Google Pay artwork (2026-10-26), replacing FontAwesome5's
  // single-colour 'google-pay' glyph. THE MARK ONLY: the supplied lockup carries the
  // "Google Pay" wordmark on a second line, cut at the blank band between them
  // (source rows 299-326, measured). Near-square at 1.12:1, so it uses the same
  // 22x22 slot as Paytm and PhonePe rather than UPI's wide one. White background
  // left in, like PhonePe -- the badge behind it is exactly #fff and keying white
  // out of anti-aliased artwork leaves a fringe.
  { key: 'gpay', kind: 'image', source: require('../../../assets/images/gpay.png') },
  { key: 'phonepe', kind: 'image', source: require('../../../assets/images/phonepe.png') },
  { key: 'paypal', kind: 'icon', name: 'cc-paypal', color: '#003087' },
  // The official NPCI mark (owner-supplied, 2026-10-26), replacing the plain word
  // "UPI" that stood in while this project had no UPI artwork at all.
  //
  // The MARK ONLY -- the supplied lockup carries "UNIFIED PAYMENTS INTERFACE" on a
  // second line, and that line is dropped deliberately. Same reasoning as PhonePe
  // above: inside a 48dp circle it is sub-pixel, so it renders as a grey smear that
  // makes the logo look damaged rather than detailed. Cut at the blank band between
  // the two (source rows 253-288), so nothing of the mark itself is clipped.
  //
  // It is also the one badge that is WIDE -- 3.79:1 after trimming, against the
  // square tiles Paytm and PhonePe use. At the shared 22x22 it would come out 22
  // wide and 6 tall, so it gets its own style below. Nothing else needs one.
  { key: 'upi', kind: 'image', wide: true, source: require('../../../assets/images/upi.png') },
  // Trailing "+ more" -- Razorpay's own checkout sheet supports netbanking,
  // wallets and every major bank beyond what fits in six small circles here;
  // this says so honestly without naming a specific count we cannot guarantee.
  { key: 'more', kind: 'more' },
];

// Auspicious "ending in 1" amounts (shagun-style -- ₹51, ₹101, ₹501... is the
// culturally familiar gifting pattern), replacing the plain round numbers.
const presetAmounts = [51, 101, 251, 501, 1001, 2001];

const EDGE_FADE_W = scale(28);

// Stepped opacity bands approximating a left-to-right fade, each the page's own
// background colour (#F8F9FA) at increasing opacity. Plain Views rather than an
// SVG gradient: an absolutely-positioned (top:0/bottom:0, no explicit height)
// parent is exactly the case where react-native-svg's percentage-height canvas
// has historically failed to resolve, rendering nothing -- a flat View's height
// stretches reliably in that same layout, with no such edge case.
const FADE_BANDS = [0.08, 0.22, 0.4, 0.62, 0.85, 1];

/**
 * A soft right-edge fade over a horizontally-scrollable row, so the last chip
 * being cut off at the screen edge reads as "swipe for more" rather than as a
 * rendering glitch.
 */
function EdgeFade() {
  const bandW = EDGE_FADE_W / FADE_BANDS.length;
  return (
    <View pointerEvents="none" style={styles.edgeFade}>
      {FADE_BANDS.map((o, i) => (
        <View
          // eslint-disable-next-line react/no-array-index-key
          key={i}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: i * bandW,
            width: bandW + 1, // +1 so adjacent bands overlap, no hairline gaps
            backgroundColor: '#F8F9FA',
            opacity: o,
          }}
        />
      ))}
    </View>
  );
}

// Tapping a Diwali pack should feel like something just landed. Built on RN's own
// Animated with useNativeDriver, so it is pure JS -- no Lottie, no confetti library, no
// native dependency, and therefore shippable over OTA like the rest of this screen.
//
// WHAT IT SAYS MATTERS AS MUCH AS HOW IT LOOKS: nothing has been paid yet, so it
// celebrates UNLOCKING the pack and states the exchange ("Pay 75 -> get 100"). Wording
// like "added to your wallet" would be a lie until Razorpay confirms, and the wallet
// balance above it would visibly disagree.
const SPARK_COLORS = ['#F5C542', '#E8743B', '#1E7A3C', '#C9A227', '#B5452A', '#FFFFFF'];
// Fixed, not random: a stable burst renders identically every tap, and random() here
// would also re-roll on every parent re-render.
const SPARKS = Array.from({ length: 16 }, (_, i) => {
  const angle = (Math.PI * 2 * i) / 16 + (i % 2 ? 0.2 : 0);
  return {
    angle,
    distance: 70 + (i % 4) * 26,
    size: 6 + (i % 3) * 3,
    color: SPARK_COLORS[i % SPARK_COLORS.length],
    spin: i % 2 ? 1 : -1,
  };
});

function PackCelebration({ bonus, pay, total, t, onDone }) {
  const progress = useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: 1500,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start(({ finished }) => { if (finished) onDone(); });
    // Unmounting mid-flight (leaving the screen) must not fire onDone into a dead tree.
    return () => anim.stop();
  }, [progress, onDone]);

  const badgeScale = progress.interpolate({
    inputRange: [0, 0.18, 0.3, 0.85, 1],
    outputRange: [0.4, 1.12, 1, 1, 0.92],
  });
  const badgeOpacity = progress.interpolate({
    inputRange: [0, 0.1, 0.78, 1],
    outputRange: [0, 1, 1, 0],
  });

  return (
    <View style={styles.celebrationLayer} pointerEvents="none">
      {SPARKS.map((sp, i) => (
        <Animated.View
          // eslint-disable-next-line react/no-array-index-key
          key={i}
          style={[
            styles.spark,
            {
              width: sp.size,
              height: sp.size,
              borderRadius: sp.size / 2,
              backgroundColor: sp.color,
              opacity: progress.interpolate({
                inputRange: [0, 0.12, 0.6, 1],
                outputRange: [0, 1, 0.9, 0],
              }),
              transform: [
                {
                  translateX: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, Math.cos(sp.angle) * sp.distance],
                  }),
                },
                {
                  translateY: progress.interpolate({
                    // Rises, then falls back a little -- a burst reads as celebratory,
                    // a straight radial spray reads as a loading spinner.
                    inputRange: [0, 0.65, 1],
                    outputRange: [
                      0,
                      Math.sin(sp.angle) * sp.distance,
                      Math.sin(sp.angle) * sp.distance + 26,
                    ],
                  }),
                },
                {
                  rotate: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: ['0deg', `${sp.spin * 220}deg`],
                  }),
                },
              ],
            },
          ]}
        />
      ))}

      <Animated.View
        style={[
          styles.celebrationBadge,
          { opacity: badgeOpacity, transform: [{ scale: badgeScale }] },
        ]}
      >
        <Text style={styles.celebrationTitle}>
          {t('wallet.offerUnlocked', { bonus })}
        </Text>
        <Text style={styles.celebrationSub}>
          {t('wallet.offerUnlockedSub', { pay, total })}
        </Text>
      </Animated.View>
    </View>
  );
}

// iOS's number-pad has NO return key, so a numeric field there has no way to
// dismiss its own keyboard — the amount field would trap the user with Proceed
// hidden behind it. Android has the back button, which is why this only ever
// bit on iOS. Two escapes: a Done bar above the keypad, and tap-anywhere-else.
const AMOUNT_ACCESSORY_ID = 'walletAmountAccessory';

const Wallet = ({navigation, route}) => {
  const { t } = React.useContext(LanguageContext);
  // Arriving from the "not enough balance" popup: that popup already worked out a
  // top-up that covers the shortfall, so the amount is filled in for them.
  const suggestedAmount = Number(route?.params?.suggestedAmount) || 0;
  const [amount, setAmount] = useState(suggestedAmount > 0 ? String(suggestedAmount) : '');
  const [processing, setProcessing] = useState(false);

  // "Customer chose an amount" — one event per visit, however the amount arrived.
  // This used to fire ONLY when a preset chip was tapped, so anyone who typed their own
  // figure, or arrived from the low-balance popup with one already filled in, went
  // unrecorded: the recharge funnel read "Selected Amount 0" above "Initiated Payment 2",
  // a stage smaller than the one after it, which is the signature of broken
  // instrumentation rather than of a real drop-off (measured 2026-09-20).
  //
  // The funnel counts distinct people, so once per visit is what it needs; the ref is
  // reset after a completed recharge so a second top-up in the same visit still counts.
  // Recharge bonus offer, purely for display. The bonus that actually gets credited is
  // resolved server-side at payment time from the same config — nothing here is sent back,
  // and the server would ignore it if it were. bonusFor() below mirrors the server's
  // resolveBonus() so the screen cannot promise a figure the backend would not credit.
  const [offer, setOffer] = useState(null);
  const [nowTs, setNowTs] = useState(() => Date.now());
  // Keyed by tap time so tapping a second pack restarts the burst rather than
  // being swallowed by the still-running one.
  const [celebration, setCelebration] = useState(null);
  React.useEffect(() => {
    let dead = false;
    axios
      .get(`${SOCKET_URL}/api/wallet/recharge-offer`)
      .then((r) => { if (!dead && r.data?.enabled) setOffer(r.data); })
      .catch(() => {}); // an offer we cannot fetch is simply not advertised
    return () => { dead = true; };
  }, []);

  // A seasonal offer can expire while this screen is sitting open. The SERVER is the
  // authority — it serves an expired offer as no offer at all, so nothing fetched here is
  // ever already dead — and this tick only stops a card that went stale after it arrived.
  // It is deliberately not the primary check: the device clock can be wrong, and trusting
  // it either way would mean advertising a bonus the credit path would refuse to pay.
  React.useEffect(() => {
    if (!offer?.endsAt) return undefined;
    const id = setInterval(() => setNowTs(Date.now()), 30000);
    return () => clearInterval(id);
  }, [offer?.endsAt]);

  const activeOffer = React.useMemo(() => {
    if (!offer?.enabled || !(offer.slabs || []).length) return null;
    if (offer.endsAt) {
      const ends = Date.parse(offer.endsAt);
      if (Number.isFinite(ends) && ends <= nowTs) return null;
    }
    return offer;
  }, [offer, nowTs]);

  const bonusFor = useCallback((value) => {
    const amt = Number(value);
    if (!activeOffer?.enabled || !Number.isFinite(amt) || amt <= 0) return 0;
    const slab = (activeOffer.slabs || [])
      .slice()
      .sort((a, b) => b.minAmount - a.minAmount)
      // exactAmounts: only the pack amount itself earns the bonus (₹101, not ₹102).
      .find((s) => (activeOffer.exactAmounts ? amt === s.minAmount : amt >= s.minAmount));
    if (!slab) return 0;
    let b = slab.type === 'percent' ? (amt * Math.min(slab.value, 100)) / 100 : slab.value;
    if (slab.maxBonus > 0) b = Math.min(b, slab.maxBonus);
    b = Math.min(b, amt);
    return Math.round(b * 100) / 100;
  }, [activeOffer]);

  const currentBonus = bonusFor(amount);

  const clearCelebration = useCallback(() => setCelebration(null), []);

  // Flat slabs read as packs ("₹100 for ₹75"); a percentage slab has no single pair to
  // show, so it keeps the descriptive "add ₹X or more" line it always had.
  const offerPacks = React.useMemo(
    () => (activeOffer?.slabs || []).filter((s) => s.type === 'flat' && s.example > 0),
    [activeOffer],
  );
  const offerLines = React.useMemo(
    () => (activeOffer?.slabs || []).filter((s) => s.type !== 'flat'),
    [activeOffer],
  );

  // "Ends in 6 days" / "Ends today". Coarse on purpose: a to-the-second countdown on a
  // payment screen is pressure, and this is a festival offer, not a flash sale.
  const endsInLabel = React.useMemo(() => {
    if (!activeOffer?.endsAt) return null;
    const ends = Date.parse(activeOffer.endsAt);
    if (!Number.isFinite(ends)) return null;
    const hours = Math.floor((ends - nowTs) / 3600000);
    if (hours <= 0) return t('wallet.offerEndsToday');
    if (hours < 24) return t('wallet.offerEndsHours', { count: hours });
    const days = Math.floor(hours / 24);
    // t() has no pluralisation, so "1 day" gets its own key rather than reading "1 days".
    return days === 1
      ? t('wallet.offerEndsTomorrow')
      : t('wallet.offerEndsDays', { count: days });
  }, [activeOffer, nowTs, t]);

  const amountReportedRef = useRef(false);
  const reportAmountSelected = useCallback((value, via) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return;
    if (amountReportedRef.current) return;
    amountReportedRef.current = true;
    captureEvent('recharge_amount_selected', { amount: n, via });
  }, []);

  const handleAmountChange = useCallback((text) => {
    setAmount(text);
    reportAmountSelected(text, 'typed');
  }, [reportAmountSelected]);

  React.useEffect(() => {
    captureEvent('wallet_viewed');
    // Prefilled from the low-balance popup: the amount was chosen for them, and they can
    // pay without touching the field — so report it now or this visit never registers a
    // choice at all. This is the exact path both of 2026-09-20's recharge attempts took.
    if (suggestedAmount > 0) reportAmountSelected(suggestedAmount, 'suggested');
    // Once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Server-verified flow: backend creates the Order (amount is server-trusted from
  // that point on) → checkout pays against it → backend verifies the signature before
  // crediting wallet_balance. Never credits anything based on a client-reported "success".
  const handleSubmit = async () => {
    const finalAmount = parseInt(amount, 10);
    if (!finalAmount || isNaN(finalAmount) || finalAmount <= 0) {
      captureEvent('recharge_invalid_amount', { entered: amount });
      Alert.alert(t('wallet.invalidAmount'), t('wallet.enterValidAmount'));
      return;
    }
    // Fired on tap, before anything can fail — this is the denominator of the recharge
    // funnel. Without it a drop-off at the Razorpay sheet is indistinguishable from
    // nobody ever having tried.
    captureEvent('recharge_started', { amount: finalAmount });
    setProcessing(true);
    try {
      const token = await AsyncStorage.getItem('token');
      const authHeader = {headers: {Authorization: `Bearer ${token}`}};

      const orderRes = await axios.post(
        `${SOCKET_URL}/api/wallet/create-order`,
        {amount: finalAmount},
        authHeader,
      );
      if (!orderRes.data?.success) {
        throw new Error(orderRes.data?.message || 'Could not start payment');
      }
      const {orderId, amount: orderAmount, currency, keyId} = orderRes.data;

      // Same reason as the remedy-order sheet: with no prefill, Razorpay re-asks for the
      // mobile number and email on every single top-up. Blank fields are omitted rather
      // than sent empty, and the customer can still edit anything in the sheet.
      const prefill = await razorpayPrefill();

      const options = {
        description: 'Wallet Recharge',
        image: 'https://your-logo-url.com/logo.png',
        currency,
        key: keyId,
        amount: Math.round(orderAmount * 100),
        order_id: orderId,
        name: 'Astrowani',
        prefill,
        theme: {color: COLORS.AstroMaroon},
      };

      const data = await openPaymentSheet(RazorpayCheckout, options);

      const verifyRes = await axios.post(
        `${SOCKET_URL}/api/wallet/verify-payment`,
        {
          razorpay_order_id: data.razorpay_order_id,
          razorpay_payment_id: data.razorpay_payment_id,
          razorpay_signature: data.razorpay_signature,
        },
        authHeader,
      );
      if (!verifyRes.data?.success) {
        throw new Error(verifyRes.data?.message || 'Payment verification failed');
      }

      captureEvent('wallet_recharged', { amount: finalAmount });
      setAmount('');
      amountReportedRef.current = false; // a second top-up this visit is a new choice
      Alert.alert(t('wallet.paymentSuccessful'), t('wallet.paymentId', { id: data.razorpay_payment_id }));
    } catch (error) {
      // Our own API failures carry a real message; Razorpay's need unwrapping, or
      // the customer is shown its raw JSON envelope. See utils/razorpayError.js —
      // both of those were live bugs on this screen.
      const apiMessage = error?.response?.data?.message;
      const rzp = describeRazorpayError(error);

      captureEvent('recharge_failed', {
        amount: finalAmount,
        cancelled: rzp.cancelled,
        reason: error?.response?.data?.code || rzp.code || (rzp.cancelled ? 'user_cancelled' : 'other'),
      });

      // Backing out of the checkout sheet is abandonment, not a failure. Saying
      // nothing is correct: nothing was charged, and the customer knows they
      // pressed back. A red "Payment Failed" there reads as though their money is
      // in limbo.
      if (rzp.cancelled && !apiMessage) {
        // Backed out of the checkout — a calm "cancelled" note, never a failure.
        // DELIBERATELY NOT OFFERED A RETRY: they chose to leave, and a "try again"
        // button on top of that is nagging. The retry below is for the people who
        // meant to pay and did not get there.
        showStatusPopup({ variant: 'cancelled', title: t('payment.cancelledTitle'), message: t('payment.cancelledMsg') });
      } else {
        // Every other outcome ends here, and the commonest by far is a UPI request
        // that expired (56% of failures, 9-16 Oct 2026): somebody who wanted to pay,
        // got as far as their UPI app, and did not finish. Until now that produced a
        // dead-end popup with one OK button, so the attempt was simply lost. Offering
        // the retry in place re-opens the gateway with the same amount, instead of
        // making them find the screen and type it again.
        const after = rzp.timedOut ? 'timeout'
          : rzp.declined ? 'declined'
          : (rzp.network ? 'network' : 'failure');
        captureEvent('recharge_retry_offered', { amount: finalAmount, after });
        const retry = {
          confirmText: t('wallet.retryBtn'),
          onConfirm: () => {
            captureEvent('recharge_retry_tapped', { amount: finalAmount, after });
            handleSubmit();
          },
          cancelText: t('wallet.retryNotNow'),
        };
        if (rzp.timedOut && !apiMessage) {
          // An expired request is not a bank declining them. Red "Payment Failed"
          // wording reads as "your money may be stuck" and is the opposite of true.
          showStatusPopup({
            variant: 'cancelled',
            title: t('wallet.notCompletedTitle'),
            message: t('wallet.notCompletedMsg'),
            ...retry,
          });
        } else if (rzp.declined && !apiMessage) {
          // Razorpay's own sentence here is "declined by the bank", which it sends even
          // for a wallet, where no bank is involved. Replaced rather than passed through:
          // it names the wrong culprit and gives the customer nothing to act on, and the
          // retry button below will simply fail again until the balance is topped up.
          showStatusPopup({
            variant: 'error',
            title: t('wallet.declinedTitle'),
            message: t('wallet.declinedMsg'),
            ...retry,
          });
        } else {
          showStatusPopup({
            variant: 'error',
            title: t('wallet.paymentFailed'),
            message: apiMessage || rzp.message || (rzp.network ? t('wallet.networkError') : t('wallet.tryAgain')),
            ...retry,
          });
        }
      }
    } finally {
      setProcessing(false);
    }
  };

  const renderPreset = ({item}) => (
    <TouchableOpacity
      style={styles.presetChip}
      onPress={() => {
        // A preset tap is a deliberate, discrete choice, so it reports every time
        // rather than once per visit; it still latches the ref so the subsequent
        // setAmount does not also report the same decision as 'typed'.
        amountReportedRef.current = false;
        reportAmountSelected(item, 'preset');
        setAmount(item.toString());
      }}>
      <Text style={styles.presetText}>+ ₹{item}</Text>
    </TouchableOpacity>
  );

  return (
    <KeyboardAvoidingView
      // Android: undefined. The manifest's adjustResize already moves the screen for the
      // keyboard; 'height' here fought it and the layout flickered up and down,
      // often leaving a grey gap at the bottom after the keyboard closed.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      {/* Tap anywhere outside the field to dismiss. accessible={false} keeps this
          wrapper invisible to screen readers, and it does not swallow taps meant
          for the buttons inside it. */}
      <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
      <View style={styles.dismissArea}>
      {/* Everything above the pay bar scrolls; the pay bar itself does not. The screen
          used to be a fixed column with a flex spacer, so once the offer card appeared
          the bill rows and Proceed to Pay were simply pushed off the bottom of the
          phone with no way to reach them. keyboardShouldPersistTaps lets a preset or a
          pack be tapped while the number pad is still open, instead of the first tap
          only dismissing the keyboard. */}
      <ScrollView
        style={styles.scrollArea}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
      <View style={styles.headerCard}>
        <View style={styles.walletIconContainer}>
          <MaterialIcons name="account-balance-wallet" size={40} color={COLORS.AstroGold} />
        </View>
        <Text style={styles.headerTitle}>{t('wallet.addMoney')}</Text>
        <Text style={styles.headerSubtitle}>{t('wallet.rechargeSubtitle')}</Text>
      </View>

      <View style={styles.inputSection}>
        <Text style={styles.inputLabel}>{t('wallet.enterAmount')}</Text>
        <View style={styles.inputWrapper}>
          <Text style={styles.currencySymbol}>₹</Text>
          <TextInput
            style={styles.amountInput}
            keyboardType="number-pad"
            value={amount}
            onChangeText={handleAmountChange}
            placeholder="0"
            placeholderTextColor="#ccc"
            maxLength={6}
            returnKeyType="done"
            onSubmitEditing={Keyboard.dismiss}
            inputAccessoryViewID={Platform.OS === 'ios' ? AMOUNT_ACCESSORY_ID : undefined}
          />
        </View>
      </View>

      <View>
        <FlatList
          data={TRUST_BADGES}
          keyExtractor={(b) => b.key}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.trustRow}
          // Horizontal, not a fixed row of 4: more marks can be added to
          // TRUST_BADGES above without ever forcing the Wallet screen itself to
          // scroll vertically -- only this one strip scrolls, same pattern as the
          // preset-amount chips below it.
          renderItem={({item: b, index}) => (
            <View
              style={[
                styles.trustBadgeOuter,
                // Each badge after the first overlaps the one before it, like a
                // stacked avatar group. zIndex increasing left-to-right so a later
                // (overlapping) badge always paints over the one it covers, on
                // both platforms -- elevation can otherwise reorder Android's
                // paint order away from simple DOM order.
                index > 0 && styles.trustBadgeOverlap,
                {zIndex: index},
              ]}>
              <View style={[styles.trustBadge, b.kind === 'more' && styles.trustMoreBadge]}>
                {b.kind === 'icon' ? (
                  <FontAwesome5 name={b.name} brand size={moderateScale(24)} color={b.color} />
                ) : b.kind === 'image' ? (
                  <Image
                    source={b.source}
                    style={b.wide ? styles.trustBadgeImageWide : styles.trustBadgeImage}
                    resizeMode="contain"
                  />
                ) : b.kind === 'more' ? (
                  <>
                    <Text style={styles.trustMorePlus}>+</Text>
                    <Text style={styles.trustMoreLabel}>more</Text>
                  </>
                ) : (
                  <Text style={[styles.trustBadgeText, {color: b.color}]}>{b.label}</Text>
                )}
              </View>
            </View>
          )}
        />
        <EdgeFade />
      </View>

      {/* Above the preset chips, not below them: during a festival offer the packs ARE
          the recommended amounts, and a card underneath the chips was being scrolled
          past. The chips stay for anyone topping up an amount the offer does not cover. */}
      {activeOffer && (
        <View style={styles.offerCard}>
          <View style={styles.offerHeader}>
            <MaterialIcons name="redeem" size={moderateScale(16)} color={COLORS.AstroMaroon} />
            <Text style={styles.offerTitle} numberOfLines={1}>
              {activeOffer.title || t('wallet.offerTitle')}
            </Text>
            {!!endsInLabel && (
              <View style={styles.offerEndsPill}>
                <Text style={styles.offerEndsText}>{endsInLabel}</Text>
              </View>
            )}
          </View>

          {offerPacks.length > 0 && (
            <>
              {/* A grid of tiles, three per row (owner, 2026-12-15: six New Year packs
                  in 2 rows x 3 columns). Each tile still says Pay -> Get in words: two
                  bare numbers in a box do not tell you which one leaves your pocket and
                  which one lands in the wallet, and that is the entire offer. */}
              <View style={styles.packGrid}>
                {offerPacks.map((s) => {
                  const selected = Number(amount) === s.minAmount;
                  return (
                    <TouchableOpacity
                      key={s.minAmount}
                      style={[styles.packTile, selected && styles.packTileSelected]}
                      activeOpacity={0.85}
                      onPress={() => {
                        setAmount(String(s.minAmount));
                        reportAmountSelected(s.minAmount, 'offer_pack');
                        setCelebration({
                          key: Date.now(),
                          bonus: s.example,
                          pay: s.minAmount,
                          total: s.total,
                        });
                      }}
                    >
                      {selected && (
                        <View style={styles.packTick}>
                          <MaterialIcons name="check" size={moderateScale(11)} color={COLORS.white} />
                        </View>
                      )}
                      <Text style={styles.packPay} numberOfLines={1}>
                        {t('wallet.offerPay', { amount: s.minAmount })}
                      </Text>
                      <MaterialIcons
                        name="arrow-downward"
                        size={moderateScale(12)}
                        color="#C9A227"
                      />
                      <Text style={styles.packGet} numberOfLines={1} adjustsFontSizeToFit>
                        {t('wallet.offerGet', { amount: s.total })}
                      </Text>
                      <View style={styles.packBonusPill}>
                        <Text style={styles.packBonusText}>+₹{s.example}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
              {/* Says out loud how the tiers work: exact amounts only, or "this amount or
                  more". Without it, someone typing ₹102 has to guess why no bonus came. */}
              <Text style={styles.offerFootnote}>
                {t(activeOffer?.exactAmounts ? 'wallet.offerFootnoteExact' : 'wallet.offerFootnote')}
              </Text>
            </>
          )}

          {offerLines.map((s) => (
            <Text key={s.minAmount} style={styles.offerLine}>
              {t('wallet.offerSlab', { min: s.minAmount, bonus: s.example })}
            </Text>
          ))}
        </View>
      )}

      <View style={styles.presetSection}>
        <Text style={styles.presetLabel}>{t('wallet.recommendedAmounts')}</Text>
        <View>
        <FlatList
          data={presetAmounts}
          renderItem={renderPreset}
          keyExtractor={item => item.toString()}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.presetList}
        />
        <EdgeFade />
        </View>
      </View>

      </ScrollView>

      <View style={styles.bottomSection}>
        {/* A RECEIPT, read top to bottom, with the button full width underneath.
            This block used to be a flex ROW, which only ever fitted ONE label/amount
            pair beside the button. The two bonus lines were written for a column that
            did not exist, so the moment a real offer appeared all three pairs and the
            button fought over a single row: the labels overlapped each other and the
            button collapsed to "Pa...". It had never been seen because no recharge
            offer had ever been switched on. */}
        {/* "Offer applied" strip, right above the receipt and the Pay button. Shown
            whenever the amount in the field earns a bonus -- tapped from a pack, a
            preset chip, or typed by hand -- so the customer can see the offer is on
            before they pay, not only from the brief pop-up on a pack tap. Same
            bonusFor() figure as the receipt rows below, so the two cannot disagree. */}
        {currentBonus > 0 && (
          <View style={styles.offerAppliedBar}>
            <MaterialIcons name="check-circle" size={moderateScale(16)} color="#1E7A3C" />
            <Text style={styles.offerAppliedText} numberOfLines={2}>
              <Text style={styles.offerAppliedStrong}>{t('wallet.offerApplied')}</Text>
              {'  '}
              {t('wallet.offerAppliedSub', { bonus: currentBonus })}
            </Text>
          </View>
        )}
        <View style={styles.billRow}>
          <Text style={styles.billText}>{t('wallet.totalPayable')}</Text>
          <Text style={styles.billAmount}>₹{amount || '0'}</Text>
        </View>
        {currentBonus > 0 && (
          <>
            <View style={styles.billRow}>
              <Text style={styles.bonusText}>{t('wallet.bonusLine')}</Text>
              <Text style={styles.bonusAmount}>+₹{currentBonus}</Text>
            </View>
            <View style={[styles.billRow, styles.billRowTotal]}>
              <Text style={styles.creditLabel}>{t('wallet.walletCredit')}</Text>
              <Text style={styles.creditAmount}>
                ₹{Number(amount || 0) + currentBonus}
              </Text>
            </View>
          </>
        )}
        {/* A button, not a slide (owner, 2026-10-24). SwipeToConfirm keeps its name
            and its props but now renders a plain button -- see the file header for why
            the accidental-tap argument that justified the drag no longer applies. */}
        <View style={styles.swipeWrap}>
          <SwipeToConfirm
            label={t('wallet.slideToPay')}
            confirmingLabel={t('wallet.processing')}
            onConfirm={handleSubmit}
            busy={processing}
            disabled={!amount}
          />
        </View>
      </View>
      {celebration && (
        <PackCelebration
          key={celebration.key}
          bonus={celebration.bonus}
          pay={celebration.pay}
          total={celebration.total}
          t={t}
          onDone={clearCelebration}
        />
      )}
      </View>
      </TouchableWithoutFeedback>

      {/* iOS only — renders nothing on Android. Gives the number-pad the Done
          key it does not otherwise have. */}
      {Platform.OS === 'ios' && (
        <InputAccessoryView nativeID={AMOUNT_ACCESSORY_ID}>
          <View style={styles.accessoryBar}>
            <TouchableOpacity onPress={Keyboard.dismiss} style={styles.accessoryDone}>
              <Text style={styles.accessoryDoneTxt}>{t('wallet.done')}</Text>
            </TouchableOpacity>
          </View>
        </InputAccessoryView>
      )}
    </KeyboardAvoidingView>
  );
};

export default Wallet;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8F9FA',
  },
  // Fills the screen so a tap on empty space still reaches the dismiss handler.
  dismissArea: {
    flex: 1,
  },
  scrollArea: {
    flex: 1,
  },
  scrollContent: {
    // flexGrow, not flex: on a tall phone this lets the content keep its natural spacing
    // and fill the screen; on a short one it is free to grow past it and scroll.
    flexGrow: 1,
    paddingBottom: verticalScale(12),
  },
  accessoryBar: {
    backgroundColor: '#F1F1F4',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#C7C7CC',
    alignItems: 'flex-end',
    paddingHorizontal: scale(12),
    paddingVertical: verticalScale(6),
  },
  accessoryDone: {
    paddingHorizontal: scale(10),
    paddingVertical: verticalScale(4),
  },
  accessoryDoneTxt: {
    color: COLORS.AstroMaroon,
    fontSize: moderateScale(16),
    fontWeight: '600',
  },
  headerCard: {
    backgroundColor: COLORS.AstroMaroon,
    padding: scale(25),
    paddingTop: scale(40),
    alignItems: 'center',
    borderBottomLeftRadius: moderateScale(30),
    borderBottomRightRadius: moderateScale(30),
    elevation: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
  },
  walletIconContainer: {
    backgroundColor: 'rgba(255, 215, 0, 0.2)',
    padding: scale(15),
    borderRadius: scale(50),
    marginBottom: verticalScale(15),
  },
  headerTitle: {
    fontSize: moderateScale(22),
    fontFamily: 'Lato-Bold',
    color: COLORS.white,
    marginBottom: verticalScale(5),
  },
  headerSubtitle: {
    fontSize: moderateScale(14),
    color: '#E0E0E0',
    fontFamily: 'Lato-Regular',
  },
  inputSection: {
    backgroundColor: COLORS.white,
    marginHorizontal: scale(20),
    marginTop: verticalScale(-20),
    padding: scale(20),
    borderRadius: moderateScale(15),
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
  },
  inputLabel: {
    fontSize: moderateScale(14),
    color: '#666',
    fontFamily: 'Lato-Regular',
    marginBottom: verticalScale(10),
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: COLORS.AstroMaroon,
    paddingBottom: verticalScale(5),
  },
  currencySymbol: {
    fontSize: moderateScale(30),
    fontFamily: 'Lato-Bold',
    color: COLORS.black,
    marginRight: scale(10),
  },
  amountInput: {
    flex: 1,
    fontSize: moderateScale(35),
    fontFamily: 'Lato-Bold',
    color: COLORS.black,
    padding: 0,
  },
  edgeFade: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: scale(28),
  },
  trustRow: {
    paddingHorizontal: scale(20),
    // Vertical room for the badges' own elevation shadow -- Android clips a
    // FlatList's content to its measured viewport, and with zero vertical
    // padding that viewport is exactly 48px tall (the circle itself), so the
    // shadow drawn just below each circle was being cut off in a flat line.
    paddingVertical: scale(8),
    marginTop: verticalScale(10),
    // Centres the row when its content (7 overlapping circles) is narrower
    // than the screen -- flexGrow:1 lets contentContainerStyle claim the full
    // FlatList width so justifyContent has room to actually centre within.
    flexGrow: 1,
    justifyContent: 'center',
  },
  trustBadgeOuter: {
    // No marginRight here on purpose -- spacing between badges comes ONLY from
    // trustBadgeOverlap's negative marginLeft below. A positive marginRight here
    // would partly cancel that negative margin, which is exactly what made the
    // first attempt at "overlap" barely move the circles at all.
    //
    // No ring/halo background either (tried and explicitly removed, owner's
    // call) -- plain overlapping circles, nothing behind them.
    padding: 0,
    borderRadius: scale(27),
    backgroundColor: 'transparent',
  },
  // Pulls each badge after the first back under its predecessor -- a stacked,
  // overlapping group rather than a row with gaps. -24 against a ~53px circle
  // (48 + the 2.5*2 ring padding) is a genuine, visible overlap, not just a
  // reduced gap.
  trustBadgeOverlap: {
    // -24 (half the circle) hid most of each logo behind its neighbour,
    // defeating the point of showing real recognisable marks. -10 keeps the
    // circles visibly touching/overlapping without obscuring the brand itself.
    marginLeft: -scale(10),
  },
  trustMoreBadge: {
    backgroundColor: '#fff',
  },
  trustMorePlus: {
    fontSize: moderateScale(15),
    fontFamily: 'Lato-Bold',
    color: COLORS.AstroMaroon,
    lineHeight: moderateScale(16),
  },
  trustMoreLabel: {
    fontSize: moderateScale(9),
    fontFamily: 'Lato-Bold',
    color: COLORS.AstroMaroon,
    letterSpacing: 0.2,
  },
  // Sized to match the optical weight of the FontAwesome glyphs beside it. Square
  // artwork reads larger than a glyph at the same box size, so this is a touch
  // smaller than the 24 they are drawn at rather than equal to it.
  trustBadgeImage: {
    width: moderateScale(22),
    height: moderateScale(22),
  },
  // For a wordmark rather than a tile. 34dp wide leaves a 7dp margin each side of
  // the 48dp circle, and at 3x that is 102 real pixels across -- enough for the
  // "UPI" letters to read properly instead of closing up into a block.
  trustBadgeImageWide: {
    width: moderateScale(34),
    height: moderateScale(9),
  },
  trustBadge: {
    width: scale(48),
    height: scale(48),
    borderRadius: scale(24),
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.14,
    shadowRadius: 4,
  },
  trustBadgeText: {
    fontSize: moderateScale(11.5),
    fontFamily: 'Lato-Bold',
  },
  presetSection: {
    marginTop: verticalScale(25),
    paddingLeft: scale(20),
  },
  presetLabel: {
    fontSize: moderateScale(14),
    fontFamily: 'Lato-Bold',
    color: '#333',
    marginBottom: verticalScale(15),
  },
  presetList: {
    paddingRight: scale(20),
  },
  presetChip: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    // Narrower than before so FOUR chips fit fully across the screen instead of
    // three-and-a-bit -- the half-cut fourth chip read as a rendering bug. The
    // remaining amounts still scroll in from the right.
    paddingHorizontal: scale(14),
    paddingVertical: verticalScale(10),
    borderRadius: moderateScale(20),
    marginRight: scale(12),
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
  },
  presetText: {
    fontSize: moderateScale(14),
    fontFamily: 'Lato-Bold',
    color: COLORS.AstroMaroon,
  },
  bottomSection: {
    backgroundColor: COLORS.white,
    paddingHorizontal: scale(20),
    paddingTop: verticalScale(14),
    paddingBottom: Platform.OS === 'ios' ? verticalScale(28) : verticalScale(16),
    borderTopLeftRadius: moderateScale(20),
    borderTopRightRadius: moderateScale(20),
    elevation: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.1,
    shadowRadius: 5,
  },
  billRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: verticalScale(4),
  },
  // What actually lands in the wallet is ruled off from what is being paid, the way a
  // total is on a bill.
  billRowTotal: {
    borderTopWidth: 1,
    borderTopColor: '#ECECEC',
    paddingTop: verticalScale(7),
    marginTop: verticalScale(3),
  },
  creditLabel: {
    fontSize: moderateScale(12.5),
    color: '#1E7A3C',
    fontFamily: 'Lato-Bold',
  },
  creditAmount: {
    fontSize: moderateScale(19),
    color: '#1E7A3C',
    fontFamily: 'Lato-Bold',
  },
  offerCard: {
    marginHorizontal: scale(16),
    marginTop: verticalScale(14),
    padding: moderateScale(10),
    borderRadius: moderateScale(12),
    backgroundColor: '#FFF6E5',
    borderWidth: 1,
    borderColor: '#EFC97E',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
  },
  offerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: scale(6),
    marginBottom: verticalScale(8),
  },
  offerTitle: {
    fontSize: moderateScale(13.5),
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Bold',
    flexShrink: 1,
  },
  // Pushed to the right edge of the header row by its own auto margin, so the title can
  // take whatever width it needs without the pill moving.
  offerEndsPill: {
    marginLeft: 'auto',
    backgroundColor: COLORS.AstroMaroon,
    paddingHorizontal: scale(8),
    paddingVertical: verticalScale(2),
    borderRadius: moderateScale(10),
  },
  offerEndsText: {
    fontSize: moderateScale(10),
    color: COLORS.white,
    fontFamily: 'Lato-Bold',
  },
  // Three tiles per row. Width is a percentage, not a fixed size, so it stays three
  // across on every phone; space-between spreads the leftover as the gutter.
  packGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: verticalScale(8),
  },
  packTile: {
    width: '31.5%',
    alignItems: 'center',
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: '#EFC97E',
    borderRadius: moderateScale(10),
    paddingVertical: verticalScale(8),
    paddingHorizontal: scale(4),
  },
  // Same outer size as an unselected tile: the thicker border is drawn by shrinking
  // the padding, so selecting a tile does not shove the grid around.
  packTileSelected: {
    borderColor: COLORS.AstroMaroon,
    borderWidth: 2,
    paddingVertical: verticalScale(8) - 1,
    paddingHorizontal: scale(4) - 1,
    backgroundColor: '#FFF0DC',
  },
  packTick: {
    position: 'absolute',
    top: moderateScale(3),
    right: moderateScale(3),
    width: moderateScale(16),
    height: moderateScale(16),
    borderRadius: moderateScale(8),
    backgroundColor: '#1E7A3C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  packBonusPill: {
    marginTop: verticalScale(4),
    backgroundColor: '#E7F6EC',
    paddingHorizontal: scale(7),
    paddingVertical: verticalScale(2),
    borderRadius: moderateScale(8),
  },
  packBonusText: {
    fontSize: moderateScale(10),
    color: '#1E7A3C',
    fontFamily: 'Lato-Bold',
  },
  packGet: {
    fontSize: moderateScale(14.5),
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Bold',
  },
  packPay: {
    fontSize: moderateScale(12.5),
    color: '#7a6450',
    fontFamily: 'Lato-Regular',
  },
  celebrationLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spark: {
    position: 'absolute',
  },
  celebrationBadge: {
    backgroundColor: COLORS.AstroMaroon,
    paddingHorizontal: scale(22),
    paddingVertical: verticalScale(14),
    borderRadius: moderateScale(16),
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#F5C542',
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
  },
  celebrationTitle: {
    fontSize: moderateScale(19),
    color: '#F5C542',
    fontFamily: 'Lato-Bold',
  },
  celebrationSub: {
    fontSize: moderateScale(12.5),
    color: COLORS.white,
    fontFamily: 'Lato-Regular',
    marginTop: verticalScale(3),
  },
  offerFootnote: {
    fontSize: moderateScale(10),
    color: '#8a6a3a',
    fontFamily: 'Lato-Regular',
    marginTop: verticalScale(6),
  },
  offerLine: {
    fontSize: moderateScale(12),
    color: '#6b4a1f',
    fontFamily: 'Lato-Regular',
    marginTop: verticalScale(1),
  },
  offerAppliedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: scale(6),
    backgroundColor: '#E7F6EC',
    borderWidth: 1,
    borderColor: '#A8DDB9',
    borderRadius: moderateScale(8),
    paddingVertical: verticalScale(6),
    paddingHorizontal: scale(10),
    marginBottom: verticalScale(8),
  },
  offerAppliedText: {
    flex: 1,
    fontSize: moderateScale(12),
    color: '#1E7A3C',
    fontFamily: 'Lato-Regular',
  },
  offerAppliedStrong: {
    fontFamily: 'Lato-Bold',
  },
  bonusText: {
    fontSize: moderateScale(12),
    color: '#1E7A3C',
    fontFamily: 'Lato-Bold',
  },
  bonusAmount: {
    fontSize: moderateScale(14),
    color: '#1E7A3C',
    fontFamily: 'Lato-Bold',
  },
  billText: {
    fontSize: moderateScale(12),
    color: '#666',
    fontFamily: 'Lato-Regular',
  },
  billAmount: {
    fontSize: moderateScale(19),
    fontFamily: 'Lato-Bold',
    color: COLORS.black,
  },
  // Full width, under the receipt. It used to sit BESIDE the bill and carry flex:1
  // to claim whatever the label left over -- which is exactly what collapsed it to
  // "Pa..." once there were three bill lines to share the row with.
  swipeWrap: { marginTop: verticalScale(12) },
});
