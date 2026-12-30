import React, {useState, useEffect, useRef, act, useTransition, useCallback} from 'react';
import Svg, { Defs, LinearGradient, Stop, Rect } from 'react-native-svg';
import {useFocusEffect, useIsFocused} from '@react-navigation/native';
import { maybeAskForNotificationsOnHome } from '../../utils/homeNotifyPrompt';
import {
  ImageBackground,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Image,
  Modal,
  FlatList,
  ActivityIndicator,
  Dimensions,
  Alert,
  RefreshControl,
  Animated,
  Platform,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import {COLORS} from '../../Theme/Colors';
import {moderateScale, scale, verticalScale} from '../../utils/Scaling';
import {captureEvent} from '../../utils/Analytics';
import {
  unreachableState,
  unreachableLabelKey,
  unreachableIcon,
  unreachableAlertKey,
  unreachableReason,
} from '../../utils/astrologerAvailability';
import AsyncStorage from '@react-native-async-storage/async-storage';
import FastImage from 'react-native-fast-image';
import Swiper from 'react-native-swiper';
import Astrologers, {LiveAstrologers, Reviews, services} from './Astrologers';
import Instance from '../../api/ApiCall';
import {getAstroServices} from '../../api/astroApi';
import FreeServicesScreen from '../drawerScreens/FreeSeviceScreen/FreeServicesScreen';
import AnimatedAstrologerMarquee from './AnimatedAstrologerMarquee';
import LiveAartiSection from './LiveAartiSection';
import VoiceNotesBanner from './VoiceNotesBanner';
import ShopCategoryCircles from './ShopCategoryCircles';
import { routeForService, iconForService } from '../../utils/astroServiceRoutes';
import CustomerReview from './Review';
import axios from 'axios';
import { showAlert } from '../../Component/CustomAlert';
import { supabase } from '../../api/SupabaseClient';
import { markRequestStatus } from '../../api/RequestsApi';
import io from 'socket.io-client';
import { LanguageContext, translate } from '../../context/LanguageContext';
import { SOCKET_URL } from '../../config/api';
import { readCache } from '../../utils/cacheFetch';
import { getHomeMemory, saveHomeData, pickNextGreeting, HOME_KEYS } from '../../utils/homePreload';
import { markHomeReady } from '../../utils/appReady';
import MascotTip from '../../components/MascotTip';
import {
  canShowTip, tipText, trackTipShown, trackTipAction, dismissTip, turnOffTips, markTipSeen, TIP_IDS,
  syncMascotTipsCustomer,
} from '../../utils/mascotTips';
import { showStatusPopup } from '../../components/StatusPopup';
import { showReferralPrompt } from '../../components/ReferralPromptHost';
import { showAppUpdatePrompt } from '../../components/AppUpdatePrompt';
import { showRateAstrowani } from '../../components/RateAstrowaniPrompt';
import StarRating from '../../components/StarRating';
import StrikePrice, {livePriceFor, OfferBadge} from '../../components/StrikePrice';
import AstrologerBadge from '../../components/AstrologerBadge';
import { isProfileComplete as checkProfileComplete, ensureProfileComplete } from '../../utils/profileGate';
import { isEligibleForFreeConsultation } from '../../utils/freeConsultation';
import { setViewerSegment } from '../../utils/viewerSegment';
import { hasSeenFreeBotChatOffer, markFreeBotChatOfferSeen, hasSeenFreeCallOffer, markFreeCallOfferSeen } from '../../utils/onboardingFlags';
import { getWalletBalance } from '../../utils/wallet';
import { showInsufficientBalanceAlert } from '../../utils/insufficientBalanceAlert';
// Discovery strip for the not-yet-live gamification features. Purely informational —
// it introduces them and links to their own screens. No mechanic runs on Home.
import ComingSoonStrip from '../../components/gamification/ComingSoonStrip';
import PlacementBanner from '../../components/PlacementBanner';
import FreeChatOfferPopup from '../../components/FreeChatOfferPopup';
import { FREE_BOT_CHAT_ENABLED } from '../../utils/featureFlags';
import FreeCallOffer from '../../components/FreeCallOffer';
import FreeCallGiftBubble from '../../components/FreeCallGiftBubble';
import { getFreeCallOffer } from '../../api/FreeCallApi';
import { getActiveChatSession } from '../../api/SessionApi';
import { onFreeCallInviteOpen } from '../../utils/freeCallInvite';
import { hidePendingGift } from '../../utils/pendingGiftBubble';
import { formatBusyLabel } from '../../utils/busyLabel';
import { requestNotifyMe } from '../../utils/notifyMe';
import useAstrologerListSync from '../../hooks/useAstrologerListSync';
import useBlogListSync from '../../hooks/useBlogListSync';
import useChatRequest from '../../hooks/useChatRequest';
import useDraggableMarquee from '../../hooks/useDraggableMarquee';
import useFreeServicePurchase from '../../hooks/useFreeServicePurchase';
import { astroServiceLabel } from '../../utils/astroServiceLabel';
import { categoryLabel, experienceLabel, specialtyLabel, spokenLanguages } from '../../utils/catalogLabels';
import { orderForSection } from '../../utils/astrologerAvailability';
import HomeVideosSection from '../Videos/HomeVideosSection';

// Module-level so this prop is a stable reference — a fresh [] on every render
// would be a new dependency value for the marquee's memo on each pass.
const VIDEO_SECTION_SERVICES = ['video'];
import RequestingPopup from '../../components/RequestingPopup';
import {useModalPresence} from '../../utils/modalPresentation';
import { DIGITAL_PURCHASES_ENABLED } from '../../utils/payments';
import { REQUEST_RING_TIMEOUT_MS } from '../../utils/requestTimeouts';
import { awaitRequestOutcome } from '../../utils/awaitRequestOutcome';
import { ensureCallPermissions } from '../../utils/callPermissions';
import { useHomeMode, setSideTipBlocked } from '../../utils/homeMode';
import PujaHome from '../Puja/PujaHome';
import { REVIEW_PAGE, readReviewPage, reviewKey } from '../../utils/reviewPages';

// The Om that sits either side of the thought of the day on the dark header. One
// source, rendered twice — the pair is symmetrical, so there is nothing to keep in step.
const OM_SYMBOL = require('../../assets/images/om_white.png');

// Bundled fallback banners — shown until the admin adds a home_primary banner in the dashboard.
const FALLBACK_BANNERS = [
  require('../../assets/images/banner.jpeg'),
  require('../../assets/images/mainlogo.jpeg'),
];

// Free Services aren't free anymore — each card costs ₹1 per visit, confirmed via a
// "Pay ₹1" popup and debited before navigating in (see useFreeServicePurchase.js). The
// `key` here is only a wallet-ledger label, not one of the free-services API's own
// request-shape params (those stay exactly as the destination screen already sends them).
const FREE_SERVICE_ROUTES = {
  "Today's Panchang": {screen: 'PanchangScreen', key: 'panchang'},
  'Janam Kundali': {screen: 'JanamKundaliScreen', key: 'janam-kundali'},
  'Kundali Match': {screen: 'KundaliMatchScreen', key: 'kundali-match'},
  'Free Horoscope': {screen: 'Horoscope', key: 'horoscope'},
  'Shubh Muhurat': {screen: 'ShubhMuhurat', key: 'shubh-muhurat'},
};

// Hoisted to module scope (was previously declared inside Home's render body,
// which recreated the component's identity on every Home re-render — since
// React remounts rather than updates a list item when its component reference
// changes, the pulsing-dot Animated.loop below could visibly restart on any
// unrelated Home state change, not just when the live list itself changed).
const AstrologerItem = ({astrologer, navigation, t, language}) => {
  // Pulsing red dot on the LIVE badge — the only cue the old card had that
  // something was actually happening was a flat static label; this makes it
  // read as "live right now" at a glance instead of just a color chip.
  const pulseAnim = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.6, duration: 750, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 750, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, []);

  return (
    <TouchableOpacity
      activeOpacity={0.88}
      style={styles.liveCard}
      onPress={() => {
        captureEvent('home_screen_click', {section: 'live_astrologer_card', label: astrologer?.name});
        navigation.navigate('LiveViewerScreen', {
          sessionId: astrologer.sessionId,
          astrologer,
        });
      }}>
      <FastImage
        source={{uri: astrologer.profileImage || astrologer.image}}
        style={styles.liveCardImage}
        resizeMode={FastImage.resizeMode.cover}
      />
      {/* Bottom scrim so the name/topic stay readable over any photo — a real
          gradient (react-native-svg is already a linked dependency, so this
          needs no native rebuild / stays OTA-shippable), not a flat tint. */}
      {/* pointerEvents="none" is load-bearing, not tidiness. This scrim covers the
          whole card, and on iOS a view on top of a touchable swallows the tap --
          the card simply would not open. Android delivers the touch through, which
          is why this only showed up on the iPad. Same rule for any decorative
          overlay inside a Touchable. */}
      <Svg height="100%" width="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <LinearGradient id="liveCardGradient" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0.45" stopColor="#000000" stopOpacity={0} />
            <Stop offset="1" stopColor="#000000" stopOpacity={0.82} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#liveCardGradient)" />
      </Svg>

      <View style={styles.liveBadge}>
        <Animated.View style={[styles.livePulseDot, { transform: [{ scale: pulseAnim }] }]} />
        <Text style={styles.liveBadgeText}>{t('common.live').toUpperCase()}</Text>
      </View>

      <View style={styles.liveCardInfo}>
        <Text style={styles.liveCardName} numberOfLines={1}>{astrologer.name}</Text>
        {!!astrologer.specialties?.[0]?.name && (
          <Text style={styles.liveCardTopic} numberOfLines={1}>{specialtyLabel(astrologer, language, t)}</Text>
        )}
        <StarRating
          rating={astrologer.rating}
          totalReviews={astrologer.totalReviews}
          size={11}
          style={styles.liveCardStars}
        />
        <View style={styles.liveCardMetaRow}>
          {!!astrologer.experience && (
            <Text style={styles.liveCardMeta} numberOfLines={1}>
              {experienceLabel(astrologer.experience, language, t)}
            </Text>
          )}
          {!!astrologer.language?.length && (
            <>
              <Text style={styles.liveCardMetaDot}>•</Text>
              <Text style={styles.liveCardMeta} numberOfLines={1}>
                {spokenLanguages(astrologer.language, language, t)}
              </Text>
            </>
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
};

const BlogItem = ({blog, navigation, language}) => {
  const title = language === 'Hindi' ? (blog.hindi?.title || blog.title) : blog.title;
  // Was always blog.metaDescription regardless of language — the title above
  // already checked for a Hindi variant, but this excerpt line never did, so a
  // fully Hindi-translated blog still showed its English excerpt underneath.
  const metaDescription = language === 'Hindi'
    ? (blog.hindi?.metaDescription || blog.metaDescription)
    : blog.metaDescription;
  return (
    <TouchableOpacity
      onPress={() => {
        captureEvent('home_screen_click', {section: 'blog_card', label: title});
        navigation.navigate('BlogScreen', {data: blog});
      }}
      style={styles.blogCard}>
      <FastImage style={styles.blogImg} source={{uri: blog.thumbnail}} resizeMode={FastImage.resizeMode.cover} />
      <Text style={styles.blogTitle}>{title}</Text>
      <Text style={styles.blogContent} numberOfLines={2} ellipsizeMode="tail">
        {metaDescription}
      </Text>
    </TouchableOpacity>
  );
};

// Marquee geometry and speed. The card is a fixed width, so one set's width is
// exact and the wrap point needs no measurement — which is what let the scroll-
// based marquee be replaced by a transform (see the animation effect below).
const MARQUEE_ITEM_WIDTH = scale(178) + scale(15); // AstrologerCard width + marginRight
const MARQUEE_SPEED_PX_PER_SEC = 26; // roughly the old 1px-per-16ms drift

// Scroll offsets (px) for the floating Chat/Talk bar: fully hidden until
// HIDDEN_UNTIL, slides in between the two, fully shown (and tappable) past SHOW_AT.
const CONSULT_BAR_HIDDEN_UNTIL = 30;
const CONSULT_BAR_SHOW_AT = 110;

// How far the free-call gift bubble slides up, in lockstep with ConsultBar's own
// slide-in (same scroll thresholds below), so the two never occupy the same band in
// the bottom-right corner once ConsultBar appears. Matches ConsultBar's rendered
// height (fixedBtn padding + text + its own vertical margins) with a little extra
// clearance, not just half of it — a label under the gift icon pushes its own
// footprint taller than the bubble alone.
const GIFT_BUBBLE_LIFT = 78;

// Once per app launch, Home checks whether the customer has a chat that is still
// running (their app was closed or restarted mid-chat) and takes them back into it.
let resumeChatChecked = false;

// The floating Chat/Talk bar, as its own component so that showing or hiding it
// never re-renders all of Home. The slide is driven natively by `scrollY`; Home
// flips only whether it is tappable, through the ref, when the scroll crosses
// CONSULT_BAR_SHOW_AT.
const ConsultBar = React.memo(React.forwardRef(function ConsultBar({ scrollY, onChat, onCall, t }, ref) {
  const [tappable, setTappable] = useState(false);
  React.useImperativeHandle(ref, () => ({ setTappable }), []);
  const slideStyle = React.useMemo(() => ({
    opacity: scrollY.interpolate({
      inputRange: [CONSULT_BAR_HIDDEN_UNTIL, CONSULT_BAR_SHOW_AT],
      outputRange: [0, 1],
      extrapolate: 'clamp',
    }),
    transform: [{
      translateY: scrollY.interpolate({
        inputRange: [CONSULT_BAR_HIDDEN_UNTIL, CONSULT_BAR_SHOW_AT],
        outputRange: [140, 0],
        extrapolate: 'clamp',
      }),
    }],
  }), [scrollY]);
  return (
    // pointerEvents keeps the hidden bar from catching taps.
    <Animated.View
      pointerEvents={tappable ? 'box-none' : 'none'}
      style={[styles.fixedBtnView, slideStyle]}>
      <TouchableOpacity onPress={onChat} style={styles.fixedBtn}>
        <MaterialIcons name="wechat" size={22} color={COLORS.AstroMaroon} />
        <Text style={styles.fixedBtnTxt} numberOfLines={2}>{t('home.chatWithAstrologer')}</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={onCall} style={styles.fixedBtn}>
        <MaterialIcons name="add-call" size={22} color={COLORS.AstroMaroon} />
        <Text style={styles.fixedBtnTxt} numberOfLines={2}>{t('home.talkToAstrologer')}</Text>
      </TouchableOpacity>
    </Animated.View>
  );
}));

const Home = ({navigation}) => {
  const { t, language } = React.useContext(LanguageContext);
  const [modalVisible, setModalVisible] = useState(false);
  const [selectedReview, setSelectedReview] = useState(null);
  // Every section starts from the data prepared before Home opened (see
  // utils/homePreload.js — loaded into memory during the splash). With it, the
  // first frame already shows cards, banners and tiles, and each section's
  // loading spinner is skipped. The fetches below still run and update in place.
  const [loading, setLoading] = useState(() => !getHomeMemory(HOME_KEYS.categories));
  const [loadingBlogs, setLoadingBlogs] = useState(() => !getHomeMemory(HOME_KEYS.blogs));
  const [loadingAstrologer, setLoadingAstrologer] = useState(() => !getHomeMemory(HOME_KEYS.astrologers));
  const [topRatedReviews, setTopRatedReviews] = useState(() => getHomeMemory(HOME_KEYS.reviews) || []);
  const [error, setError] = useState(null);
  const [errroBlogs, setErrorBlogs] = useState(null);
  const [errorAstrologer, setErrorAstrologer] = useState(null);
  const [categories, setCategories] = useState(() => getHomeMemory(HOME_KEYS.categories) || null);
  const [blogs, setBlogs] = useState(() => getHomeMemory(HOME_KEYS.blogs)?.blogs || null);
  const [blogsToshow, setBlogsToShow] = useState(() => getHomeMemory(HOME_KEYS.blogs)?.blogsToShow || null);
  const [astrologer, setAstrologer] = useState(() => getHomeMemory(HOME_KEYS.astrologers) || null);
  const [astrologerToShow, setAstrologerToShow] = useState(() => getHomeMemory(HOME_KEYS.astrologers) || null);
  const [errorReview, setErrorReview] = useState(null);
  const [loadingReview, setLoadingReview] = useState(() => !getHomeMemory(HOME_KEYS.reviews));
  // "What Our Clients Say" pages in REVIEW_PAGE at a time (owner, 2026-12-15:
  // every review, not only five). Refs, not state, so the scroll handler reads
  // the current values without re-rendering the whole Home screen per page.
  const reviewsNextOffsetRef = useRef(0);
  const reviewsHasMoreRef = useRef(false);
  const reviewsLoadingMoreRef = useRef(false);
  const [loadingMoreReviews, setLoadingMoreReviews] = useState(false);
  const [liveAstro, setLiveAstro] = useState(() => getHomeMemory(HOME_KEYS.live) || []);
  // The greeting is chosen once per Home mount from the prepared list, so it is on
  // screen from the first frame and doesn't swap a moment later.
  const [thought, setThought] = useState(() => pickNextGreeting(getHomeMemory(HOME_KEYS.thoughts)));
  const [user, setUser] = useState(null);
  const [astroServices, setAstroServices] = useState(() => getHomeMemory(HOME_KEYS.astroServices) || []);
  // Lifts the intro splash (utils/appReady.js). The two sections that visibly
  // build themselves are the astrologer carousel and the category circles, so the
  // splash stays up until both are settled and Home can be revealed already drawn
  // rather than assembling in front of the customer. markHomeReady is one-shot, so
  // later refreshes don't re-trigger anything; App.js also caps the wait, so a
  // section that never resolves cannot strand the splash.
  useEffect(() => {
    if (!loadingAstrologer && !loading) markHomeReady();
  }, [loadingAstrologer, loading]);

  const [freeChatOfferVisible, setFreeChatOfferVisible] = useState(false);
  // True only while the customer can still claim the free chat AND the admin has it
  // switched on. Drives which banners show and what tapping one does.
  const [freeChatEligible, setFreeChatEligible] = useState(false);
  const [freeChatOfferDismissed, setFreeChatOfferDismissed] = useState(false);

  // Whether this customer has already spent their free 5-minute chat. The SECOND Home
  // banner advertises that offer, so it is on screen only until they use it (owner,
  // 2026-10-04) — after that the slot disappears rather than carrying other content.
  //
  // DELIBERATELY NOT `freeChatEligible`, even though it looks like the same question.
  // That one starts false and only turns true after three sequential network calls
  // (profile -> consultation check -> persona), because it also gates what TAPPING a
  // banner does and so must fail closed. Hanging the banner's visibility on it would
  // make a new customer watch the banner pop in and shove the astrologer list down,
  // seconds after Home had finished painting. This flag answers the narrower, purely
  // cosmetic question, starts from the profile the app already persisted, and is only
  // ever corrected towards "used" — so the first frame is right for both cohorts and
  // the slot never appears late.
  const [freeChatUsed, setFreeChatUsed] = useState(false);
  useEffect(() => {
    let alive = true;
    // The same `userData` blob fetchUserProfile writes below, so this is last launch's
    // answer. A miss or a parse failure leaves it showing, which is the safe side: an
    // extra banner is a cosmetic cost, a missing one loses the offer its only route in.
    AsyncStorage.getItem('userData')
      .then((raw) => {
        if (!alive || !raw) return;
        if (JSON.parse(raw)?.freeBotChatCredited) setFreeChatUsed(true);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // Returns true when it has handled the tap, which stops PlacementBanner
  // following the banner's own action. Only claims the tap while the customer is
  // genuinely still eligible AND the persona actually loaded — otherwise the
  // banner behaves as an ordinary banner and goes where the admin pointed it.
  // Only ever REVOKES eligibility, never grants it: Home's full profile load is
  // what decides a customer is eligible in the first place (it also checks the
  // admin switch and the persona). This is the cheap correction for the one thing
  // that can change while Home stays mounted -- the offer being spent.
  const refreshFreeChatEligibility = useCallback(async () => {
    if (!freeChatEligible) return;
    try {
      const token = await AsyncStorage.getItem('token');
      if (!token) return;
      const res = await Instance.get('/api/users/profile', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.data?.data?.freeBotChatCredited) {
        setFreeChatEligible(false);
        setFreeChatUsed(true);
      }
    } catch (_) {
      // Leave it as-is: a failed check must not hand out a second free chat, and
      // must not wrongly withdraw one either.
    }
  }, [freeChatEligible]);

  const openFreeChatFromBanner = useCallback(() => {
    if (!freeChatEligible || !freeChatPersona) return false;
    setFreeChatOfferVisible(true);
    return true;
  }, [freeChatEligible, freeChatPersona]);
  const [freeChatPersona, setFreeChatPersona] = useState(null);
  // Free 7-minute intro call. `freeCall` is the server's answer in full
  // ({enabled, eligible, offer, booking}); the client never decides eligibility.
  const [freeCall, setFreeCall] = useState(null);
  const [freeCallVisible, setFreeCallVisible] = useState(false);
  // How the offer was opened, threaded into every free-call event so the funnel can
  // separate the auto-popup from a customer who came back via the gift bubble.
  const [freeCallSource, setFreeCallSource] = useState('auto');
  // True once the free call popup is out of the way for this visit: it was never
  // auto-opened, or the customer closed it or booked. The Home mascot tip waits for it.
  const [freeCallHandled, setFreeCallHandled] = useState(false);
  // True when the sheet is reopened after the customer filled in their birth details,
  // so it opens on the time slots instead of the intro they already went past.
  const [freeCallStartAtSlots, setFreeCallStartAtSlots] = useState(false);

  // The floating "Chat with Astrologer" / "Talk To Astrologer" bar follows the
  // scroll position: hidden at the top of Home, slides up from the bottom as the
  // customer scrolls down, and slides back out of sight when they return to the top.
  //
  // WHY IT IS DRIVEN NATIVELY. The first version toggled a spring from JS in
  // onScroll. Home's JS thread is busy (marquees, banners, many cards), so scroll
  // events were coalesced and dropped — measured on-device: one event delivered for
  // two full swipes, and the bar appeared ~2s late or not at all. Here the position
  // is mapped straight from the native scroll offset (Animated.event with
  // useNativeDriver), so the slide cannot lag. JS only decides whether the bar is
  // TAPPABLE, and also re-checks on drag/momentum end, which are always delivered.
  // Guide mascot tip on Home (utils/mascotTips.js): which variant is showing, or null.
  // homeTipDecidedRef stops it being re-decided after it was shown or skipped once.
  const [homeTip, setHomeTip] = useState(null);
  const homeTipDecidedRef = useRef(false);
  const homeTipVisibleRef = useRef(false);

  const homeScrollY = useRef(new Animated.Value(0)).current;
  // Pulsing red dot on the "an astrologer is live" strip below, same loop pattern
  // as AstrologerItem's live-card dot, just owned here since this strip lives in
  // the main Home render rather than a sub-component.
  const pulseAnim = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {toValue: 1.5, duration: 700, useNativeDriver: true}),
        Animated.timing(pulseAnim, {toValue: 1, duration: 700, useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulseAnim]);
  // Drives the gift bubble's own slide-up, same inputRange as ConsultBar's slideStyle
  // below, so the two move together instead of one appearing already-overlapped for a
  // frame before the other catches up.
  const giftLiftStyle = React.useMemo(() => ({
    transform: [{
      translateY: homeScrollY.interpolate({
        inputRange: [CONSULT_BAR_HIDDEN_UNTIL, CONSULT_BAR_SHOW_AT],
        outputRange: [0, -GIFT_BUBBLE_LIFT],
        extrapolate: 'clamp',
      }),
    }],
  }), [homeScrollY]);
  const consultBarRef = useRef(null);
  const consultBarShownRef = useRef(false);
  const syncConsultBarTappable = useCallback((e) => {
    const shouldShow = (e?.nativeEvent?.contentOffset?.y || 0) > CONSULT_BAR_SHOW_AT;
    if (shouldShow === consultBarShownRef.current) return;
    consultBarShownRef.current = shouldShow;
    // Only the bar re-renders — see ConsultBar.
    consultBarRef.current?.setTappable(shouldShow);
    // The Home mascot tip sits where the bar slides in, so scrolling down closes it.
    if (shouldShow && homeTipVisibleRef.current) {
      homeTipVisibleRef.current = false;
      setHomeTip(null);
    }
  }, []);
  const openChatFromBar = useCallback(() => {
    captureEvent('home_screen_click', {section: 'fixed_bar_chat'});
    navigation.navigate('Chat');
  }, [navigation]);
  const openCallFromBar = useCallback(() => {
    captureEvent('home_screen_click', {section: 'fixed_bar_call'});
    navigation.navigate('Call');
  }, [navigation]);
  const handleHomeScroll = React.useMemo(
    () => Animated.event(
      [{ nativeEvent: { contentOffset: { y: homeScrollY } } }],
      { useNativeDriver: true, listener: syncConsultBarTappable },
    ),
    [homeScrollY, syncConsultBarTappable],
  );

  // const [categories, setCategories] = useState([])
  // const [topReviews, setTopReviews] = useState(null);
  const {height} = Dimensions.get('window');
  // console.log("b;log to showww", blogsToshow);
  const images = [
    require('../../assets/images/mainlogo.jpeg'),
    require('../../assets/images/banner.jpeg'),
  ];
  const [isWaiting, setIsWaiting] = useState(false);
  // Declares this modal to the presentation registry so root-level popups
  // (StatusPopup / CustomAlert / ...) wait for it instead of colliding with
  // it on iOS. See utils/modalPresentation.
  useModalPresence(modalVisible || isWaiting);
  const [waitingAstroName, setWaitingAstroName] = useState('');

  const listRef = React.useRef(null);
  const scrollOffset = React.useRef(0);
  const isAutoScrolling = React.useRef(true);

  // Call signaling refs — mirror the Call.js (Talk-To-Experts) pattern.
  // Mount-time socket joins the customer's personal room so call_accepted arrives
  // reliably even if the vendor accepts within seconds.
  const socketRef = React.useRef(null);
  const callChannelRef = React.useRef(null);
  const navigatedRef = React.useRef(false);
  // Server-polled outcome for the in-flight request — the backstop behind the socket and
  // Realtime paths. See utils/awaitRequestOutcome.js. Shared by the audio and video call
  // sites below, which already share cancelCall.
  const outcomePollerRef = React.useRef(null);
  // Tracks the in-flight call request so cancel/back can mark it cancelled + notify the vendor
  const activeCallRef = React.useRef(null);

  // Chat — same shared hook every other Chat button in the app already uses. This card's
  // Chat button used to navigate to PersonToPersonChat.js, which calls a POST /api/sessions
  // endpoint that does not exist anywhere in the backend (confirmed via grep) — every tap
  // failed silently. Real Chat entry points (Chat.js, ExpertsList.js, AstrologerInfo.js,
  // SearchScreen.js) all use this hook; Home's card button now matches them.
  const { requesting, requestAstro, sendChatRequest, cancelRequest, submitting: chatSubmitting } = useChatRequest(navigation);
  const { purchase: purchaseFreeService } = useFreeServicePurchase();

  // ── Guide mascot: first visit to Home ────────────────────────────────────────
  // One tip, once per customer, pointing at the free chat. Shown only while the
  // customer has NOT used their free chat yet, and only AFTER the free call popup
  // is done with (closed or booked), so the two offers never compete. Never while
  // one of Home's own popups is open, and never while Home is not on screen.
  const homeFocused = useIsFocused();
  useEffect(() => {
    if (homeTipDecidedRef.current || !user || !freeCallHandled) return undefined;
    if (!homeFocused || freeCallVisible || freeChatOfferVisible || isWaiting || requesting) return undefined;
    const timer = setTimeout(async () => {
      if (homeTipDecidedRef.current) return;
      homeTipDecidedRef.current = true;
      const id = TIP_IDS.homeFreeChat;
      if (!freeChatEligible || !freeChatPersona) return;
      // Make sure THIS customer's "already seen" flags are the ones loaded.
      await syncMascotTipsCustomer();
      if (!canShowTip(id)) return;
      markTipSeen(id);
      trackTipShown(id);
      homeTipVisibleRef.current = true;
      setHomeTip(id);
    }, 2500);
    return () => clearTimeout(timer);
  }, [user, freeCallHandled, homeFocused, freeCallVisible, freeChatOfferVisible, isWaiting, requesting, freeChatEligible, freeChatPersona]);

  const closeHomeTip = () => {
    homeTipVisibleRef.current = false;
    setHomeTip(null);
  };
  const homeTipActions = () => [{ label: t('mascot.action.startFreeChat'), onPress: () => {
    trackTipAction(homeTip, 'start_free_chat');
    closeHomeTip();
    openFreeChatFromBanner();
  } }];

  React.useEffect(() => {
    getAstroServices()
      .then(list => {
        setAstroServices(list);
        saveHomeData(HOME_KEYS.astroServices, list);
      })
      .catch(err => console.log('Failed to load astro services:', err.message));
  }, []);

  // The /api/remedy-categories fetch that used to live here went with the
  // "Astrowani Remedies" row (removed 2026-09-05) — it was the row's only consumer,
  // so keeping it would have been a request on every Home mount feeding nothing.
  // The Remedies tab still fetches it for its own use.

  // Icon map moved to utils/astroServiceRoutes.js alongside the route map, and
  // re-keyed from `category` to the stable service `key` — same images, one copy.
  //
  // Route map moved to utils/astroServiceRoutes.js — AstroReportsScreen needs the same
  // one, and two copies would drift the moment a service is added.
  const handleAstroServiceSelect = service => {
    captureEvent('home_screen_click', {section: 'astro_report_card', label: service.title || service.key});
    const routeName = routeForService(service.key);
    if (routeName) navigation.navigate(routeName);
  };

  React.useEffect(() => {
    const setup = async () => {
      const authToken = await AsyncStorage.getItem('token');
      socketRef.current = io(SOCKET_URL, { auth: { token: authToken } });
      socketRef.current.on('connect', async () => {
        const userStr = await AsyncStorage.getItem('userData');
        const u = userStr ? JSON.parse(userStr) : null;
        if (u?.id) socketRef.current.emit('join_room', u.id);
      });
      // console.LOG, not console.error: a transient socket timeout is expected on a
      // flaky connection (the client retries on its own) and is not an error the user
      // or a dev needs a full-screen LogBox redbox for. Same convention already applied
      // to the vendor app's connect_error handler for exactly this reason.
      socketRef.current.on('connect_error', err =>
        console.log('[HomeScreen] Socket error:', err.message),
      );
      // Real-time popup for when a referral of theirs pays out (sessionManager's
      // maybeRewardReferral emits this to the referrer's personal room) — the FCM
      // push already covers the backgrounded case, this covers app-open.
      socketRef.current.on('referral_rewarded', ({ amount }) => {
        showStatusPopup({
          variant: 'success',
          title: 'Referral Reward!',
          message: `You earned ₹${amount}: a friend you referred just completed their first paid session.`,
        });
      });
      // Admin-triggered referral popup (astrowani-admin's Referral Popup page) —
      // shows the same ReferralPromptHost used after a free chat, with the
      // admin's own title/message instead of the default copy.
      socketRef.current.on('show_referral_popup', ({ title, body }) => {
        showReferralPrompt(title, body);
      });
      // Admin-pushed store prompts (astrowani-admin's App Prompts page). The update
      // host re-runs its own server check before showing anything, so a broadcast
      // sent to everyone cannot raise "please update" on an already-current build.
      socketRef.current.on('show_update_popup', ({ title, body }) => {
        showAppUpdatePrompt({ title, message: body });
      });
      // force: an admin asking explicitly overrides the usual "used it enough yet"
      // gates — but NOT the "already rated" rule, which is honoured in every path.
      socketRef.current.on('show_review_popup', () => {
        // Routed to the one surviving rating card ("How are we doing?"). It carries its
        // own copy, so the admin's title/body are not used here.
        showRateAstrowani({ context: 'admin' });
      });
    };
    setup();
    return () => {
      if (callChannelRef.current) supabase.removeChannel(callChannelRef.current);
      if (socketRef.current) socketRef.current.disconnect();
    };
  }, []);
  
  // Marquee buffer — was Array(1000).fill(...).flat(), a 30,000+ element array
  // for a ~30-astrologer list, held for as long as Home is mounted. 6 copies is
  // Repeated copies are what make this carousel loop endlessly: the interval
  // below scrolls continuously and silently rewinds by exactly one copy's width
  // once it crosses into the last copy. Identical content makes that invisible.
  //
  // The count ADAPTS to the list length rather than being a fixed 6, because this
  // list is no longer virtualized (see the ScrollView note further down) -- every
  // copy is a real mounted view now, so a fixed multiplier would hold 6x a long
  // astrologer list in memory. Bounding the TOTAL keeps memory flat however many
  // astrologers exist, while still giving a short list enough copies that one copy
  // stays comfortably wider than the screen (with only 2-3 astrologers two copies
  // can be narrower than the viewport, which makes the rewind visible and leaves
  // the list barely scrollable).
  // How many DISTINCT astrologers one copy of the loop holds. Two copies are
  // rendered below, so this row mounts at most 2x this many cards however many
  // astrologers exist.
  //
  // MARQUEE_REPEAT and loopedAstrologers used to live here and applied exactly
  // this bound — but nothing rendered them: the marquee below loops over the FULL
  // list twice. Measured on an Android 12 device 2026-10-08 with 54 astrologers
  // live, this row mounted 108 cards and the one in AnimatedAstrologerMarquee
  // another 108, making Home's FIRST RENDER take 6.07 SECONDS. That is what wedged
  // the JS thread for ~12s on cold start (App.js's 5s MAX_SPLASH_MS cap could not
  // even fire — it ran 13s late), and it got worse with every astrologer added.
  const MARQUEE_CARDS_PER_COPY = 12;

  // Measured native content width of the looped list (all MARQUEE_REPEAT copies).
  // Used to silently rewind by exactly one copy's width once we scroll into the
  // last copy — since every copy renders identical items, the jump is visually
  // imperceptible, and it keeps scrollOffset bounded forever instead of running
  // off the end of a fixed-size array.
  const contentWidthRef = React.useRef(0);

  // ── Marquee animation ──────────────────────────────────────────────────────
  // Driven by translateX, deliberately NOT by scrolling. The previous version
  // called scrollToOffset() every 16ms, and on iOS a scroll event cancels any
  // press in flight — measured on-device as the card's onPressIn firing while
  // onPress never did, which left every card and button in this row dead.
  // Moving pixels emits no scroll events, so the animation and working taps are
  // no longer in tension.
  // The set is rendered twice, so translating by exactly one set's width wraps
  // seamlessly and can restart from 0 with nothing visibly jumping.
  // astrologerToShow starts as null and stays null until the fetch resolves, so both
  // of these MUST tolerate it. Spreading it unguarded threw
  // "TypeError: Cannot convert null value to object" out of this very useMemo on the
  // first render of Home — fatal, unhandled, on every cold start, which took the whole
  // app down before it drew anything. Reported from a real iPad on 2026-09-03 (Sentry
  // 3b67c270), and the reason iOS Home was dead on bundle 01a0634c.
  // Every other reader of this value already guards (see the `?.length` and the
  // `if (!astrologerToShow)` above); these two were the exceptions.
  // This row offers Chat and Call, so it leads with astrologers who can take
  // one RIGHT NOW. The slice is what makes the ordering load-bearing rather
  // than cosmetic: only the first MARQUEE_CARDS_PER_COPY are ever rendered, so
  // before this an offline astrologer sitting early in the table permanently
  // occupied a slot a reachable one could never reach. See utils/astrologerOrder.js.
  const marqueeSet = React.useMemo(
    () =>
      astrologerToShow?.length
        ? orderForSection(astrologerToShow, ['chat', 'call']).slice(0, MARQUEE_CARDS_PER_COPY)
        : [],
    [astrologerToShow],
  );
  const marqueeItems = React.useMemo(
    () => (marqueeSet.length ? [...marqueeSet, ...marqueeSet] : []),
    [marqueeSet],
  );
  // Width of ONE copy, so it must follow marqueeSet and not the full list — this
  // is the wrap distance, and the unbounded length would translate the row far
  // past the end of what is actually rendered.
  const marqueeSetWidth = marqueeSet.length * MARQUEE_ITEM_WIDTH;

  // Auto-glides at a constant speed AND can be dragged left/right by the
  // customer — still with no scroll events (see useDraggableMarquee).
  const {offset: marqueeOffset, panHandlers: marqueePanHandlers} =
    useDraggableMarquee(marqueeSetWidth, MARQUEE_SPEED_PX_PER_SEC);
  // Memoized: a fresh Animated.multiply each render would mint a new native
  // node attached to the same view on every Home re-render.
  const marqueeX = React.useMemo(
    () => Animated.multiply(marqueeOffset, -1),
    [marqueeOffset],
  );

  // Cancel the in-flight call request and tear down listeners/timeout.
  // Also marks the request 'cancelled' in Supabase + tells the vendor so their
  // incoming-call popup dismisses (keeps both apps in sync on back/cancel/timeout).
  // status: 'cancelled' (user abandoned) | 'missed' (timeout, no answer) | 'rejected' (vendor declined).
  // On 'rejected' the vendor already set the row status, so we don't overwrite it.
  const cancelCall = (msg, status = 'cancelled', title = 'Call Ended') => {
    if (navigatedRef.current) return;
    navigatedRef.current = true;
    if (outcomePollerRef.current) { outcomePollerRef.current.stop(); outcomePollerRef.current = null; }
    const active = activeCallRef.current;
    activeCallRef.current = null;
    if (active?.requestId) {
      if (status !== 'rejected') {
        markRequestStatus('call', active.requestId, status);
      }
      // Fast path: socket event so the vendor popup closes immediately.
      socketRef.current?.emit('cancel_call', {
        astrologer_id: active.astrologerId,
        requestId: active.requestId,
        roomId: active.roomId,
      });
    }
    if (callChannelRef.current) {
      supabase.removeChannel(callChannelRef.current);
      callChannelRef.current = null;
    }
    socketRef.current?.off('call_accepted');
    socketRef.current?.off('call_rejected');
    setIsWaiting(false);
    if (msg) {
      showStatusPopup({
        title,
        message: msg,
        variant: status === 'missed' ? 'missed' : status === 'rejected' ? 'busy' : 'info',
      });
    }
  };

  const getRoomTokenWebCall = async item => {
    if (!(await ensureProfileComplete(navigation, 'audio_call'))) return null;
    try {
      const token = await AsyncStorage.getItem('token');
      const userEntireData = JSON.parse(await AsyncStorage.getItem('userData'));

      // Wallet check — need at least 5 minutes worth (matches Call.js).
      const pricePerMin = Number(item.chargePerMinute || item.pricing || 0);
      const minRequired = pricePerMin * 5;
      let balance;
      try {
        balance = await getWalletBalance();
      } catch (walletErr) {
        Alert.alert(t('common.error'), t('alerts.failedWalletCheck'));
        return null;
      }
      if (balance < minRequired) {
        showInsufficientBalanceAlert({ navigation, minRequired, balance, t, intent: 'call' });
        return null;
      }

      // The microphone is settled BEFORE the astrologer's phone rings. The call screen used
      // to ask on mount, where the dialog raced its own 45s connect watchdog and lost — see
      // src/utils/callPermissions.js. Placed after the wallet check so nobody is asked for a
      // permission they need only for a call they cannot afford.
      if (!(await ensureCallPermissions({label: 'Home/audio'}))) {
        Alert.alert(t('call.permissionRequired'), t('call.micPermissionMsg'));
        return null;
      }

      navigatedRef.current = false;
      setIsWaiting(true);
      setWaitingAstroName(item.name);

      const response = await axios.post(
        `${SOCKET_URL}/api/call/initiate`,
        { receiverId: item.userId, callType: 'audio', callerRole: 'customer', name: item.name },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      if (response.status !== 200) {
        setIsWaiting(false);
        Alert.alert(t('common.error'), response.data.error || 'Unexpected Error');
        return null;
      }
      captureEvent('call_initiated', {call_type: 'audio', astrologer_id: item.userId});

      const callerToken = response.data.data?.token?.token || response.data.token?.token || response.data.token;
      const vendorToken = response.data.data?.vendorToken || response.data.vendorToken || callerToken;
      const roomId = response.data.data?.roomId || response.data.roomId;
      const backendSessionId = response.data.data?.sessionId || response.data.sessionId;

      // Row is created server-side now, not by the client — see
      // DATABASE_HARDENING_HANDOFF.md STEP 3. /api/call/initiate above already inserted
      // it and returns its id.
      const requestId = response.data.data?.requestId || response.data.requestId;
      if (!requestId) {
        setIsWaiting(false);
        Alert.alert(t('common.error'), t('alerts.failedRequestAstrologer'));
        return null;
      }
      const requestData = {id: requestId};

      // Remember the in-flight request so cancel/back can notify the vendor
      activeCallRef.current = { requestId: requestData.id, astrologerId: item.userId, roomId };

      const goToCall = dbSessionId => {
        if (navigatedRef.current) return;
        navigatedRef.current = true;
        if (outcomePollerRef.current) { outcomePollerRef.current.stop(); outcomePollerRef.current = null; }
        activeCallRef.current = null; // accepted → don't cancel
        if (callChannelRef.current) {
          supabase.removeChannel(callChannelRef.current);
          callChannelRef.current = null;
        }
        socketRef.current?.off('call_accepted');
        socketRef.current?.off('call_rejected');
        setIsWaiting(false);
        // Audio call → VoiceCallScreen (live audio screen, matches Talk-To-Experts flow)
        navigation.navigate('VoiceCallScreen', {
          token: callerToken,
          sessionId: dbSessionId || backendSessionId,
          recieverName: item.name,
          recieverImage: item.profileImage || '',
          recieverId: item.userId || item._id,
          perMinuteCharge: Number(item.chargePerMinute ?? item.pricing) || 0,
        });
      };

      // Tell backend to ring the vendor via the already-connected mount-time socket
      socketRef.current?.emit('initiate_call', {
        astrologer_id: item.userId,
        customer_id: userEntireData.id,
        customer_name: userEntireData.name || 'Customer',
        call_type: 'audio',
        room_id: roomId,
        room_token: vendorToken,
      });

      // Socket listeners — mount-time socket is already connected and in customer's room
      socketRef.current?.once('call_accepted', data => goToCall(data.sessionId));
      socketRef.current?.on('call_rejected', () =>
        cancelCall(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy'),
      );

      // Supabase Realtime backup (catches acceptance even if socket misses it)
      const channel = supabase
        .channel(`call_request_home_${requestData.id}`)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'call_requests',
            filter: `id=eq.${requestData.id}`,
          },
          payload => {
            if (payload.new.status === 'accepted') {
              goToCall(payload.new.session_id);
            } else if (payload.new.status === 'rejected') {
              cancelCall(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy');
            }
          },
        )
        .subscribe();
      callChannelRef.current = channel;

      // Third path: poll the server. Covers a missed socket/Realtime message and the
      // astrologer accepting from the notification or the draw-over-other-apps overlay.
      outcomePollerRef.current = awaitRequestOutcome({
        kind: 'call',
        requestId: requestData.id,
        label: 'home audio call',
        onAccepted: (sid) => goToCall(sid),
        onClosed: (status) => {
          if (status === 'rejected') cancelCall(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy');
          else if (status === 'missed') cancelCall(t('alerts.notPickedUpAudio'), 'missed', 'Not Answered');
        },
      });

      // Auto-cancel after REQUEST_RING_TIMEOUT_MS (5 min) if nobody responds → missed call
      setTimeout(() => {
        cancelCall(t('alerts.notPickedUpAudio'), 'missed', 'Not Answered');
      }, REQUEST_RING_TIMEOUT_MS);

      return response.data.token;
    } catch (error) {
      setIsWaiting(false);
      if (error?.response?.status === 409) {
        showStatusPopup({ variant: 'busy', title: t('status.astrologerBusyTitle'), message: t('alerts.astrologerBusy') });
        return null;
      }
      Alert.alert(t('common.error'), t('alerts.failedInitiateCall'));
      return null;
    }
  };

  // Video call from a Home card — mirrors getRoomTokenWebCall but callType:'video'
  // and navigates to VideoCallScreen (same flow as the Video-With-Experts tab).
  const initiateVideoCall = async item => {
    if (!(await ensureProfileComplete(navigation, 'video_call'))) return null;
    try {
      const token = await AsyncStorage.getItem('token');
      const userEntireData = JSON.parse(await AsyncStorage.getItem('userData'));

      // Wallet check — need at least 5 minutes worth (video rate).
      const pricePerMin = Number(item.videoPrice || item.chargePerMinute || item.pricing || 0);
      const minRequired = pricePerMin * 5;
      let balance;
      try {
        balance = await getWalletBalance();
      } catch (walletErr) {
        Alert.alert(t('common.error'), t('alerts.failedWalletCheck'));
        return null;
      }
      if (balance < minRequired) {
        showInsufficientBalanceAlert({ navigation, minRequired, balance, t, intent: 'video' });
        return null;
      }

      // The microphone is settled BEFORE the astrologer's phone rings. The call screen used
      // to ask on mount, where the dialog raced its own 45s connect watchdog and lost — see
      // src/utils/callPermissions.js. Placed after the wallet check so nobody is asked for a
      // permission they need only for a call they cannot afford.
      if (!(await ensureCallPermissions({video: true, label: 'Home/video'}))) {
        Alert.alert(t('call.permissionRequired'), t('call.micCameraPermissionMsg'));
        return null;
      }

      navigatedRef.current = false;
      setIsWaiting(true);
      setWaitingAstroName(item.name);

      const response = await axios.post(
        `${SOCKET_URL}/api/call/initiate`,
        { receiverId: item.userId, callType: 'video', callerRole: 'customer', name: item.name },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      if (response.status !== 200) {
        setIsWaiting(false);
        Alert.alert(t('common.error'), response.data.error || 'Unexpected Error');
        return null;
      }
      captureEvent('call_initiated', {call_type: 'video', astrologer_id: item.userId});

      const callerToken = response.data.data?.token?.token || response.data.token?.token || response.data.token;
      const vendorToken = response.data.data?.vendorToken || response.data.vendorToken || callerToken;
      const roomId = response.data.data?.roomId || response.data.roomId;
      const backendSessionId = response.data.data?.sessionId || response.data.sessionId;

      // Row is created server-side now, not by the client — see
      // DATABASE_HARDENING_HANDOFF.md STEP 3. /api/call/initiate above already inserted
      // it and returns its id.
      const requestId = response.data.data?.requestId || response.data.requestId;
      if (!requestId) {
        setIsWaiting(false);
        Alert.alert(t('common.error'), t('alerts.failedRequestAstrologer'));
        return null;
      }
      const requestData = {id: requestId};

      // Remember the in-flight request so cancel/back can notify the vendor
      activeCallRef.current = { requestId: requestData.id, astrologerId: item.userId, roomId };

      const goToCall = dbSessionId => {
        if (navigatedRef.current) return;
        navigatedRef.current = true;
        if (outcomePollerRef.current) { outcomePollerRef.current.stop(); outcomePollerRef.current = null; }
        activeCallRef.current = null; // accepted → don't cancel
        if (callChannelRef.current) {
          supabase.removeChannel(callChannelRef.current);
          callChannelRef.current = null;
        }
        socketRef.current?.off('call_accepted');
        socketRef.current?.off('call_rejected');
        setIsWaiting(false);
        navigation.navigate('VideoCallScreen', {
          token: callerToken,
          sessionId: dbSessionId || backendSessionId,
          recieverName: item.name,
          recieverImage: item.profileImage || '',
          recieverId: item.userId || item._id,
          perMinuteCharge: Number(item.videoPrice) || 0,
        });
      };

      socketRef.current?.emit('initiate_call', {
        astrologer_id: item.userId,
        customer_id: userEntireData.id,
        customer_name: userEntireData.name || 'Customer',
        call_type: 'video',
        room_id: roomId,
        room_token: vendorToken,
      });

      socketRef.current?.once('call_accepted', data => goToCall(data.sessionId));
      socketRef.current?.on('call_rejected', () =>
        cancelCall(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy'),
      );

      const channel = supabase
        .channel(`video_call_request_home_${requestData.id}`)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'call_requests',
            filter: `id=eq.${requestData.id}`,
          },
          payload => {
            if (payload.new.status === 'accepted') {
              goToCall(payload.new.session_id);
            } else if (payload.new.status === 'rejected') {
              cancelCall(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy');
            }
          },
        )
        .subscribe();
      callChannelRef.current = channel;

      // Third path: poll the server. Covers a missed socket/Realtime message and the
      // astrologer accepting from the notification or the draw-over-other-apps overlay.
      outcomePollerRef.current = awaitRequestOutcome({
        kind: 'call',
        requestId: requestData.id,
        label: 'home video call',
        onAccepted: (sid) => goToCall(sid),
        onClosed: (status) => {
          if (status === 'rejected') cancelCall(t('alerts.astrologerBusy'), 'rejected', 'Astrologer Busy');
          else if (status === 'missed') cancelCall(t('alerts.notPickedUpVideo'), 'missed', 'Not Answered');
        },
      });

      // Auto-cancel after REQUEST_RING_TIMEOUT_MS (5 min) if nobody responds → missed call
      setTimeout(() => {
        cancelCall(t('alerts.notPickedUpVideo'), 'missed', 'Not Answered');
      }, REQUEST_RING_TIMEOUT_MS);

      return response.data.token;
    } catch (error) {
      setIsWaiting(false);
      if (error?.response?.status === 409) {
        showStatusPopup({ variant: 'busy', title: t('status.astrologerBusyTitle'), message: t('alerts.astrologerBusy') });
        return null;
      }
      Alert.alert(t('common.error'), t('alerts.failedInitiateVideoCall'));
      return null;
    }
  };
  const fetchUserProfile = async () => {
    try {
      const token = await AsyncStorage.getItem('token');

      if (!token) {
        throw new Error('Token not found');
      }

      const response = await Instance.get('/api/users/profile', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (response.data) {
        const userData = response.data.data;
        // Check if userData is empty object
        if (Object.keys(userData).length === 0) {
          // navigation.navigate('UserProfileScreen', {user: userData});
          // return;
        }
        // ✅ Check if email is missing, null, undefined, or empty string
        if (!userData.email || userData.email.trim() === '') {
          // navigation.navigate('UserProfileScreen', {user: userData});
          // return;
        }
      setUser(userData);
      // Cache the acquisition group for banner targeting on every screen —
      // see utils/viewerSegment.js.
      setViewerSegment(userData.segment);
      // The authoritative answer for the second banner, replacing whatever last
      // launch's cached profile said. Set both ways: a customer who used the offer on
      // another device must lose the banner here too.
      setFreeChatUsed(!!userData.freeBotChatCredited);
      // Store user data in AsyncStorage for chat screens
      await AsyncStorage.setItem('userData', JSON.stringify(userData));

      // Free 5-min bot chat. It no longer opens itself: the customer reaches it by
      // TAPPING one of the two Home banners (see bannerAudience / openFreeChatFromBanner
      // below). All this does is work out whether they can still claim it, so the
      // banners know which behaviour to take.
      //
      // Note there is deliberately no "already seen" gate any more. That flag existed
      // to stop a self-opening popup nagging on every Home mount; a popup the customer
      // opened on purpose should open every time they ask for it, right up until they
      // have actually used the offer.
      // Never eligible on iOS (first App Store build) -- see utils/featureFlags.js.
      // With eligibility off, the banners, the mascot tip and the popup all stay away.
      // `freeChatAllowed` comes from GET /api/users/profile and is the audience gate
      // (backend src/audience.js): the admin can switch the free chat off for a
      // segment, e.g. traffic from a paid ad that already cost money to acquire. It is
      // `true` for everyone until a rule is written, and `true` for any customer with
      // no acquisition source at all — every pre-tracking signup and every iOS
      // customer — unless a rule names `unknown` explicitly. An older build that has
      // never heard of the field sends undefined, which `!== false` reads as allowed,
      // so this can never switch an offer off by accident. The server re-checks it in
      // freeChatAi.js regardless, so this is the UI half, not the enforcement.
      const freeChatAllowed = userData.freeChatAllowed !== false;
      if (FREE_BOT_CHAT_ENABLED && freeChatAllowed && !userData.freeBotChatCredited) {
        const eligible = await isEligibleForFreeConsultation(userData.id);
        if (eligible) {
          // Card content (name/photo/experience/text) is admin-editable —
          // fetched only once we actually intend to show the popup, so
          // ineligible/already-seen customers never make this extra call.
          // The admin's on/off switch (app_settings key free_bot_chat_persona,
          // field `enabled`) is checked here and NOWHERE else, so this fetch
          // must fail CLOSED: if the persona can't be read we don't know
          // whether the offer is still switched on, and showing a free-chat
          // offer the admin has turned off is worse than showing none.
          let offerEnabled = false;
          try {
            const personaRes = await Instance.get('/api/free-bot-chat/persona');
            offerEnabled = personaRes.data?.enabled !== false;
            if (offerEnabled) setFreeChatPersona(personaRes.data);
          } catch (_) {
            // Leaves offerEnabled false — see the fail-closed note above.
          }
          // Must not `return` when disabled: this runs inside
          // fetchUserProfile, whose setLoading(false) is below, so bailing
          // out here left Home stuck on the loading spinner.
          // Eligible AND switched on: the banners now advertise the offer and
          // open it when tapped, rather than it appearing unbidden.
          if (offerEnabled) setFreeChatEligible(true);
        }
      }

      // The free call offer is checked separately (checkFreeCallOffer), in parallel
      // with this, so its popup doesn't wait for the profile and free chat calls.
      }
      setLoading(false);
    } catch (error) {
      console.error('Error fetching user profile:', error);
      setLoading(false);
      // navigation.navigate('UserProfileScreen');
    }
  };

  // Home greeting ("Jai Shree Ram" etc.), managed in the admin's Home Greeting page.
  // Each time Home loads it shows the NEXT active line after the one shown last
  // time, so the greeting changes on every app open. Keyed on the last line's id
  // rather than a position, so adding or removing lines in the admin never skips
  // or repeats oddly. Falls back to /latest if the list endpoint is unavailable.
  const getThoutsOfTheDay = async () => {
    try {
      const { data } = await Instance(`/api/thoughts/active`);
      const lines = Array.isArray(data?.thoughts) ? data.thoughts : [];
      if (lines.length) {
        saveHomeData(HOME_KEYS.thoughts, lines);
        // Already on screen from the prepared list: keep it, rather than swapping
        // the greeting a moment after Home appears. Only pick one if none showed.
        setThought((current) => current || pickNextGreeting(lines));
        return;
      }
    } catch (_) {
      // Fall through to the single latest line.
    }
    return await Instance(`/api/thoughts/latest`)
      .then(response => {
        setThought((current) => current || response?.data);
      })
      .catch(error => {
        console.log('error on getThoutsOfTheDay: ', error);
      });
  };
    // Stale-while-revalidate: hydrate each section from its last-fetched cache
    // immediately (no spinner, no blank gap) while the fresh network response
    // is still in flight, then swap in the real data when it arrives. Keeps
    // the loading flag true through the cache hit so callers that gate on it
    // (pull-to-refresh, etc.) still see a real in-flight fetch.
    const fetchCategories = async () => {
      const cached = getHomeMemory(HOME_KEYS.categories) ?? await readCache('home_categories');
      if (cached) {
        setCategories(cached);
        setLoading(false);
      }
      try {
        const token = await AsyncStorage.getItem('token');
        if (!token) {
          throw new Error('Token not found');
        }
        const response = await Instance.get('/api/categories', {
          headers: {Authorization: `Bearer ${token}`},
        });

        setCategories(response?.data?.categories);
        saveHomeData(HOME_KEYS.categories, response?.data?.categories);
      } catch (err) {
        if (!cached) setError(err.message);
      } finally {
        setLoading(false);
      }
    };
    const fetchBlogs = async () => {
      const cached = getHomeMemory(HOME_KEYS.blogs) ?? await readCache('home_blogs');
      if (cached) {
        setBlogsToShow(cached.blogsToShow);
        setBlogs(cached.blogs);
        setLoadingBlogs(false);
      }
      try {
        const token = await AsyncStorage.getItem('token');
        if (!token) throw new Error('Token not found');
        const response = await Instance.get('/api/blogs', {
          headers: {Authorization: `Bearer ${token}`},
        });
        const sliceData =
          response.data.length >= 6 ? response.data.slice(0, 6) : response.data;
        setBlogsToShow(sliceData);
        setBlogs(response.data);
        saveHomeData(HOME_KEYS.blogs, {blogsToShow: sliceData, blogs: response.data});
      } catch (err) {
        if (!cached) setErrorBlogs(err.message);
      } finally {
        setLoadingBlogs(false);
      }
    };
    const fetchAstrologer = async () => {
      const cached = getHomeMemory(HOME_KEYS.astrologers) ?? await readCache('home_astrologers');
      if (cached) {
        setAstrologerToShow(cached);
        setAstrologer(cached);
        setLoadingAstrologer(false);
      }
      try {
        const token = await AsyncStorage.getItem('token');
        if (!token) throw new Error('Token not found');
        const response = await Instance.get('/api/astrologers', {
          headers: {Authorization: `Bearer ${token}`},
        });
        const astroResponse = response.data.data || [];
        // Show every astrologer in the carousel (no hard slice, no filtering).
        // Per-card Chat/Call buttons reflect each astrologer's toggles (red "Unavailable" when off).
        setAstrologerToShow(astroResponse);
        setAstrologer(astroResponse);
        setErrorAstrologer(null); // clear any stale error from a prior failed attempt
        saveHomeData(HOME_KEYS.astrologers, astroResponse);
      } catch (err) {
        if (!cached) setErrorAstrologer(err.message);
      } finally {
        setLoadingAstrologer(false);
      }
    };

    const getLiveAstro = async () => {
      // Only astrologers actually broadcasting (real lives, not fake "Scheduled").
      return await Instance.get(`/api/live/active`)
        .then(response => {
          const list = response.data.data || [];
          setLiveAstro(list);
          saveHomeData(HOME_KEYS.live, list);
        })
        .catch(error => {
          console.log('getLiveAstro: ', error);
        });
    };

    const fetchTopReviews = async () => {
      const cached = getHomeMemory(HOME_KEYS.reviews) ?? await readCache('home_top_reviews');
      if (cached) {
        setTopRatedReviews(cached);
        setLoadingReview(false);
      }
      try {
        const token = await AsyncStorage.getItem('token');
        if (!token) throw new Error('Token not found');

        const response = await Instance.get(
          `/api/reviews/astrologers/reviews?limit=${REVIEW_PAGE}&offset=0`,
          {
            headers: {Authorization: `Bearer ${token}`},
          }
        );

        const page = readReviewPage(response.data);
        reviewsNextOffsetRef.current = page.nextOffset;
        reviewsHasMoreRef.current = page.hasMore;

        setTopRatedReviews(page.items);
        saveHomeData(HOME_KEYS.reviews, page.items);
      } catch (err) {
        if (!cached) setErrorReview(err.message);
      } finally {
        setLoadingReview(false);
      }
    };

  // Free 7-minute intro call — the offer that replaced the bot chat. ONE call
  // answers "is it on", "is this customer eligible" and "have they already
  // booked", all decided server-side. The popup auto-opens once; after that the
  // floating gift bubble is the way back to it (see the render), which is why the
  // "seen" flag gates only the popup.
  //
  // Runs on its own as soon as Home mounts — not after the profile and free chat
  // calls — and reuses the request the welcome screen already started, so a new
  // customer sees the popup right away instead of several seconds later.
  const checkFreeCallOffer = async () => {
    try {
      const [fc, customerId] = await Promise.all([
        getFreeCallOffer({ usePrefetched: true }),
        AsyncStorage.getItem('customerId'),
      ]);
      setFreeCall(fc);
      let autoOpened = false;
      if (fc.enabled && fc.eligible && customerId) {
        const seen = await hasSeenFreeCallOffer(customerId);
        if (!seen) {
          autoOpened = true;
          setFreeCallSource('auto');
          setFreeCallVisible(true);
        }
      }
      // The Home mascot tip waits for this popup: nothing to wait for if it was
      // not opened, otherwise it becomes true when the customer closes or books.
      if (!autoOpened) setFreeCallHandled(true);
    } catch (_) {
      // getFreeCallOffer resolves to "off" on failure; this only guards surprises.
      setFreeCallHandled(true);
    }
  };

  // A chat that is still active on the server but no longer open in the app — the app
  // was killed, crashed or restarted mid-chat. Take the customer straight back into it,
  // so they can carry on (the backend stops billing and ends the chat if nobody returns;
  // see astrowani-backend/src/sessionManager.js bothParticipantsPresent).
  const resumeActiveChat = async () => {
    if (resumeChatChecked) return;
    resumeChatChecked = true;
    try {
      const customerId = await AsyncStorage.getItem('customerId');
      if (!customerId) return;
      // One request, and the astrologer comes with it. This used to be two direct
      // Supabase reads on the anon key (chat_sessions, then astrologers); the server
      // now answers it so that grant on chat_sessions can be revoked. It applies the
      // same "only a live CHAT with a request_id is resumable" rule and answers null
      // rather than an error when there is nothing to resume.
      const s = await getActiveChatSession();
      if (!s || !s.requestId) return;
      const name = s.astrologer?.name || t('common.astrologer');
      captureEvent('chat_resumed_after_relaunch', { session_id: s.id });
      navigation.navigate('ChatSessionScreen', {
        requestId: s.requestId,
        sessionId: s.id,
        person: { id: s.vendorId, userId: s.vendorId, name, profileImage: s.astrologer?.profilePicUrl || '' },
      });
    } catch (_) {
      // Nothing to resume, or it couldn't be checked — Home carries on as normal.
    }
  };

  // A request to open the free-call sheet from outside Home: a tapped invite (push or
  // notification list), or the low-balance popup. Always asks the server again: the
  // invite may have expired or the customer may have booked since.
  useEffect(() => onFreeCallInviteOpen(async (source = 'invite') => {
    if (source === 'invite') captureEvent('free_call_invite_opened');
    const fc = await getFreeCallOffer();
    setFreeCall(fc);
    if (fc.enabled && fc.eligible) {
      setFreeCallStartAtSlots(false);
      setFreeCallSource(source);
      setFreeCallVisible(true);
    } else if (source === 'low_balance') {
      // Offered because the wallet was short, but the offer is gone by now (booked on
      // another device, or switched off). Recharging is the remaining way forward.
      navigation.navigate('Wallet');
    } else if (fc.booking) {
      showStatusPopup({
        variant: 'info',
        title: translate('freeCall.inviteAlreadyBookedTitle'),
        message: translate('freeCall.inviteAlreadyBookedMsg', { time: fc.booking.label || '' }),
      });
    } else {
      showStatusPopup({
        variant: 'info',
        title: translate('freeCall.inviteExpiredTitle'),
        message: translate('freeCall.inviteExpiredMsg'),
      });
    }
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadAllData = () => {
    resumeActiveChat();
    checkFreeCallOffer();
    getThoutsOfTheDay();
    fetchUserProfile();
    fetchAstrologer();
    fetchCategories();
    fetchBlogs();
    fetchTopReviews();
    getLiveAstro();
  };

  useEffect(() => {
    loadAllData();
    // The gift carried over from the campaign reveal has arrived: this screen's own
    // FreeCallGiftBubble takes it from here (utils/pendingGiftBubble.js). Two identical
    // bubbles in the same corner is one too many.
    hidePendingGift();
  }, []);

  // Refresh the astrologer carousel AND the live strip whenever Home regains focus (catches
  // vendor toggle changes, and someone starting/ending a broadcast while this screen wasn't
  // focused).
  useFocusEffect(
    useCallback(() => {
      fetchAstrologer();
      getLiveAstro();
      refreshFreeChatEligibility();
    }, [refreshFreeChatEligibility]),
  );

  // Ask customers who have never been asked to allow notifications, once they have
  // been on Home for a few seconds, once per app launch (utils/homeNotifyPrompt.js). New sign-ups were otherwise never asked in their first
  // visit (see utils/homeNotifyPrompt.js). Cancelled if they leave Home first.
  useFocusEffect(
    useCallback(() => {
      const t = setTimeout(() => { maybeAskForNotificationsOnHome(); }, 8000);
      return () => clearTimeout(t);
    }, []),
  );

  // Live sync — re-fetch the carousel when any astrologer row changes.
  // Unique channel name per mount: a fixed name makes supabase.channel() return an
  // already-subscribed channel, and chaining .on() after subscribe() throws
  // ("cannot add postgres_changes callbacks ... after subscribe()").
  // Was a per-screen Supabase Realtime subscription to the whole astrologers
  // table. Now a debounced socket signal fanned out by the backend — see
  // hooks/useAstrologerListSync.js for why that matters at scale.
  // Also re-fetches the "Live Astrologers" strip — going live/ending a broadcast is a write
  // to this same astrologers row (is_live), so the same signal covers both; previously only
  // the carousel refreshed, leaving the live strip stuck showing "No one live" until the
  // customer manually pulled to refresh or reopened the app (reported 2026-08-08).
  useAstrologerListSync(() => { fetchAstrologer(); getLiveAstro(); });

  // Live sync — re-fetch the blog carousel when the admin publishes/edits a blog.
  // Was its own independent unfiltered Supabase Realtime subscription on
  // `blogs` — on top of BlogList.js's separate one for the same table (same
  // anti-pattern the astrologer sync above already replaced). Now shares the
  // one backend fanout via hooks/useBlogListSync.js.
  useBlogListSync(() => { fetchBlogs(); });

  // "Astrology | Pujas": the switch in the top bar (components/SideToggle.js, read
  // through utils/homeMode.js). Switching sides starts the new side from the top.
  const homeMode = useHomeMode();
  // The one-time tip on the Astrology | Pujas switch waits while the free-call popup is up.
  useEffect(() => { setSideTipBlocked(freeCallVisible); }, [freeCallVisible]);
  const homeScrollRef = useRef(null);
  useEffect(() => {
    try { homeScrollRef.current?.scrollTo?.({ y: 0, animated: false }); } catch (_) { /* not mounted yet */ }
  }, [homeMode]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = () => {
    setRefreshing(true);
    loadAllData();
    setTimeout(() => {
      setRefreshing(false);
    }, 1500);
  };

  const handleMorePress = review => {
    captureEvent('home_screen_click', {section: 'review_card', label: review?.name});
    setSelectedReview(review);
    setModalVisible(true);
  };

  const closeModal = () => {
    setModalVisible(false);
    setSelectedReview(null);
  };
  const handleSearch = () => {
    captureEvent('home_screen_click', {section: 'search'});
    navigation.navigate('SearchScreen', {data: astrologer});
  };

  const openAstrologer = (person) => {
    captureEvent('home_screen_click', {section: 'astrologer_card', label: person?.name});
    navigation.navigate('AstrologerInfo', {person: person});
  };

  // Shared profile-gate check (name, valid email, gender, dob, place of birth).
  const isProfileComplete = () => checkProfileComplete(user);

  const handleChatPress = (item) => sendChatRequest(item);

  const handleServiceSelect = async service => {
    captureEvent('home_screen_click', {section: 'free_service_card', label: service.title});
    const route = FREE_SERVICE_ROUTES[service.title];
    if (!route) return;
    const paid = await purchaseFreeService(route.key, service.title);
    if (paid) navigation.navigate(route.screen);
  };

  const renderAstrologerList = ({item}) => {
    const languages = spokenLanguages(item.language, language, t);
    return (
      <TouchableOpacity
        onPress={() => openAstrologer(item)}
        // The avatar is positioned 40 above this card's top edge, i.e. OUTSIDE its
        // bounds. Android still delivers touches there; iOS does not, so tapping
        // the photo -- the obvious thing to tap -- did nothing at all. hitSlop
        // extends the card's own touch area to cover it, without moving anything.
        hitSlop={{top: verticalScale(40), bottom: 0, left: 0, right: 0}}
        style={styles.AstrologerCard}>
        <View style={styles.AstroImageWrap} pointerEvents={item.isLive ? 'auto' : 'none'}>
          {item.isLive ? (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                captureEvent('home_screen_click', {section: 'live_avatar', label: item.name});
                navigation.navigate('Live');
                navigation.navigate('LiveViewerScreen', {sessionId: item.liveSessionId, astrologer: item});
              }}>
              <View style={styles.liveRing} />
              <FastImage
                resizeMode={FastImage.resizeMode.contain}
                source={{
                  uri:
                    item.profileImage ||
                    'https://cdn-icons-png.flaticon.com/128/3135/3135715.png',
                }}
                style={styles.AstroImage}
              />
              <AstrologerBadge type={item.badgeType} size={scale(80)} />
              <View style={styles.liveTag}>
                <Text style={styles.liveTagText}>{t('common.live') || 'LIVE'}</Text>
              </View>
            </TouchableOpacity>
          ) : (
            <FastImage
              resizeMode={FastImage.resizeMode.contain}
              source={{
                uri:
                  item.profileImage ||
                  'https://cdn-icons-png.flaticon.com/128/3135/3135715.png',
              }}
              style={styles.AstroImage}
            />
          )}
          {!item.isLive && <AstrologerBadge type={item.badgeType} size={scale(80)} />}
        </View>
        <View style={styles.infoWrapper}>
          <Text style={styles.name}>{item.name || 'Name'}</Text>
          <Text style={styles.specialty} numberOfLines={1}>
            {specialtyLabel(item, language, t)}
          </Text>
          <Text style={styles.language} numberOfLines={1}>{languages}</Text>
          <Text style={styles.exp} numberOfLines={1}>{experienceLabel(item.experience, language, t)}</Text>
        </View>
        <View style={styles.btnView}>
          {unreachableState(item) ? (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                const st = unreachableState(item);
                captureEvent('consult_blocked', {reason: unreachableReason(st), intent: 'unknown', astrologer_id: item.userId});
                Alert.alert(t('alerts.unavailable'), t(unreachableAlertKey(st), {name: item.name || 'This astrologer'}));
              }}
              style={styles.offlineBtn}>
              <MaterialIcons name={unreachableIcon(unreachableState(item))} size={moderateScale(12)} color="white" style={{marginRight: 4}} />
              <Text style={styles.unavailableBtnTxt}>{t(unreachableLabelKey(unreachableState(item)))}</Text>
            </TouchableOpacity>
          ) : item.isBusy === true && item.busyReason === 'live' ? (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={async () => {
                if (!(await ensureProfileComplete(navigation, 'live'))) return;
                if (item.liveSessionId) {
                  navigation.navigate('LiveViewerScreen', { sessionId: item.liveSessionId, astrologer: item });
                } else {
                  navigation.navigate('Live');
                }
              }}
              style={styles.liveBtn}>
              <MaterialIcons name="live-tv" size={moderateScale(12)} color="white" style={{marginRight: 4}} />
              <Text style={styles.unavailableBtnTxt}>{t('home.liveNowBtn')}</Text>
            </TouchableOpacity>
          ) : item.isBusy === true ? (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={async () => {
                const { ok } = await requestNotifyMe(item.userId || item._id, 'chat');
                Alert.alert(
                  ok ? "We'll let you know" : t('common.error'),
                  ok ? `We'll notify you when ${item.name || 'this astrologer'} is free.` : 'Could not join the waitlist. Please try again.'
                );
              }}
              style={styles.busyBtn}>
              <MaterialIcons name="schedule" size={moderateScale(12)} color="white" style={{marginRight: 4}} />
              <Text style={styles.unavailableBtnTxt}>
                {formatBusyLabel(item.busySince ? Math.max(0, Math.floor((Date.now() - new Date(item.busySince).getTime()) / 1000)) : 0)}
              </Text>
            </TouchableOpacity>
          ) : (
            /* Chat AND Call, each carrying its own per-minute rate. The card
               used to offer chat only and showed no price at all, so the two
               services were indistinguishable in cost until you were already
               inside one. The rates come from different columns and are
               genuinely different numbers — chatPrice is
               chat_charge_per_minute, chargePerMinute is
               call_charge_per_minute — which is exactly why each price sits on
               its own button rather than one shared "from ₹X" line. */
            <View style={styles.offerAndActions}>
            <OfferBadge
              item={item}
              services={['chat', 'call']}
              small
              style={styles.homeOfferBadge}
              label={(percent) => t('offer.limitedTime', {percent})}
            />
            <View style={styles.actionRow}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() =>
                  item.isChatEnabled
                    ? handleChatPress(item)
                    : Alert.alert(t('alerts.unavailable'), t('alerts.notAvailableChat', {name: item.name || 'This astrologer'}))
                }
                // Setting up a chat takes a few network round trips before the waiting
                // popup appears. Without this the button looks dead for 2-3 seconds and
                // gets tapped again, which used to fire a second request.
                disabled={chatSubmitting}
                style={[
                  styles.dualBtn,
                  item.isChatEnabled ? styles.dualBtnChat : styles.dualBtnOff,
                  chatSubmitting && styles.dualBtnBusy,
                ]}>
                <View style={styles.dualBtnHead}>
                  <MaterialIcons
                    name={item.isChatEnabled ? 'chat-bubble-outline' : 'block'}
                    size={moderateScale(11)}
                    color={item.isChatEnabled ? COLORS.AstroMaroon : '#fff'}
                    style={styles.dualBtnIcon}
                  />
                  <Text
                    style={[styles.dualBtnLabel, item.isChatEnabled && styles.dualBtnLabelOutline]}
                    numberOfLines={1}>
                    {item.isChatEnabled ? t('common.chat') : t('common.noChat')}
                  </Text>
                </View>
                {item.isChatEnabled && (
                  <StrikePrice
                    item={item}
                    service="chat"
                    price={Number(item.chatPrice || 0)}
                    style={[styles.dualBtnPrice, styles.dualBtnPriceOutline]}
                    numberOfLines={1}
                    label={t('common.perMinute', {price: Number(item.chatPrice || 0)})}
                  />
                )}
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() =>
                  item.isCallEnabled
                    ? getRoomTokenWebCall(item)
                    : Alert.alert(t('alerts.unavailable'), t('alerts.notAvailableCall', {name: item.name || 'This astrologer'}))
                }
                style={[styles.dualBtn, item.isCallEnabled ? styles.dualBtnCall : styles.dualBtnOff]}>
                <View style={styles.dualBtnHead}>
                  <MaterialIcons
                    name={item.isCallEnabled ? 'call' : 'block'}
                    size={moderateScale(11)}
                    color="#fff"
                    style={styles.dualBtnIcon}
                  />
                  <Text style={styles.dualBtnLabel} numberOfLines={1}>
                    {item.isCallEnabled ? t('common.call') : t('common.noCall')}
                  </Text>
                </View>
                {item.isCallEnabled && (
                  <StrikePrice
                    item={item}
                    service="call"
                    price={Number(item.chargePerMinute || item.pricing || 0)}
                    style={styles.dualBtnPrice}
                    numberOfLines={1}
                    label={t('common.perMinute', {price: Number(item.chargePerMinute || item.pricing || 0)})}
                  />
                )}
              </TouchableOpacity>
            </View>
            </View>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  const formatReviewDate = isoString => {
    if (!isoString) return '';
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    let hours = d.getHours();
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'pm' : 'am';
    hours = hours % 12 || 12;
    return `${day}/${month}/${year} at ${hours}:${minutes} ${ampm}`;
  };

  // Next page of reviews when the row is scrolled near its end. Guarded by a ref
  // set BEFORE the await, so a fling that fires onEndReached twice loads once.
  const loadMoreReviews = useCallback(async () => {
    if (!reviewsHasMoreRef.current || reviewsLoadingMoreRef.current) return;
    reviewsLoadingMoreRef.current = true;
    setLoadingMoreReviews(true);
    try {
      const token = await AsyncStorage.getItem('token');
      const response = await Instance.get(
        `/api/reviews/astrologers/reviews?limit=${REVIEW_PAGE}&offset=${reviewsNextOffsetRef.current}`,
        token ? {headers: {Authorization: `Bearer ${token}`}} : undefined,
      );
      const page = readReviewPage(response.data);
      reviewsNextOffsetRef.current = page.nextOffset;
      reviewsHasMoreRef.current = page.hasMore;
      if (page.items.length) {
        setTopRatedReviews((prev) => {
          const seen = new Set((prev || []).map(reviewKey));
          return [...(prev || []), ...page.items.filter((r) => !seen.has(reviewKey(r)))];
        });
      }
    } catch (_) {
      // A failed page leaves what is already shown; the next scroll retries.
    } finally {
      reviewsLoadingMoreRef.current = false;
      setLoadingMoreReviews(false);
    }
  }, []);

  const renderReviewList = ({item}) => {
    return (
      <TouchableOpacity
        onPress={() => handleMorePress(item)}
        style={styles.ReviewCard}>
        <View style={styles.reviewImageView}>
          <FastImage
            source={{
              uri:
                item.user?.profilePic ||
                'https://cdn-icons-png.flaticon.com/128/3135/3135715.png',
            }}
            style={styles.ReviewerImage}
          />

          <StarRating rating={item.rating} totalReviews={item.totalReviews} size={14} style={styles.starsContainer} />
        </View>

        <View style={styles.ReviewWrapper}>
          <View>
            <Text style={styles.reviewer}>
              {item.user?.firstName || 'Anonymous'}
            </Text>
            <Text style={styles.date}>{item?.createdAt ? formatReviewDate(item.createdAt) : '3 may 2024'}</Text>
          </View>
          <Text style={styles.review} numberOfLines={3} ellipsizeMode="tail">
            {item.comment || 'no comment'}
          </Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    // marginTop -3 / paddingTop 3: the stack leaves a few-pixel gap between the top bar
    // and this screen (measured 2026-12-14: bar ends 298, screen starts 301 on a 1080px
    // Android), and the cream behind showed as a thin line. Reaching up under the bar
    // covers it; the padding keeps the content exactly where it was.
    <View style={{flex: 1, backgroundColor: COLORS.AstroMaroon, marginTop: -3, paddingTop: 3}}>
      <Animated.ScrollView
        ref={homeScrollRef}
        style={{flex: 1}}
        // flexGrow: 1 is load-bearing, not cosmetic. The cream section below has
        // flex: 1, and inside a content container of auto height that resolves to
        // flexBasis: 0 with no free space to grow into — so the section collapses
        // to ZERO height. iOS does not clip overflow, so every card still renders
        // and looks normal, but hit-testing is bounded by the parent's bounds, so
        // NOTHING inside it is tappable. Android measures scroll content
        // differently and gives it real height, which is why this only broke on
        // iOS. Giving the content container flexGrow: 1 gives it a definite height
        // to distribute, so flex: 1 means what it looks like it means.
        contentContainerStyle={{flexGrow: 1}}
        // Android draws a scrollbar track down the right edge by default; iOS fades
        // one in while scrolling. Neither belongs on a feed like this -- it reads as
        // a stray grey line over the cream section.
        showsVerticalScrollIndicator={false}
        onScroll={handleHomeScroll}
        onScrollEndDrag={syncConsultBarTappable}
        onMomentumScrollEnd={syncConsultBarTappable}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[COLORS.AstroMaroon]} />
        }
      >
        {homeMode === 'puja' ? (
          <PujaHome navigation={navigation} />
        ) : (
        <>
        <View style={styles.searchBtnView}>
          <TouchableOpacity onPress={handleSearch} style={styles.searchBtn}>
            <MaterialIcons name="search" size={24} color="#592a19" />
            <Text style={styles.searchTxt}>{t('home.search')}</Text>
          </TouchableOpacity>
        </View>

        {/* Thought of the day, on the dark header, framed by an Om either side (owner,
            2026-10-04). The greeting itself changes on every app open; the two symbols
            are fixed, so the line always reads as the same ornament whatever is between
            them. The Text keeps flexShrink so a long greeting shortens itself rather
            than pushing either symbol off the screen edge. */}
        <View style={styles.thoughtRowOnDark}>
          <Image source={OM_SYMBOL} style={styles.thoughtOm} resizeMode="contain" />
          <Text style={styles.thoughtOnDark}>
            {(language === 'Hindi' ? thought?.hindi?.thoughtText : thought?.thoughtText) || t('home.welcome')}
          </Text>
          <Image source={OM_SYMBOL} style={styles.thoughtOm} resizeMode="contain" />
        </View>

        {liveAstro && liveAstro.length > 0 && (
          <TouchableOpacity
            activeOpacity={0.85}
            style={styles.liveNowStrip}
            onPress={() => {
              captureEvent('home_screen_click', {section: 'live_now_strip', count: liveAstro.length});
              // Switch to the Live tab first, THEN push the viewer on top of it ,
              // so backing out of the live lands on the Live list, not back on Home.
              navigation.navigate('Live');
              if (liveAstro.length === 1) {
                navigation.navigate('LiveViewerScreen', {
                  sessionId: liveAstro[0].sessionId,
                  astrologer: liveAstro[0],
                });
              }
            }}>
            <View style={[
              styles.liveNowAvatarWrap,
              {width: scale(30) + (Math.min(liveAstro.length, 3) - 1) * scale(16)},
            ]}>
              {liveAstro.slice(0, 3).map((a, i) => (
                <FastImage
                  key={a.sessionId || a.userId || i}
                  source={{uri: a.profileImage || a.image}}
                  style={[
                    styles.liveNowAvatar,
                    i > 0 && {position: 'absolute', left: i * scale(16), zIndex: 10 - i},
                  ]}
                />
              ))}
              <Animated.View
                style={[
                  styles.liveNowDot,
                  {
                    left: Math.min(liveAstro.length, 3) > 1 ? (Math.min(liveAstro.length, 3) - 1) * scale(16) + scale(22) : undefined,
                    transform: [{scale: pulseAnim}],
                  },
                ]}
              />
            </View>
            <Text style={styles.liveNowText} numberOfLines={1} ellipsizeMode="tail">
              {liveAstro.length > 1
                ? t('home.liveNowMulti', {count: liveAstro.length})
                : t('home.liveNowSingle')}
            </Text>
            <MaterialIcons name="chevron-right" size={moderateScale(18)} color={COLORS.AstroMaroon} />
          </TouchableOpacity>
        )}

        <VoiceNotesBanner navigation={navigation} />

        <View style={{
          backgroundColor: COLORS.AstroSoftOrange,
          flex: 1,
          paddingBottom: 50,
          borderTopLeftRadius: 30,
          borderTopRightRadius: 30,
          marginTop: 12,
          paddingTop: 20,
          elevation: 10,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: -3 },
          shadowOpacity: 0.1,
          shadowRadius: 5
        }}>
          {/* The three Wani Shop entry points, sitting above the banner. These
              replace the old "Astrowani Remedies" row that used to live below Astro
              Reports — that row opened the NATIVE RemedyShop while the bottom tab
              called "Wani Shop" opened the web storefront, so the app had two
              differently-named shops. Everything now points at the one shop. */}

          {/* Both Home banners are the way into the free 5-minute chat while the
              customer can still claim it: tapping one opens the offer instead of
              following the banner's own action. Once it has been used they become
              'returning', these banners drop out, and the ones the admin marked
              "After the free chat" take their place — normally pointing at Chat or
              Call with a real astrologer. */}
          <PlacementBanner
            placement="home_primary"
            navigation={navigation}
            height={150}
            style={{ marginHorizontal: 15 }}
            fallbackImages={FALLBACK_BANNERS}
            audience={freeChatEligible ? 'new' : 'returning'}
            onPressIntercept={openFreeChatFromBanner}
          />

          {/* The second banner belongs to the free 5-minute chat: a customer sees both
              banners until they use it, then this slot disappears for good (owner,
              2026-10-04). See `freeChatUsed` for why it is not gated on
              `freeChatEligible`. Note this now overrides the audience switch for this
              slot — a 'returning' banner uploaded for home_secondary will no longer be
              reachable, by design; home_primary still carries that journey. */}
          {!freeChatUsed && (
            <PlacementBanner
              placement="home_secondary"
              navigation={navigation}
              height={110}
              style={{ marginHorizontal: 15, marginTop: 12 }}
              audience={freeChatEligible ? 'new' : 'returning'}
              onPressIntercept={openFreeChatFromBanner}
            />
          )}

          <View style={styles.topAstrologers}>
            <Text style={styles.topAstrologerTxt}>{t('home.bestAstrologers')}</Text>
            <TouchableOpacity
              style={styles.viewAllBtn}
              onPress={() => {
                captureEvent('home_screen_click', {section: 'view_all_best_astrologers'});
                navigation.navigate('Chat');
              }}>
              <Text style={styles.viewAll}>{t('home.viewAll')}</Text>
            </TouchableOpacity>
          </View>
        {loadingAstrologer ? (
          // Holds the row's height while it loads, so everything below doesn't
          // jump down when the cards arrive.
          <View style={[styles.indicator, styles.bestRowPlaceholder]}>
            <ActivityIndicator size="small" color={COLORS.primary} />
          </View>
        ) : errorAstrologer ? (
          <Text style={styles.errorText}>{errorAstrologer}</Text>
        ) : (
          // A transform-driven marquee, NOT a scrolling list. This used to be a
          // FlatList scrolled by scrollToOffset() every 16ms, which is what made
          // every card and button on it untappable on iOS: a scroll event cancels
          // any press in flight, so onPressIn fired and onPress never did. A
          // translateX animation moves pixels rather than scroll offset, emits no
          // scroll events, and so cannot cancel a touch. The set is rendered twice
          // so the wrap is seamless.
          <Animated.View
            {...marqueePanHandlers}
            style={[
              styles.marqueeRow,
              {transform: [{translateX: marqueeX}]},
            ]}>
            {marqueeItems.map((item, index) => (
              <View key={`${item._id}-${index}`}>
                {renderAstrologerList({item})}
              </View>
            ))}
          </Animated.View>
        )}

        {/* Shop entry points — moved below the "Chat & Call with Astrologer" cards
            (owner, preview request). Cream background here, so no `onDark`. A separator
            line both above and below sets this off as its own section, distinct from
            the astrologer cards above it (the one below already existed, ahead of
            "Video Call With Astrologers"). */}
        <View style={styles.separator} />
        <ShopCategoryCircles navigation={navigation} />

        {/* Katha & Gyan videos, above "Video Call With Astrologers". The dividing
            line is passed in so it only appears when the section does. */}
        <HomeVideosSection navigation={navigation} divider={<View style={styles.separator} />} />

        {/* Video Call With Astrologers — moved up here (directly under "India's
            Best Astrologers", above "Astrowani's Categories") at the user's
            request, 2026-08-16. It used to sit far down the page, between Astro
            Reports and the Blog carousel.
            Converted from audio to VIDEO 2026-08-20: the card above now carries
            the audio Call button (with its rate), so this carousel repeating the
            same audio action was redundant — it's the only Home surface offering
            video. */}
        {!loadingAstrologer && !errorAstrologer && astrologerToShow?.length > 0 && (
          <>
            <View style={styles.separator} />
            <View style={styles.topAstrologers}>
              <Text style={styles.topAstrologerTxt}>{t('home.videoCallWithAstrologers')}</Text>
            </View>
            <AnimatedAstrologerMarquee
              astrologers={astrologerToShow}
              services={VIDEO_SECTION_SERVICES}
              onCallPress={initiateVideoCall}
              onCardPress={openAstrologer}
            />
          </>
        )}

        <View style={styles.separator} />

        <Text style={styles.CategoryTitle}>{t('home.categories')}</Text>
        <View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.CategoryView}>
              {loading ? (
                <View style={styles.indicator}>
                  <ActivityIndicator size="small" color={COLORS.primary} />
                </View>
              ) : error ? (
                <Text style={styles.errorText}>{error}</Text>
              ) : (
                categories?.length > 0 &&
                categories?.map((item, index) => (
                  <TouchableOpacity
                    onPress={() => {
                      captureEvent('home_screen_click', {section: 'category_tile', label: item.name});
                      navigation.navigate('CategoryAstrologers', {
                        categoryId: item._id,
                        categoryName: categoryLabel(item, language, t),
                      });
                    }}
                    key={index}
                    style={styles.category}>
                    <FastImage
                      style={styles.categoryImg}
                      resizeMode="cover"
                      source={{
                        uri:
                          item.image ||
                          'https://th.bing.com/th/id/OIP.u8mYbwil7gU0BZejsy4ySAAAAA?w=276&h=176&c=7&r=0&o=5&pid=1.7',
                        priority: FastImage.priority.normal,
                      }}
                    />
                    <Text style={styles.categoryName} numberOfLines={2}>
                      {categoryLabel(item, language, t)}
                    </Text>
                  </TouchableOpacity>
                ))
              )}
            </View>
          </ScrollView>
        </View>

        <View style={styles.separator} />

        {/* Hidden on iOS for the first App Store build — see DIGITAL_PURCHASES_ENABLED. */}
        {DIGITAL_PURCHASES_ENABLED && (
          <>
            <View style={styles.topAstrologers}>
              <Text style={styles.topAstrologerTxt}>{t('home.freeServices')}</Text>
            </View>
            <FreeServicesScreen
              services={services.map(s => ({...s, displayTitle: t(s.titleKey)}))}
              onServiceSelect={handleServiceSelect}
              showPrice
              animateIn={false}
            />

            <View style={styles.separator} />
          </>
        )}

        {/* Live Astrologers — moved here (between Free Services / "₹1 service" and
            Astro Reports) at the user's request, 2026-08-14. */}
        <View style={styles.topAstrologers}>
          <Text style={styles.topAstrologerTxt}>{t('home.liveAstrologers')}</Text>
          <TouchableOpacity
            style={styles.viewAllBtn}
            onPress={() => {
              captureEvent('home_screen_click', {section: 'view_all_live'});
              navigation.navigate('Live');
            }}>
            <Text style={styles.viewAll}>{t('home.viewAll')}</Text>
          </TouchableOpacity>
        </View>

        {liveAstro && liveAstro.length > 0 ? (
          <FlatList
            data={liveAstro}
            renderItem={({item}) => <AstrologerItem astrologer={item} navigation={navigation} t={t} language={language} />}
            keyExtractor={item => item.name}
            horizontal
            showsHorizontalScrollIndicator={false}
            removeClippedSubviews={false}
            contentContainerStyle={styles.liveAstrologersView}
          />
        ) : (
          <View style={styles.noLiveContainer}>
            <MaterialIcons name="videocam-off" size={moderateScale(28)} color={COLORS.lightGrey} />
            <Text style={styles.noLiveText}>{t('home.noOneLive')}</Text>
          </View>
        )}

        <View style={styles.separator} />

        {DIGITAL_PURCHASES_ENABLED && (
        <>
        <View style={styles.topAstrologers}>
          <Text style={styles.topAstrologerTxt}>{t('home.astroReports')}</Text>
        </View>
        <FreeServicesScreen
          services={astroServices.map(s => ({
            id: s.id,
            key: s.key,
            title: s.name,
            // Was `s.name_hi || s.name` — but name_hi is empty for every service,
            // so this row stayed English under the Hindi toggle. The helper adds
            // a bundled translation between those two, keyed by the stable
            // service key. Admin-set name_hi still wins.
            displayTitle: astroServiceLabel(s, language, t),
            // Shared with AstroReportsScreen (utils/astroServiceRoutes.js) and keyed
            // by the stable service `key` rather than `category`, so the same report
            // cannot end up with two different pictures depending on where it is seen.
            icon: s.image || iconForService(s.key),
            price: s.price,
          }))}
          onServiceSelect={handleAstroServiceSelect}
          showPrice
          animateIn={false}
          variant="image"
        />

        <View style={styles.separator} />
        </>
        )}

        {/* The "Astrowani Remedies" category row used to sit here (added 2026-08-20).
            Removed 2026-09-05: it opened the native RemedyShop, while the bottom tab
            labelled "Wani Shop" opened the web storefront — two shops under two names,
            which is exactly the confusion this removal is for. The single way in is now
            ShopCategoryCircles, above the Home banner.

            RemedyShop and its route are deliberately left registered: the drawer and
            the admin-driven banners can still target them. */}

        <View style={[styles.topAstrologers, styles.boxedHeader]}>
          <Text style={styles.topAstrologerTxt}>{t('home.blog')}</Text>
          <TouchableOpacity
            style={styles.viewAllBtn}
            onPress={() => {
              captureEvent('home_screen_click', {section: 'blog_view_all'});
              navigation.navigate('BlogList', {data: blogs});
            }}>
            <Text style={styles.viewAll}>{t('home.viewAll')}</Text>
          </TouchableOpacity>
        </View>
        {loadingBlogs ? (
          <View style={styles.indicator}>
            <ActivityIndicator size="small" color={COLORS.primary} />
          </View>
        ) : errroBlogs ? (
          <Text style={styles.errorText}>{errroBlogs}</Text>
        ) : (
          <FlatList
            data={blogs?.data}
            renderItem={({item}) => <BlogItem blog={item} navigation={navigation} language={language} />}
            keyExtractor={item => item._id.toString()}
            horizontal
            showsHorizontalScrollIndicator={false}
            removeClippedSubviews={false}
            contentContainerStyle={styles.BlogView}
          />
        )}

        {/* Features being built, introduced rather than operated — each card opens its
            own screen. Deliberately NOT live widgets: nothing here awards anything yet,
            and a working-looking control that pays out nothing is worse than no control.
            Renders nothing once the catalogue empties. */}
        {/* Hidden on iOS for now: App Store review rejects placeholder / "coming soon"
            content (Guideline 2.1 — app completeness). Android keeps it. */}
        {Platform.OS !== 'ios' && (
          <>
            <View style={styles.separator} />
            <ComingSoonStrip
              navigation={navigation}
              onEvent={id => captureEvent('home_screen_click', {section: `coming_soon_${id}`})}
            />
          </>
        )}

        {/* Live Aarti / Pooja — admin-set YouTube URL, embedded in-app. Renders
            nothing at all when unset, so this is invisible unless an admin has
            actually put a stream/video here (astrowani-admin's Banners page). */}
        <LiveAartiSection />

        <View style={styles.reviewsBox}>
          <View style={[styles.customerReviews, {marginTop: verticalScale(15)}]}>
            <View style={{alignItems: 'center', marginBottom: verticalScale(20)}}>
              <MaterialIcons name="format-quote" size={moderateScale(35)} color={COLORS.AstroSoftOrange} />
              <Text style={[styles.topAstrologerTxt, {color: 'white', fontSize: moderateScale(20), marginTop: verticalScale(5)}]}>{t('home.whatClientsSay')}</Text>
              <Text style={{color: COLORS.AstroSoftOrange, fontFamily: 'Lato-Regular', fontSize: moderateScale(12), marginTop: verticalScale(5)}}>{t('home.discoverTrust')}</Text>
            </View>
            
            {loadingReview ? (
              <View style={styles.indicator}>
                <ActivityIndicator size="small" color={'white'} />
              </View>
            ) : errorReview ? (
              <Text style={styles.errorText}>{errorReview}</Text>
            ) : topRatedReviews && topRatedReviews.length > 0 ? (
              <FlatList
                data={topRatedReviews}
                renderItem={renderReviewList}
                keyExtractor={(item, index) => reviewKey(item) || index.toString()}
                onEndReached={loadMoreReviews}
                onEndReachedThreshold={0.6}
                ListFooterComponent={
                  loadingMoreReviews ? (
                    <View style={{justifyContent: 'center', paddingHorizontal: scale(16)}}>
                      <ActivityIndicator color={COLORS.AstroGold} />
                    </View>
                  ) : null
                }
                horizontal
                showsHorizontalScrollIndicator={false}
                removeClippedSubviews={false}
                contentContainerStyle={styles.ReviewsList}
              />
            ) : (
              <View style={styles.emptyReviewCard}>
                <MaterialIcons name="rate-review" size={moderateScale(30)} color={COLORS.AstroMaroon} />
                <Text style={styles.emptyReviewTxt}>{t('home.noReviews')}</Text>
              </View>
            )}
          </View>
        </View>

        <View style={styles.darkBottomSection}>
          <View style={[styles.footer, {backgroundColor: 'transparent', paddingBottom: 0}]}>
            <View style={{alignItems: 'center', marginBottom: verticalScale(15), marginTop: verticalScale(20)}}>
              <MaterialIcons name="stars" size={moderateScale(35)} color={COLORS.AstroSoftOrange} />
              <Text style={[styles.footerTitle, {color: 'white', fontSize: moderateScale(18), textAlign: 'center', marginTop: verticalScale(8)}]}>
                {t('home.whyBest')}
              </Text>
            </View>
            <View style={styles.footericonView}>
              <Text style={[styles.why, {color: '#f0f0f0', textAlign: 'center', lineHeight: verticalScale(24), fontSize: moderateScale(13)}]}>
                {t('home.whyBestBody')}
              </Text>
            </View>
          </View>
        </View>

        {selectedReview && (
          <Modal
            visible={modalVisible}
            transparent={true}
            animationType="slide"
            onRequestClose={closeModal}>
            <View style={styles.modalBackground}>
              <View style={styles.modalContainer}>
                <Image
                  source={{
                    uri:
                      selectedReview.user?.profilePic ||
                      'https://cdn-icons-png.flaticon.com/128/3135/3135715.png',
                  }}
                  style={styles.modalImage}
                />
                <Text style={styles.modalName}>
                  {selectedReview.user?.firstName || 'Anonymous'}
                </Text>

                <StarRating rating={selectedReview.rating} size={18} style={styles.starsContainer} />

                <Text style={styles.modalReview}>
                  {selectedReview.comment || 'no comment'}
                </Text>
                <TouchableOpacity
                  onPress={closeModal}
                  style={styles.closeIconWrapper}>
                  <MaterialIcons
                    name="close"
                    size={moderateScale(24)}
                    color="black"
                    style={styles.closeButton}
                  />
                </TouchableOpacity>
              </View>
            </View>
          </Modal>
        )}
        </View>
        </>
        )}
      </Animated.ScrollView>
      {/* Guide mascot's first-visit tip. Floats above the tab bar; box-none keeps the
          empty space around it from blocking the page. */}
      {homeTip && (
        <View
          pointerEvents="box-none"
          style={[
            styles.homeTipWrap,
            // Sit above the free call gift bubble when it is showing, not on top of it.
            freeCall?.enabled && freeCall?.eligible && { bottom: verticalScale(180) },
          ]}>
          <MascotTip
            text={tipText(homeTip)}
            actions={homeTipActions()}
            onClose={() => {
              dismissTip(homeTip);
              closeHomeTip();
            }}
            onTurnOff={() => {
              turnOffTips(homeTip);
              closeHomeTip();
            }}
            turnOffLabel={t('mascot.turnOff')}
          />
        </View>
      )}

      {/* Slides in and out with the scroll position (see ConsultBar). Not on the
          Book a Pandit side: chat and call are the astrologer side's actions. */}
      {homeMode !== 'puja' && <ConsultBar
        ref={consultBarRef}
        scrollY={homeScrollY}
        onChat={openChatFromBar}
        onCall={openCallFromBar}
        t={t}
      />}

      <Modal transparent={true} visible={isWaiting} animationType="fade" onRequestClose={() => cancelCall()}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center' }}>
          <View style={{
            width: '85%',
            backgroundColor: COLORS.AstroMaroon,
            borderRadius: 15,
            padding: 25,
            alignItems: 'center',
            borderWidth: 1,
            borderColor: COLORS.AstroSoftOrange
          }}>
            <ActivityIndicator size="large" color={COLORS.AstroGold} />
            <Text style={{ fontSize: 20, fontWeight: 'bold', color: COLORS.AstroGold, marginTop: 20, marginBottom: 10 }}>{t('home.requestSent')}</Text>
            <Text style={{ fontSize: 16, color: COLORS.AstroSoftOrange, textAlign: 'center', marginBottom: 25, lineHeight: 22 }}>
              {t('home.waitingFor', {name: waitingAstroName})}
            </Text>
            <TouchableOpacity
              style={{
                backgroundColor: COLORS.AstroSoftOrange,
                paddingHorizontal: 30,
                paddingVertical: 12,
                borderRadius: 25,
                width: '100%',
                alignItems: 'center'
              }}
              onPress={() => cancelCall()}
            >
              <Text style={{ color: COLORS.AstroMaroon, fontWeight: 'bold', fontSize: 16 }}>{t('home.cancelRequest')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <RequestingPopup context="home"
        visible={requesting}
        astro={requestAstro}
        onCancel={cancelRequest}
      />

      <FreeChatOfferPopup
        visible={freeChatOfferVisible}
        persona={freeChatPersona}
        onDismiss={() => {
          setFreeChatOfferVisible(false);
          setFreeChatOfferDismissed(true);
          if (user?.id) markFreeBotChatOfferSeen(user.id);
          showReferralPrompt();
        }}
        onStart={async () => {
          setFreeChatOfferVisible(false);
          // The free chat reads the customer's birth details, so ask for them
          // first. Checked BEFORE the offer is marked seen/spent below, so a
          // customer sent to Profile can tap the banner again and still get it.
          if (!(await ensureProfileComplete(navigation, 'free_chat'))) return;
          setFreeChatOfferDismissed(true);
          if (user?.id) markFreeBotChatOfferSeen(user.id);
          // The offer is spent the moment they enter, however they leave -- ending
          // early, backgrounding, killing the app. The backend takes the same view
          // (mark-used fires on the chat screen's mount, deliberately not on
          // completion), so this just keeps Home in step with it. Without it the
          // stale `true` from page load let someone who backed out after a few
          // seconds tap the banner straight back into another free chat, over and
          // over.
          setFreeChatEligible(false);
          // Same moment, same reason: the second banner advertises this offer, and the
          // offer is now spent. Gone by the time they come back to Home.
          setFreeChatUsed(true);
          navigation.navigate('FreeBotChatScreen', { persona: freeChatPersona });
        }}
      />

      <FreeCallOffer
        visible={freeCallVisible}
        offer={freeCall?.offer}
        phone={user?.phone || ''}
        t={t}
        source={freeCallSource}
        startAtSlots={freeCallStartAtSlots}
        showBookedBadge
        bookedCount={359}
        // Birth details come AFTER booking now, as an optional step on the
        // confirmation screen (2026-09-19). Asking first lost ~1 in 4 people.
        needsBirthDetails={!isProfileComplete()}
        onAddBirthDetails={() => {
          setFreeCallVisible(false);
          setFreeCallStartAtSlots(false);
          setFreeCallHandled(true);
          if (user?.id) markFreeCallOfferSeen(user.id);
          ensureProfileComplete(navigation, 'free_call_after_booking');
        }}
        onClose={() => {
          setFreeCallVisible(false);
          setFreeCallStartAtSlots(false);
          setFreeCallHandled(true);
          // Suppresses only the automatic popup. The gift bubble below keeps
          // the offer reachable until they actually book.
          if (user?.id) markFreeCallOfferSeen(user.id);
        }}
        onBooked={(booking) => {
          // Locally mark the offer as taken so the bubble disappears at once,
          // without waiting for a refetch.
          setFreeCall((prev) => (prev ? { ...prev, eligible: false, booking } : prev));
          setFreeCallStartAtSlots(false);
          setFreeCallHandled(true);
          if (user?.id) markFreeCallOfferSeen(user.id);
        }}
      />

      <FreeCallGiftBubble
        visible={homeMode !== 'puja' && !!freeCall?.enabled && !!freeCall?.eligible && !freeCallVisible}
        label={t('freeCall.giftHint')}
        liftStyle={giftLiftStyle}
        onPress={() => {
          captureEvent('free_call_gift_bubble_tapped', { mode: freeCall?.mode || null });
          setFreeCallStartAtSlots(false);
          setFreeCallSource('gift_bubble');
          setFreeCallVisible(true);
        }}
      />
    </View>
  );
};

export default Home;

const styles = StyleSheet.create({
  main: {backgroundColor: 'white'},
  searchTxt: {
    paddingHorizontal: scale(5),
  },
  searchBtnView: {
    backgroundColor: COLORS.AstroMaroon,
    marginTop: -2,
  },
  searchBtn: {
    backgroundColor: COLORS.white,
    marginHorizontal: scale(15),
    marginVertical: verticalScale(12),
    borderRadius: moderateScale(25),
    paddingVertical: verticalScale(10),
    paddingHorizontal: scale(12),
    alignItems: 'center',
    flexDirection: 'row',
    elevation: 6,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 3},
    shadowOpacity: 0.1,
    shadowRadius: 6,
  },
  textWrapper: {
    width: scale(180),
    marginVertical: verticalScale(13),
  },
  freetext: {
    color: 'white',
    textAlign: 'center',
    fontSize: moderateScale(18),
    marginHorizontal: scale(5),
    fontFamily: 'Poppins-Bold',
    alignSelf: 'center',
    marginTop: -45,
  },
  topAstrologers: {
    marginHorizontal: scale(15),
    marginVertical: verticalScale(4),
    marginTop: verticalScale(25),
    marginBottom: verticalScale(10),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  customerReviews: {
    marginHorizontal: scale(15),
    marginVertical: verticalScale(4),
    marginTop: verticalScale(25),
    marginBottom: verticalScale(10),
    justifyContent: 'space-between',
  },
  // flexShrink lets a long title (Tamil, Malayalam…) wrap onto a second line
  // instead of pushing the View All button off the screen.
  topAstrologerTxt: {
    flexShrink: 1,
    color: 'black',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(16),
  },
  // Thought of the day at the top of the cream section.
  thoughtRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: scale(20),
    marginBottom: verticalScale(10),
  },
  thoughtOnCream: {
    flexShrink: 1,
    color: COLORS.AstroMaroon,
    textAlign: 'center',
    fontFamily: 'Lato-Bold',
    fontWeight: '700',
    fontSize: moderateScale(15),
    letterSpacing: 0.3,
  },
  // Thought of the day moved onto the dark maroon header (preview request) — cream-
  // colored text so it reads against the dark background, same sizing as the cream
  // version it replaces up there.
  thoughtRowOnDark: {
    flexDirection: 'row',
    alignItems: 'center',
    // The two Om symbols sit out at the edges with the greeting centred between them.
    // They are the same image at the same size, so the middle item lands dead centre on
    // its own — no spacer views needed. The padding below is the inset, matched to the
    // banners' own 15dp gutter so the symbols line up with the content beneath them.
    // Centred rather than `space-between`, so the gap either side of the greeting is a
    // FIXED distance (thoughtOm's marginHorizontal) instead of whatever is left over.
    // The greeting is admin-editable and changes on every app open, and under
    // space-between that made a short line sit miles from its symbols and a long one
    // almost touch them. Centring also means a long greeting simply shrinks the row
    // rather than being squeezed into a wrap by a large fixed padding.
    justifyContent: 'center',
    paddingHorizontal: scale(16),
    paddingVertical: verticalScale(10),
  },
  // Matched to the greeting's own type size (thoughtOnDark below), so the three sit on
  // one line as a single ornament rather than the symbols reading as separate icons.
  // This margin IS the gap between each symbol and the greeting, and it is the only
  // number to change to move them in or out — the row above is centred, so the pair
  // tracks the text's own width instead of the screen edges.
  thoughtOm: {
    width: moderateScale(21),
    height: moderateScale(21),
    marginHorizontal: scale(24),
  },
  thoughtOnDark: {
    flexShrink: 1,
    color: '#FFF9F0',
    textAlign: 'center',
    fontFamily: 'Lato-Bold',
    fontWeight: '700',
    fontSize: moderateScale(15),
    letterSpacing: 0.3,
  },
  boxedHeader: {
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(16),
    paddingHorizontal: scale(15),
    paddingVertical: verticalScale(12),
    backgroundColor: '#fff',
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.1,
    shadowRadius: 4,
  },
  viewAllBtn: {
    // Never squeezed by the title beside it; capped so it cannot take the row either.
    flexShrink: 0,
    maxWidth: '48%',
    marginLeft: scale(10),
    paddingHorizontal: scale(14),
    paddingVertical: verticalScale(6),
    backgroundColor: COLORS.AstroGold,
    borderRadius: moderateScale(25),
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 1},
    shadowOpacity: 0.1,
    shadowRadius: 2,
  },
  viewAll: {
    textAlign: 'center',
    color: COLORS.AstroMaroon,
    fontSize: moderateScale(13),
    fontFamily: 'Lato-Bold',
  },
  astrologerList: {
    paddingHorizontal: scale(15),
    paddingBottom: verticalScale(10),
  },
  ReviewsList: {
    paddingVertical: verticalScale(3),
    flexGrow: 1,
    justifyContent: 'center',
  },

  AstroImageWrap: {
    position: 'absolute',
    top: -verticalScale(40),
    zIndex: 10,
  },
  AstroImage: {
    width: scale(80),
    height: scale(80),
    borderRadius: moderateScale(40),
    borderWidth: 1,
    borderColor: COLORS.AstroMaroon,
    backgroundColor: '#fff',
  },
  liveNowStrip: {
    flexDirection: 'row', alignItems: 'center',
    marginHorizontal: scale(16), marginTop: verticalScale(10), marginBottom: verticalScale(2),
    backgroundColor: COLORS.AstroGold,
    borderRadius: moderateScale(24),
    paddingVertical: verticalScale(7), paddingHorizontal: scale(10),
    elevation: 2, shadowColor: '#000', shadowOffset: {width: 0, height: 1}, shadowOpacity: 0.15, shadowRadius: 3,
  },
  liveNowAvatarWrap: {position: 'relative', marginRight: scale(8)},
  liveNowAvatar: {
    width: scale(30), height: scale(30), borderRadius: scale(15),
    borderWidth: 1.5, borderColor: COLORS.AstroMaroon,
  },
  liveNowDot: {
    position: 'absolute', bottom: -1, right: -1,
    width: scale(10), height: scale(10), borderRadius: scale(5),
    backgroundColor: '#E53935', borderWidth: 1.5, borderColor: COLORS.AstroGold,
  },
  liveNowText: {
    flex: 1, color: COLORS.AstroMaroon, fontSize: moderateScale(12.5), fontFamily: 'Lato-Bold', fontWeight: '700',
  },
  liveRing: {
    position: 'absolute', top: -5, left: -5, zIndex: 11,
    width: scale(80) + 10, height: scale(80) + 10, borderRadius: (scale(80) + 10) / 2,
    borderWidth: 3, borderColor: '#E53935',
  },
  liveTag: {
    position: 'absolute', bottom: -10, alignSelf: 'center', zIndex: 12,
    backgroundColor: '#E53935', borderRadius: moderateScale(8),
    paddingHorizontal: scale(9), paddingVertical: verticalScale(3),
    borderWidth: 1.5, borderColor: '#fff',
    elevation: 3, shadowColor: '#000', shadowOffset: {width: 0, height: 1}, shadowOpacity: 0.3, shadowRadius: 2,
  },
  liveTagText: {
    color: '#fff', fontSize: moderateScale(11), fontFamily: 'Lato-Bold', fontWeight: 'bold', letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  AstrologerCard: {
    alignItems: 'center',
    marginBottom: verticalScale(15),
    marginTop: verticalScale(45),
    // Widened from 160 when the card gained a second action button (2026-08-20).
    // Two buttons plus the gap consumed the full inner width, so they sat flush
    // against the card's rounded edges with no margin at all.
    width: scale(178),
    backgroundColor: '#fff',
    borderRadius: moderateScale(20),
    marginRight: scale(15),
    paddingBottom: verticalScale(12),
    paddingTop: verticalScale(45),
    borderWidth: 1,
    borderColor: COLORS.AstroMaroon,
    elevation: 5,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.1,
    shadowRadius: 6,
  },
  infoWrapper: {
    flex: 1,
  },
  ReviewWrapper: {
    flex: 1,
    marginLeft: scale(20),
  },
  name: {
    fontFamily: 'Lato-Bold',
    color: 'black',
    fontSize: moderateScale(15),
    textAlign: 'center',
  },
  reviewer: {
    fontFamily: 'Lato-Bold',
    color: 'black',
    fontSize: moderateScale(15),
    marginBottom: verticalScale(2),
  },

  specialty: {
    color: 'black',
    textAlign: 'center',
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(12),
    marginTop: verticalScale(1),
    marginBottom: verticalScale(4),
  },
  exp: {
    color: 'black',
    textAlign: 'center',
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(12),
    marginBottom: verticalScale(1),
  },
  language: {
    color: 'black',
    textAlign: 'center',
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(12),
    marginBottom: verticalScale(1),
  },

  charge: {
    color: 'gray',
    fontWeight: 'bold',
    fontSize: moderateScale(12),
    textAlign: 'center',
    marginTop: scale(5),
  },
  btnView: {
    width: '100%',
    alignItems: 'center',
    // The inset that actually keeps the buttons off the card's edge — the extra
    // card width above gives them room to stay their old size while this pushes
    // them inward. Raising only one of the two would either crowd the edge again
    // or squeeze the labels.
    paddingHorizontal: scale(12),
  },
  offerAndActions: {
    width: '100%',
    alignItems: 'center',
  },
  homeOfferBadge: {
    marginBottom: verticalScale(5),
  },
  actionRow: {
    flexDirection: 'row',
    // NOT 'wrap'. The two children are flex:1, so they shrink to share the row —
    // but with wrapping enabled a long translated label (Hindi "कॉल उपलब्ध नहीं")
    // can push the second button onto its own line, leaving one full-width button
    // stacked under another. Nowrap keeps them side by side and lets the labels
    // ellipsize instead.
    flexWrap: 'nowrap',
    alignItems: 'stretch',
    justifyContent: 'center',
    width: '100%',
    gap: scale(5),
  },
  chatBtn: {
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(7),
    paddingHorizontal: scale(22),
    marginVertical: verticalScale(4),
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 3,
  },
  videoButton: {
    backgroundColor: 'white',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(6),
    paddingHorizontal: scale(8),
    marginVertical: verticalScale(4),
    borderWidth: 1,
    borderColor: COLORS.AstroMaroon,
    elevation: 1,
  },
  callButton: {
    backgroundColor: 'white',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(6),
    paddingHorizontal: scale(8),
    marginVertical: verticalScale(4),
    borderWidth: 1,
    borderColor: 'red',
    elevation: 1,
  },
  chatBtnTxt: {
    color: 'white',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(13),
  },
  // Two-up Chat/Call buttons on the "India's Best Astrologers" card. Each is a
  // two-line stack (label above, rate below) rather than one line: the card is
  // only scale(160) wide, and "Chat ₹12/min" on a single line either truncates
  // or forces a font size too small for the rate to be readable — which would
  // defeat the point of showing it.
  dualBtn: {
    flex: 1,
    borderRadius: moderateScale(16),
    paddingVertical: verticalScale(5),
    paddingHorizontal: scale(4),
    marginVertical: verticalScale(4),
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 1},
    shadowOpacity: 0.12,
    shadowRadius: 2,
  },
  // Chat is the outlined one, Call is the filled one (swapped 2026-08-20).
  // Visible acknowledgement while a chat request is being set up.
  dualBtnBusy: {opacity: 0.5},
  dualBtnChat: {
    backgroundColor: '#fff',
    borderColor: COLORS.AstroMaroon,
  },
  dualBtnCall: {
    backgroundColor: COLORS.AstroMaroon,
    borderColor: COLORS.AstroMaroon,
  },
  dualBtnOff: {
    backgroundColor: '#C0392B',
    borderColor: '#C0392B',
    opacity: 0.9,
  },
  dualBtnHead: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dualBtnIcon: {
    marginRight: scale(3),
  },
  dualBtnLabel: {
    color: '#fff',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(11),
  },
  dualBtnLabelOutline: {
    color: COLORS.AstroMaroon,
  },
  dualBtnPrice: {
    color: '#fff',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(9),
    marginTop: verticalScale(1),
    opacity: 0.95,
  },
  dualBtnPriceOutline: {
    color: COLORS.AstroMaroon,
  },
  unavailableBtn: {
    backgroundColor: '#C0392B',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(6),
    paddingHorizontal: scale(8),
    marginVertical: verticalScale(4),
    borderWidth: 1,
    borderColor: '#C0392B',
    opacity: 0.9,
    elevation: 1,
  },
  unavailableBtnTxt: {
    color: 'white',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(10),
  },
  offlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#C0392B',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(8),
    paddingHorizontal: scale(16),
    borderWidth: 1,
    borderColor: '#C0392B',
    elevation: 1,
  },
  busyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E67E22',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(8),
    paddingHorizontal: scale(16),
    borderWidth: 1,
    borderColor: '#E67E22',
    elevation: 1,
  },
  liveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#C0392B',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(8),
    paddingHorizontal: scale(16),
    borderWidth: 1,
    borderColor: '#C0392B',
    elevation: 1,
  },
  ReviewCard: {
    flexDirection: 'row',
    borderRadius: moderateScale(16),
    backgroundColor: 'white',
    width: scale(250),
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    marginVertical: verticalScale(10),
    marginRight: scale(15),
    padding: moderateScale(12),
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 1},
    shadowOpacity: 0.05,
    shadowRadius: 3,
  },
  ReviewerImage: {
    width: scale(65),
    height: scale(65),
    borderRadius: moderateScale(50),
    borderColor: COLORS.white,
    borderWidth: scale(0.5),
  },
  reviewImageView: {
    alignItems: 'center',
    width: scale(75),
  },
  review: {
    color: 'black',
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(12),
  },
  rating: {
    color: COLORS.AstroMaroon,
    fontWeight: 'bold',
    fontSize: moderateScale(13),
  },
  date: {
    color: COLORS.gray,
    marginBottom: verticalScale(10),
    fontSize: moderateScale(12),
    fontFamily: 'Lato-Regular',
  },
  starsContainer: {
    flexDirection: 'row',
    marginTop: verticalScale(10),
  },
  star: {
    marginRight: scale(1), // Add space between stars if needed
  },
  moretxt: {
    color: 'red',
    marginVertical: verticalScale(8),
    width: scale(33),
    borderBottomWidth: moderateScale(0.5),
    borderBottomColor: 'red',
  },

  modalBackground: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContainer: {
    width: '80%',
    backgroundColor: 'white',
    borderRadius: moderateScale(10),
    padding: moderateScale(20),
    alignItems: 'center',
  },
  modalImage: {
    width: scale(100),
    height: verticalScale(100),
    borderRadius: moderateScale(50),
    marginBottom: verticalScale(15),
    borderWidth: scale(0.5),
    borderColor: COLORS.AshGray,
  },
  modalName: {
    fontSize: moderateScale(18),
    fontWeight: 'bold',
    color: 'black',
  },
  modalProfession: {
    fontSize: moderateScale(14),
    color: COLORS.AstroMaroon,
  },

  modalReview: {
    fontSize: moderateScale(14),
    color: 'black',
    textAlign: 'center',
    marginVertical: verticalScale(15),
    fontWeight: 'bold',
  },
  closeButton: {marginBottom: verticalScale(15)},
  bar: {
    width: scale(320),
    alignSelf: 'center',
    elevation: 2,

    shadowColor: COLORS.AstroMaroon,
  },
  separator: {
    borderTopWidth: moderateScale(2), // Thickness of the separator
    width: scale(320),
    marginVertical: verticalScale(13),
    alignSelf: 'center',
    borderTopColor: 'rgba(128, 0, 0, 0.1)',
  },
  CategoryTitle: {
    marginHorizontal: scale(15),
    marginTop: verticalScale(10),
    marginBottom: verticalScale(5),
    color: 'black',
    fontFamily: 'Lato-Bold',
  },
  liveAstrologersView: {
    flexDirection: 'row',
    paddingHorizontal: scale(10),
    paddingVertical: verticalScale(5),
    marginVertical: verticalScale(5),
  },
  noLiveContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: verticalScale(20),
  },
  noLiveText: {
    color: COLORS.lightGrey,
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(13),
    marginTop: verticalScale(6),
  },

  liveCard: {
    width: scale(160),
    height: verticalScale(240),
    borderRadius: moderateScale(18),
    marginHorizontal: scale(8),
    marginBottom: verticalScale(10),
    overflow: 'hidden',
    backgroundColor: '#222',
    elevation: 6,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.25,
    shadowRadius: 8,
    borderWidth: 2,
    borderColor: '#ff3b30',
  },
  liveCardImage: {
    ...StyleSheet.absoluteFillObject,
    width: undefined,
    height: undefined,
  },
  liveBadge: {
    position: 'absolute',
    top: verticalScale(10),
    left: scale(10),
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ff3b30',
    borderRadius: moderateScale(10),
    paddingHorizontal: scale(8),
    paddingVertical: verticalScale(4),
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 1},
    shadowOpacity: 0.3,
    shadowRadius: 2,
  },
  livePulseDot: {
    width: scale(6),
    height: scale(6),
    borderRadius: scale(3),
    backgroundColor: '#fff',
    marginRight: scale(5),
  },
  liveBadgeText: {
    color: '#fff',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(10),
    letterSpacing: 0.5,
  },
  liveCardInfo: {
    position: 'absolute',
    bottom: verticalScale(10),
    left: scale(10),
    right: scale(10),
  },
  liveCardName: {
    color: '#fff',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(14),
  },
  liveCardTopic: {
    color: 'rgba(255,255,255,0.85)',
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(11),
    marginTop: verticalScale(2),
  },
  liveCardStars: {
    marginTop: verticalScale(4),
  },
  liveCardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    marginTop: verticalScale(3),
  },
  liveCardMeta: {
    color: 'rgba(255,255,255,0.75)',
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(10),
  },
  liveCardMetaDot: {
    color: 'rgba(255,255,255,0.5)',
    fontSize: moderateScale(10),
    marginHorizontal: scale(4),
  },
  CategoryView: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    paddingHorizontal: scale(10),
    paddingVertical: verticalScale(15),
  },
  category: {
    marginHorizontal: scale(8),
    alignItems: 'center',
    width: scale(75),
  },
  categoryImg: {
    width: scale(70),
    height: scale(70),
    borderRadius: moderateScale(35),
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    backgroundColor: '#fff',
    elevation: 4,
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.15,
    shadowRadius: 4,
  },
  categoryName: {
    color: 'black',
    fontSize: moderateScale(11),
    textAlign: 'center',
    fontFamily: 'Lato-Bold',
    marginTop: verticalScale(8),
  },
  homeTipWrap: {
    position: 'absolute',
    left: scale(12),
    right: scale(12),
    bottom: verticalScale(95),
    zIndex: 20,
    elevation: 20,
  },
  // Roughly one "India's Best Astrologers" card tall (photo overhang included).
  bestRowPlaceholder: {
    minHeight: 280,
    justifyContent: 'center',
  },
  fixedBtnView: {
    position: 'absolute',
    bottom: verticalScale(85),
    left: 0,
    right: 0,
    flexDirection: 'row',
    marginHorizontal: scale(5),
    marginVertical: verticalScale(15),
    // 'center' with a small gap, NOT 'space-between' — the latter pinned the two
    // pills to opposite screen edges, leaving a wide dead gap between them and
    // making them read as two unrelated controls rather than a pair.
    justifyContent: 'center',
    alignItems: 'center',
  },
  fixedBtn: {
    flexDirection: 'row',
    backgroundColor: COLORS.AstroGold,
    borderRadius: moderateScale(30),
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: scale(12),
    paddingVertical: verticalScale(12),
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.3,
    shadowRadius: 6,
    // Was scale(10) each side (a 20-unit trough between them); scale(3) puts
    // them side by side as one control pair.
    marginHorizontal: scale(3),
    // Each pill takes at most half the bar, so a long label (Malayalam, Tamil…)
    // wraps inside its pill instead of running off the screen edge.
    flexShrink: 1,
    maxWidth: '49%',
  },
  fixedBtnTxt: {
    flexShrink: 1,
    textAlign: 'center',
    color: COLORS.AstroMaroon,
    fontSize: moderateScale(11),
    fontFamily: 'Lato-Bold',
    marginHorizontal: scale(6),
  },
  BlogView: {
    flexDirection: 'row',
    paddingHorizontal: scale(10),
    marginVertical: verticalScale(5),
    paddingVertical: verticalScale(10),
  },
  footer: {
    marginTop: verticalScale(20),
    backgroundColor: COLORS.AstroSoftOrange,
    paddingBottom: verticalScale(75),
  },
  reviewsBox: {
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(24),
    marginHorizontal: scale(10),
    paddingBottom: verticalScale(20),
    paddingTop: verticalScale(10),
    marginTop: verticalScale(20),
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.2,
    shadowRadius: 6,
  },
  darkBottomSection: {
    backgroundColor: COLORS.AstroMaroon,
    borderTopLeftRadius: moderateScale(35),
    borderTopRightRadius: moderateScale(35),
    paddingTop: verticalScale(20),
    paddingBottom: verticalScale(85),
    marginTop: verticalScale(25),
    elevation: 10,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: -4},
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  emptyReviewCard: {
    backgroundColor: '#fff',
    borderRadius: moderateScale(16),
    padding: moderateScale(20),
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    width: '85%',
    borderWidth: 1.5,
    borderColor: COLORS.AstroSoftOrange,
    marginVertical: verticalScale(10),
  },
  emptyReviewTxt: {
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Bold',
    marginTop: verticalScale(10),
    fontSize: moderateScale(14),
  },
  blogCard: {
    backgroundColor: '#fff',
    width: scale(220),
    marginHorizontal: scale(8),
    borderRadius: moderateScale(16),
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.1,
    shadowRadius: 5,
    marginBottom: verticalScale(10),
  },
  blogImg: {
    width: scale(220),
    height: verticalScale(110),
    borderTopLeftRadius: moderateScale(16),
    borderTopRightRadius: moderateScale(16),
  },
  blogTitle: {
    paddingHorizontal: scale(5),
    paddingVertical: verticalScale(10),
    color: 'black',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(12),
    textAlign: 'center',
  },
  blogContent: {
    paddingHorizontal: scale(7),
    paddingBottom: verticalScale(5),
    marginBottom: verticalScale(5),
    fontSize: moderateScale(12),
    textAlign: 'center',
    fontFamily: 'Lato-Regular',
    color: 'gray',
  },
  moreBtn: {
    alignSelf: 'center',
  },

  footericonView: {
    flexDirection: 'row',
  },
  footerTitle: {
    marginVertical: verticalScale(20),
    textAlign: 'center',
    color: 'black',
    fontSize: moderateScale(16),
    fontFamily: 'Lato-Bold',
  },
  verifyLogo: {
    width: scale(55),
    height: verticalScale(55),
  },
  firstsection: {
    width: scale(116),
    alignItems: 'center',
  },
  sectionTxt: {
    color: COLORS.black,
    fontFamily: 'Poppins-Regular',
    textAlign: 'center',
    fontSize: moderateScale(13),
    marginVertical: verticalScale(5),
  },
  errorText: {
    color: 'red',
    textAlign: 'center',
    paddingVertical: verticalScale(10),
  },
  // The "India's Best Astrologers" marquee track.
  //
  // This style was REFERENCED by the marquee (styles.marqueeRow) but never defined,
  // so it resolved to undefined and the Animated.View fell back to React Native's
  // default flexDirection: 'column'. The cards therefore stacked vertically, and the
  // translateX loop — which assumes a horizontal track — dragged that column off the
  // left edge, leaving every card half cut off. Seen on-device 2026-09-03.
  //
  // MARQUEE_ITEM_WIDTH must stay equal to the card's own width + marginRight
  // (scale(178) + scale(15)), because the wrap distance is computed from it rather
  // than measured. If the card's width or margin changes, change that constant too.
  marqueeRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  indicator: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: verticalScale(10),
  },
  why: {
    textAlign: 'center',
    color: 'black',
    fontSize: moderateScale(13),
    lineHeight: verticalScale(20),
    fontFamily: 'Lato-Regular',
    marginHorizontal: scale(15),
  },

  centerTextWrapper: {
    flex: 1,
    // justifyContent: 'center',
    // alignItems: 'center',
  },

  bottomWrapper: {
    flexDirection: 'row', // or 'row' if you want text and button side-by-side
    alignItems: 'center',
    // gap: 10,
    // justifyContent: "space-between",
    padding: 5,
  },

  rowContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },


});
