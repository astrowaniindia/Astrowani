// Masks the whole screen in PostHog session recordings while a private screen is showing.
//
// Recordings show screen text (Analytics.js), so screens holding personal data must be
// hidden: login/OTP, birth details, chats, orders and addresses, support, video calls,
// and every paid astro-service screen. Masking is decided here from the focused route
// rather than inside each screen, so a new private screen only needs its name below,
// and a new astro-service screen is caught by PRIVATE_PATTERN without any change.
//
// Fails CLOSED: until the navigator reports a route, everything is masked. It masks the
// moment a private screen is focused but unmasks only after UNMASK_DELAY_MS, because a
// private screen is still sliding off-screen when the next route is already focused.
//
// Pop-ups (RN Modal) render in their own window, outside this view, so private pop-ups
// wrap their own content in PostHogMaskView instead.
import React, { useEffect, useRef, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { navigationRef } from '../utils/NavigationService';

const PRIVATE_ROUTES = new Set([
  'Login', 'Register', 'SignupName', 'CompleteBirthDetails',
  'VerifyOtp', 'OtpScreen', 'EmailOtpScreen',
  'UserProfileScreen', 'UserProfileStack', 'MessageScreen',
  'ChatSessionScreen', 'ChatHistory', 'ChatHistoryThread', 'History',
  'SessionStack', 'SessionScreen', 'VoiceNotes',
  'SupportChat', 'SupportScreen',
  'FreeBotChatScreen', 'LalKitabAssistantScreen',
  'MyOrders', 'Addresses', 'AddressForm', 'Payment', 'OrderSuccess',
  'VideoCallScreen',
]);

// Paid astro services (Kundli, Matching, Dasha, Dosh, Numerology, Lal Kitab, KP, charts,
// PDF reports) collect and then print back the customer's birth details.
const PRIVATE_PATTERN = /Input|Kundal|Kundli|Matching|Dasha|Dosh|Numerology|LalKitab|KPAstrology|Chart|Report|Result/;

const UNMASK_DELAY_MS = 700;

export function isPrivateRoute(name) {
  if (!name) return true;
  return PRIVATE_ROUTES.has(name) || PRIVATE_PATTERN.test(name);
}

function focusedRouteName() {
  try {
    if (!navigationRef.isReady()) return null;
    return navigationRef.getCurrentRoute()?.name || null;
  } catch (_) {
    return null;
  }
}

export default function ReplayPrivacyGate({ children }) {
  const [masked, setMasked] = useState(true);
  const unmaskTimer = useRef(null);

  useEffect(() => {
    const apply = () => {
      if (isPrivateRoute(focusedRouteName())) {
        clearTimeout(unmaskTimer.current);
        unmaskTimer.current = null;
        setMasked(true);
      } else if (!unmaskTimer.current) {
        unmaskTimer.current = setTimeout(() => {
          unmaskTimer.current = null;
          if (!isPrivateRoute(focusedRouteName())) setMasked(false);
        }, UNMASK_DELAY_MS);
      }
    };
    const unsubscribe = navigationRef.addListener('state', apply);
    // The initial route emits no 'state' event; poll until the navigator is ready.
    const readyPoll = setInterval(() => {
      if (navigationRef.isReady()) {
        clearInterval(readyPoll);
        apply();
      }
    }, 250);
    return () => {
      unsubscribe && unsubscribe();
      clearInterval(readyPoll);
      clearTimeout(unmaskTimer.current);
    };
  }, []);

  // Same mechanism as PostHogMaskView: the label is matched by the native recorder, and
  // importantForAccessibility "no" keeps screen readers on the children, not the label.
  return (
    <View
      style={styles.fill}
      collapsable={false}
      importantForAccessibility="no"
      accessibilityLabel={masked ? 'ph-no-capture' : undefined}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
