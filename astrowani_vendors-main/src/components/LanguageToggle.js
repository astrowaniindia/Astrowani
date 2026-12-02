// Small floating language button for screens that don't have CustomHeader (pre-login:
// Login, VerifyOtp; and full-screen surfaces: GoLiveScreen). With six languages a
// two-way flip no longer works, so tapping opens LanguagePickerModal; the pill shows
// the current language's short label (EN, हिं, த, తె, ಕ, മ).
import React, { useContext, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { LanguageContext, shortLabelFor } from '../context/LanguageContext';
import LanguagePickerModal from './LanguagePickerModal';
import { COLORS } from '../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../utils/Scaling';

export default function LanguageToggle({ style, dark = false }) {
  const { language, t } = useContext(LanguageContext);
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);

  return (
    <>
      <TouchableOpacity
        style={[
          styles.btn,
          dark ? styles.btnDark : styles.btnLight,
          { top: insets.top + verticalScale(10) },
          style,
        ]}
        activeOpacity={0.8}
        accessibilityLabel={t('drawer.language')}
        onPress={() => setOpen(true)}>
        <MaterialCommunityIcons name="translate" size={16} color={dark ? '#fff' : COLORS.AstroMaroon} />
        <Text style={[styles.text, dark && styles.textDark]}>{shortLabelFor(language)}</Text>
      </TouchableOpacity>
      <LanguagePickerModal visible={open} onClose={() => setOpen(false)} source="floating_toggle" />
    </>
  );
}

const styles = StyleSheet.create({
  btn: {
    position: 'absolute',
    right: scale(16),
    flexDirection: 'row',
    alignItems: 'center',
    gap: scale(5),
    paddingHorizontal: scale(10),
    paddingVertical: verticalScale(6),
    borderRadius: moderateScale(16),
    zIndex: 20,
    elevation: 6,
  },
  btnLight: {
    backgroundColor: 'rgba(255,255,255,0.9)',
  },
  btnDark: {
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  text: {
    fontSize: moderateScale(12),
    fontWeight: '700',
    color: COLORS.AstroMaroon,
  },
  textDark: {
    color: '#fff',
  },
});
