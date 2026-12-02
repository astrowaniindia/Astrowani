import React, {useCallback, useContext, useEffect, useState} from 'react';
import {
  View,
  Text,
  StyleSheet,
  Image,
  TouchableOpacity,
  StatusBar,
  Platform,
  Linking,
} from 'react-native';
import {DrawerContentScrollView, DrawerItem} from '@react-navigation/drawer';
import Icon from 'react-native-vector-icons/MaterialIcons';
import FontAwesome6 from 'react-native-vector-icons/FontAwesome6';
import LinearGradient from 'react-native-linear-gradient';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {moderateScale, scale, verticalScale} from '../utils/Scaling';
import {COLORS} from '../Theme/Colors';
import EvilIcons from 'react-native-vector-icons/EvilIcons';
import Instance from '../api/ApiCall';
import { getMissedCount } from '../api/SessionApi';
import { getDeviceId, preserveDeviceId } from '../utils/deviceId';
import {useFocusEffect} from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {resetAnalyticsIdentity} from '../utils/Analytics';
import { fetchAstrologerRow } from '../utils/vendorProfile';
import { LanguageContext, LANGUAGES } from '../context/LanguageContext';
import { SOCIAL_LINKS } from '../config/api';

// Opening a social profile must never be able to crash the drawer. Linking
// rejects when nothing on the device can handle the URL, so the failure is
// swallowed — the worst case is the tap doing nothing, which is what every one
// of these icons did before 2026-10-02 (they were bare icons with no touchable
// around them at all).
const openSocial = url => {
  if (!url) return;
  Linking.openURL(url).catch(() => {});
};

