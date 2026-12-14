// "Allow notifications?" for customers who have NEVER been asked, shown on Home.
//
// WHY THIS EXISTS (measured 2026-12-14). Of 12,284 customers only ~1,700 could get a
// push. Apart from uninstalls, the biggest fixable gap was that new customers were
// never asked in their first visit at all:
//   - the OTP screens deliberately skip the OS prompt (a "no" there is permanent);
//   - the planned "ask after booking the free call" lives in FreeCallOffer.afterBooked,
//     which only runs for a SCHEDULED booking, and the free call has been in INSTANT
//     mode, so that screen never appears;
//   - App.js asks only on a later COLD start, and most ad-driven sign-ups never come back.
// Android 13+ reports such a phone as "notifications off" (there is no "not asked yet"
// state on Android), so 535 of last week's sign-ups read as "denied" without ever having
// seen the question.
//
// So: once the customer has been on Home for a little while (they have seen what the
// app is), explain first, then raise the OS dialog only if they tap Allow. "Not now"
// keeps the OS prompt unspent, and we ask again at most twice more, days apart.
//
// Never runs: when not logged in, when notifications already work, when the OS has
// already been asked by this app (that answer is respected), on Android 12 and below
// (no runtime prompt exists), or while another modal is on screen.

import { PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import messaging from '@react-native-firebase/messaging';
import { showStatusPopup } from '../components/StatusPopup';
import { requestUserPermission } from './PushNotification';
import { getCurrentLanguage, localeFor } from '../context/LanguageContext';
import { captureEvent } from './Analytics';
import { presentedCount } from './modalPresentation';

// Same key notificationDevice.markPermissionAsked() writes whenever any of our
// prompts actually reaches the OS dialog.
const ASKED_KEY = 'awNotificationPermissionAsked';
const STATE_KEY = 'awHomeNotifyPrompt'; // { shown: n, lastAt: ms }
const MAX_SHOWS = 3;
const GAP_MS = 3 * 24 * 60 * 60 * 1000;

const COPY = {
  en: {
    title: "Don't miss your astrologer",
    body: 'Turn on notifications to know when astrologers go live, when they are free to talk, and about special offers. You can switch them off any time.',
    allow: 'Turn on notifications',
    later: 'Not now',
  },
  hi: {
    title: 'अपने ज्योतिषी से न चूकें',
    body: 'नोटिफ़िकेशन चालू करें ताकि ज्योतिषी के लाइव आने, बात करने के लिए फ़्री होने और ख़ास ऑफ़र्स की जानकारी आपको तुरंत मिले। आप इन्हें कभी भी बंद कर सकते हैं।',
    allow: 'नोटिफ़िकेशन चालू करें',
    later: 'अभी नहीं',
  },
  ta: {
    title: 'உங்கள் ஜோதிடரைத் தவறவிடாதீர்கள்',
    body: 'ஜோதிடர்கள் நேரலைக்கு வரும்போது, பேசத் தயாராக இருக்கும்போது, சிறப்புச் சலுகைகள் வரும்போது தெரிந்துகொள்ள அறிவிப்புகளை இயக்குங்கள். எப்போது வேண்டுமானாலும் அணைக்கலாம்.',
    allow: 'அறிவிப்புகளை இயக்கு',
    later: 'இப்போது வேண்டாம்',
  },
  te: {
    title: 'మీ జ్యోతిష్కుడిని మిస్ అవ్వకండి',
    body: 'జ్యోతిష్కులు లైవ్‌కి వచ్చినప్పుడు, మాట్లాడటానికి ఖాళీగా ఉన్నప్పుడు, ప్రత్యేక ఆఫర్ల గురించి తెలుసుకోవడానికి నోటిఫికేషన్లు ఆన్ చేయండి. ఎప్పుడైనా ఆఫ్ చేయవచ్చు.',
    allow: 'నోటిఫికేషన్లు ఆన్ చేయండి',
    later: 'ఇప్పుడు వద్దు',
  },
  kn: {
    title: 'ನಿಮ್ಮ ಜ್ಯೋತಿಷಿಯನ್ನು ತಪ್ಪಿಸಿಕೊಳ್ಳಬೇಡಿ',
    body: 'ಜ್ಯೋತಿಷಿಗಳು ಲೈವ್‌ಗೆ ಬಂದಾಗ, ಮಾತನಾಡಲು ಲಭ್ಯವಿದ್ದಾಗ ಮತ್ತು ವಿಶೇಷ ಆಫರ್‌ಗಳ ಬಗ್ಗೆ ತಿಳಿಯಲು ಅಧಿಸೂಚನೆಗಳನ್ನು ಆನ್ ಮಾಡಿ. ಯಾವಾಗ ಬೇಕಾದರೂ ಆಫ್ ಮಾಡಬಹುದು.',
    allow: 'ಅಧಿಸೂಚನೆಗಳನ್ನು ಆನ್ ಮಾಡಿ',
    later: 'ಈಗ ಬೇಡ',
  },
  ml: {
    title: 'നിങ്ങളുടെ ജ്യോതിഷിയെ നഷ്ടപ്പെടുത്തരുത്',
    body: 'ജ്യോതിഷികൾ ലൈവിൽ വരുമ്പോഴും സംസാരിക്കാൻ ഒഴിവുള്ളപ്പോഴും പ്രത്യേക ഓഫറുകളെക്കുറിച്ചും അറിയാൻ അറിയിപ്പുകൾ ഓൺ ചെയ്യുക. എപ്പോൾ വേണമെങ്കിലും ഓഫ് ചെയ്യാം.',
    allow: 'അറിയിപ്പുകൾ ഓൺ ചെയ്യുക',
    later: 'ഇപ്പോൾ വേണ്ട',
  },
};
const copy = () => COPY[localeFor(getCurrentLanguage())] || COPY.en;

let shownThisRun = false;

/** true only when the OS can still show its dialog AND this app has never shown it. */
async function canAskFresh() {
  if (Platform.OS === 'android') {
    if (Platform.Version < 33) return false; // no runtime prompt exists
    const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    if (granted) return false;
    return !(await AsyncStorage.getItem(ASKED_KEY));
  }
  const auth = await messaging().hasPermission();
  return auth === messaging.AuthorizationStatus.NOT_DETERMINED;
}

/** Call when Home has been in front for a while. Fire and forget; never throws. */
export async function maybeAskForNotificationsOnHome() {
  try {
    if (shownThisRun) return;
    if (!(await AsyncStorage.getItem('token'))) return;
    if (!(await canAskFresh())) return;

    let state = { shown: 0, lastAt: 0 };
    try { state = { ...state, ...JSON.parse((await AsyncStorage.getItem(STATE_KEY)) || '{}') }; } catch (_) { /* defaults */ }
    if (state.shown >= MAX_SHOWS) return;
    if (state.lastAt && Date.now() - state.lastAt < GAP_MS) return;

    // Another popup or sheet is up: try again on the next Home visit rather than
    // stacking on top of it.
    if (presentedCount() > 0) return;

    shownThisRun = true;
    await AsyncStorage.setItem(STATE_KEY, JSON.stringify({ shown: state.shown + 1, lastAt: Date.now() })).catch(() => {});
    captureEvent('home_notif_prompt_shown', { attempt: state.shown + 1 });

    const c = copy();
    showStatusPopup({
      variant: 'info',
      title: c.title,
      message: c.body,
      confirmText: c.allow,
      cancelText: c.later,
      onConfirm: () => {
        captureEvent('home_notif_prompt_allow', { attempt: state.shown + 1 });
        // Raises the OS dialog, records the answer, and fetches + saves the token
        // the moment it is granted (utils/PushNotification.js).
        requestUserPermission().catch(() => {});
      },
      onCancel: () => { captureEvent('home_notif_prompt_later', { attempt: state.shown + 1 }); },
    });
  } catch (_) {
    // A permission nudge must never break Home.
  }
}

/**
 * Owner's decision 2026-12-14: ask for notifications the moment the customer taps
 * Continue after typing their number (Login screen and the sign-up popup). Until now
 * nothing asked new customers at all in instant free-call mode, and 535 sign-ups in a
 * week ended up with notifications off without ever seeing the dialog.
 *
 * Not awaited by callers: the OTP is requested at the same time, so the dialog never
 * delays the SMS. Asked once only: a second ask after a "Don't allow" is the last one
 * Android allows, so a retry of Continue must not spend it.
 */
export async function askNotificationsOnContinue(source) {
  try {
    if (Platform.OS === 'android' && Platform.Version < 33) return; // no runtime permission
    if (Platform.OS === 'android') {
      if (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) return;
    } else {
      const st = await messaging().hasPermission();
      if (st !== messaging.AuthorizationStatus.NOT_DETERMINED) return;
    }
    if (await AsyncStorage.getItem(ASKED_KEY)) return;
    captureEvent('login_notif_prompt_shown', { source });
    await requestUserPermission();
  } catch (_) { /* never block sign-in */ }
}
