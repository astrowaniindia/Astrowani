// Asking customers to allow notifications. THE OWNER'S PLAN (2026-12-15), in order:
//   1. Number screen, on Continue: Android's own dialog.            askNotificationsOnContinue
//   2. Free call tap, together with the microphone: Android's dialog
//      again, on every free-call attempt while still off.           askNotificationsWithMic
//   3. Home, on every relaunch of the app while still off: our popup,
//      whose button raises Android's dialog or, once Android has
//      stopped showing it, opens the app's settings page.          maybeAskForNotificationsOnHome
// It never gives up while notifications are off. The only stop is the customer
// turning them on.
//
// THE ANDROID LIMIT this is built around: Android 13+ shows its own dialog at most
// twice per app. After a second "Don't allow" PermissionsAndroid.request() resolves
// NEVER_ASK_AGAIN at once with nothing on screen. Steps 1 and 2 therefore use the
// dialog while it still exists (a blocked request is silent and harmless), and step 3
// is the only one that can still help after that, by opening Settings.
//
// Android only (owner: nothing ships to iPhone unless named). Android 12 and below has
// no runtime dialog; notifications there are on unless switched off in Settings, which
// only step 3 can address.

import { Linking, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import messaging from '@react-native-firebase/messaging';
import { showStatusPopup } from '../components/StatusPopup';
import { requestUserPermission } from './PushNotification';
import { syncNotificationDevice } from './notificationDevice';
import { getCurrentLanguage, localeFor } from '../context/LanguageContext';
import { captureEvent } from './Analytics';
import { presentedCount } from './modalPresentation';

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

// Once per app run (a relaunch starts a new run). Set by ANY ask, so the first visit
// after a sign-up that just asked on Continue is not asked a second time on Home.
let askedThisRun = false;

const onAndroid = () => Platform.OS === 'android';
const hasRuntimeDialog = () => onAndroid() && Platform.Version >= 33;

/** Notifications already allowed? Never prompts, never throws. */
async function notificationsOn() {
  try {
    if (hasRuntimeDialog()) {
      return await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    }
    const auth = await messaging().hasPermission();
    return auth === messaging.AuthorizationStatus.AUTHORIZED || auth === messaging.AuthorizationStatus.PROVISIONAL;
  } catch (_) {
    return true; // unknown: do not nag
  }
}

/** Raise Android's dialog. Resolves 'granted' | 'denied' | 'blocked' (no dialog shown). */
async function raiseDialog() {
  let result = null;
  try {
    result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  } catch (_) { return 'denied'; }
  if (result === PermissionsAndroid.RESULTS.GRANTED) {
    // Records the answer and fetches + saves the push token.
    requestUserPermission().catch(() => {});
    return 'granted';
  }
  syncNotificationDevice({ force: true, asked: true }).catch(() => {});
  return result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ? 'blocked' : 'denied';
}

/** Step 1: number screen, Continue. Not awaited by callers, so the OTP is never delayed. */
export async function askNotificationsOnContinue(source) {
  try {
    if (!hasRuntimeDialog() || (await notificationsOn())) return;
    askedThisRun = true;
    captureEvent('login_notif_prompt_shown', { source });
    const answer = await raiseDialog();
    captureEvent('notif_ask_answer', { step: 'continue', source, answer });
  } catch (_) { /* never block sign-in */ }
}

/**
 * Step 2: free call, right after the microphone. AWAITED by the caller so the two
 * dialogs never overlap the astrologer's phone ringing. Never refuses the call: a
 * "Don't allow" here changes nothing about the free call.
 */
export async function askNotificationsWithMic(source) {
  try {
    if (!hasRuntimeDialog() || (await notificationsOn())) return;
    askedThisRun = true;
    const answer = await raiseDialog();
    captureEvent('notif_ask_answer', { step: 'free_call', source, answer });
  } catch (_) { /* never block a call */ }
}

async function onHomeAllow() {
  captureEvent('home_notif_prompt_allow', {});
  if (hasRuntimeDialog()) {
    const answer = await raiseDialog();
    captureEvent('notif_ask_answer', { step: 'home', answer });
    // Android no longer shows its dialog: Settings is the only way left.
    if (answer === 'blocked') { try { await Linking.openSettings(); } catch (_) { /* nothing more */ } }
    return;
  }
  // Android 12 and below: off means switched off in Settings.
  try { await Linking.openSettings(); } catch (_) { /* nothing more */ }
}

/** Step 3: call when Home comes into view. Fire and forget; never throws. */
export async function maybeAskForNotificationsOnHome() {
  try {
    if (!onAndroid() || askedThisRun) return;
    if (!(await AsyncStorage.getItem('token'))) return;
    if (await notificationsOn()) return;
    // Another popup or sheet is up: the next Home visit in this run tries again.
    if (presentedCount() > 0) return;

    askedThisRun = true;
    captureEvent('home_notif_prompt_shown', {});
    const c = copy();
    showStatusPopup({
      variant: 'info',
      title: c.title,
      message: c.body,
      confirmText: c.allow,
      cancelText: c.later,
      onConfirm: () => { onHomeAllow().catch(() => {}); },
      onCancel: () => { captureEvent('home_notif_prompt_later', {}); },
    });
  } catch (_) {
    // A permission nudge must never break Home.
  }
}
