import React, { useCallback, useContext, useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Modal,
  Pressable,
  ActivityIndicator,
  Alert,
  Image,
  ScrollView,
} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Instance from '../../api/ApiCall';
import { fetchAstrologerRow } from '../../utils/vendorProfile';
import { LanguageContext } from '../../context/LanguageContext';
import { shareAstrologerProfile } from '../../utils/shareAstrologerProfile';
import { captureEvent } from '../../utils/Analytics';

export default function Profile({ navigation }) {
  const { t } = useContext(LanguageContext);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [logoutModalVisible, setLogoutModalVisible] = useState(false);

  const fetchData = async () => {
    setLoading(true);
    try {
      const astroId = await AsyncStorage.getItem('astroId');
      if (!astroId) {
        Alert.alert(t('common.error'), t('common.sessionMissing'));
        return;
      }

      // Via the backend, not a direct `astrologers` read — see
      // DATABASE_HARDENING_HANDOFF.md §3.1/§3.2, sql/hardening_02_access_control.sql.
      const astroData = await fetchAstrologerRow();
      if (!astroData) throw new Error('Failed to fetch profile');

      if (astroData) {
        setData({
          name: `${astroData.first_name || ''} ${astroData.last_name || ''}`.trim(),
          email: astroData.email,
          profileImage: astroData.profile_pic_url || astroData.profile_image || astroData.image || '',
          experience: astroData.experience || astroData.years_of_experience || 0,
          chatChargePerMinute: astroData.chat_charge_per_minute || 0,
          callChargePerMinute: astroData.call_charge_per_minute || 0,
          language: Array.isArray(astroData.language) ? astroData.language : (astroData.language ? [astroData.language] : []),
          userId: {
            firstName: astroData.first_name || '',
            lastName: astroData.last_name || '',
            gender: astroData.gender || t('profile.notSpecified'),
            phoneNumber: astroData.phone_number || astroData.mobile || t('profile.notSpecified'),
          }
        });
      } else {
        Alert.alert(t('common.error'), t('profile.notFound'));
      }
    } catch (error) {
      console.error('Error fetching data:', error);
      Alert.alert(t('common.error'), t('editProfile.fetchFailed'));
    } finally {
      setLoading(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchData();
      // Refetch on focus only. fetchData is recreated every render, so listing it would
      // re-subscribe the focus effect on every render; see EditProfile.js for the same case.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );
  // Share my own profile: photo, a formal introduction and the CUSTOMER app's Play
  // Store link (not this app's -- the recipient is a prospective client, see
  // config/api.js CUSTOMER_PLAY_STORE_URL). mode 'self' makes the copy first person:
  // "I am X ... you can consult me".
  const [sharing, setSharing] = useState(false);
  const onShareProfile = async () => {
    if (sharing || !data) return;   // the image fetch can take a moment; no double sheets
    setSharing(true);
    try {
      const ok = await shareAstrologerProfile({
        astrologer: data,
        mode: 'self',
        t,
        onEvent: captureEvent,
      });
      // The helper never throws and already falls back twice; false means even the
      // built-in sheet refused, which is worth saying rather than looking dead.
      if (!ok) Alert.alert(t('share.failedTitle'), t('share.failed'));
    } finally {
      setSharing(false);
    }
  };

  const handleLogout = async () => {
    try {
      captureEvent('logged_out');
      await AsyncStorage.clear();
      navigation.replace('Login');
    } catch (error) {
      console.error('Error logging out:', error);
    }
  };
  // Loading Indicator
  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={COLORS.AstroMaroon} />
      </View>
    );
  }
  // console.log("data: ", data);

  return (
    <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
      {/* Top Banner & Profile Header */}
      <View style={styles.headerBackground}>
        <View style={styles.profileHeaderContent}>
          <View style={styles.profileImageContainer}>
            {data?.profileImage && data.profileImage.length > 0 ? (
              <Image source={{ uri: data.profileImage }} style={styles.profileImage} />
            ) : (
              <Icon name="account-circle" size={100} color={COLORS.AstroMaroon} />
            )}
          </View>
          <Text style={styles.profileName}>{data?.name || t('profile.noName')}</Text>
          <Text style={styles.profileEmail}>{data?.email || t('profile.noEmail')}</Text>
          
          <View style={styles.headerActions}>
            <TouchableOpacity style={styles.editButton} onPress={() => navigation.navigate('EditProfile')}>
              <Icon name="edit" size={16} color={COLORS.white} />
              <Text style={styles.editButtonText}>{t('profile.editProfile')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.editButton, sharing && styles.editButtonBusy]}
              onPress={onShareProfile}
              disabled={sharing}>
              {sharing ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <Icon name="share" size={16} color={COLORS.white} />
              )}
              <Text style={styles.editButtonText}>{t('share.shareMyProfile')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      <View style={styles.bodyContainer}>
        {/* Personal Details Card */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('profile.personalDetails')}</Text>
          <View style={styles.divider} />

          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.firstName')}</Text>
            <Text style={styles.infoValue}>{data?.userId?.firstName || t('common.notAvailable')}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.lastName')}</Text>
            <Text style={styles.infoValue}>{data?.userId?.lastName || t('common.notAvailable')}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.gender')}</Text>
            <Text style={[styles.infoValue, { textTransform: 'capitalize' }]}>{data?.userId?.gender || t('common.notSpecified')}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.phone')}</Text>
            <Text style={styles.infoValue}>{data?.userId?.phoneNumber || t('common.notAvailable')}</Text>
          </View>
        </View>

        {/* Professional Details Card */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('profile.professionalDetails')}</Text>
          <View style={styles.divider} />

          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.experience')}</Text>
            <Text style={styles.infoValue}>{data?.experience || '0'} {t('profile.years')}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.chatCharges')}</Text>
            <Text style={styles.infoValue}>₹{data?.chatChargePerMinute || '0'}{t('common.perMin')}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.callCharges')}</Text>
            <Text style={styles.infoValue}>₹{data?.callChargePerMinute || '0'}{t('common.perMin')}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('profile.language')}</Text>
            <Text style={styles.infoValue}>
              {data?.language && data.language.length > 0 ? data.language.join(', ') : t('common.notSpecified')}
            </Text>
          </View>
        </View>

        {/* Logout Button */}
        <TouchableOpacity
          style={styles.logoutButton}
          onPress={() => setLogoutModalVisible(true)}>
          <Icon name="logout" size={20} color={COLORS.white} />
          <Text style={styles.logoutButtonText}>{t('profile.logout')}</Text>
        </TouchableOpacity>

        {/* Logout Confirmation Modal */}
        <Modal
          transparent={true}
          animationType="fade"
          visible={logoutModalVisible}
          onRequestClose={() => setLogoutModalVisible(false)}>
          <View style={styles.modalOverlay}>
            <View style={styles.modalContainer}>
              <Text style={styles.modalTitle}>
                {t('profile.confirmLogout')}
              </Text>
              <View style={styles.modalButtonContainer}>
                <Pressable
                  style={[styles.modalButton, styles.cancelButton]}
                  onPress={() => setLogoutModalVisible(false)}>
                  <Text style={styles.cancelButtonText}>{t('common.cancel')}</Text>
                </Pressable>
                <Pressable
                  style={[styles.modalButton, styles.confirmButton]}
                  onPress={handleLogout}>
                  <Text style={styles.confirmButtonText}>{t('profile.confirm')}</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8F9FA',
  },
  headerBackground: {
    backgroundColor: COLORS.AstroMaroon,
    paddingTop: verticalScale(30),
    paddingBottom: verticalScale(40),
    borderBottomLeftRadius: moderateScale(30),
    borderBottomRightRadius: moderateScale(30),
    alignItems: 'center',
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 5,
  },
  profileHeaderContent: {
    alignItems: 'center',
  },
  profileImageContainer: {
    width: scale(100),
    height: scale(100),
    borderRadius: scale(50),
    backgroundColor: COLORS.white,
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 5,
    borderWidth: 3,
    borderColor: COLORS.white,
    marginBottom: verticalScale(10),
  },
  profileImage: {
    width: '100%',
    height: '100%',
    borderRadius: scale(50),
  },
  profileName: {
    fontSize: moderateScale(22),
    fontWeight: 'bold',
    color: COLORS.white,
    fontFamily: 'Lato-Bold',
  },
  profileEmail: {
    fontSize: moderateScale(14),
    color: '#EEEEEE',
    marginTop: verticalScale(4),
  },
  // Row wrapper so Edit and Share sit side by side. It owns the top margin that used
  // to be on the button itself, and wraps on a narrow screen rather than overflowing.
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    marginTop: verticalScale(15),
  },
  editButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: scale(15),
    paddingVertical: verticalScale(8),
    borderRadius: moderateScale(20),
    marginHorizontal: scale(4),
    marginVertical: verticalScale(4),
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  editButtonBusy: {
    opacity: 0.7,
  },
  editButtonText: {
    color: COLORS.white,
    fontSize: moderateScale(14),
    fontWeight: 'bold',
    marginLeft: scale(5),
  },
  bodyContainer: {
    padding: scale(15),
    marginTop: verticalScale(-20),
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: moderateScale(16),
    padding: scale(20),
    marginBottom: verticalScale(15),
    elevation: 4,
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.1,
    shadowRadius: 5,
  },
  cardTitle: {
    fontSize: moderateScale(16),
    fontWeight: 'bold',
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Bold',
  },
  divider: {
    height: 1,
    backgroundColor: '#EEEEEE',
    marginVertical: verticalScale(12),
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: verticalScale(6),
  },
  infoLabel: {
    fontSize: moderateScale(14),
    color: '#666',
    fontWeight: '500',
  },
  infoValue: {
    fontSize: moderateScale(14),
    color: COLORS.black,
    fontWeight: 'bold',
    maxWidth: '60%',
    textAlign: 'right',
  },
  logoutButton: {
    flexDirection: 'row',
    backgroundColor: COLORS.white,
    paddingVertical: verticalScale(15),
    borderRadius: moderateScale(12),
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: verticalScale(10),
    marginBottom: verticalScale(30),
    borderWidth: 1.5,
    borderColor: COLORS.AstroMaroon,
    elevation: 2,
  },
  logoutButtonText: {
    fontSize: moderateScale(16),
    color: COLORS.AstroMaroon,
    fontWeight: 'bold',
    marginLeft: scale(8),
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContainer: {
    backgroundColor: COLORS.white,
    padding: scale(20),
    borderRadius: moderateScale(15),
    width: '80%',
    alignItems: 'center',
    elevation: 5,
  },
  modalTitle: {
    fontSize: moderateScale(16),
    fontWeight: 'bold',
    color: COLORS.black,
    textAlign: 'center',
    marginBottom: verticalScale(20),
  },
  modalButtonContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    width: '100%',
  },
  modalButton: {
    flex: 1,
    paddingVertical: verticalScale(12),
    borderRadius: moderateScale(8),
    marginHorizontal: scale(8),
    alignItems: 'center',
    paddingHorizontal: scale(8),
    justifyContent: 'center',
  },
  cancelButton: {
    backgroundColor: '#E0E0E0',
  },
  confirmButton: {
    backgroundColor: COLORS.AstroMaroon,
  },
  cancelButtonText: {
    color: COLORS.black,
    fontSize: moderateScale(15),
    fontWeight: 'bold',
    textAlign: 'center',
  },
  confirmButtonText: {
    color: COLORS.white,
    fontSize: moderateScale(15),
    fontWeight: 'bold',
    textAlign: 'center',
  },
});
