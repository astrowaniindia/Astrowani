import React, { useState, useCallback, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Image, TouchableOpacity, Share, StatusBar, Platform,
  Animated, Easing, Linking,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { PostHogMaskView } from 'posthog-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DrawerContentScrollView, useDrawerStatus } from '@react-navigation/drawer';
import Svg, { Defs, LinearGradient, Stop, Rect } from 'react-native-svg';
import Icon from 'react-native-vector-icons/MaterialIcons';
import FontAwesome6 from 'react-native-vector-icons/FontAwesome6';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { moderateScale, scale, verticalScale } from '../utils/Scaling';
import { COLORS } from '../Theme/Colors';
import Instance from '../api/ApiCall';
import { LanguageContext } from '../context/LanguageContext';
import { resetAnalyticsIdentity, captureEvent } from '../utils/Analytics';
import { clearViewerSegment } from '../utils/viewerSegment';
import { resetWalletBalance } from '../hooks/useWalletBalance';
import { SOCIAL_LINKS } from '../config/api';
import { resetBlockedAstrologers } from '../utils/blockedAstrologers';
import { shareDownloadUrl } from '../utils/storeLinks';

// Opening a social profile must never be able to crash the drawer. Linking
// rejects when no app or browser can handle the URL (a stripped-down device, or
// a work profile that blocks it), so the failure is swallowed — the worst case
// is the tap doing nothing, which is exactly what every one of these icons did
// before 2026-10-02 anyway.
const openSocial = (url) => {
  if (!url) return;
  Linking.openURL(url).catch(() => {});
};

// The sidebar is full-screen, so the close button gently grows and shrinks to
// show it is the way out. Only animates while the sidebar is open.
function PulsingCloseButton({ onPress }) {
  const isOpen = useDrawerStatus() === 'open';
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!isOpen) {
      pulse.setValue(1);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.14, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [isOpen, pulse]);

  return (
    <Animated.View style={{ transform: [{ scale: pulse }] }}>
      <TouchableOpacity
        onPress={onPress}
        style={styles.closeBtn}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityRole="button"
        accessibilityLabel="Close menu">
        <Icon name="close" size={moderateScale(22)} color="#fff" />
      </TouchableOpacity>
    </Animated.View>
  );
}

