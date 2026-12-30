import React, {useState, useEffect} from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
  Image,
} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Ionicons from 'react-native-vector-icons/Ionicons';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchUnreadNotificationCount } from '../api/RequestsApi';
import {COLORS} from '../Theme/Colors';
import {moderateScale, scale, verticalScale} from '../utils/Scaling';
import useNotificationBadgeSync from '../hooks/useNotificationBadgeSync';
import useWalletBalance, { refreshWalletBalance } from '../hooks/useWalletBalance';

import { LanguageContext, shortLabelFor } from '../context/LanguageContext';
import { navTitle } from '../utils/navTitle';
import LanguagePickerModal from '../components/LanguagePickerModal';
import CartButton from '../components/shop/CartButton';
import SideToggle from '../components/SideToggle';
import { captureEvent } from '../utils/Analytics';

// showCart puts the remedies cart icon on the right. Separate from showLanguage because
// the Remedies ("Services") header shows no wallet/language/notification cluster at all,
// so its entire right-hand block was hidden and the cart had nowhere to live.
// sideToggle (Home only) puts the "Astrology | Pujas" switch where the title would be.
const CustomHeader = ({title, showLanguage, showCart, sideToggle}) => {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // Shared poll (see hooks/useWalletBalance.js) — this header mounts on 6 main
  // tabs, and used to run its own independent 20s interval on top of the tab
  // bar's and the Wallet screen's, up to 3x the necessary /api/wallet traffic
  // at once. refreshWalletBalance() below still forces an immediate refetch on
  // focus without starting a second timer.
  const walletBalanceValue = useWalletBalance();
  // "…" while genuinely unknown, never 0. A customer with money in their wallet
  // being shown ₹0 for a moment reads as "my balance is gone", which is a far
  // worse first impression than an obvious placeholder (2026-10-02). In practice
  // this is only the first-ever launch: hydrateWalletBalance() seeds the last
  // known balance before this mounts on every later open.
  const walletBalance = walletBalanceValue === null ? '…' : walletBalanceValue;
  const [unreadCount, setUnreadCount] = useState(0);
  const [customerId, setCustomerId] = useState(null);
  const { language, t } = React.useContext(LanguageContext);

  useEffect(() => {
    const unsubscribe = navigation.addListener('focus', refreshWalletBalance);
    return unsubscribe;
  }, [navigation]);

  useEffect(() => {
    let cancelled = false;

    const fetchCount = async (id) => {
      // Through the backend (2026-11-13) — a direct read kept the whole notifications
      // table readable with the public key. null = could not ask: keep the old badge.
      const count = await fetchUnreadNotificationCount();
      if (!cancelled && count !== null) setUnreadCount(count);
    };

    const setup = async () => {
      try {
        const userDataStr = await AsyncStorage.getItem('userData');
        if (!userDataStr) return;
        const userData = JSON.parse(userDataStr);
        if (!userData?.id) return;
        if (!cancelled) setCustomerId(userData.id);
        await fetchCount(userData.id);
      } catch (e) {
        console.log('Error fetching unread notification count:', e.message);
      }
    };

    setup();
    const unsubscribe = navigation.addListener('focus', setup);

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [navigation]);

  // Live badge updates via the backend's existing socket event (see
  // hooks/useNotificationBadgeSync.js) instead of this component's own direct,
  // per-mount Supabase Realtime subscription — this header mounts on nearly every
  // screen, so that pattern meant an always-on Realtime connection per customer.
  useNotificationBadgeSync(customerId, () => {
    if (!customerId) return;
    fetchUnreadNotificationCount().then((count) => {
      if (count !== null) setUnreadCount(count);
    });
  });

  // The pill opens a picker (six languages) instead of flipping EN <-> हिं.
  // The 'language_toggled' event is captured by the picker itself.
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);

  // This header is shared between bottom-tab screens (Chat/Video/Call/Live — no back
  // needed, they're tab roots) and the SAME screens reached as a drawer detour
  // (DrawerChat/DrawerRemedies — a back button IS needed there, since the user came
  // from somewhere and had no way back before this fix). Detected by checking whether
  // the immediate parent navigator is the Drawer, rather than a prop, since both
  // routes render the exact same component with no way to tell them apart otherwise.
  const parentState = navigation.getParent()?.getState?.();
  const isDrawerDetour = parentState?.type === 'drawer';

  return (
    <View style={{backgroundColor: COLORS.AstroMaroon, paddingTop: insets.top}}>
      <View style={styles.headerContainer}>
        <View style={styles.titleContainer}>
          <TouchableOpacity onPress={() => {
            captureEvent('header_tapped', {action: isDrawerDetour ? 'back' : 'open_drawer'});
            return isDrawerDetour ? navigation.getParent().goBack() : navigation.openDrawer();
          }}>
            <Ionicons name={isDrawerDetour ? 'arrow-back' : 'menu'} color="white" size={28} />
          </TouchableOpacity>
          {sideToggle ? <SideToggle /> : <Text style={styles.title}>{navTitle(title, t)}</Text>}
        </View>
        {(showLanguage || showCart) && (
          <View style={showLanguage ? styles.notificationView : styles.rightSlot}>
            {showCart && <CartButton />}
            {showLanguage && (
            <>
            <TouchableOpacity onPress={() => { captureEvent('header_tapped', {action: 'wallet'}); navigation.navigate('Wallet'); }} style={{flexDirection: 'row', alignItems: 'center'}}>
              <Text style={styles.balanceText}>₹ {walletBalance}</Text>
              <Ionicons name="wallet-outline" color="white" size={24} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setLanguagePickerOpen(true)}
              style={styles.langPill}
              activeOpacity={0.7}
              accessibilityLabel={t('common.language')}>
              <Text style={[styles.langPillText, styles.langPillTextActive]}>{shortLabelFor(language)}</Text>
              <Ionicons name="chevron-down" color="white" size={moderateScale(11)} style={{marginLeft: scale(2)}} />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { captureEvent('header_tapped', {action: 'notifications'}); navigation.navigate('NotificationScreen'); }} style={{position: 'relative'}}>
              <MaterialIcons
                name="notifications-none"
                color="white"
                size={24}
              />
              {unreadCount > 0 && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                </View>
              )}
            </TouchableOpacity>
            </>
            )}
          </View>
        )}
      </View>
      {showLanguage && (
        <LanguagePickerModal
          visible={languagePickerOpen}
          onClose={() => setLanguagePickerOpen(false)}
          source="header"
        />
      )}
    </View>
  );
};
const styles = StyleSheet.create({
  headerContainer: {
    paddingTop: verticalScale(10),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: scale(15),
    paddingBottom: verticalScale(10),
    backgroundColor: COLORS.AstroMaroon,
  },
  titleContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    marginRight: scale(8),
  },
  title: {
    fontSize: moderateScale(17),
    marginLeft: scale(10),
    color: 'white',
    fontFamily: 'Lato-Bold',
  },
  // Used when only the cart is shown (Remedies header) — no fixed width, so the icon
  // hugs the right edge instead of floating in the middle of a 150px space-between row.
  rightSlot: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  notificationView: {
    flexDirection: 'row',
    alignItems: 'center',
    width: scale(150),
    justifyContent: 'space-between',
  },
  balanceText: {
    color: 'white',
    fontWeight: 'bold',
    marginRight: scale(5),
    fontSize: moderateScale(14),
  },
  langPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
    borderRadius: moderateScale(12),
    paddingHorizontal: scale(6),
    paddingVertical: verticalScale(2),
  },
  langPillText: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: moderateScale(11),
    fontFamily: 'Lato-Bold',
  },
  langPillTextActive: {
    color: 'white',
  },
  langPillDivider: {
    color: 'rgba(255,255,255,0.4)',
    fontSize: moderateScale(11),
    marginHorizontal: scale(3),
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -6,
    backgroundColor: '#E53935',
    borderRadius: moderateScale(8),
    minWidth: moderateScale(16),
    height: moderateScale(16),
    paddingHorizontal: scale(3),
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COLORS.AstroMaroon,
  },
  badgeText: {
    color: 'white',
    fontSize: moderateScale(9),
    fontFamily: 'Lato-Bold',
  },
});

export default CustomHeader;
