import React, {useState, useEffect} from 'react';
import { View, Text, TouchableOpacity, AppState, Linking } from 'react-native';
import { openLive, idPrefixFromUrl } from '../utils/openLive';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createDrawerNavigator } from '@react-navigation/drawer';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { NavigationContainer, getFocusedRouteNameFromRoute } from '@react-navigation/native';
import { PostHogProvider } from 'posthog-react-native';
import { posthog, applySessionReplaySetting, loadAnalyticsEnvironment, getAnalyticsEnvironment } from '../utils/Analytics';
import { navigationRef } from '../utils/NavigationService';
import useWalletBalance from '../hooks/useWalletBalance';
import Splash from '../screens/Splash/Splash';
import CampaignFreeCallPrompt from '../screens/FreeCall/CampaignFreeCallPrompt';
import CampaignGiftReveal from '../screens/FreeCall/CampaignGiftReveal';
import Login from '../screens/Login/Login';
import OtpScreen from '../screens/OtpScreen/OtpScreen';
import VerifyOtp from '../screens/OtpScreen/VerifyOtp';
import { moderateScale, scale, verticalScale } from '../utils/Scaling';
import EmailOtpScreen from '../screens/OtpScreen/EmailOtpScreen';
import CustomHeader from './CustomHeader';
import HeaderBackButton, { HeaderIconButton } from './HeaderBackButton';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LanguageContext } from '../context/LanguageContext';
import { navTitle } from '../utils/navTitle';
import Chat from '../screens/chat/Chat';
import CustomDrawerContent from './CustomDrawerContent'; // Your custom drawer content
import ErrorBoundary from '../components/ErrorBoundary';
import UserProfileScreen from '../screens/drawerScreens/UserProfileScreen';
import BlockedAstrologersScreen from '../screens/drawerScreens/BlockedAstrologersScreen';
import ChatSessionScreen from '../screens/ChatSessionScreen';
import FreeBotChatScreen from '../screens/FreeBotChat/FreeBotChatScreen';
import LalKitabAssistantScreen from '../screens/LalKitab/LalKitabAssistantScreen';
import Video from '../screens/Video/Video';
import Call from '../screens/Call/Call';
import Live from '../screens/Live/Live';
import LiveViewerScreen from '../screens/Live/LiveViewerScreen';
import { StatusPopupHost } from '../components/StatusPopup';
import { CartProvider } from '../context/CartContext';
import CartButton from '../components/shop/CartButton';
import StoreWebView from '../screens/Remedies/StoreWebView';
import ProductDetail from '../screens/Remedies/ProductDetail';
import CartScreen from '../screens/Remedies/CartScreen';
import AddressList from '../screens/Remedies/AddressList';
import AddressForm from '../screens/Remedies/AddressForm';
import PaymentScreen from '../screens/Remedies/PaymentScreen';
import OrderSuccess from '../screens/Remedies/OrderSuccess';
import { ReviewPromptHost } from '../components/ReviewPrompt';
import { ReferralPromptHost } from '../components/ReferralPromptHost';
import { FreeCallIncomingHost } from '../components/FreeCallIncoming';
import { AppUpdatePromptHost } from '../components/AppUpdatePrompt';
import { FreeCallContinueHost } from '../components/FreeCallContinue';
import { RateAstrowaniPromptHost } from '../components/RateAstrowaniPrompt';
import { DakshinaPromptHost } from '../components/DakshinaPrompt';
import { ShagunRechargePromptHost } from '../components/ShagunRechargePrompt';
import { CallFeedbackPromptHost } from '../components/CallFeedbackPrompt';
import {
  FREE_CALL_CONTINUE_ENABLED, CALL_FEEDBACK_PROMPT_ENABLED, DAKSHINA_PROMPT_ENABLED,
  SHAGUN_RECHARGE_ENABLED,
} from '../utils/featureFlags';
import InstantAstrologers from '../screens/FreeCall/InstantAstrologers';
import Remedies from '../screens/Remedies/Remedies';
import Icon from 'react-native-vector-icons/Ionicons';
import Wallet from '../screens/Home/Wallet/Wallet';
import CoinStore from '../screens/Coins/CoinStore';
import { initIap } from '../utils/iap';
import { DIGITAL_PURCHASES_ENABLED } from '../utils/payments';
import { FREE_BOT_CHAT_ENABLED, LAL_KITAB_ASSISTANT_ENABLED } from '../utils/featureFlags';
import History from '../screens/Home/Wallet/History';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../Theme/Colors';
import AstrologerInfo from '../screens/Home/AstrologerInfo';

