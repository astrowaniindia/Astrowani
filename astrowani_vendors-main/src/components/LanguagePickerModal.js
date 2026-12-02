// Language picker for the astrologer app: English, Hindi and the four South Indian
// languages, each shown in its own script so a reader who cannot read the current UI
// language can still find theirs. Opened by the floating LanguageToggle (screens with
// no CustomHeader); the drawer and CustomHeader render their own lists from the same
// LANGUAGES table.
//
// Selection is stored by LanguageContext.changeLanguage (AsyncStorage
// 'vendorAppLanguage'), so there is nothing to persist here.
import React, { useContext } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { LANGUAGES, LanguageContext } from '../context/LanguageContext';
import { COLORS } from '../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../utils/Scaling';
import { captureEvent } from '../utils/Analytics';

export default function LanguagePickerModal({ visible, onClose, source = 'unknown' }) {
  const { language, changeLanguage, t } = useContext(LanguageContext);

  const pick = (id) => {
    if (id !== language) {
      // The customer app logs the same event name from its picker.
      // (Floating pill on Login / VerifyOtp / GoLive, which have no CustomHeader.)
      captureEvent('language_toggled', { from: language, to: id, screen: source });
      changeLanguage(id);
    }
    onClose?.();
  };

  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => {}}>
          <View style={styles.headerRow}>
            <Ionicons name="language" size={moderateScale(20)} color={COLORS.AstroMaroon} />
            <Text style={styles.title}>{t('drawer.language')}</Text>
          </View>
          <ScrollView bounces={false}>
            {LANGUAGES.map((l) => {
              const active = l.id === language;
              return (
                <TouchableOpacity
                  key={l.id}
                  style={[styles.row, active && styles.rowActive]}
                  onPress={() => pick(l.id)}
                  activeOpacity={0.75}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={l.id === 'English' ? 'English' : `${l.native} (${l.id})`}>
                  <View style={[styles.radio, active && styles.radioActive]}>
                    {active && <View style={styles.radioDot} />}
                  </View>
                  <Text style={[styles.native, active && styles.nativeActive]}>{l.native}</Text>
                  {l.id !== 'English' && <Text style={styles.english}>{l.id}</Text>}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    paddingHorizontal: scale(28),
  },
  card: {
    backgroundColor: '#fff',
    borderRadius: moderateScale(16),
    paddingVertical: verticalScale(14),
    paddingHorizontal: scale(14),
    maxHeight: '80%',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: scale(8),
    marginBottom: verticalScale(8),
    paddingHorizontal: scale(4),
  },
  title: {
    fontSize: moderateScale(16),
    color: COLORS.AstroMaroon,
    fontWeight: '700',
    flexShrink: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: verticalScale(11),
    paddingHorizontal: scale(10),
    borderRadius: moderateScale(10),
    marginTop: verticalScale(4),
    borderWidth: 1,
    borderColor: '#eee',
  },
  rowActive: {
    borderColor: COLORS.AstroMaroon,
    backgroundColor: 'rgba(89,42,25,0.06)',
  },
  radio: {
    width: moderateScale(18),
    height: moderateScale(18),
    borderRadius: moderateScale(9),
    borderWidth: 2,
    borderColor: '#bbb',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: scale(12),
  },
  radioActive: { borderColor: COLORS.AstroMaroon },
  radioDot: {
    width: moderateScale(8),
    height: moderateScale(8),
    borderRadius: moderateScale(4),
    backgroundColor: COLORS.AstroMaroon,
  },
  // No custom fontFamily: the bundled Lato/Poppins carry no Tamil, Telugu, Kannada
  // or Malayalam glyphs, so the system font renders each script.
  native: {
    flex: 1,
    fontSize: moderateScale(16),
    color: '#222',
  },
  nativeActive: { color: COLORS.AstroMaroon, fontWeight: '700' },
  english: {
    fontSize: moderateScale(12),
    color: '#888',
    marginLeft: scale(8),
  },
});
