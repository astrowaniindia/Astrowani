// "Astrology | Pujas": the switch in the Home top bar, where "Astrowani" used to be.
// Same shape as the website's side toggle (style.css .side-toggle): a translucent pill
// on the maroon bar, the chosen side lit in gold with maroon text.
//
// A one-time tip teaches the switch, once on EACH side (owner, 2026-12-14): on the
// Astrology side it points at "Pujas", on the Pujas side at "Astrology". The tip rings
// the switch and shows a short bubble under it; tapping the ringed switch (or the
// button) flips the side and closes the tip, "Got it" just closes it. Each side's tip is
// remembered on its own (AsyncStorage), and it waits while Home has its own popup open
// (homeMode.js).
import React, { useContext, useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, useWindowDimensions } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { moderateScale, scale, verticalScale } from '../utils/Scaling';
import { COLORS } from '../Theme/Colors';
import { LanguageContext } from '../context/LanguageContext';
import { useHomeMode, setHomeMode, useSideTipBlocked } from '../utils/homeMode';
import { captureEvent } from '../utils/Analytics';

export const GOLD = '#f2c46d';

const TIP_KEY = { astrologers: 'sideTipSeen_astrology', puja: 'sideTipSeen_puja' };
const OTHER = { astrologers: 'puja', puja: 'astrologers' };

const SideToggle = () => {
  const { t } = useContext(LanguageContext);
  const mode = useHomeMode();
  const blocked = useSideTipBlocked();
  const trackRef = useRef(null);
  const [tip, setTip] = useState(null); // { mode, x, y, w, h }
  const { width: screenW } = useWindowDimensions();

  const options = [
    { key: 'astrologers', label: t('side.astrology') },
    { key: 'puja', label: t('side.pujas') },
  ];

  const choose = (key, surface) => {
    if (key === mode) return;
    captureEvent('home_mode_switch', { mode: key, surface });
    setHomeMode(key);
  };

  // Show this side's tip once, a moment after the side is on screen.
  useEffect(() => {
    if (blocked) return undefined;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        if (await AsyncStorage.getItem(TIP_KEY[mode])) return;
      } catch (_) {
        return;
      }
      if (!alive || !trackRef.current) return;
      trackRef.current.measureInWindow((x, y, w, h) => {
        if (alive && w > 0) {
          setTip({ mode, x, y, w, h });
          captureEvent('side_tip_shown', { mode });
        }
      });
    }, 1200);
    return () => { alive = false; clearTimeout(timer); };
  }, [mode, blocked]);

  const closeTip = (switched) => {
    if (!tip) return;
    AsyncStorage.setItem(TIP_KEY[tip.mode], '1').catch(() => {});
    captureEvent('side_tip_closed', { mode: tip.mode, switched: !!switched });
    setTip(null);
  };
  const goOther = () => {
    if (!tip) return;
    choose(OTHER[tip.mode], 'side_tip');
    closeTip(true);
  };

  const pad = scale(6);
  const bubbleW = Math.min(screenW - scale(32), scale(300));
  const bubbleLeft = tip ? Math.max(scale(16), Math.min(tip.x + tip.w / 2 - bubbleW / 2, screenW - bubbleW - scale(16))) : 0;
  const arrowLeft = tip ? tip.x + tip.w / 2 - bubbleLeft - scale(9) : 0;
  const toPujas = tip && tip.mode === 'astrologers';

  return (
    <>
      <View ref={trackRef} collapsable={false} style={styles.track} accessibilityRole="tablist">
        {options.map((o) => {
          const on = mode === o.key;
          return (
            <TouchableOpacity
              key={o.key}
              style={[styles.seg, on && styles.segOn]}
              activeOpacity={0.85}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => choose(o.key, 'header')}>
              <Text style={[styles.txt, on && styles.txtOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                {o.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <Modal visible={!!tip} transparent animationType="fade" onRequestClose={() => closeTip(false)}>
        {tip ? (
          <View style={styles.backdrop}>
            {/* A lit copy of the switch over the real one, ringed in gold. */}
            <TouchableOpacity
              activeOpacity={0.9}
              style={[styles.ring, { left: tip.x - pad, top: tip.y - pad, width: tip.w + pad * 2, height: tip.h + pad * 2 }]}
              onPress={goOther}
              accessibilityLabel={toPujas ? t('side.pujas') : t('side.astrology')}>
              <View style={[styles.track, styles.trackCopy]}>
                {options.map((o) => (
                  <View key={o.key} style={[styles.seg, styles.segCopy, tip.mode === o.key && styles.segOn]}>
                    <Text style={[styles.txt, tip.mode === o.key && styles.txtOn]} numberOfLines={1}>{o.label}</Text>
                  </View>
                ))}
              </View>
            </TouchableOpacity>
            <View style={[styles.bubble, { top: tip.y + tip.h + pad + verticalScale(14), left: bubbleLeft, width: bubbleW }]}>
              <View style={[styles.arrow, { left: arrowLeft }]} />
              <Text style={styles.tipTitle}>{toPujas ? t('tour.pujasTitle') : t('tour.astroTitle')}</Text>
              <Text style={styles.tipBody}>{toPujas ? t('tour.pujasBody') : t('tour.astroBody')}</Text>
              <View style={styles.tipActions}>
                <TouchableOpacity onPress={() => closeTip(false)} hitSlop={8}>
                  <Text style={styles.tipLater}>{t('tour.gotIt')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.tipGo} onPress={goOther}>
                  <Text style={styles.tipGoTxt}>{toPujas ? t('tour.showPujas') : t('tour.showAstrology')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        ) : null}
      </Modal>
    </>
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
  trackCopy: { marginLeft: 0, backgroundColor: COLORS.AstroMaroon, alignItems: 'center' },
  seg: {
    flexShrink: 1,
    paddingHorizontal: scale(11),
    paddingVertical: verticalScale(5),
    borderRadius: moderateScale(17),
  },
  segCopy: { flexShrink: 0 },
  segOn: { backgroundColor: GOLD },
  txt: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(12.5) },
  txtOn: { color: COLORS.AstroMaroon },

  backdrop: { flex: 1, backgroundColor: 'rgba(20,8,4,0.62)' },
  ring: {
    position: 'absolute', borderRadius: moderateScale(26), borderWidth: 2, borderColor: GOLD,
    alignItems: 'center', justifyContent: 'center',
  },
  bubble: { position: 'absolute', backgroundColor: '#fff8ee', borderRadius: moderateScale(16), padding: scale(16) },
  arrow: {
    position: 'absolute', top: -scale(8), width: scale(18), height: scale(18), backgroundColor: '#fff8ee',
    transform: [{ rotate: '45deg' }],
  },
  tipTitle: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(16.5) },
  tipBody: { marginTop: verticalScale(4), color: '#4a3429', fontFamily: 'Lato-Regular', fontSize: moderateScale(14), lineHeight: moderateScale(20) },
  tipActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', marginTop: verticalScale(14) },
  tipLater: { color: '#6b5a52', fontFamily: 'Lato-Bold', fontSize: moderateScale(14), marginRight: scale(18) },
  tipGo: { backgroundColor: COLORS.AstroMaroon, borderRadius: moderateScale(20), paddingHorizontal: scale(16), paddingVertical: verticalScale(8) },
  tipGoTxt: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
});

export default SideToggle;
