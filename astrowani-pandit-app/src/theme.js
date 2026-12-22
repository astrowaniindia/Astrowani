// Colours and spacing.
//
// On iPhone every colour is an iOS SYSTEM colour (PlatformColor), so light and dark
// mode, Increase Contrast and the user's accessibility settings are handled by
// iOS itself, the way Apple's own apps do it. Only the brand accent (saffron) is
// ours, and it is a dynamic colour with a lighter shade in dark mode.
// Android (not shipped, but Expo can run it) gets plain light colours.

import { Platform, PlatformColor, DynamicColorIOS } from 'react-native';

const ios = Platform.OS === 'ios';
const sys = (name, fallback) => (ios ? PlatformColor(name) : fallback);

export const color = {
  bg: sys('systemGroupedBackground', '#F2F2F7'),
  card: sys('secondarySystemGroupedBackground', '#FFFFFF'),
  fill: sys('tertiarySystemFill', '#EEEEF0'),
  text: sys('label', '#000000'),
  text2: sys('secondaryLabel', '#3C3C4399'),
  text3: sys('tertiaryLabel', '#3C3C434D'),
  line: sys('separator', '#C6C6C8'),
  green: sys('systemGreen', '#34C759'),
  red: sys('systemRed', '#FF3B30'),
  blue: sys('systemBlue', '#007AFF'),
  orange: sys('systemOrange', '#FF9500'),
  gray: sys('systemGray', '#8E8E93'),
  accent: ios ? DynamicColorIOS({ light: '#C2410C', dark: '#FB923C' }) : '#C2410C',
  accentSoft: ios ? DynamicColorIOS({ light: '#FFF1E6', dark: '#3A2416' }) : '#FFF1E6',
  onAccent: '#FFFFFF',
};

// Apple's spacing rhythm: 16 pt margins, 10 pt grouped-cell corners.
export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32 };
export const radius = { cell: 10, card: 14, pill: 999 };

// iOS text styles (San Francisco is the system font, used by default). Sizes are the
// "Large" Dynamic Type defaults; React Native scales them with the user's setting.
export const type = {
  largeTitle: { fontSize: 34, fontWeight: '700' },
  title1: { fontSize: 28, fontWeight: '700' },
  title2: { fontSize: 22, fontWeight: '700' },
  title3: { fontSize: 20, fontWeight: '600' },
  headline: { fontSize: 17, fontWeight: '600' },
  body: { fontSize: 17 },
  callout: { fontSize: 16 },
  subhead: { fontSize: 15 },
  footnote: { fontSize: 13 },
  caption: { fontSize: 12 },
};
