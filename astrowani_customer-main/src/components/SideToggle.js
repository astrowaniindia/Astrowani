// "Astrology | Pujas": the switch in the Home top bar, where "Astrowani" used to be.
// Same shape as the website's side toggle (style.css .side-toggle): a translucent pill
// on the maroon bar, the chosen side lit in gold with maroon text.
import React, { useContext } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { moderateScale, scale, verticalScale } from '../utils/Scaling';
import { COLORS } from '../Theme/Colors';
import { LanguageContext } from '../context/LanguageContext';
import { useHomeMode, setHomeMode } from '../utils/homeMode';
import { captureEvent } from '../utils/Analytics';

export const GOLD = '#f2c46d';

const SideToggle = () => {
  const { t } = useContext(LanguageContext);
  const mode = useHomeMode();
  const options = [
    { key: 'astrologers', label: t('side.astrology') },
    { key: 'puja', label: t('side.pujas') },
  ];
  return (
    <View style={styles.track} accessibilityRole="tablist">
      {options.map((o) => {
        const on = mode === o.key;
        return (
          <TouchableOpacity
            key={o.key}
            style={[styles.seg, on && styles.segOn]}
            activeOpacity={0.85}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => {
              if (on) return;
              captureEvent('home_mode_switch', { mode: o.key, surface: 'header' });
              setHomeMode(o.key);
            }}>
            <Text style={[styles.txt, on && styles.txtOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
              {o.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    flexShrink: 1,
    marginLeft: scale(10),
    padding: moderateScale(3),
    borderRadius: moderateScale(20),
    backgroundColor: 'rgba(255,244,230,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,244,230,0.22)',
  },
  seg: {
    flexShrink: 1,
    paddingHorizontal: scale(11),
    paddingVertical: verticalScale(5),
    borderRadius: moderateScale(17),
  },
  segOn: { backgroundColor: GOLD },
  txt: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5) },
  txtOn: { color: COLORS.AstroMaroon },
});

export default SideToggle;