import BlogList from '../screens/Home/BlogList';
import BlogScreen from '../screens/Home/BlogScreen';
import VideosScreen from '../screens/Videos/VideosScreen';
import VideoPlayerScreen from '../screens/Videos/VideoPlayerScreen';
import SearchScreen from '../screens/Home/SearchScreen';
import NotificationScreen from '../screens/Home/NotificationScreen';
import AddReview from '../screens/Home/AddReview';
import RemedyShop from '../screens/Remedies/RemedyShop';
import CategoryAstrologers from '../screens/Category/CategoryAstrologers';
import MySessionScreen from '../screens/drawerScreens/MySessionScreen';
import MyPackages from '../screens/drawerScreens/MyPackages';
import FavoriteScreen from '../screens/drawerScreens/FavoriteScreen';
import FreeServicesScreen from '../screens/drawerScreens/FreeSeviceScreen/FreeServicesScreen';
import PanchangScreen from '../screens/drawerScreens/FreeSeviceScreen/PanchangScreen';
import JanamKundaliScreen from '../screens/drawerScreens/FreeSeviceScreen/JanamKundaliScreen';
import KundaliDetails from '../screens/drawerScreens/FreeSeviceScreen/KundaliDetails';
import KundaliMatchScreen from '../screens/drawerScreens/FreeSeviceScreen/KundaliMatchScreen';
import KundaliMatchingReport from '../screens/drawerScreens/FreeSeviceScreen/KundaliMatchingReport';
import Horoscope from '../screens/drawerScreens/FreeSeviceScreen/Horoscope';
import HoroscopeDetails from '../screens/drawerScreens/FreeSeviceScreen/HoroscopeDetails';
import ShubhMuhurat from '../screens/drawerScreens/FreeSeviceScreen/ShubhMuhurat';
// These 18 astro-service report screens (9 input/result pairs + Tarot) are
// deliberately NOT statically imported here — see the getComponent loop below
// (2026-08-13 perf audit, finding H1). Each is only require()'d the first time
// a customer actually navigates to it, instead of every one being evaluated
// on cold start alongside the ~70 screens that are actually common paths.
import Home from '../screens/Home/Home';
import ReferAndEarnScreen from '../screens/drawerScreens/ReferAndEarnScreen';
import MyOrdersScreen from '../screens/drawerScreens/MyOrdersScreen';
import PujaBooking from '../screens/Puja/PujaBooking';
import MyPujas from '../screens/Puja/MyPujas';
import PujaDetail from '../screens/Puja/PujaDetail';
// "What's coming to Astrowani" — the browsable tour of features being built. These are
// informational screens, not live mechanics; see components/gamification/gamificationFeatures.js.
import GamificationHub from '../screens/Gamification/GamificationHub';
import FeatureIntroScreen from '../screens/Gamification/FeatureIntroScreen';
import VoiceNotesScreen from '../screens/drawerScreens/VoiceNotesScreen';
import ChatHistoryScreen from '../screens/drawerScreens/ChatHistoryScreen';
import ChatHistoryThreadScreen from '../screens/drawerScreens/ChatHistoryThreadScreen';
import Settings from '../screens/drawerScreens/Settings';
import NotificationSettings from '../screens/drawerScreens/NotificationSettings';
import AboutUsScreen from '../screens/drawerScreens/AboutUsScreen';
import FaqScreen from '../screens/drawerScreens/FaqScreen';
import SupportScreen from '../screens/drawerScreens/SupportScreen';
// The support conversation itself (agent + handover to a real person). Its own
// header is inside the screen, so it registers with headerShown: false.
import SupportChatScreen from '../screens/Support/SupportChatScreen';
import KundaliMatchingReportDetails from '../screens/drawerScreens/FreeSeviceScreen/KundaliMatchingResultDetails';

import VoiceCallScreen from '../screens/Video/VoiceCallScreen';
import VideoCallScreen from '../screens/Video/VideoCallScreen';
import Register from '../screens/Register/Register';
import SignupName from '../screens/Register/SignupName';
import SignupWelcome from '../screens/Register/SignupWelcome';
import CompleteBirthDetails from '../screens/Register/CompleteBirthDetails';
const Stack = createNativeStackNavigator();
const Drawer = createDrawerNavigator();
const Tab = createBottomTabNavigator();

