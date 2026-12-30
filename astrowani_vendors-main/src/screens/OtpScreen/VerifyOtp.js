import React, {useContext, useEffect, useRef, useState} from 'react';
import {
  StyleSheet,
  Image,
  Text,
  View,
  StatusBar,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import {COLORS} from '../../Theme/Colors';
import {moderateScale, scale, verticalScale} from '../../utils/Scaling';
import Icon from 'react-native-vector-icons/MaterialIcons';
import {OtpInput} from 'react-native-otp-entry';
import Instance from '../../api/ApiCall';
import { deviceInfoPayload } from '../../utils/deviceId';
import { confirmDeviceTakeover, signOutOtherDevices, abandonThisSignIn } from '../../utils/deviceSession';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {identifyVendor, captureEvent} from '../../utils/Analytics';
import {syncVoipTokenWithBackend} from '../../utils/callKeep';
import {LanguageContext} from '../../context/LanguageContext';
import LanguageToggle from '../../components/LanguageToggle';

const RESEND_SECONDS = 60;

// Real Supabase UUIDs are the only ids that ever come back from verify — the fallback
// (no astrologer row yet, i.e. this phone number is signing up) is a synthetic `user_<ts>`.
const isRealId = (id) => typeof id === 'string' && id.includes('-');

const VerifyOtp = ({navigation, route}) => {
  const {phoneNumber, role = 'astrologer', registrationData, resendIn} =
    route?.params || {};
  const {t} = useContext(LanguageContext);

  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  // Set synchronously on the first tap. The `resending` state can't do this on its
  // own: state only updates on the next render, so two taps in the same frame both
  // read resending=false and both reached the server. The server still sent only
  // one SMS, but the loser's 429 appeared as an error popup right after
  // "New code sent". The ref makes the second tap a no-op.
  const resendInFlight = useRef(false);
  // Normally a fresh 60s. When we arrived here because the server refused to
  // send ANOTHER code (the live one is still good), start from its remaining
  // cooldown instead — clamped, since it is attacker-influenced input.
  const [timer, setTimer] = useState(() => {
    const n = Number(resendIn);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), RESEND_SECONDS) : RESEND_SECONDS;
  });
  const otpRef = useRef(null);

  useEffect(() => {
    if (timer <= 0) return;
    const interval = setInterval(() => {
      setTimer(prev => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [timer]);

  const formatTime = time => {
    const minutes = Math.floor(time / 60);
    const seconds = time % 60;
    return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
  };

  // Runs only for a brand-new number (no astrologer row found during verify) — creates
  // the account now that the phone number is actually proven, using the details collected
  // on the Registration screen. `preRegToken` is the token issued by the OTP-verify call
  // just above — it carries the verified phone number, which the backend uses as the
  // account's phone_number instead of trusting the client-submitted registrationData.
  const finishRegistration = async (preRegToken) => {
    if (!registrationData) {
      Alert.alert(t('login.error'), t('signup.missingDetails'));
      navigation.navigate('Registration');
      return;
    }

    // Registration.js couldn't upload the picked photo itself (no auth token
    // exists before OTP verification) — do it now that preRegToken is usable,
    // then send the resulting URL instead of the raw base64.
    const {profile_pic_base64, ...restRegistrationData} = registrationData;
    let profile_pic_url;
    if (profile_pic_base64) {
      try {
        const uploadRes = await Instance.post(
          '/api/upload-image',
          {base64: profile_pic_base64, folder: 'astrologer-profiles'},
          {headers: {Authorization: `Bearer ${preRegToken}`}},
        );
        profile_pic_url = uploadRes?.data?.url;
      } catch (uploadErr) {
        console.log('Profile photo upload failed, continuing without it:', uploadErr.message);
      }
    }

    const res = await Instance.post(
      '/api/vendor/register',
      {...restRegistrationData, ...(profile_pic_url ? {profile_pic_url} : {})},
      {headers: {Authorization: `Bearer ${preRegToken}`}},
    );
    if (!res?.data?.success) {
      throw new Error(res?.data?.message || 'Registration failed');
    }
    await AsyncStorage.setItem('token', res.data.token);
    await AsyncStorage.setItem('astroId', String(res.data.user.id));
    identifyVendor(res.data.user.id);
    captureEvent('signup_completed');
    // iOS: a PushKit token issued before login has no astrologer to attach to, so
    // upload it now that one exists. Best-effort and awaited only briefly - failing to
    // register must never block a successful login. No-op on Android.
    syncVoipTokenWithBackend();
    navigation.reset({index: 0, routes: [{name: 'Thankyou'}]});
  };

  const handleVerify = async () => {
    if (code.length !== 6) {
      Alert.alert(t('otp.invalidOtp'), t('otp.enterComplete'));
      return;
    }
    setVerifying(true);
    try {
      // Identify THIS device so it can be signed out on its own later. Without it
      // the backend falls back to account-level sign-out, which is the bug where
      // logging out on one phone hid the astrologer while they were online on
      // another. See utils/deviceId.js.
      const device = await deviceInfoPayload();
      const res = await Instance.post('/api/users/mobile-otp-verify', {
        phoneNumber,
        otp: code,
        role,
        ...device,
      });
      if (res?.data?.success && res?.data?.token) {
        if (isRealId(res.data.user?.id)) {
          // Existing astrologer — real login.
          await AsyncStorage.setItem('token', res.data.token);
          await AsyncStorage.setItem('astroId', String(res.data.user.id));
          identifyVendor(res.data.user.id);

          // Already signed in somewhere else? Say so before letting them in.
          //
          // With ringing going to the NEWEST device only, a second signed-in device
          // is a trap: it shows "You are Online" with every toggle green and never
          // receives a call. The astrologer has to be told, and given the choice.
          const others = Array.isArray(res.data.otherDevices) ? res.data.otherDevices : [];
          captureEvent('login_completed', { other_devices: others.length });
          if (others.length > 0) {
            const proceed = await confirmDeviceTakeover(others, t);
            if (!proceed) {
              // They chose to keep the other device. Undo this sign-in locally, and
              // remove the row this login just created so nothing is left claiming
              // this phone is signed in.
              captureEvent('login_kept_other_device');
              await abandonThisSignIn(res.data.token, device.deviceId);
              setVerifying(false);
              return;
            }
            await signOutOtherDevices(res.data.token, device.deviceId);
          }
    // iOS: a PushKit token issued before login has no astrologer to attach to, so
    // upload it now that one exists. Best-effort and awaited only briefly - failing to
    // register must never block a successful login. No-op on Android.
    syncVoipTokenWithBackend();
          navigation.reset({index: 0, routes: [{name: 'DrawerNavigator'}]});
        } else {
          // New number — phone is now verified, create the actual account.
          await finishRegistration(res.data.token);
        }
      } else {
        Alert.alert(t('otp.verificationFailed'), res?.data?.message || t('otp.invalidTryAgain'));
      }
    } catch (error) {
      const data = error?.response?.data;
      captureEvent('login_otp_verify_failed', { code: data?.code || String(error?.response?.status || 'network') });
      // Past the attempt cap the server burns the code, so no further guess can
      // ever succeed — the only way forward is a new OTP. Unlock Resend at once
      // rather than leaving the astrologer waiting out a countdown for a code
      // that is already dead.
      if (data?.code === 'OTP_ATTEMPTS_EXCEEDED') {
        setCode('');
        otpRef.current?.clear?.();
        setTimer(0);
      }
      const message = data?.message || error.message || t('otp.invalidTryAgain');
      Alert.alert(t('otp.verificationFailed'), message);
    } finally {
      setVerifying(false);
    }
  };

  const handleResend = async () => {
    if (timer > 0 || resending || resendInFlight.current) return;
    setResending(true);
    resendInFlight.current = true;
    try {
      const res = await Instance.post('/api/users/mobile-otp-request', {
        phoneNumber,
        role,
      });
      if (res?.data?.success) {
        setCode('');
        otpRef.current?.clear?.();
        setTimer(RESEND_SECONDS);
        captureEvent('login_otp_resent');
        Alert.alert(t('otp.otpSent'), t('otp.newCodeSent'));
      } else {
        Alert.alert(t('login.error'), res?.data?.message || t('otp.resendFailed'));
      }
    } catch (error) {
      // The server owns the real cooldown (per-number and DB-backed); this
      // screen's countdown is only a UI hint and drifts out of step with it —
      // e.g. after an app restart, or when the same number was used on another
      // device. When the server throttles, adopt ITS retryAfterSeconds so the
      // button unlocks exactly when a resend will actually be accepted, and
      // show its message instead of swallowing it behind a generic failure.
      const data = error?.response?.data;
      if (data?.retryAfterSeconds) setTimer(data.retryAfterSeconds);
      Alert.alert(t('login.error'), data?.message || t('otp.resendFailed'));
    } finally {
      resendInFlight.current = false;
      setResending(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.main}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <StatusBar translucent backgroundColor="transparent" barStyle="light-content" />
      <LanguageToggle dark />

      <ScrollView contentContainerStyle={styles.scrollContainer}>
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => navigation.goBack()}>
            <Icon name="arrow-back" size={24} color={COLORS.white} />
          </TouchableOpacity>
          <Image
            source={require('../../assets/images/logo1.png')}
            style={styles.logo}
          />
          <Text style={styles.title}>{t('otp.verifyTitle')}</Text>
          <Text style={styles.subTitle}>
            {t('otp.enterCode')}{' '}
            {phoneNumber ? `+91 ${phoneNumber}` : t('otp.yourNumber')}
          </Text>
        </View>

        <View style={styles.card}>
          <View style={styles.taglineContainer}>
            <Text style={styles.tagline}>{t('otp.almostThere')}</Text>
          </View>

          <View style={styles.otpWrapper}>
            <OtpInput
              ref={otpRef}
              numberOfDigits={6}
              onTextChange={setCode}
              focusColor={COLORS.AstroMaroon}
              theme={{
                containerStyle: styles.otpContainer,
                pinCodeContainerStyle: styles.otpBox,
                focusedPinCodeContainerStyle: styles.otpBoxFocused,
                pinCodeTextStyle: styles.otpText,
              }}
            />
          </View>

          <TouchableOpacity
            style={[styles.verifyBtn, verifying && styles.disabledBtn]}
            disabled={verifying}
            onPress={handleVerify}>
            {verifying ? (
              <ActivityIndicator color={COLORS.white} />
            ) : (
              <Text style={styles.btnTxt}>{t('otp.verifyBtn')}</Text>
            )}
          </TouchableOpacity>

          <View style={styles.resendView}>
            <Text style={styles.resendText}>
              {timer > 0 ? `${t('otp.resendIn')} ${formatTime(timer)}` : t('otp.noOtp')}
            </Text>
            {timer === 0 && (
              <TouchableOpacity onPress={handleResend} disabled={resending}>
                <Text style={styles.resendLink}>
                  {resending ? t('otp.sending') : t('otp.resend')}
                </Text>
              </TouchableOpacity>
            )}
          </View>

          <TouchableOpacity
            style={styles.changeNumberBtn}
            onPress={() => navigation.goBack()}>
            <Text style={styles.changeNumberText}>{t('otp.changeNumber')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

export default VerifyOtp;

const styles = StyleSheet.create({
  // See the matching comment in Login.js. The band below the white card measured as
  // AstroMaroon at ~45% over white — the screen root leaking through the gap. Root is now
  // white and the maroon belongs to `header`, so a gap is invisible instead of brown.
  main: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  scrollContainer: {
    flexGrow: 1,
  },
  header: {
    backgroundColor: COLORS.AstroMaroon,
    alignItems: 'center',
    paddingTop: verticalScale(60),
    paddingBottom: verticalScale(20),
    paddingHorizontal: scale(20),
  },
  backBtn: {
    position: 'absolute',
    top: verticalScale(60),
    left: scale(20),
    padding: scale(4),
  },
  logo: {
    width: scale(80),
    height: verticalScale(80),
    borderRadius: moderateScale(40),
    marginBottom: verticalScale(15),
  },
  title: {
    textAlign: 'center',
    color: COLORS.white,
    fontWeight: '800',
    fontSize: moderateScale(22),
    marginBottom: verticalScale(8),
  },
  subTitle: {
    textAlign: 'center',
    color: 'rgba(255, 255, 255, 0.8)',
    fontWeight: '500',
    fontSize: moderateScale(13),
    paddingHorizontal: scale(20),
  },
  card: {
    backgroundColor: COLORS.white,
    flex: 1,
    width: '100%',
    borderTopLeftRadius: moderateScale(30),
    borderTopRightRadius: moderateScale(30),
    paddingTop: verticalScale(30),
    paddingHorizontal: scale(20),
    alignItems: 'center',
  },
  taglineContainer: {
    alignSelf: 'center',
    backgroundColor: COLORS.AstroMaroon,
    paddingHorizontal: moderateScale(20),
    paddingVertical: verticalScale(10),
    borderRadius: moderateScale(25),
    marginTop: verticalScale(-45),
    marginBottom: verticalScale(30),
  },
  tagline: {
    color: COLORS.white,
    fontWeight: '700',
    fontSize: moderateScale(14),
  },
  otpWrapper: {
    width: '100%',
    marginBottom: verticalScale(30),
  },
  otpContainer: {
    width: '100%',
  },
  otpBox: {
    width: scale(45),
    height: scale(50),
    borderRadius: moderateScale(12),
    borderWidth: moderateScale(1.5),
    borderColor: COLORS.AshGray,
    backgroundColor: COLORS.whiteSeasalt || '#FAFAFA',
  },
  otpBoxFocused: {
    borderColor: COLORS.AstroMaroon,
    backgroundColor: COLORS.white,
  },
  otpText: {
    fontSize: moderateScale(20),
    fontWeight: '700',
    color: COLORS.black,
  },
  verifyBtn: {
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    height: verticalScale(55),
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(28),
    marginBottom: verticalScale(20),
    shadowColor: COLORS.AstroMaroon,
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.3,
    shadowRadius: 5,
    elevation: 5,
  },
  disabledBtn: {
    backgroundColor: COLORS.gray,
  },
  btnTxt: {
    color: COLORS.white,
    fontWeight: 'bold',
    fontSize: moderateScale(16),
  },
  resendView: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'center',
    paddingHorizontal: scale(10),
    marginBottom: verticalScale(15),
  },
  resendText: {
    fontSize: moderateScale(13),
    textAlign: 'center',
    color: COLORS.gray,
    marginRight: scale(5),
  },
  resendLink: {
    fontSize: moderateScale(14),
    color: COLORS.AstroMaroon,
    fontWeight: '700',
  },
  changeNumberBtn: {
    marginTop: 'auto',
    marginBottom: verticalScale(30),
  },
  changeNumberText: {
    fontSize: moderateScale(14),
    color: COLORS.AstroMaroon,
    fontWeight: '600',
    textDecorationLine: 'underline',
  },
});