function CustomDrawerContent(props, navigation) {
  const { t } = React.useContext(LanguageContext);
  const insets = useSafeAreaInsets();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useFocusEffect(
    useCallback(() => {
      fetchUserProfile();
    }, []),
  );

  const handleShareApp = async () => {
    try {
      // The store link was missing here, so "Share app" used to send a recommendation
      // with no way to act on it. It goes through shareDownloadUrl() rather than
      // PLAY_STORE_URL directly, because a Play Store link handed out from an iPhone is a
      // Guideline 2.3.10 rejection and "Share app" is one tap from the drawer, where a
      // reviewer will find it. On iOS that returns '' until APP_STORE_URL exists, so the
      // message simply goes without a link.
      const downloadUrl = shareDownloadUrl();
      const shareOptions = {
        message:
          'Check out this awesome astrology app! Connect with top astrologers today.' +
          (downloadUrl ? `\n\n${downloadUrl}` : ''),
      };
      const res = await Share.share(shareOptions);
      captureEvent('app_shared', {
        source: 'drawer',
        completed: res?.action === Share.sharedAction,
      });
    } catch (error) {
      captureEvent('app_share_failed', { source: 'drawer' });
      console.error('Error sharing:', error.message);
    }
  };

  const fetchUserProfile = async () => {
    try {
      const token = await AsyncStorage.getItem('token');
      if (!token) throw new Error('Token not found');

      const response = await Instance.get('/api/users/profile', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.data) setUser(response.data.data);
      setLoading(false);
    } catch (error) {
      console.error('Error fetching user profile:', error);
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      // Captured BEFORE resetAnalyticsIdentity(), or it would be attributed to a fresh
      // anonymous id instead of the person who actually logged out.
      captureEvent('logout');
      resetAnalyticsIdentity();
      // The next customer to sign in on this handset must not inherit the previous
      // one's acquisition group (it drives which banners they see).
      clearViewerSegment();
      resetWalletBalance();
      await AsyncStorage.clear();
      // In-memory, so clearing storage does not touch it: the next account to sign in
      // on this phone would otherwise inherit the previous one's blocked astrologers.
      resetBlockedAstrologers();
      props.navigation.reset({
        index: 0,
        routes: [{ name: 'Login' }],
      });
    } catch (error) {
      console.error('Error during logout:', error);
    }
  };

  const renderSectionLabel = (label) => (
    <View style={styles.sectionLabelRow}>
      <Text style={styles.sectionLabel}>{label}</Text>
      <View style={styles.sectionLabelLine} />
    </View>
  );

  // Fully custom row (replacing react-navigation's DrawerItem) — gives control over
  // a trailing chevron and a hairline separator, neither of which DrawerItem supports.
  // One choke point for every drawer destination. `trackKey` is a stable English slug,
  // deliberately not `label` — the label is translated, so a Hindi user's taps would
  // otherwise land under different property values than an English user's.
  const DrawerRow = ({ iconName, IconComponent = Icon, label, onPress, danger, isLast, trackKey, section }) => (
    <TouchableOpacity
      activeOpacity={0.6}
      style={[styles.row, !isLast && styles.rowSeparator]}
      onPress={() => {
        if (trackKey) captureEvent('drawer_item_tapped', { item: trackKey, section: section || null });
        if (onPress) onPress();
      }}
    >
      <View style={[styles.iconRing, danger && styles.iconRingDanger]}>
        <View style={[styles.iconWrapper, danger && styles.iconWrapperDanger]}>
          <IconComponent name={iconName} size={moderateScale(18)} color={danger ? '#C0392B' : COLORS.AstroMaroon} />
        </View>
      </View>
      <Text style={[styles.rowLabel, danger && styles.rowLabelDanger]} numberOfLines={1}>{label}</Text>
      <Icon name="chevron-right" size={moderateScale(20)} color={danger ? 'rgba(192,57,43,0.4)' : 'rgba(89,42,25,0.28)'} />
    </TouchableOpacity>
  );

  const accountRows = [
    { trackKey: 'wallet', iconName: 'account-balance-wallet', label: t('drawer.myWallet'), onPress: () => props.navigation.navigate('Wallet') },
    { trackKey: 'my_sessions', iconName: 'phone-in-talk', label: t('drawer.mySessions'), onPress: () => props.navigation.navigate('SessionStack') },
    { trackKey: 'chat_history', iconName: 'forum', label: t('drawer.chatHistory'), onPress: () => props.navigation.navigate('ChatHistory') },
    { trackKey: 'favorites', iconName: 'favorite', label: t('drawer.myFavorites'), onPress: () => props.navigation.navigate('FavoriteScreen') },
    { trackKey: 'my_orders', iconName: 'shopping-bag', label: t('drawer.myOrders'), onPress: () => props.navigation.navigate('MyOrders') },
    { trackKey: 'voice_notes', iconName: 'mic', label: t('drawer.voiceNotes'), onPress: () => props.navigation.navigate('VoiceNotes') },
  ];
  const exploreRows = [
    { trackKey: 'remedies', iconName: 'spa', label: t('drawer.remedies'), onPress: () => props.navigation.navigate('Store') },
    { trackKey: 'chat_with_astrologer', iconName: 'question-answer', label: t('drawer.chatWithAstrologer'), onPress: () => props.navigation.navigate('DrawerChat') },
    { trackKey: 'blogs', iconName: 'menu-book', label: t('drawer.blogs'), onPress: () => props.navigation.navigate('BlogList') },
    { trackKey: 'refer_friend', iconName: 'card-giftcard', label: t('drawer.referFriend'), onPress: () => props.navigation.navigate('ReferFriend') },
    // Hidden on iOS for now — it only leads to "coming soon" demos, which App Store
    // review rejects as incomplete content (Guideline 2.1). Android keeps it.
    ...(Platform.OS === 'ios' ? [] : [
      { trackKey: 'whats_coming', iconName: 'rocket-launch', label: "What's coming", onPress: () => props.navigation.navigate('GamificationHub') },
    ]),
  ];
  const moreRows = [
    { trackKey: 'settings', iconName: 'settings', label: t('drawer.settings'), onPress: () => props.navigation.navigate('Settings') },
    { trackKey: 'support', iconName: 'support-agent', label: t('drawer.support'), onPress: () => props.navigation.navigate('SupportScreen') },
    { trackKey: 'share_app', iconName: 'share', label: t('drawer.shareApp'), onPress: handleShareApp },
  ];

  return (
    <View style={styles.container}>
      {/* Unified Header & Profile Section — SVG gradient gives real depth instead of a flat fill */}
      <View style={[styles.headerBlock, { paddingTop: insets.top + verticalScale(10) }]}>
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <LinearGradient id="headerGrad" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#7a3d26" stopOpacity="1" />
              <Stop offset="1" stopColor="#40190d" stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#headerGrad)" />
        </Svg>

        <View style={styles.headerTopRow}>
          <View style={styles.brandRow}>
            <Image source={require('../assets/images/brandStarLogo.png')} style={styles.brandLogo} resizeMode="contain" />
            <Text style={styles.drawerTitle}>Astrowani</Text>
          </View>
          <PulsingCloseButton onPress={() => props.navigation.closeDrawer()} />
        </View>

        {/* Name, phone, email and photo: hidden from session replay. */}
        <PostHogMaskView>
        <TouchableOpacity
          style={styles.profileSection}
          activeOpacity={0.8}
          onPress={() => {
            captureEvent('drawer_item_tapped', { item: 'profile_header', section: 'header' });
            props.navigation.navigate('UserProfileScreen', { user: user });
          }}
        >
          <View style={styles.avatarRing}>
            {user?.profilePic ? (
              <Image source={{ uri: user?.profilePic }} style={styles.profileImage} />
            ) : (
              <Icon name="account-circle" size={moderateScale(60)} color="rgba(255,255,255,0.9)" />
            )}
          </View>
          <View style={styles.profileTextContainer}>
            <Text style={styles.profileName} numberOfLines={1}>
              {user?.firstName || user?.phoneNumber || t('drawer.welcome')}
            </Text>
            <Text style={styles.profileEmail} numberOfLines={1}>
              {user?.email || t('drawer.updateProfile')}
            </Text>
          </View>
          <View style={styles.chevronCircle}>
            <Icon name="chevron-right" size={moderateScale(18)} color={COLORS.white} />
          </View>
        </TouchableOpacity>
        </PostHogMaskView>
      </View>

      <DrawerContentScrollView {...props} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={styles.drawerItemsWrapper}>
          {renderSectionLabel('MY ACCOUNT')}
          <View style={styles.sectionCard}>
            {accountRows.map((r, i) => (
              <DrawerRow key={r.label} {...r} section="account" isLast={i === accountRows.length - 1} />
            ))}
          </View>

          {renderSectionLabel('EXPLORE')}
          <View style={styles.sectionCard}>
            {exploreRows.map((r, i) => (
              <DrawerRow key={r.label} {...r} section="explore" isLast={i === exploreRows.length - 1} />
            ))}
          </View>

          {renderSectionLabel('MORE')}
          <View style={styles.sectionCard}>
            {moreRows.map((r, i) => (
              <DrawerRow key={r.label} {...r} section="more" isLast={i === moreRows.length - 1} />
            ))}
          </View>

          <View style={[styles.sectionCard, { marginTop: verticalScale(14) }]}>
            <DrawerRow trackKey="logout" section="more" iconName="logout" label={t('drawer.logout')} onPress={handleLogout} danger isLast />
          </View>
        </View>

        <View style={styles.socialContainer}>
          <Text style={styles.socialHeading}>{t('drawer.connectWithUs')}</Text>
          <View style={styles.socialIconsRow}>
            {SOCIAL_LINKS.map((s) => (
              <TouchableOpacity
                key={s.key}
                style={styles.socialBtn}
                onPress={() => openSocial(s.url)}
                accessibilityRole="link"
                accessibilityLabel={s.label}>
                <FontAwesome6 name={s.icon} iconStyle="brand" size={moderateScale(20)} color={s.color} />
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.tagline}>✦ Guidance for every step of your journey ✦</Text>
        </View>
      </DrawerContentScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FBF6EF' },
  headerBlock: {
    backgroundColor: COLORS.AstroMaroon,
    paddingBottom: verticalScale(25),
    paddingHorizontal: scale(20),
    borderBottomLeftRadius: moderateScale(30),
    borderBottomRightRadius: moderateScale(30),
    elevation: 8,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.15, shadowRadius: 10,
    zIndex: 10,
    overflow: 'hidden',
  },
  headerTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: verticalScale(22),
  },
  brandRow: { flexDirection: 'row', alignItems: 'center' },
  brandLogo: { width: moderateScale(34), height: moderateScale(34), marginRight: scale(7) },
  drawerTitle: { color: COLORS.white, fontSize: moderateScale(22), fontFamily: 'Lato-Bold', letterSpacing: 0.3 },
  // The sidebar is full-screen, so this button is the obvious way out — kept
  // clearly visible against the darker end of the header gradient.
  closeBtn: {
    padding: scale(7),
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255,215,0,0.55)',
    borderRadius: moderateScale(20),
  },
  profileSection: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarRing: {
    width: scale(64), height: scale(64),
    borderRadius: moderateScale(32),
    backgroundColor: 'rgba(255,255,255,0.1)',
    justifyContent: 'center', alignItems: 'center',
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.35)',
  },
  profileImage: { width: '100%', height: '100%', borderRadius: moderateScale(32) },
  profileTextContainer: { flex: 1, marginLeft: scale(15) },
  profileName: { fontSize: moderateScale(18), fontFamily: 'Lato-Bold', color: '#fff', marginBottom: verticalScale(4) },
  profileEmail: { fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: 'rgba(255,255,255,0.75)' },
  chevronCircle: {
    width: scale(30), height: scale(30),
    borderRadius: moderateScale(15),
    backgroundColor: 'rgba(255,255,255,0.15)',
    justifyContent: 'center', alignItems: 'center',
  },
  scrollContent: { paddingTop: verticalScale(18), paddingBottom: verticalScale(30) },
  drawerItemsWrapper: { paddingHorizontal: scale(16) },
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: verticalScale(16),
    marginBottom: verticalScale(8),
    marginLeft: scale(4),
  },
  sectionLabel: {
    fontSize: moderateScale(11.5),
    fontFamily: 'Lato-Bold',
    fontWeight: 'bold',
    color: '#A15A3B',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginRight: scale(10),
  },
  sectionLabelLine: {
    flex: 1,
    height: 1,
    backgroundColor: 'rgba(89,42,25,0.15)',
  },
  sectionCard: {
    backgroundColor: COLORS.white,
    borderRadius: moderateScale(18),
    elevation: 2,
    shadowColor: COLORS.AstroMaroon, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: verticalScale(11),
    paddingHorizontal: scale(12),
  },
  rowSeparator: {
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(89,42,25,0.06)',
  },
  iconRing: {
    width: scale(40), height: scale(40),
    borderRadius: moderateScale(20),
    backgroundColor: 'rgba(89,42,25,0.06)',
    justifyContent: 'center', alignItems: 'center',
    marginRight: scale(13),
  },
  iconRingDanger: {
    backgroundColor: 'rgba(192,57,43,0.06)',
  },
  iconWrapper: {
    width: scale(32), height: scale(32),
    borderRadius: moderateScale(16),
    backgroundColor: COLORS.AstroSoftOrange,
    justifyContent: 'center', alignItems: 'center',
  },
  iconWrapperDanger: {
    backgroundColor: 'rgba(192,57,43,0.12)',
  },
  rowLabel: {
    flex: 1,
    fontSize: moderateScale(14.5),
    fontFamily: 'Lato-Bold',
    color: '#4A3B32',
  },
  rowLabelDanger: { color: '#C0392B' },
  socialContainer: {
    marginTop: verticalScale(22),
    paddingTop: verticalScale(20),
    paddingHorizontal: scale(16),
    borderTopWidth: 1, borderTopColor: 'rgba(89,42,25,0.12)',
    alignItems: 'center',
  },
  socialHeading: {
    fontSize: moderateScale(12),
    fontFamily: 'Lato-Bold',
    color: '#A15A3B',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: verticalScale(15),
  },
  socialIconsRow: { flexDirection: 'row', justifyContent: 'center', gap: scale(14) },
  socialBtn: {
    width: scale(42), height: scale(42),
    borderRadius: moderateScale(21),
    backgroundColor: '#fff',
    justifyContent: 'center', alignItems: 'center',
    elevation: 3, shadowColor: COLORS.AstroMaroon, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.12, shadowRadius: 6,
  },
  tagline: {
    marginTop: verticalScale(18),
    fontSize: moderateScale(11.5),
    fontFamily: 'Lato-Regular',
    color: '#B3A296',
    letterSpacing: 0.3,
  },
});

export default CustomDrawerContent;