export default function Navigation({ initialRoute, initialParams, onReady }) {
  const { t } = React.useContext(LanguageContext);
  useEffect(() => {
    applySessionReplaySetting();
    loadAnalyticsEnvironment();
    // StoreKit, for the iOS coin purchases. A no-op on Android.
    //
    // Deliberately at app start rather than when the coin store opens: a purchase
    // interrupted on a previous launch (lost connectivity before the credit
    // landed, or an "Ask to Buy" approved later) is redelivered as soon as the
    // listener attaches, and must be credited whether or not the customer happens
    // to visit the store again. initIap never throws.
    // Skipped while coins are off on iOS (first App Store build) — see
    // DIGITAL_PURCHASES_ENABLED. On Android initIap is a no-op either way.
    if (DIGITAL_PURCHASES_ENABLED) initIap();
  }, []);

  // Written by PushNotification.js's handleActiveSessionTap when the persistent
  // "call/chat in progress" notification is tapped while the app process is dead —
  // gets the customer straight back into the live session instead of the normal start
  // screen. Checked in two places for the same reason as the vendor app's equivalent:
  // a genuine cold start (NavigationContainer mounts fresh → onReady fires) vs. simply
  // resuming an app that was only backgrounded (JS engine never died, onReady does NOT
  // fire again — only the AppState 'active' transition below catches that case).
  const consumePendingSessionNavigation = async () => {
    try {
      const raw = await AsyncStorage.getItem('pendingSessionNavigation');
      if (!raw) return false;
      await AsyncStorage.removeItem('pendingSessionNavigation');
      const { screen, params } = JSON.parse(raw);
      if (screen && navigationRef.isReady()) {
        navigationRef.navigate(screen, params);
      }
      return true;
    } catch (e) {
      return false;
    }
  };

  // The write (handleActiveSessionTap) and this read can race — retry briefly rather
  // than checking only once, same reasoning as the vendor app's equivalent retry.
  const consumePendingSessionNavigationWithRetry = async (attempt = 0) => {
    const found = await consumePendingSessionNavigation();
    if (!found && attempt < 6) {
      setTimeout(() => consumePendingSessionNavigationWithRetry(attempt + 1), 400);
    }
  };

  // A shared live link (https://astrowani.com/astrologers/<slug>?live=1) opens that
  // astrologer's live in the app. The link only reaches the app on a build whose
  // manifest claims astrowani.com/astrologers; on older ones it opens the website.
  const handleIncomingUrl = (url) => {
    const idPrefix = idPrefixFromUrl(url);
    if (idPrefix) openLive({ idPrefix }).catch(() => {});
  };
  useEffect(() => {
    const sub = Linking.addEventListener('url', ({ url }) => handleIncomingUrl(url));
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        consumePendingSessionNavigationWithRetry();
      }
    });
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
    {/* Outside NavigationContainer on purpose: the cart is plain state with no dependency
        on navigation, and mounting it here means it survives every navigation reset (login,
        logout, deep link) instead of being rebuilt. */}
    <CartProvider>
    {/* onReady also tells App.js the navigator has mounted, so the intro splash can
        stay up until there is a real screen behind it. Mounting this tree (and Home's
        first paint) takes seconds on a slow device — that gap used to be uncovered. */}
    <NavigationContainer
      ref={navigationRef}
      onReady={() => {
        consumePendingSessionNavigationWithRetry();
        Linking.getInitialURL().then((url) => url && handleIncomingUrl(url)).catch(() => {});
        if (onReady) onReady();
      }}>
      {/* Must be inside NavigationContainer — PostHog's screen-autocapture hook reads
          navigation state via @react-navigation/native's own hooks, which only work
          for descendants of NavigationContainer. */}
      <PostHogProvider
        client={posthog}
        autocapture={{
          captureScreens: true,
          captureTouches: false,
          navigation: { routeToProperties: (name, params) => ({ app: 'customer', environment: getAnalyticsEnvironment() }) },
        }}
      >
      {/* contentStyle here is the app-wide default background for every screen that
          doesn't set its own — React Navigation's native-stack otherwise defaults to
          plain white, which is what showed as a brief "white screen" during any
          loading gap (navigator mount, data fetch) instead of the brand's cream.
          Individual screens below still override it (e.g. Login/VerifyOtp -> maroon). */}
      {/* headerBackTitle '' + headerBackTitleVisible false, once, for every screen.
          Without them iOS labels the back button with the PREVIOUS ROUTE'S NAME, so
          Wallet, Settings, Chat History and My Sessions all shipped a button reading
          "DrawerNavigator" -- an internal navigator id shown to customers. Reported
          from TestFlight 2026-10-26. Android ignores both, so this is iOS-only in
          effect but set globally because the next screen added would inherit the
          same bug. */}
      <Stack.Navigator
        initialRouteName={initialRoute}
        screenOptions={{
          animation: 'slide_from_right',
          headerBackTitle: '',
          headerBackTitleVisible: false,
          contentStyle: { backgroundColor: COLORS.AstroSoftOrange },
        }}>
        <Stack.Screen options={{ headerShown: false }} name="Splash" component={Splash} />
        {/* Both are only ever an initialRoute (App.js picks one via
            CAMPAIGN_GIFT_REVEAL_ENABLED), never navigated to from elsewhere —
            see utils/acquisition.js isTargetCampaignFirstOpen. */}
        <Stack.Screen
          options={{ headerShown: false, gestureEnabled: false, contentStyle: { backgroundColor: COLORS.AstroMaroon } }}
          name="CampaignFreeCallPrompt"
          component={CampaignFreeCallPrompt}
        />
        <Stack.Screen
          options={{ headerShown: false, gestureEnabled: false, contentStyle: { backgroundColor: COLORS.AstroMaroon } }}
          name="CampaignGiftReveal"
          component={CampaignGiftReveal}
          // Carries the campaign variant ('gift' | 'metro'), which decides the
          // language of this screen. Only ever set when it IS the initial route.
          initialParams={initialParams}
        />
        {/* contentStyle pins react-native-screens' native container background to
            match the screen's own root color. Without it, on iOS, a screen whose
            own KeyboardAvoidingView/ScrollView doesn't reach the true bottom edge
            leaves native-stack's default content background showing through as a
            visible strip above the home indicator -- confirmed live via Appetize
            (2026-09-22): present on every screen using this ScrollView +
            KeyboardAvoidingView pattern, absent on the intro splash, which sits
            outside the navigator entirely. */}
        <Stack.Screen options={{ headerShown: false, contentStyle: { backgroundColor: COLORS.AstroMaroon } }} name="Login" component={Login} />
        <Stack.Screen options={{ headerShown: false }} name="Register" component={Register} />
        {/* Signup after OTP: name, then the avatar welcome, then Home. */}
        <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} name="SignupName" component={SignupName} />
        <Stack.Screen options={{ headerShown: false, gestureEnabled: false, animation: 'fade' }} name="SignupWelcome" component={SignupWelcome} />
        {/* Birth details, asked when chat/call/video/free offers need them (utils/profileGate.js). */}
        <Stack.Screen options={{ headerShown: false }} name="CompleteBirthDetails" component={CompleteBirthDetails} />

        <Stack.Screen options={{ headerShown: false, contentStyle: { backgroundColor: COLORS.AstroMaroon } }} name="VerifyOtp" component={VerifyOtp} />
        <Stack.Screen options={{ title: navTitle('Verify Phone', t), headerStyle: { backgroundColor: COLORS.AstroMaroon, }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18), }, }} name="OtpScreen" component={OtpScreen} />
        <Stack.Screen options={{ title: navTitle('Verify Email', t), headerStyle: { backgroundColor: COLORS.AstroMaroon, }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18), }, }} name="EmailOtpScreen" component={EmailOtpScreen} />
        <Stack.Screen options={{ headerShown: false }} name="DrawerNavigator" component={DrawerNavigator} />

        <Stack.Screen name="UserProfileScreen" component={UserProfileScreen} options={{ title: navTitle('Profile', t), headerBackTitleVisible: false, headerStyle: { backgroundColor: COLORS.AstroMaroon, }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18), }, }} />
        <Stack.Screen name="NotificationSettings" component={NotificationSettings} options={({ navigation }) => ({ title: navTitle('Notifications', t), headerStyle: { backgroundColor: COLORS.AstroMaroon }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18) }, headerBackVisible: false, headerLeft: () => <HeaderBackButton navigation={navigation} /> })} />
        <Stack.Screen name="BlockedAstrologers" component={BlockedAstrologersScreen} options={({ navigation }) => ({ title: navTitle('Blocked astrologers', t), headerStyle: { backgroundColor: COLORS.AstroMaroon }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18) }, headerBackVisible: false, headerLeft: () => <HeaderBackButton navigation={navigation} /> })} />

        <Stack.Screen name="AstrologerInfo" component={AstrologerInfo} options={({ route, navigation }) => ({ title: route.params?.person.name, headerStyle: { backgroundColor: COLORS.AstroMaroon, }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18), }, headerBackVisible: false, headerLeft: () => <HeaderBackButton navigation={navigation} />, tabBarStyle: { display: 'none' }, })} />
        <Stack.Screen name="AddReview" component={AddReview} options={{ title: navTitle('Add Review', t), headerStyle: { backgroundColor: COLORS.AstroMaroon }, headerTintColor: '#fff' }} />
        <Stack.Screen name="Kundali Details" component={KundaliDetails} options={({ route }) => ({ title: navTitle('Kundali Details', t), headerStyle: { backgroundColor: COLORS.AstroMaroon, }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18), }, tabBarStyle: { display: 'none' }, })} />
        <Stack.Screen name="KundaliMatchScreen" component={KundaliMatchScreen} options={({ route }) => ({ title: navTitle('Match Kundali', t), headerStyle: { backgroundColor: COLORS.AstroMaroon, }, headerTintColor: '#fff', headerTitleStyle: { fontSize: moderateScale(18), }, tabBarStyle: { display: 'none' }, })} />
        <Stack.Screen
          name="KundaliMatchingReport"
          component={KundaliMatchingReport}
          options={({ route }) => ({
            title: navTitle('Match Result', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="KundaliMatchingDetailsResult"
          component={KundaliMatchingReportDetails}
          options={({ route }) => ({
            title: navTitle('Kundali Deatils', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="Horoscope"
          component={Horoscope}
          options={({ route }) => ({
            title: navTitle('Horoscope', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="HoroscopeDetails"
          component={HoroscopeDetails}
          options={({ route }) => ({
            title: navTitle('Horoscope Details', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="ShubhMuhurat"
          component={ShubhMuhurat}
          options={({ route }) => ({
            title: navTitle('Shubh Muhurat', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="ReferFriend"
          component={ReferAndEarnScreen}
          options={{
            title: navTitle('Refer a friend', t),

            headerBackTitleVisible: false,
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
          }}
        />
        <Stack.Screen
          name="GamificationHub"
          component={GamificationHub}
          options={{
            title: "What's coming",
            headerStyle: {backgroundColor: COLORS.AstroMaroon},
            headerTintColor: '#fff',
            headerTitleStyle: {fontSize: moderateScale(18)},
          }}
        />
        <Stack.Screen
          name="FeatureIntro"
          component={FeatureIntroScreen}
          options={{
            title: navTitle('Coming soon', t),
            headerStyle: {backgroundColor: COLORS.AstroMaroon},
            headerTintColor: '#fff',
            headerTitleStyle: {fontSize: moderateScale(18)},
          }}
        />
        <Stack.Screen
          name="MyOrders"
          component={MyOrdersScreen}
          options={{
            title: navTitle('My Orders', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
          }}
        />
        <Stack.Screen
          name="PujaBooking"
          component={PujaBooking}
          options={{
            title: navTitle('Book a Pandit', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
          }}
        />
        <Stack.Screen
          name="PujaDetail"
          component={PujaDetail}
          // The page draws its own back button over the photo gallery.
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="MyPujas"
          component={MyPujas}
          options={{
            title: navTitle('My Pujas', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
          }}
        />
        <Stack.Screen
          name="VoiceNotes"
          component={VoiceNotesScreen}
          options={{
            title: navTitle('Voice Notes', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
          }}
        />
        <Stack.Screen
          name="ChatHistory"
          component={ChatHistoryScreen}
          options={{
            title: navTitle('Chat History', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
          }}
        />
        {/* Title is set by the screen itself (navigation.setOptions) — it is the
            astrologer's current name, or "Free Chat", neither of which is known
            until the thread has loaded. */}
        <Stack.Screen
          name="ChatHistoryThread"
          component={ChatHistoryThreadScreen}
          options={{
            title: navTitle('Chat History', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
          }}
        />
        <Stack.Screen
          name="Settings"
          component={Settings}
          options={({ route }) => ({
            title: navTitle('Settings', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="FreeService"
          component={FreeServicesScreen}
          options={{
            title: navTitle('Free Astrology ', t),

            headerBackTitleVisible: false,
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
          }}
        />
        <Stack.Screen
          name="PanchangScreen"
          component={PanchangScreen}
          options={({ route }) => ({
            title: navTitle('Punchang', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="JanamKundaliScreen"
          component={JanamKundaliScreen}
          options={({ route }) => ({
            title: navTitle('Janam Kundali', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        {[
          // The index for everything below it. Added 2026-09-05 — the ten report screens
          // were each registered here but the only way to reach one was the Astro Reports
          // row part-way down Home.
          ['AstroReportsScreen', () => require('../screens/drawerScreens/AstroServices/AstroReportsScreen').default, 'Astro Reports'],
          ['KundliInputScreen', () => require('../screens/drawerScreens/AstroServices/KundliInputScreen').default, 'Kundli Report'],
          ['KundliResultScreen', () => require('../screens/drawerScreens/AstroServices/KundliResultScreen').default, 'Kundli Report'],
          ['MatchingInputScreen', () => require('../screens/drawerScreens/AstroServices/MatchingInputScreen').default, 'Kundli Matching'],
          ['MatchingResultScreen', () => require('../screens/drawerScreens/AstroServices/MatchingResultScreen').default, 'Match Result'],
          ['ChartInputScreen', () => require('../screens/drawerScreens/AstroServices/ChartInputScreen').default, 'Divisional Chart'],
          ['ChartResultScreen', () => require('../screens/drawerScreens/AstroServices/ChartResultScreen').default, 'Chart'],
          ['DashaInputScreen', () => require('../screens/drawerScreens/AstroServices/DashaInputScreen').default, 'Dasha Report'],
          ['DashaResultScreen', () => require('../screens/drawerScreens/AstroServices/DashaResultScreen').default, 'Dasha Report'],
          ['DoshInputScreen', () => require('../screens/drawerScreens/AstroServices/DoshInputScreen').default, 'Dosh Report'],
          ['DoshResultScreen', () => require('../screens/drawerScreens/AstroServices/DoshResultScreen').default, 'Dosh Report'],
          ['NumerologyInputScreen', () => require('../screens/drawerScreens/AstroServices/NumerologyInputScreen').default, 'Numerology Report'],
          ['NumerologyResultScreen', () => require('../screens/drawerScreens/AstroServices/NumerologyResultScreen').default, 'Numerology Report'],
          ['LalKitabInputScreen', () => require('../screens/drawerScreens/AstroServices/LalKitabInputScreen').default, 'Lal Kitab Report'],
          ['LalKitabResultScreen', () => require('../screens/drawerScreens/AstroServices/LalKitabResultScreen').default, 'Lal Kitab Report'],
          ['KPAstrologyInputScreen', () => require('../screens/drawerScreens/AstroServices/KPAstrologyInputScreen').default, 'KP Astrology Report'],
          ['KPAstrologyResultScreen', () => require('../screens/drawerScreens/AstroServices/KPAstrologyResultScreen').default, 'KP Astrology Report'],
          ['TarotScreen', () => require('../screens/drawerScreens/AstroServices/TarotScreen').default, 'Tarot Reading'],
          ['PdfReportInputScreen', () => require('../screens/drawerScreens/AstroServices/PdfReportInputScreen').default, 'PDF Report'],
          ['PdfReportResultScreen', () => require('../screens/drawerScreens/AstroServices/PdfReportResultScreen').default, 'PDF Report'],
        ].map(([name, getComponent, title]) => (
          <Stack.Screen
            key={name}
            name={name}
            // getComponent (not `component`) defers the require() until this
            // screen is actually navigated to, instead of at app start —
            // Metro still bundles the module, but its JS no longer has to be
            // evaluated on cold start alongside every commonly-used screen.
            // (Metro needs a static, literal require() per module — a
            // template-string path is not statically analyzable, hence one
            // explicit require() per row instead of building the path from fileName.)
            getComponent={getComponent}
            options={({ route }) => ({
              title,
              headerStyle: {
                backgroundColor: COLORS.AstroMaroon,
              },
              headerTintColor: '#fff',
              headerTitleStyle: {
                fontSize: moderateScale(18),
              },
              tabBarStyle: { display: 'none' },
            })}
          />
        ))}
        <Stack.Screen
          name="AboutUsScreen"
          component={AboutUsScreen}
          options={({ route }) => ({
            title: navTitle('About us', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="FaqScreen"
          component={FaqScreen}
          options={({ route }) => ({
            title: navTitle('FAQs', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="SupportChat"
          component={SupportChatScreen}
          options={{headerShown: false}}
        />
        <Stack.Screen
          name="SupportScreen"
          component={SupportScreen}
          options={({ route }) => ({
            title: navTitle('Support', t),
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="BlogScreen"
          component={BlogScreen}
          options={({ route }) => ({
            title: route.params?.blog?.category?.name || 'Blog',
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="LiveViewerScreen"
          component={LiveViewerScreen}
          options={{ headerShown: false, tabBarStyle: { display: 'none' } }}
        />
        <Stack.Screen
          name="CategoryAstrologers"
          component={CategoryAstrologers}
          options={({ route }) => ({
            title: route?.params?.categoryName || 'Astrologers',
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            tabBarStyle: { display: 'none' },
          })}
        />
        {/* The old gemstone/puja screens that used to live here (GemstoneList,
            GemstoneDetails -> screens/Home/GemStoneBuy, PujaDetails, BookPujaScreen,
            SpecificPuja -> screens/Home/VipPuja) were deleted on 2026-08-21. They were
            unreachable — a closed subgraph that only navigated to each other, with no live
            entry point — and superseded by the real cart flow below (RemedyShop ->
            ProductDetail -> Cart -> Payment). GemStoneBuy in particular carried a
            hardcoded LIVE Razorpay key and a ₹0.20 client-side "payment" with no
            server-side verification, which is not a pattern to leave lying around to be
            copy-pasted. */}
        {/* The hosted storefront opens as its OWN full-screen route rather than inside the
            tab navigator, so it carries neither the app header nor the bottom tab bar —
            the page already has its own header and its own navigation, and stacking ours
            on top of it left two competing chrome bars on a phone screen. Its single back
            control lives inside StoreWebView. */}
        <Stack.Screen
          name="Store"
          component={StoreWebView}
          options={{ headerShown: false }}
        />

        <Stack.Screen
          name="RemedyShop"
          component={RemedyShop}
          options={({ route, navigation }) => ({
            title: route?.params?.title || 'Remedies',
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
            headerRight: () => <CartButton style={{ marginRight: scale(6) }} />,
            tabBarStyle: { display: 'none' },
          })}
        />

        {/* ── Remedies commerce: product → cart → address → payment → confirmation ──
            All in the root stack alongside RemedyShop, so navigate('Cart') resolves from
            the Remedies tab, the drawer, and the Home row alike. */}
        <Stack.Screen
          name="ProductDetail"
          component={ProductDetail}
          options={({ route, navigation }) => ({
            title: route?.params?.item?.title || 'Product',
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(16) },
            headerRight: () => <CartButton style={{ marginRight: scale(6) }} />,
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="Cart"
          component={CartScreen}
          options={{
            title: navTitle('Cart', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
            tabBarStyle: { display: 'none' },
          }}
        />
        <Stack.Screen
          name="Addresses"
          component={AddressList}
          options={{
            title: navTitle('Delivery Address', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
            tabBarStyle: { display: 'none' },
          }}
        />
        <Stack.Screen
          name="AddressForm"
          component={AddressForm}
          options={({ route }) => ({
            title: route?.params?.address ? 'Edit Address' : 'Add Address',
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
            tabBarStyle: { display: 'none' },
          })}
        />
        <Stack.Screen
          name="Payment"
          component={PaymentScreen}
          options={{
            title: navTitle('Payment', t),
            headerStyle: { backgroundColor: COLORS.AstroMaroon },
            headerTintColor: '#fff',
            headerTitleStyle: { fontSize: moderateScale(18) },
            tabBarStyle: { display: 'none' },
          }}
        />
        <Stack.Screen
          name="OrderSuccess"
          component={OrderSuccess}
          options={{
            // No header and no back button: the screen is reached with replace() after a
            // real payment, and its own two buttons are the only ways out.
            headerShown: false,
            tabBarStyle: { display: 'none' },
          }}
        />
        <Stack.Screen
          name="FavoriteScreen"
          component={FavoriteScreen}
          options={{
            title: navTitle('My Favorites', t),

            headerBackTitleVisible: false,
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            headerTitleStyle: {
              fontSize: moderateScale(18),
            },
          }}
        />
        {/*
          Coins — iOS only in practice (utils/payments.js TOP_UP_ROUTE points here
          only on iOS), but registered unconditionally so a deep link or an
          admin-configured banner action_value cannot land on an unknown route.
          The screen renders its own "iOS only" message off-iOS.

          Its own header is drawn inside the screen, hence headerShown: false.
        */}
        <Stack.Screen
          name="CoinStore"
          component={CoinStore}
          options={{headerShown: false}}
        />
        <Stack.Screen
          name="Wallet"
          component={Wallet}
          options={({ navigation }) => ({
            headerTitle: () => <WalletBalanceHeaderTitle />,
            headerRight: () => (
              <HeaderIconButton name="history" onPress={() => navigation.navigate('History')} />
            ),
            headerBackTitleVisible: false,
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
            // Same fix as Login/VerifyOtp — pins native-stack's content background
            // to Wallet.js's own container color (#F8F9FA) so no foreign color
            // shows through above the home indicator on iOS.
            contentStyle: { backgroundColor: '#F8F9FA' },
          })}
        />

        <Stack.Screen
          name="History"
          component={History}
          options={{
            title: navTitle('Transaction History', t),

            headerBackTitleVisible: false,
            headerStyle: {
              backgroundColor: COLORS.AstroMaroon,
            },
            headerTintColor: '#fff',
          }}
        />
        {/* Free INSTANT call: pick an astrologer who is free right now. Registered in
            the ROOT stack (not under the Remedies/Home tabs) so navigate('InstantAstrologers')
            resolves from the Home popup, the gift bubble, a push and the low-balance
            prompt alike. */}
        <Stack.Screen name="InstantAstrologers" component={InstantAstrologers} options={{ headerShown: false }} />
        <Stack.Screen name="VoiceCallScreen" component={VoiceCallScreen} options={{ headerShown: false }} />
        <Stack.Screen name="VideoCallScreen" component={VideoCallScreen} options={{ headerShown: false }} />
        <Stack.Screen
          name="ChatSessionScreen"
          component={ChatSessionScreen}
          options={{ headerShown: false }}
        />
        {/* Not registered on iOS for the first App Store build (utils/featureFlags.js),
            so no banner, notification or deep link can open it there. */}
        {FREE_BOT_CHAT_ENABLED && (
          <Stack.Screen
            name="FreeBotChatScreen"
            component={FreeBotChatScreen}
            options={{ headerShown: false }}
          />
        )}
        {/* Android only, and the backend refuses every request until
            app_settings.lal_kitab_assistant says enabled (utils/featureFlags.js). */}
        {LAL_KITAB_ASSISTANT_ENABLED && (
          <Stack.Screen
            name="LalKitabAssistantScreen"
            component={LalKitabAssistantScreen}
            options={{ headerShown: false }}
          />
        )}
      </Stack.Navigator>
      </PostHogProvider>
    </NavigationContainer>
    </CartProvider>
    <StatusPopupHost />
    <ReviewPromptHost />
    <ReferralPromptHost />
    {/* The astrologer rings the customer for the free intro call, which is the one
        call in this app that travels in that direction — so the "someone is calling
        you" screen has to live at the root, not on any one screen. */}
    <FreeCallIncomingHost />
    {/* The free call's "5 / 10 / 15 more minutes" offer, and the "how was Astrowani?"
        stars it raises once it closes. At the root because the call screen has already
        unmounted by the time either is shown. They are strictly sequential: two root
        modals at once freeze iOS (utils/modalPresentation).

        Three of the four are switched off (utils/featureFlags, owner 2026-10-03) and are
        NOT MERELY HIDDEN BEHIND A RETURN — they are not mounted at all, because
        FreeCallContinueHost re-offers itself on its own: it asks the server for a live
        hold whenever the app comes back, so a mounted-but-silent host would still raise
        the sheet for a customer whose app was killed mid-call.

        RateAstrowaniPromptHost stays mounted on purpose. Only its free-call trigger is
        gone (see VoiceCallScreen); an admin raising it from the dashboard, or a customer
        tapping a review push, must still find a host listening. */}
    {FREE_CALL_CONTINUE_ENABLED && <FreeCallContinueHost />}
    <RateAstrowaniPromptHost />
      {CALL_FEEDBACK_PROMPT_ENABLED && <CallFeedbackPromptHost />}
      {DAKSHINA_PROMPT_ENABLED && <DakshinaPromptHost />}
      {/* "Shagun Recharge" (owner, 2026-10-03) — the post-free-call thank-you ask that
          replaced Dakshina's sheet for this moment. Same sequencing rule as the three
          above: only one root modal at a time. */}
      {SHAGUN_RECHARGE_ENABLED && <ShagunRechargePromptHost />}
    {/* Store-facing prompt. Runs its own launch check and stays silent unless the
        admin has configured it.
        RateAppPromptHost was removed deliberately: "How are we doing?"
        (RateAstrowaniPromptHost, above) is now the ONLY star/review popup in the app,
        so the two can never show a different rating card to the same customer. */}
    <AppUpdatePromptHost />
    </>
  );
}

function DrawerNavigator({ navigation }) {
  return (
    <Drawer.Navigator
      // Boundary around the drawer content specifically: it renders the wallet
      // balance, referral state and the whole menu, so a bad value here used to take
      // down every screen at once. Matches what the vendor app already does with its
      // own CustomDrawer (Sentry ASTROWANI-VENDOR-4).
      drawerContent={props => (
        <ErrorBoundary name="CustomDrawer">
          <CustomDrawerContent {...props} />
        </ErrorBoundary>
      )}
      screenOptions={{
        headerShown: false,
        // Swipe to CLOSE, but not to OPEN. The drawer opens from the hamburger
        // icon only: its open-swipe is a native gesture from the left edge, and
        // it beat the JS drag on Home's astrologer cards — dragging the cards
        // rightwards opened the sidebar instead (found on-device, 2026-09-13).
        //
        // swipeEdgeWidth: 0 gives that open gesture no area to start in, while
        // the library widens the gesture area to the whole drawer once it is
        // open — so a right-to-left swipe still closes it. swipeEnabled must be
        // true for that close swipe to work at all.
        swipeEnabled: true,
        swipeEdgeWidth: 0,
        // Full-screen sidebar: with the default width the menu labels and the
        // profile line were cut off ("Update your pr…", "Chat With Astrol…").
        // The header's close button is the way back.
        drawerStyle: { width: '100%' },
      }}
      // Cream, not the library's default white — same reasoning as the root
      // Stack.Navigator's contentStyle above.
      sceneContainerStyle={{ backgroundColor: COLORS.AstroSoftOrange }}>
      <Drawer.Screen
        name="BottomTabs"
        component={BottomTabNavigator}
        options={{ headerShown: false }}
      />
      {/* <Drawer.Screen
        name="UserProfileStack"
        component={UserProfileStack}
        options={{headerShown: false}}
      /> */}
      <Drawer.Screen name="SessionStack" component={SessionStack} />
      <Drawer.Screen
        name="PackageStack"
        component={MyPackages}
        options={{ headerShown: false }}
      />
      {/* <Drawer.Screen
        name="MessageScreen"
        component={UserProfileStack}
        options={{headerShown: false}}
      /> */}
      <Drawer.Screen
        name="DrawerRemedies"
        component={RemediesStack}
        options={{ headerShown: false }}
      />
      <Drawer.Screen
        name="DrawerChat"
        component={ChatStack}
        options={{ headerShown: false }}
      />
    </Drawer.Navigator>
  );
}

// Wallet screen's header used to hardcode "Balance: ₹ 0" regardless of the real
// balance — this fetches the actual value the same way BottomTabNavigator's tab
// label does. Both now share ONE poll via useWalletBalance() instead of each
// running an independent 20s interval against the same endpoint (previously
// this header, the tab bar, and CustomHeader.js on 6 screens each polled
// separately — up to 3x the necessary /api/wallet traffic at once).
function WalletBalanceHeaderTitle() {
  const balance = useWalletBalance();

  return (
    <Text style={{ color: '#fff', fontSize: moderateScale(17), fontWeight: '600' }}>
      Balance: ₹ {balance === null ? '…' : balance}
    </Text>
  );
}

// react-navigation route name -> i18n key. Kept beside the <Tab.Screen> list
// below; adding a tab means adding a line here and the two strings in
// LanguageContext, otherwise that tab silently renders its English route name.
const TAB_LABEL_KEYS = {
  Home: 'nav.home',
  Chat: 'nav.chat',
  Call: 'nav.call',
  Video: 'nav.video',
  Live: 'nav.live',
  Remedies: 'nav.remedies',
};

function BottomTabNavigator() {
  // Shared poll (see useWalletBalance.js) — 20s means this display can lag a
  // live per-minute billing tick briefly, which is an acceptable trade for
  // not reading `customers` directly (see DATABASE_HARDENING_HANDOFF.md §3.1/§3.2).
  const walletBalance = useWalletBalance();
  // Consumed here (not just in the drawer below) so switching language
  // re-renders the tab bar with the new labels.
  const { t } = React.useContext(LanguageContext);
  // The tab bar floats (position:'absolute'), so nothing lays it out above the
  // system navigation for us. Its offset was a hardcoded verticalScale(12),
  // which assumes a device with no navigation inset at all — from Android 15
  // apps draw edge-to-edge by default and at targetSdk 36 there is no opting
  // out, so on a gesture-nav or 3-button-nav device that 12dp puts the bar
  // straight into the system navigation area. Play Console flags exactly this
  // ("Edge-to-edge may not display for all users"). Max() rather than addition:
  // adding would float the bar uselessly high on 3-button devices with a large
  // inset, while max() keeps today's spacing wherever the inset is small.
  const insets = useSafeAreaInsets();

  const TabBarLabel = ({ focused, children }) => {
    return (
      <Text
        style={{
          fontSize: focused ? moderateScale(11) : moderateScale(10),
          color: focused ? COLORS.AstroMaroon : 'black',
        }}>
        {children}
      </Text>
    );
  };
  return (
    <Tab.Navigator
      // Cream, not the library's default white — same reasoning as the root
      // Stack.Navigator's contentStyle above.
      sceneContainerStyle={{ backgroundColor: COLORS.AstroSoftOrange }}
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarIcon: ({ focused, color, size }) => {
          let iconName;

          switch (route.name) {
            case 'Home':
              iconName = focused ? 'home' : 'home-outline';
              break;
            case 'Chat':
              iconName = focused
                ? 'chatbox-ellipses'
                : 'chatbox-ellipses-outline';
              break;
            case 'Video':
              iconName = focused ? 'videocam' : 'videocam-outline';
              break;
            case 'Call':
              iconName = focused ? 'call' : 'call-outline';
              break;
            case 'Live':
              iconName = focused ? 'film' : 'film-outline';
              break;
            case 'Remedies':
              iconName = focused ? 'pricetags' : 'pricetags-outline';
              break;
            default:
              iconName = 'help';
          }

          return (
            <Icon name={iconName} size={moderateScale(22)} color={color} />
          );
        },
        tabBarLabel: ({ focused }) => {
          if (route.name === 'Home') {
            return (
              <View style={{alignItems: 'center'}}>
                <Text
                  style={{
                    fontSize: focused ? moderateScale(11) : moderateScale(10),
                    color: focused ? COLORS.AstroMaroon : 'black',
                    lineHeight: moderateScale(13),
                  }}>
                  {t('nav.home')}
                </Text>
                {walletBalance !== null && (
                  <Text
                    style={{
                      fontSize: moderateScale(8),
                      color: '#2E7D32',
                      fontWeight: 'bold',
                      lineHeight: moderateScale(10),
                    }}>
                    ₹{walletBalance}
                  </Text>
                )}
              </View>
            );
          }
          // route.name is react-navigation's internal identifier and is always
          // English ('Chat', 'Call', …). Rendering it directly is why the tab bar
          // ignored the Hindi toggle. Map it to an i18n key instead, falling back
          // to the raw name if a new tab is ever added without a translation.
          return (
            <TabBarLabel focused={focused}>
              {t(TAB_LABEL_KEYS[route.name]) || route.name}
            </TabBarLabel>
          );
        },
        tabBarActiveTintColor: COLORS.AstroMaroon,
        tabBarInactiveTintColor: 'gray',
        // The Live tab's nested stack pushes LiveViewerScreen (the full-screen live video +
        // chat + gifting overlay) on top of LiveStack — being a NESTED stack screen (not a
        // sibling of DrawerNavigator in the root stack), it does not automatically cover the
        // tab bar the way most other full-screen routes in this app do, so the bar was left
        // floating over the live viewer's chat box. Hide it only for that one nested route.
        tabBarStyle: getFocusedRouteNameFromRoute(route) === 'LiveViewerScreen'
          ? { display: 'none' }
          : {
            backgroundColor: '#fff',
            borderRadius: 30,
            position: 'absolute',
            bottom: Math.max(verticalScale(12), insets.bottom),
            marginHorizontal: scale(12),
            elevation: 15,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: -5 },
            shadowOpacity: 0.15,
            shadowRadius: 10,
            borderTopWidth: 0,
            height: verticalScale(70),
            paddingBottom: verticalScale(8),
          },
      })}>
      <Tab.Screen name="Home" component={HomeStack} />
      <Tab.Screen name="Chat" component={ChatStack} />
      <Tab.Screen name="Call" component={CallStack} />
      <Tab.Screen name="Video" component={VideoStack} />
      <Tab.Screen name="Live" component={LiveStack} />
      {/* The tab stays in the bar so the store keeps its familiar place, but pressing it
          pushes the root-level Store route instead of switching tabs — that is what makes
          it a screen you come back OUT of, rather than a tab with two nav bars on it.
          RemediesStack is still the registered component so the tab has something to
          render if the listener is ever removed. */}
      <Tab.Screen
        name="Remedies"
        component={RemediesStack}
        listeners={({ navigation }) => ({
          tabPress: (e) => {
            e.preventDefault();
            navigation.navigate('Store');
          },
        })}
      />
    </Tab.Navigator>
  );
}

function HomeStack({ navigation }) {
  const { t } = React.useContext(LanguageContext);
  return (
    <Stack.Navigator screenOptions={{ animation: 'slide_from_right', contentStyle: { backgroundColor: COLORS.AstroSoftOrange } }}>
      <Stack.Screen
        name="HomeScreen"
        component={Home}
        options={{
          header: () => <CustomHeader title="Astrowani" showLanguage={true} sideToggle />,
          // Maroon, not the stack's cream, so nothing light can show at the bar's edge.
          contentStyle: { backgroundColor: COLORS.AstroMaroon },
        }}
      />
      <Stack.Screen
        name="NotificationScreen"
        component={NotificationScreen}
        options={{
          headerShown: true,
          title: navTitle('Notifications', t),
          headerStyle: { backgroundColor: COLORS.AstroMaroon },
          headerTintColor: '#fff'
        }}
      />
      <Stack.Screen
        name="BlogList"
        component={BlogList}
        options={{
          title: navTitle('Our Blogs', t),

          headerBackTitleVisible: false,
          headerStyle: {
            backgroundColor: COLORS.AstroMaroon,
          },
          headerTitleStyle: {
            fontSize: moderateScale(18),
          },
          headerTintColor: '#fff',
        }}
      />

      <Stack.Screen
        name="Videos"
        component={VideosScreen}
        options={{
          headerShown: true,
          title: navTitle('Katha & Gyan', t),
          headerStyle: { backgroundColor: COLORS.AstroMaroon },
          headerTintColor: '#fff',
        }}
      />
      <Stack.Screen
        name="VideoPlayer"
        component={VideoPlayerScreen}
        options={{
          headerShown: true,
          title: '',
          headerStyle: { backgroundColor: COLORS.AstroMaroon },
          headerTintColor: '#fff',
        }}
      />

      <Stack.Screen
        name="SearchScreen"
        component={SearchScreen}
        // options={{headerShown: false}}
        options={({ route }) => ({
          title: navTitle('Search Astrologer', t),
          headerStyle: {
            backgroundColor: COLORS.AstroMaroon,
          },
          headerTintColor: '#fff',
          headerTitleStyle: {
            fontSize: moderateScale(18),
          },
          tabBarStyle: { display: 'none' },
        })}
      />
    </Stack.Navigator>
  );
}

function ChatStack({ route }) {
  return (
    <Stack.Navigator screenOptions={{ animation: 'slide_from_right', contentStyle: { backgroundColor: COLORS.AstroSoftOrange } }}>
      <Stack.Screen
        name="ChatScreen"
        component={Chat}
        options={{
          header: () => <CustomHeader title="Chat With Experts" />,
        }}
        initialParams={route.params}
      />
    </Stack.Navigator>
  );
}
function VideoStack() {
  return (
    <Stack.Navigator screenOptions={{ animation: 'slide_from_right', contentStyle: { backgroundColor: COLORS.AstroSoftOrange } }}>
      <Stack.Screen
        name="VideoScreen"
        component={Video}
        options={{
          header: () => <CustomHeader title="Video With Experts" />,
        }}
      />
    </Stack.Navigator>
  );
}
function CallStack() {
  return (
    <Stack.Navigator screenOptions={{ animation: 'slide_from_right', contentStyle: { backgroundColor: COLORS.AstroSoftOrange } }}>
      <Stack.Screen
        name="CallScreen"
        component={Call}
        options={{
          header: () => <CustomHeader title="Talk To Experts" />,
        }}
      />
    </Stack.Navigator>
  );
}
function LiveStack() {
  return (
    <Stack.Navigator screenOptions={{ animation: 'slide_from_right', contentStyle: { backgroundColor: COLORS.AstroSoftOrange } }}>
      <Stack.Screen
        name="LiveScreen"
        component={Live}
        options={{
          header: () => <CustomHeader title="Live Sessions" />,
        }}
      />
      <Stack.Screen
        name="LiveViewerScreen"
        component={LiveViewerScreen}
        options={{ headerShown: false }}
      />
    </Stack.Navigator>
  );
}
// `header` renders as a plain function component, so it can use hooks —
// t('remedies.servicesTitle') was previously a hardcoded "Services" that
// stayed English even with the Hindi toggle on.
function RemediesHeader() {
  const { t } = React.useContext(LanguageContext);
  // showCart puts the cart icon at the right of this header too — a customer who added
  // something, backed out to the category list and wanted their cart previously had no
  // way to reach it from here.
  return <CustomHeader title={t('remedies.servicesTitle')} showCart />;
}

function RemediesStack() {
  // The tab now opens the hosted storefront (shop.astrowani.com) in an in-app WebView
  // rather than the native RemedyShop screen. The native shop and its cart/checkout
  // screens are still registered in the root stack and reachable from My Orders, so this
  // is a routing change only — nothing was deleted and it can be pointed back by swapping
  // `component` here.
  return (
    <Stack.Navigator screenOptions={{ animation: 'slide_from_right', contentStyle: { backgroundColor: COLORS.AstroSoftOrange } }}>
      <Stack.Screen
        name="RemediesScreen"
        component={StoreWebView}
        options={{
          header: () => <RemediesHeader />,
        }}
      />
    </Stack.Navigator>
  );
}

function SessionStack() {
  const { t } = React.useContext(LanguageContext);
  return (
    <Stack.Navigator screenOptions={{ animation: 'slide_from_right', contentStyle: { backgroundColor: COLORS.AstroSoftOrange } }}>
      <Stack.Screen
        name="SessionScreen"
        component={MySessionScreen}
        options={({ navigation }) => ({
          title: navTitle('My Sessions', t),
          headerBackTitleVisible: false,
          headerTitleAlign: 'center',
          headerStyle: {
            backgroundColor: COLORS.AstroMaroon,
          },
          headerTintColor: '#fff',
          headerTitleStyle: {
            fontSize: moderateScale(18),
          },
          // SessionStack is a Drawer.Screen directly (see DrawerNavigator below) —
          // this screen is the first (and only) one in its own nested stack, so
          // React Navigation's default header never shows a back button on its own.
          // The drawer itself still remembers what was open before, so goBack() on
          // the PARENT (drawer) navigator returns there correctly.
          headerLeft: () => (
            <HeaderBackButton
              navigation={navigation}
              onPress={() => navigation.getParent()?.goBack()}
            />
          ),
        })}
      />
    </Stack.Navigator>
  );
}

function UserProfileStack() {
  return <Stack.Navigator></Stack.Navigator>;
}

function WalletStack({ navigation }) {
  return <Stack.Navigator></Stack.Navigator>;
}

