import React, { useContext, useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  Image,
  ActionSheetIOS,
  Platform,
  Alert,
  ScrollView,
} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { MultiSelect } from 'react-native-element-dropdown';
import ImageCropPicker from 'react-native-image-crop-picker';
import { COLORS } from '../../Theme/Colors'; // Replace with your color scheme
import { moderateScale, scale, verticalScale } from '../../utils/Scaling'; // Replace with your scaling utils
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation } from '@react-navigation/native';
import { fetchAstrologerRow } from '../../utils/vendorProfile';
import Instance from '../../api/ApiCall';
import { LanguageContext } from '../../context/LanguageContext';

import showToast from '../../utils/showToast';
import { captureEvent } from '../../utils/Analytics';
export default function EditProfile() {
  const Navigation=useNavigation()
  // Aliased: this screen already has its own `language` state (the spoken-languages
  // text field), which would otherwise shadow the app's UI language.
  const { t, language: appLanguage } = useContext(LanguageContext);
  const [name, setName] = useState('');
  const [data, setData] = useState(null);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [gender, setGender] = useState('');
  const [experience, setExperience] = useState('');
  const [chatCharge, setChatCharge] = useState('');
  const [callCharge, setCallCharge] = useState('');
  const [videoCharge, setVideoCharge] = useState('');
  const [language, setLanguage] = useState('');
  // Skills/expertise, asked during signup (Registration.js) but with no way to
  // change them afterwards until 2026-10-03 — an astrologer was stuck for good
  // with whatever they picked while registering. `specialties` is uuid[] holding
  // `categories.id`; skillsOptions is that table, loaded for the picker.
  const [specialties, setSpecialties] = useState([]);
  const [skillsOptions, setSkillsOptions] = useState([]);
  const [bio, setBio] = useState('');
  const [loading, setLoading] = useState(false);
  const [profileImage, setProfileImage] = useState(null);
  const [bankAccountHolder, setBankAccountHolder] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bankName, setBankName] = useState('');
  const [upiId, setUpiId] = useState('');
  // Charges can be self-set only once (see PUT /api/vendor/profile) — after
  // that, only the admin dashboard can change them, unless an admin grants a
  // one-time unlock. `charges_locked_at` comes straight from the profile row.
  const [chargesLocked, setChargesLocked] = useState(false);

  const handleImagePicker = () => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [t('common.cancel'), t('editProfile.camera'), t('editProfile.gallery')],
          cancelButtonIndex: 0,
        },
        buttonIndex => {
          if (buttonIndex === 1) {
            openCamera();
          } else if (buttonIndex === 2) {
            openGallery();
          }
        }
      );
    } else {
      Alert.alert(
        t('editProfile.chooseOption'),
        '',
        [
          { text: t('editProfile.camera'), onPress: openCamera },
          { text: t('editProfile.gallery'), onPress: openGallery },
          { text: t('common.cancel'), style: 'cancel' },
        ],
        { cancelable: true }
      );
    }
  };

  const openCamera = async () => {
    try {
      const image = await ImageCropPicker.openCamera({
        width: 800,
        height: 800,
        cropping: true,
        includeBase64: true,
        mediaType: 'photo',
      });
      const base64Uri = `data:${image.mime || 'image/jpeg'};base64,${image.data}`;
      setProfileImage(base64Uri);
    } catch (e) {
      console.log(e);
    }
  };

  const openGallery = async () => {
    try {
      const image = await ImageCropPicker.openPicker({
        width: 800,
        height: 800,
        cropping: true,
        includeBase64: true,
        mediaType: 'photo',
      });
      const base64Uri = `data:${image.mime || 'image/jpeg'};base64,${image.data}`;
      setProfileImage(base64Uri);
    } catch (e) {
      console.log(e);
    }
  };
  // The skills picker's options. Read through the backend's own /api/categories
  // (the same list Home shows customers) rather than a direct `categories` read,
  // so this screen needs no Supabase client of its own. Failing is non-fatal: the
  // picker then shows the astrologer's saved skills as ids-less chips rather than
  // blocking the rest of the profile, and the save still round-trips them.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await Instance.get('/api/categories');
        if (cancelled) return;
        const options = (res.data?.categories || []).map((c) => ({
          label: appLanguage === 'Hindi' ? (c.hindi?.name || c.name) : c.name,
          value: String(c._id),
        }));
        setSkillsOptions(options);
      } catch (e) {
        console.log('[EditProfile] categories fetch failed:', e.message);
      }
    })();
    return () => { cancelled = true; };
  }, [appLanguage]);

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
        setData(astroData);
        setName(`${astroData.first_name || ''} ${astroData.last_name || ''}`.trim());
        setEmail(astroData.email || '');
        setPhone(astroData.phone_number || astroData.mobile || '');
        setGender(astroData.gender || '');
        const experienceVal = astroData.experience ?? astroData.years_of_experience;
        setExperience(experienceVal == null ? '' : experienceVal.toString());
        setChatCharge(astroData.chat_charge_per_minute == null ? '' : astroData.chat_charge_per_minute.toString());
        setCallCharge(astroData.call_charge_per_minute == null ? '' : astroData.call_charge_per_minute.toString());
        setVideoCharge(astroData.video_charge_per_minute == null ? '' : astroData.video_charge_per_minute.toString());
        setChargesLocked(!!astroData.charges_locked_at);
        setLanguage(Array.isArray(astroData.languages) ? astroData.languages.join(', ') : (astroData.languages || ''));
        // Stringified because MultiSelect compares option values by identity and
        // the picker's own values are strings.
        setSpecialties(Array.isArray(astroData.specialties) ? astroData.specialties.map(String) : []);
        setBio(astroData.bio || '');
        setProfileImage(astroData.profile_pic_url || astroData.profile_image || null);
        setBankAccountHolder(astroData.bank_account_holder || '');
        setBankAccountNumber(astroData.bank_account_number || '');
        setBankIfsc(astroData.bank_ifsc || '');
        setBankName(astroData.bank_name || '');
        setUpiId(astroData.upi_id || '');
      }
    } catch (error) {
      console.error('Error fetching data:', error);
      Alert.alert(t('common.error'), t('editProfile.fetchFailed'));
    } finally {
      setLoading(false);
    }
  };

  //update
  const updateData = async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((email || '').trim())) {
      Alert.alert(t('common.error'), t('common.invalidEmail'));
      return;
    }
    setLoading(true);
    try {
      const astroId = await AsyncStorage.getItem('astroId');
      if (!astroId) {
        Alert.alert(t('common.error'), t('common.sessionMissing'));
        return;
      }

      const [firstName, ...lastNameParts] = name.trim().split(' ');
      const lastName = lastNameParts.join(' ');

      const langArray = language.split(',').map(l => l.trim()).filter(l => l);

      // Only newly-picked images are base64 (data-URI) — upload those to Storage
      // and use the resulting URL instead, so we never write base64 into the DB.
      let profilePicUrlToSave = profileImage;
      if (profileImage && profileImage.startsWith('data:')) {
        const token = await AsyncStorage.getItem('token');
        const uploadRes = await Instance.post(
          '/api/upload-image',
          { base64: profileImage, folder: 'astrologer-profiles' },
          { headers: { Authorization: `Bearer ${token}` } }
        );
        profilePicUrlToSave = uploadRes.data.url;
      }

      // Via the backend, not a direct `astrologers` write — see
      // sql/hardening_02_access_control.sql. A direct anon-key write let anyone rewrite
      // ANY astrologer's charge rates (not just their own), since column-level grants have
      // no concept of row ownership; the backend derives astroId from the vendor's own JWT.
      const token = await AsyncStorage.getItem('token');
      const res = await Instance.put(
        '/api/vendor/profile',
        {
          first_name: firstName,
          last_name: lastName,
          email: email.trim().toLowerCase(),
          phone_number: phone,
          gender: gender,
          experience: parseInt(experience) || 0,
          chat_charge_per_minute: parseInt(chatCharge) || 0,
          call_charge_per_minute: parseInt(callCharge) || 0,
          video_charge_per_minute: parseInt(videoCharge) || 0,
          languages: langArray,
          specialties: specialties,
          bio: bio,
          profile_pic_url: profilePicUrlToSave,
          bank_account_holder: bankAccountHolder.trim() || null,
          bank_account_number: bankAccountNumber.trim() || null,
          bank_ifsc: bankIfsc.trim() || null,
          bank_name: bankName.trim() || null,
          upi_id: upiId.trim() || null,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (res.data?.success) {
        captureEvent('profile_saved', {
          charges_locked: !!res.data?.chargesLocked,
          photo_changed: !!(profileImage && profileImage.startsWith('data:')),
          payout_details: !!(bankAccountNumber.trim() || upiId.trim()),
        });
        if (res.data?.chargesLocked) {
          Alert.alert(t('editProfile.updatedTitle'), t('editProfile.chargesLockedBody'));
        } else {
          showToast(t('editProfile.updatedToast'));
        }
        setChargesLocked(true);
        Navigation.goBack();
      } else {
        throw new Error(res.data?.message || 'Update failed');
      }
    } catch (error) {
      console.error('Error updating profile:', error);
      Alert.alert(
        t('common.error'),
        error?.response?.data?.code === 'INVALID_EMAIL' ? t('common.invalidEmail') : t('editProfile.updateFailed'),
      );
    } finally {
      setLoading(false);
    }
  };

  const removeProfileImage = () => {
    setProfileImage(null);
  };

// Run once on mount, deliberately. fetchData is recreated every render, so listing it
// here would refetch on every render; it reads `t` only for its error alert, which is
// the language active at mount — correct for a one-shot fetch.
useEffect(()=>{
fetchData()
// eslint-disable-next-line react-hooks/exhaustive-deps
},[])
  return (
    <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.card}>
        {/* Fields marked with a gold ★ below are the ones that determine whether this
            profile shows up in the Astrowani customer app at all — see
            astrologerProfileComplete() on the backend. Everything else is optional. */}
        <View style={styles.requiredNotice}>
          <Icon name="stars" size={16} color={COLORS.orange} />
          <Text style={styles.requiredNoticeText}>
            {t('editProfile.requiredNotice')} <Text style={styles.requiredStar}>★</Text> {t('editProfile.requiredNoticeSuffix')}
          </Text>
        </View>

        {/* Profile Image Section */}
        <View style={styles.imageContainer}>
          <View style={styles.profileWrapper}>
            <Image resizeMode='cover'
              source={
                profileImage && profileImage.length > 0
                  ? { uri: profileImage }
                  : require('../../assets/images/esoteric.png')
              }
              style={styles.profileImage}
            />
            <TouchableOpacity style={styles.editIcon} onPress={handleImagePicker}>
              <Icon name="camera-alt" size={20} color={COLORS.white} />
            </TouchableOpacity>
          </View>
          <Text style={styles.requiredFieldTag}>{t('editProfile.profilePhoto')} <Text style={styles.requiredStar}>★</Text></Text>
          <TouchableOpacity style={styles.removeTextButton} onPress={removeProfileImage}>
            <Text style={styles.removeText}>{t('editProfile.removePhoto')}</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.sectionTitle}>{t('profile.personalDetails')}</Text>

        <Text style={styles.label}>{t('editProfile.fullName')} <Text style={styles.requiredStar}>★</Text></Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder={t('editProfile.phName')}
          placeholderTextColor={COLORS.lightGrey}
        />

        <Text style={styles.label}>{t('editProfile.email')} <Text style={styles.requiredStar}>★</Text></Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={email}
          onChangeText={setEmail}
          placeholder={t('editProfile.phEmail')}
          keyboardType="email-address"
        />

        <Text style={styles.label}>{t('editProfile.phoneNumber')}</Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={phone}
          onChangeText={setPhone}
          placeholder={t('editProfile.phPhone')}
          keyboardType="phone-pad"
        />

        <Text style={styles.label}>{t('editProfile.gender')} <Text style={styles.requiredStar}>★</Text></Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={gender}
          onChangeText={setGender}
          placeholder="e.g. Male, Female"
        />

        <View style={styles.divider} />
        <Text style={styles.sectionTitle}>{t('editProfile.aboutYou')}</Text>

        <Text style={styles.label}>{t('editProfile.description')}</Text>
        <TextInput
          style={[styles.input, styles.textArea]}
          placeholderTextColor={COLORS.lightGrey}
          value={bio}
          onChangeText={setBio}
          placeholder={t('editProfile.phAbout')}
          multiline
          numberOfLines={5}
          textAlignVertical="top"
        />

        <View style={styles.divider} />
        <Text style={styles.sectionTitle}>{t('profile.professionalDetails')}</Text>

        <Text style={styles.label}>{t('editProfile.experienceYears')} <Text style={styles.requiredStar}>★</Text></Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={experience}
          onChangeText={setExperience}
          placeholder="e.g. 5"
          keyboardType="numeric"
        />

        {chargesLocked && (
          <View style={styles.lockedNotice}>
            <Icon name="lock-outline" size={16} color="#8a6d00" />
            <Text style={styles.lockedNoticeText}>
              {t('editProfile.chargesLockedNotice')}
            </Text>
          </View>
        )}

        <Text style={styles.requiredFieldTag}>
          <Text style={styles.requiredStar}>★</Text> {t('editProfile.chargesHint')}
        </Text>
        <Text style={styles.label}>{t('editProfile.chatCharges')}</Text>
        <TextInput
          style={[styles.input, chargesLocked && styles.inputDisabled]}
          placeholderTextColor={COLORS.lightGrey}
          value={chatCharge}
          onChangeText={setChatCharge}
          keyboardType="numeric"
          editable={!chargesLocked}
        />

        <Text style={styles.label}>{t('editProfile.callCharges')}</Text>
        <TextInput
          style={[styles.input, chargesLocked && styles.inputDisabled]}
          placeholderTextColor={COLORS.lightGrey}
          value={callCharge}
          onChangeText={setCallCharge}
          keyboardType="numeric"
          editable={!chargesLocked}
        />

        <Text style={styles.label}>{t('editProfile.videoCharges')}</Text>
        <TextInput
          style={[styles.input, chargesLocked && styles.inputDisabled]}
          placeholderTextColor={COLORS.lightGrey}
          value={videoCharge}
          onChangeText={setVideoCharge}
          keyboardType="numeric"
          editable={!chargesLocked}
        />

        <Text style={styles.label}>{t('editProfile.languages')} <Text style={styles.requiredStar}>★</Text></Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={language}
          onChangeText={setLanguage}
          placeholder="e.g. English, Hindi"
        />

        {/* Skills — picked at signup, editable here since 2026-10-03. Customers see
            these on the astrologer's card and profile, so they are worth keeping
            current as an astrologer adds practices. */}
        <Text style={styles.label}>{t('editProfile.skills')} <Text style={styles.requiredStar}>★</Text></Text>
        <Text style={styles.skillsHint}>{t('editProfile.skillsHint')}</Text>
        <MultiSelect
          style={styles.dropdown}
          containerStyle={styles.dropdownList}
          data={skillsOptions}
          labelField="label"
          valueField="value"
          placeholder={t('editProfile.skillsPlaceholder')}
          placeholderStyle={styles.dropdownPlaceholder}
          selectedTextStyle={styles.dropdownSelectedText}
          // Without an explicit colour the open option list falls back to the
          // NATIVE theme's default text colour, and this app's theme is
          // DayNight — in system dark mode that is white text on the list's own
          // white background, i.e. invisible. Same trap as Registration.js's
          // gender Dropdown.
          itemTextStyle={styles.dropdownItemText}
          activeColor={COLORS.AstroSoftOrange || '#FDF1E7'}
          value={specialties}
          onChange={setSpecialties}
          renderRightIcon={() => (
            <Ionicons name="chevron-down-outline" color={COLORS.orange} size={moderateScale(20)} />
          )}
        />

        <View style={styles.divider} />
        <Text style={styles.sectionTitle}>{t('editProfile.payoutDetails')}</Text>
        <Text style={styles.payoutHint}>
          {t('editProfile.payoutHint')}
        </Text>

        <Text style={styles.label}>{t('editProfile.accountHolderName')}</Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={bankAccountHolder}
          onChangeText={setBankAccountHolder}
          placeholder={t('editProfile.phHolder')}
        />

        <Text style={styles.label}>{t('editProfile.accountNumber')}</Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={bankAccountNumber}
          onChangeText={setBankAccountNumber}
          placeholder={t('editProfile.phAccount')}
          keyboardType="number-pad"
        />

        <Text style={styles.label}>{t('editProfile.ifscCode')}</Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={bankIfsc}
          onChangeText={(v) => setBankIfsc(v.toUpperCase())}
          placeholder="e.g. SBIN0001234"
          autoCapitalize="characters"
        />

        <Text style={styles.label}>{t('editProfile.bankName')}</Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={bankName}
          onChangeText={setBankName}
          placeholder="e.g. State Bank of India"
        />

        <Text style={styles.label}>{t('editProfile.upiId')}</Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={COLORS.lightGrey}
          value={upiId}
          onChangeText={setUpiId}
          placeholder="e.g. name@upi"
          autoCapitalize="none"
        />

        <TouchableOpacity style={styles.submitButton} onPress={updateData}>
          <Text style={styles.submitButtonText}>{t('editProfile.saveChanges')}</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8F9FA', 
    padding: scale(15),
    paddingBottom: verticalScale(30),
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: moderateScale(16),
    padding: scale(20),
    marginBottom: verticalScale(20),
    elevation: 4,
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.1,
    shadowRadius: 5,
  },
  imageContainer: {
    alignItems: 'center',
    marginBottom: verticalScale(25),
  },
  profileWrapper: {
    position: 'relative',
    width: scale(110),
    height: scale(110),
  },
  profileImage: {
    width: scale(110),
    height: scale(110),
    borderRadius: moderateScale(55),
    backgroundColor: COLORS.gray,
    borderWidth: 3,
    borderColor: COLORS.AstroMaroon,
  },
  editIcon: {
    position: 'absolute',
    bottom: 0,
    right: scale(0),
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(18),
    padding: moderateScale(8),
    borderWidth: 2,
    borderColor: COLORS.white,
    elevation: 3,
  },
  removeTextButton: {
    marginTop: verticalScale(12),
    paddingHorizontal: scale(10),
    paddingVertical: verticalScale(5),
    backgroundColor: 'rgba(255,0,0,0.05)',
    borderRadius: moderateScale(8),
  },
  removeText: {
    color: '#D32F2F',
    fontSize: moderateScale(14),
    fontWeight: 'bold',
  },
  sectionTitle: {
    fontSize: moderateScale(18),
    fontWeight: 'bold',
    color: COLORS.AstroMaroon,
    marginBottom: verticalScale(15),
    marginTop: verticalScale(5),
  },
  divider: {
    height: 1,
    backgroundColor: '#EEEEEE',
    marginVertical: verticalScale(15),
  },
  payoutHint: {
    fontSize: moderateScale(12),
    color: '#888',
    marginBottom: verticalScale(15),
    marginTop: verticalScale(-8),
  },
  label: {
    fontSize: moderateScale(14),
    fontWeight: 'bold',
    color: '#555',
    marginBottom: verticalScale(8),
  },
  input: {
    borderWidth: 1.5,
    borderColor: '#EEEEEE',
    borderRadius: moderateScale(12),
    padding: verticalScale(12),
    paddingHorizontal: scale(15),
    marginBottom: verticalScale(20),
    fontSize: moderateScale(15),
    color: COLORS.black,
    backgroundColor: '#FAFAFA',
  },
  skillsHint: {
    fontSize: moderateScale(12),
    color: '#888',
    marginTop: verticalScale(-4),
    marginBottom: verticalScale(8),
  },
  // Matches `input` above so the picker does not read as a different kind of
  // control from every other field on this screen.
  dropdown: {
    borderWidth: 1.5,
    borderColor: '#EEEEEE',
    borderRadius: moderateScale(12),
    paddingVertical: verticalScale(10),
    paddingHorizontal: scale(15),
    marginBottom: verticalScale(20),
    backgroundColor: '#FAFAFA',
  },
  dropdownList: {
    borderRadius: moderateScale(12),
    backgroundColor: '#fff',
  },
  dropdownPlaceholder: { fontSize: moderateScale(15), color: COLORS.lightGrey },
  dropdownSelectedText: { fontSize: moderateScale(13), color: COLORS.AstroMaroon },
  dropdownItemText: { fontSize: moderateScale(14), color: COLORS.black },
  textArea: {
    height: verticalScale(110),
    paddingTop: verticalScale(12),
  },
  inputDisabled: {
    backgroundColor: '#F0EDE8',
    color: '#999',
  },
  lockedNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF3CD',
    borderRadius: moderateScale(10),
    padding: scale(10),
    marginBottom: verticalScale(15),
    gap: scale(8),
  },
  lockedNoticeText: {
    flex: 1,
    fontSize: moderateScale(12.5),
    color: '#7A5B00',
  },
  requiredNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF3E0',
    borderRadius: moderateScale(10),
    padding: scale(10),
    marginBottom: verticalScale(15),
    gap: scale(8),
  },
  requiredNoticeText: {
    flex: 1,
    fontSize: moderateScale(12.5),
    color: '#7A4B00',
  },
  requiredStar: {
    color: COLORS.orange,
    fontWeight: 'bold',
  },
  requiredFieldTag: {
    fontSize: moderateScale(12.5),
    color: '#7A4B00',
    textAlign: 'center',
    marginBottom: verticalScale(10),
  },
  submitButton: {
    backgroundColor: COLORS.AstroMaroon,
    paddingVertical: verticalScale(14),
    borderRadius: moderateScale(12),
    alignItems: 'center',
    marginTop: verticalScale(10),
    elevation: 3,
  },
  submitButtonText: {
    color: COLORS.white,
    fontSize: moderateScale(16),
    fontWeight: 'bold',
  },
});