function CustomDrawer(props) {
  const insets = useSafeAreaInsets();
  // ⚠ Do NOT rely on insets.top alone here. Inside a drawer, react-navigation can
  // consume the safe-area insets before this component sees them, so insets.top
  // comes back 0 on exactly the notched devices that need it — which is how the
  // header ended up drawn underneath the status bar / dynamic island (reported on
  // a real iPhone, 2026-09-10). Falling back to the platform's own status-bar
  // height means the worst case is a few extra points of padding, never a title
  // hidden behind the clock.
  const safeTop = Math.max(
    insets.top,
    Platform.OS === 'ios' ? 44 : (StatusBar.currentHeight || 24),
  );
  const { language, changeLanguage, t } = useContext(LanguageContext);
  const [user, setUser] = useState(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [ids, setIds] = useState('');
  const [missedCount, setMissedCount] = useState(0);
  // "My Free Calls" shows only to astrologers free-call bookings go to (the server
  // decides, from the live offer). Hidden for everyone else, as since 2026-10-02.
  const [freeCallsAssigned, setFreeCallsAssigned] = useState(false);

  const fetchFreeCallsAssigned = async () => {
    try {
      const token = await AsyncStorage.getItem('token');
      if (!token) return;
      const res = await Instance.get('/api/vendor/free-call-bookings', {
        headers: { Authorization: `Bearer ${token}` },
      });
      setFreeCallsAssigned(res.data?.assigned === true);
    } catch (e) {
      // non-fatal: the entry just stays as it was
    }
  };

  // Count missed call/chat requests created since the vendor last opened the Missed screen.
  const fetchMissedCount = async () => {
    try {
      const seenAt = (await AsyncStorage.getItem('missed_seen_at')) || '1970-01-01T00:00:00.000Z';
      // One request instead of two head counts on the anon key. The astrologer comes
      // from the token now rather than AsyncStorage, which is also why astroId is no
      // longer read here: a tampered id can no longer ask about somebody else's misses.
      setMissedCount(await getMissedCount(seenAt));
    } catch (e) {
      // non-fatal
    }
  };

  const fetchData = async () => {
    setLoading(true);
    try {
      const astroId = await AsyncStorage.getItem('astroId');
      if (!astroId) return;

      // Via the backend, not a direct `astrologers` read — see
      // DATABASE_HARDENING_HANDOFF.md §3.1/§3.2, sql/hardening_02_access_control.sql.
      const astrologerData = await fetchAstrologerRow();

      if (astrologerData) {
        setData({
          name: astrologerData.first_name + ' ' + astrologerData.last_name,
          email: astrologerData.email,
          profileImage: astrologerData.profile_pic_url || astrologerData.profile_image
        });
      }
    } catch (error) {
      console.error('Error fetching data:', error);
    } finally {
      setLoading(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchData();
      fetchMissedCount();
      fetchFreeCallsAssigned();
    }, []),
  );
  const handleLogout = async () => {
    try {
      // Tell the backend FIRST, while the token still exists — AsyncStorage.clear()
      // below throws it away. Until this call existed, logging out changed nothing
      // server-side: the astrologer kept showing as reachable to customers and every
      // request rang a device nobody was holding, ending as 'missed' 75s later.
      //
      // Deliberately not blocking on failure. The endpoint answers 200 even when its
      // own write fails, and a logout that refuses to complete because the network is
      // down would trap the astrologer in an account they have already left.
      try {
        const token = await AsyncStorage.getItem('token');
        if (token) {
          // Sign out THIS device only. Without the deviceId the backend falls back
          // to the old account-level sign-out, which is the bug where logging out
          // here hid the astrologer while they were signed in and online on another
          // phone. See utils/deviceId.js.
          await Instance.post('/api/vendor/logout', { deviceId: await getDeviceId() }, {
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      } catch (e) {
        console.log('logout: could not mark signed out —', e?.message);
      }
      resetAnalyticsIdentity();
      await AsyncStorage.clear();
      // clear() takes the device id with it. Put it back, or the next sign-in on
      // this same handset looks like a brand-new device — and if this logout never
      // reached the server (offline, app killed), its row survives and the
      // astrologer is warned they are "signed in on another device" that is really
      // this same phone.
      await preserveDeviceId();
      props.navigation.navigate('Login');
    } catch (error) {
      console.error('Error logging out:', error);
    }
  };

  // console.log("data: ", data);

  return (
    <DrawerContentScrollView {...props} contentContainerStyle={{ paddingTop: 0 }}>
      {/* Header Section */}
      <LinearGradient
        colors={['#3d1c11', COLORS.AstroMaroon]}
        style={[styles.headerSection, {paddingTop: safeTop + verticalScale(20)}]}>
        <Text style={styles.appTitle}>Astrowani Vendors</Text>
        <TouchableOpacity
          style={styles.userInfoSection}
          onPress={() => props.navigation.navigate('Profile')}>
          {data?.profileImage ? (
            <Image
              resizeMode="cover"
              source={{uri: data.profileImage}}
              style={styles.profile}
            />
          ) : (
            <Icon name="account-circle" size={80} color={COLORS.white} />
          )}
          <View style={styles.nameContainer}>
            <Text style={styles.userName} numberOfLines={1} ellipsizeMode="tail">
              {data?.name || t('drawer.nameNotAvailable')}
            </Text>
            <Text style={styles.userEmail} numberOfLines={1} ellipsizeMode="tail">
              {data?.email || t('drawer.emailNotAvailable')}
            </Text>
          </View>
        </TouchableOpacity>
      </LinearGradient>

      <View style={styles.drawerItemsContainer}>
        <DrawerItem
          label={t('drawer.dashboard')}
          icon={() => (
            <Icon name="dashboard" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => props.navigation.navigate('HomeScreen')}
        />
        {/* Order below is the owner's explicit choice, 2026-10-02: Session History and
            Chat History first — the screens checked most often — then My Customers.
            WhatsApp Customers removed from the menu entirely (route/screen untouched,
            just not linked here); Free Calls hidden the same way. Neither was deleted:
            un-hiding either is a one-item revert, not a rebuild. */}
        <DrawerItem
          label={t('drawer.sessionHistory')}
          icon={() => (
            <Icon name="history" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => props.navigation.navigate('SessionHistory')}
        />
        <DrawerItem
          label={t('drawer.chatHistory')}
          icon={() => (
            <Icon name="chat-bubble-outline" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => props.navigation.navigate('ChatHistoryList')}
        />
        <DrawerItem
          label={() => (
            <View style={styles.missedLabelRow}>
              <Text style={styles.missedLabel}>{t('drawer.missedSessions')}</Text>
              {missedCount > 0 && (
                <View style={styles.missedBadge}>
                  <Text style={styles.missedBadgeText}>{missedCount > 99 ? '99+' : missedCount}</Text>
                </View>
              )}
            </View>
          )}
          icon={() => (
            <Icon name="phone-missed" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => {
            setMissedCount(0);
            props.navigation.navigate('MissedSessions');
          }}
        />
        {freeCallsAssigned && (
          <DrawerItem
            label={t('drawer.freeCalls')}
            icon={() => (
              <Icon name="event-available" size={24} color={COLORS.AstroMaroon} />
            )}
            onPress={() => props.navigation.navigate('FreeCalls')}
          />
        )}
        <DrawerItem
          label={t('drawer.myCustomers')}
          icon={() => (
            <Icon name="group" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => props.navigation.navigate('MyCustomers')}
        />
        <DrawerItem
          label={t('drawer.profile')}
          icon={() => (
            <EvilIcons name="user" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => props.navigation.navigate('Profile')}
        />
        <DrawerItem
          label={t('drawer.referrals')}
          icon={() => (
            <Icon name="card-giftcard" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => props.navigation.navigate('RemedyReferrals')}
        />
        <DrawerItem
          label={t('drawer.support')}
          icon={() => <Icon name="help" size={24} color={COLORS.AstroMaroon} />}
          onPress={() => props.navigation.navigate('Support')}
        />
        <DrawerItem
          label={t('drawer.notification')}
          icon={() => (
            <EvilIcons name="bell" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={() => props.navigation.navigate('Notification')}
        />
        <DrawerItem
          label={t('drawer.settings')}
          icon={() => (
            <Icon
              name="settings-suggest"
              size={24}
              color={COLORS.AstroMaroon}
            />
          )}
          onPress={() => props.navigation.navigate('Settings')}
        />
        <DrawerItem
          label={t('drawer.ratingReview')}
          icon={() => <Icon name="help" size={24} color={COLORS.AstroMaroon} />}
          onPress={() => props.navigation.navigate('RatingReview')}
        />
        <DrawerItem
          label={t('drawer.performance')}
          icon={() => <Icon name="insights" size={24} color={COLORS.AstroMaroon} />}
          onPress={() => props.navigation.navigate('PerformanceDashboard')}
        />
        <DrawerItem
          label={t('drawer.wallet')}
          icon={() => <Icon name="account-balance-wallet" size={24} color={COLORS.AstroMaroon} />}
          onPress={() => props.navigation.navigate('Wallet')}
        />
        <DrawerItem
          label={t('drawer.logout')}
          icon={() => (
            <Icon name="logout" size={24} color={COLORS.AstroMaroon} />
          )}
          onPress={handleLogout}
        />
      </View>

      {/* Language picker */}
      <View style={styles.languageSection}>
        <Text style={styles.languageLabel}>{t('drawer.language')}</Text>
        {/* Six languages, each in its own script, as a 3-per-row grid. */}
        <View style={styles.languageButtons}>
          {LANGUAGES.map(l => (
            <TouchableOpacity
              key={l.id}
              style={[styles.langBtn, language === l.id && styles.langBtnActive]}
              onPress={() => changeLanguage(l.id)}
              accessibilityLabel={l.id === 'English' ? 'English' : `${l.native} (${l.id})`}>
              <Text
                style={[styles.langBtnText, language === l.id && styles.langBtnTextActive]}
                numberOfLines={1}>
                {l.native}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* Social Media Section */}
      <View style={styles.socialSection}>
        <Text style={styles.socialHeading}>{t('drawer.followUs')}</Text>
        <View style={styles.socialIcons}>
          {SOCIAL_LINKS.map(s => (
            <TouchableOpacity
              key={s.key}
              onPress={() => openSocial(s.url)}
              accessibilityRole="link"
              accessibilityLabel={s.label}
              hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
              <FontAwesome6 name={s.icon} iconStyle="brand" size={28} color={s.color} />
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </DrawerContentScrollView>
  );
}

const styles = StyleSheet.create({
  headerSection: {
    paddingBottom: verticalScale(20),
    paddingHorizontal: scale(15),
    borderBottomWidth: 0,
    elevation: 5,
  },
  appTitle: {
    color: '#F0D4A3', // AstroGold or similar
    fontSize: moderateScale(16),
    fontFamily: 'Lato-Bold',
    fontWeight: 'bold',
    marginBottom: verticalScale(15),
    textAlign: 'center',
    letterSpacing: 1,
  },
  userInfoSection: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.15)',
    padding: scale(10),
    borderRadius: moderateScale(12),
  },
  profile: {
    width: scale(40),
    height: scale(40),
    borderRadius: scale(40),
    borderWidth: 2,
    borderColor: COLORS.white,
    marginRight: scale(10),
  },
  nameContainer: {
    flex: 1,
  },
  userName: {
    fontSize: moderateScale(18),
    fontWeight: 'bold',
    color: COLORS.white,
    fontFamily: 'Lato-Bold',
  },
  userEmail: {
    fontSize: moderateScale(13),
    color: '#EEEEEE',
    marginTop: verticalScale(2),
  },
  drawerItemsContainer: {
    marginTop: verticalScale(10),
    paddingHorizontal: scale(10),
  },
  languageSection: {
    marginTop: verticalScale(10),
    paddingHorizontal: scale(20),
  },
  languageLabel: {
    fontSize: moderateScale(13),
    fontWeight: 'bold',
    color: '#888',
    marginBottom: verticalScale(8),
  },
  languageButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: scale(6),
  },
  langBtn: {
    width: '31%',
    paddingVertical: verticalScale(8),
    borderRadius: moderateScale(8),
    borderWidth: 1,
    borderColor: COLORS.AstroMaroon,
    alignItems: 'center',
  },
  langBtnActive: {
    backgroundColor: COLORS.AstroMaroon,
  },
  langBtnText: {
    color: COLORS.AstroMaroon,
    fontWeight: '600',
    fontSize: moderateScale(13),
  },
  langBtnTextActive: {
    color: COLORS.white,
  },
  socialSection: {
    marginTop: verticalScale(20),
    paddingTop: moderateScale(15),
    paddingBottom: moderateScale(30), // Extra padding for system nav bar
    paddingHorizontal: moderateScale(10),
    backgroundColor: COLORS.AshGray,
    borderRadius: scale(15),
    alignItems: 'center',
    marginHorizontal: scale(15),
    marginBottom: verticalScale(20), // Bottom margin
  },
  socialHeading: {
    fontSize: moderateScale(16),
    fontWeight: 'bold',
    marginBottom: verticalScale(15),
    color: '#333',
  },
  socialIcons: {
    flexDirection: 'row',
    // space-evenly, not space-between: the row is driven by SOCIAL_LINKS now, so
    // its length changes (YouTube appears once its URL is filled in) and
    // space-between pins the first and last to the edges, which looks stretched
    // at four icons.
    justifyContent: 'space-evenly',
    width: '100%',
    paddingHorizontal: scale(10),
  },
  missedLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    justifyContent: 'space-between',
    marginLeft: scale(-16), // align with other DrawerItem labels
  },
  missedLabel: {
    fontSize: moderateScale(14),
    fontWeight: '500',
    color: '#1c1c1e',
  },
  missedBadge: {
    backgroundColor: COLORS.red,
    borderRadius: moderateScale(12),
    minWidth: scale(20),
    paddingHorizontal: scale(6),
    paddingVertical: verticalScale(1),
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: scale(8),
  },
  missedBadgeText: {
    color: '#fff',
    fontSize: moderateScale(11),
    fontWeight: 'bold',
  },
});

export default CustomDrawer;
