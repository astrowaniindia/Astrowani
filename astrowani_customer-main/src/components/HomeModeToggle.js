// The switch at the very top of Home: "Astrologers" | "Book a Pandit".
//
// Home stays one screen with one header and one tab bar; this only swaps what is
// drawn below the switch. The choice is remembered, so somebody who came for a puja
// lands back on the puja side next time.
import React, { useContext } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { COLORS } from '../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../utils/Scaling';
import { LanguageContext } from '../context/LanguageContext';

export const HOME_MODE_KEY = 'homeMode';
export const HOME_MODES = ['astrologers', 'puja'];

export async function loadHomeMode() {
  try {
    const v = await AsyncStorage.getItem(HOME_MODE_KEY);
    return HOME_MODES.includes(v) ? v : 'astrologers';
  } catch (_) {
    return 'astrologers';
  }
}

export function saveHomeMode(mode) {
  AsyncStorage.setItem(HOME_MODE_KEY, mode).catch(() => {});
}

const HomeModeToggle = ({ mode, onChange }) => {
  const { t } = useContext(LanguageContext);
  const options = [
    { key: 'astrologers', icon: 'auto-awesome', label: t('puja.toggleAstrologers') },
    { key: 'puja', icon: 'local-fire-department', label: t('puja.toggleBookPandit') },
  ];
  return (
    <View style={styles.wrap}>
      <View style={styles.track} accessibilityRole="tablist">
        {options.map((o) => {
          const on = mode === o.key;
          return (
            <TouchableOpacity
              key={o.key}
              activeOpacity={0.85}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => { if (!on) onChange(o.key); }}
              style={[styles.option, on && styles.optionOn]}>
              <Icon name={o.icon} size={moderateScale(16)} color={on ? COLORS.AstroMaroon : '#f4d8bc'} />
              <Text style={[styles.label, on && styles.labelOn]} numberOfLines={1}>{o.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: COLORS.AstroMaroon,
    paddingHorizontal: scale(15),
    paddingTop: verticalScale(10),
  },
  track: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: moderateScale(24),
    padding: scale(3),
    borderWidth: 1,
    borderColor: 'rgba(244,216,188,0.35)',
  },
  option: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: verticalScale(8),
    borderRadius: moderateScale(21),
  },
  optionOn: { backgroundColor: COLORS.AstroSoftOrange },
  label: {
    marginLeft: scale(6),
    fontSize: moderateScale(13.5),
    fontFamily: 'Lato-Bold',
    color: '#f4d8bc',
  },
  labelOn: { color: COLORS.AstroMaroon },
});

export default HomeModeToggle;
