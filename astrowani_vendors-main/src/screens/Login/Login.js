import React, {useContext, useState} from 'react';
import {
  Linking,
  StyleSheet,
  Image,
  Text,
  View,
  StatusBar,
  TextInput,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import {COLORS} from '../../Theme/Colors';
import {moderateScale, scale, verticalScale} from '../../utils/Scaling';
import Instance from '../../api/ApiCall';
import {LanguageContext} from '../../context/LanguageContext';
import LanguageToggle from '../../components/LanguageToggle';
import {sanitizePhoneInput} from '../../utils/phoneInput';
import {LEGAL_LINKS} from '../../config/legal';
import { captureEvent } from '../../utils/Analytics';

const Login = ({navigation}) => {
  const {t} = useContext(LanguageContext);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [loading, SetLoading] = useState(false);

  const validateFields = () => {
    if (!phoneNumber) {
      Alert.alert(t('login.validationError'), t('login.phoneEmpty'));
      return false;
    }
    if (phoneNumber.length < 10) {
      Alert.alert(
        t('login.validationError'),
        t('login.phoneTooShort'),
      );
      return false;
    }
    return true;
  };

  const loginByPhone = async () => {
    if (!validateFields()) return;
    SetLoading(true);
    try {
      const res = await Instance.post('/api/users/mobile-otp-request', {
        phoneNumber,
        role: 'astrologer',
        intent: 'login',
      });
      if (res?.data?.success) {
        captureEvent('login_otp_sent', { intent: 'login' });
        navigation.navigate('VerifyOtp', { phoneNumber, role: 'astrologer' });
      } else {
        Alert.alert(t('login.error'), res?.data?.message || t('login.otpSendFailed'));
      }
    } catch (error) {
      const data = error?.response?.data;
      captureEvent('login_otp_failed', { intent: 'login', code: data?.code || String(error?.response?.status || 'network') });
      if (data?.code === 'NO_ACCOUNT') {
        Alert.alert(t('login.notFound'), t('login.noAccountFound'));
      } else if (data?.code === 'OTP_THROTTLED' && data?.codeStillValid) {
        // A code for this number is already live. Refusing to send another is
        // correct, but stopping here left the astrologer on this screen with a
        // valid OTP in their inbox and nowhere to type it. Continue to the OTP
        // screen, seeding its resend countdown with the server's remaining time.
        Alert.alert(t('otp.alreadySentTitle'), t('otp.alreadySentMsg'));
        navigation.navigate('VerifyOtp', {
          phoneNumber,
          role: 'astrologer',
          resendIn: data?.retryAfterSeconds,
        });
      } else {
        // Surface the backend's own reason when it sent one (e.g. the OTP SMS
        // could not be sent) — the generic fallback hid actionable failures
        // behind "something went wrong". See Registration.js for the same fix.
        console.log('Login error:', error?.response?.status, data || error.message);
        Alert.alert(
          t('login.loginError'),
          data?.message || t('login.somethingWrong'),
        );
      }
    } finally {
      SetLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.main}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar
        translucent
        backgroundColor="transparent"
        barStyle="light-content"
      />
      <LanguageToggle dark />
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContainer}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        {/* The maroon now belongs to THIS block rather than to the screen root — see the
            `main` / `header` styles for why. */}
        <View style={styles.header}>
          <Image
            source={require('../../assets/images/logo1.png')}
            style={styles.logo}
          />
          <Text style={styles.title}>Astrowani</Text>

          <Text style={styles.subTitle}>{t('login.forAstrologers')}</Text>
        </View>
        <View style={styles.loginContainer}>
          <View style={styles.numberInput}>
            {/* Fixed +91, not a picker (audit 2026-08-18 finding 4).
                There WAS a working country selector here, but its `callingCode`
                was never sent to the backend — /api/users/mobile-otp-request
                hardcodes +91, and the EnableX DLT template and ASTRWI sender ID
                are India-only. So picking any other country showed the user a
                different dial code while their number was still dispatched to a
                +91 number: either bouncing at the carrier, or reaching an
                unrelated real person. Showing a fixed +91 is the honest state of
                what the backend can actually do. If international numbers are
                ever supported, send callingCode and validate per-country
                server-side rather than reinstating a decorative picker. */}
            <View style={styles.countryPicker}>
              <Text style={styles.flag}>🇮🇳</Text>
              <Text style={styles.callingCode}>+91</Text>
            </View>
            <TextInput
              style={styles.input}
              maxLength={12}
              placeholder={t('login.phoneNumber')}
              placeholderTextColor={COLORS.gray}
              keyboardType="phone-pad"
              value={phoneNumber}
              // Was maxLength={10} with no filtering — pasting a number with the
              // country code truncated it to the first 10 CHARACTERS, silently
              // dropping real digits. See utils/phoneInput.js.
              onChangeText={(text) => setPhoneNumber(sanitizePhoneInput(text))}
            />
          </View>

          <TouchableOpacity
            style={[styles.otpBtn, loading && styles.disabledBtn]}
            disabled={loading}
            onPress={loginByPhone}>
            {loading ? (
              <ActivityIndicator color={COLORS.white} />
            ) : (
              <Text style={styles.btnTxt}>{t('login.continue')}</Text>
            )}
          </TouchableOpacity>

          {/* One Text, so a long translation wraps as a sentence instead of four
              boxes in a row pushing each other off the screen. */}
          <Text style={styles.termsView}>
            {t('login.termsPrefix')}{' '}
            <Text
              style={styles.linktext}
              onPress={() => Linking.openURL(LEGAL_LINKS.termsOfUse).catch(() => {})}>
              {t('login.termsOfUse')}
            </Text>
            {' '}{t('login.and')}{' '}
            <Text
              style={styles.linktext}
              onPress={() => Linking.openURL(LEGAL_LINKS.privacyPolicy).catch(() => {})}>
              {t('login.privacyPolicy')}
            </Text>
          </Text>

          <TouchableOpacity onPress={() => navigation.navigate('Registration')}>
            <Text style={styles.register}>{t('login.noAccount')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

export default Login;

const styles = StyleSheet.create({
  // THE BROWN BAND AT THE BOTTOM OF THIS SCREEN.
  //
  // Measured off a device screenshot, the band was #b29b93 — which is AstroMaroon
  // (#592a19) at about 45% over white, not either colour on its own. That is why
  // grepping for AstroMaroon or gray never found it: it is the screen ROOT showing
  // through a translucent layer in the gap below the white card.
  //
  // The card carries `flex: 1` inside a `flexGrow: 1` content container, so it should
  // reach the bottom and usually does. Something intermittently shrinks that container —
  // the KeyboardAvoidingView's own padding is the likeliest — and whatever leaks through
  // is the root's colour.
  //
  // So the root is WHITE and the maroon now belongs to the header block that actually
  // wants it. A gap below the card is then white on white and invisible, whatever opens
  // it. This fixes the symptom without having to win an argument with the keyboard.
  main: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  header: {
    backgroundColor: COLORS.AstroMaroon,
  },
  scrollView: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  scrollContainer: {
    flexGrow: 1,
  },
  logo: {
    alignSelf: 'center',
    marginTop: verticalScale(60),
    marginBottom: verticalScale(10),
    width: scale(100),
    height: verticalScale(100),
  },
  title: {
    textAlign: 'center',
    color: 'white',
    fontWeight: 'bold',
    fontSize: moderateScale(24),
    letterSpacing: scale(1),
  },
  subTitle: {
    textAlign: 'center',
    color: 'white',
    fontWeight: 'bold',
    fontSize: moderateScale(15),
  },
  loginContainer: {
    backgroundColor: 'white',
    flex: 1,
    width: '100%',
    borderTopLeftRadius: moderateScale(25),
    borderTopRightRadius: moderateScale(25),
    marginTop: verticalScale(35),
    minHeight: verticalScale(300),
  },
  tagline: {
    alignSelf: 'center',
    color: 'black',
    fontWeight: 'bold',
    paddingHorizontal: moderateScale(20),
    paddingVertical: verticalScale(7),
    borderRadius: moderateScale(5),
    borderWidth: moderateScale(1),
    borderColor: COLORS.AstroMaroon,
    marginTop: verticalScale(-20),
    backgroundColor: 'white',
    fontSize: moderateScale(12),
  },
  numberInput: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: scale(15),
    borderWidth: moderateScale(1),
    height: verticalScale(42),
    borderColor: COLORS.AshGray,
    marginVertical: verticalScale(30),
    borderRadius: moderateScale(25),
  },
  countryPicker: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  countryPickerButton: {
    marginLeft: scale(10),
  },
  callingCode: {
    fontSize: moderateScale(16),
    color: COLORS.AstroMaroon,
  },
  input: {
    flex: 1,
    paddingVertical: verticalScale(1),
    marginLeft: scale(10),
    color: COLORS.black,
    fontSize: moderateScale(14),
  },
  otpBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    height: verticalScale(45),
    marginHorizontal: scale(15),
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(25),
  },
  disabledBtn: {
    backgroundColor: COLORS.gray,
  },
  btnTxt: {
    color: COLORS.white,
    fontWeight: 'bold',
  },
  termsView: {
    marginVertical: verticalScale(10),
    marginHorizontal: scale(15),
    textAlign: 'center',
    fontSize: moderateScale(11),
    lineHeight: moderateScale(17),
    color: '#555',
  },
  linktext: {color: COLORS.AstroMaroon, fontWeight: '600'},
  register: {
    color: COLORS.AstroMaroon,
    textAlign: 'center',
    fontWeight: 'bold',
  },
  flag: {
    fontSize: moderateScale(20),
    marginHorizontal: scale(8),
  },
  modalContainer: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  modalContent: {
    flex: 1,
    backgroundColor: 'white',
    padding: scale(20),
  },
  countryItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: verticalScale(10),
  },
  countryName: {
    fontSize: moderateScale(16),
    marginLeft: scale(10),
  },
  closeText: {
    textAlign: 'center',
    color: COLORS.AstroMaroon,
    marginTop: verticalScale(20),
    fontSize: moderateScale(16),
  },
});
