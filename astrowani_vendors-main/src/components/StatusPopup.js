// Themed, app-wide status popup (replaces the default Android Alert for outcomes like
// "session ended" / "inquiry sent"). Mirrors astrowani_customer-main's StatusPopup.js so
// both apps stop showing the plain white/black system Alert for these. Imperative API so
// any screen can show it without wiring local state:
//
//   import { showStatusPopup } from '../components/StatusPopup';
//   showStatusPopup({ variant: 'success', title: 'Success', message: '…' });
//
// Also supports a two-button confirm by passing onConfirm — a single onPress button is
// shown otherwise:
//
//   showStatusPopup({
//     variant: 'info', title: 'End Call', message: 'Are you sure?',
//     confirmText: 'End', cancelText: 'Cancel', onConfirm: () => { … },
//   });
//
// Mount <StatusPopupHost /> ONCE near the navigation root.
import React, { useEffect, useState, useRef } from 'react';
import { Modal, View, Text, TouchableOpacity, StyleSheet, Animated, Easing } from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../Theme/Colors';

import { translate } from '../context/LanguageContext';
let listener = null;
export const showStatusPopup = (opts) => {
  if (listener) listener(opts || {});
};

const VARIANTS = {
  missed: { icon: 'phone-missed', color: '#C0392B', tint: 'rgba(192,57,43,0.12)' },
  busy:   { icon: 'schedule',     color: COLORS.AstroGold, tint: 'rgba(255,215,0,0.15)' },
  info:   { icon: 'info-outline', color: COLORS.AstroMaroon, tint: 'rgba(89,42,25,0.12)' },
  success:{ icon: 'check-circle', color: '#1a8f4c', tint: 'rgba(26,143,76,0.12)' },
  error:  { icon: 'error-outline', color: '#C0392B', tint: 'rgba(192,57,43,0.12)' },
};

export function StatusPopupHost() {
  const [state, setState] = useState(null);
  const scaleAnim = useRef(new Animated.Value(0.9)).current;

  useEffect(() => {
    listener = (opts) => {
      setState({
        title: opts.title || translate('popup.notice'),
        message: opts.message || '',
        variant: opts.variant || 'info',
        buttonText: opts.buttonText || translate('common.ok'),
        onConfirm: typeof opts.onConfirm === 'function' ? opts.onConfirm : null,
        onCancel: typeof opts.onCancel === 'function' ? opts.onCancel : null,
        confirmText: opts.confirmText || translate('common.ok'),
        cancelText: opts.cancelText || translate('common.cancel'),
        onClose: typeof opts.onClose === 'function' ? opts.onClose : null,
      });
    };
    return () => { listener = null; };
  }, []);

  useEffect(() => {
    if (state) {
      scaleAnim.setValue(0.9);
      Animated.timing(scaleAnim, {
        toValue: 1, duration: 180, easing: Easing.out(Easing.ease), useNativeDriver: true,
      }).start();
    }
  }, [state]);

  if (!state) return null;
  const v = VARIANTS[state.variant] || VARIANTS.info;
  const isConfirm = !!state.onConfirm;
  const stacked =
    isConfirm &&
    Math.max(String(state.confirmText || '').length, String(state.cancelText || '').length) > 12;

  const close = () => {
    const { onClose } = state;
    setState(null);
    onClose?.();
  };
  const handleConfirm = () => {
    const { onConfirm } = state;
    setState(null);
    onConfirm?.();
  };
  const handleCancel = () => {
    const { onCancel } = state;
    setState(null);
    onCancel?.();
  };

  return (
    <Modal transparent visible animationType="fade" onRequestClose={isConfirm ? handleCancel : close}>
      <View style={styles.overlay}>
        <Animated.View style={[styles.card, { transform: [{ scale: scaleAnim }] }]}>
          <View style={[styles.iconCircle, { backgroundColor: v.tint }]}>
            <MaterialIcons name={v.icon} size={34} color={v.color} />
          </View>
          <Text style={styles.title}>{state.title}</Text>
          <Text style={styles.message}>{state.message}</Text>
          {isConfirm ? (
            // Side by side only while both labels are short. A long label (most of the
            // South Indian translations) wraps inside half a card and the button grows
            // lopsided, so then they stack: the main action on top, full width.
            stacked ? (
              <View style={styles.buttonColumn}>
                <TouchableOpacity style={styles.button} activeOpacity={0.85} onPress={handleConfirm}>
                  <Text style={styles.buttonText}>{state.confirmText}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.button, styles.cancelButtonStacked]} activeOpacity={0.85} onPress={handleCancel}>
                  <Text style={[styles.buttonText, styles.cancelButtonText]}>{state.cancelText}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.buttonRow}>
                <TouchableOpacity style={[styles.button, styles.cancelButton]} activeOpacity={0.85} onPress={handleCancel}>
                  <Text style={[styles.buttonText, styles.cancelButtonText]} numberOfLines={1} adjustsFontSizeToFit>{state.cancelText}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.button, styles.confirmButton]} activeOpacity={0.85} onPress={handleConfirm}>
                  <Text style={styles.buttonText} numberOfLines={1} adjustsFontSizeToFit>{state.confirmText}</Text>
                </TouchableOpacity>
              </View>
            )
          ) : (
            <TouchableOpacity style={styles.button} activeOpacity={0.85} onPress={close}>
              <Text style={styles.buttonText}>{state.buttonText}</Text>
            </TouchableOpacity>
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 30,
  },
  card: {
    width: '100%',
    backgroundColor: '#fff',
    borderRadius: 20,
    paddingVertical: 24,
    paddingHorizontal: 22,
    alignItems: 'center',
    elevation: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
  },
  iconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: {
    fontSize: 18,
    fontWeight: 'bold',
    color: COLORS.AstroMaroon,
    marginBottom: 6,
    textAlign: 'center',
  },
  message: {
    fontSize: 14,
    color: '#555',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 20,
  },
  button: {
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: 25,
    paddingVertical: 12,
    paddingHorizontal: 14,
    minHeight: 46,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 15,
    textAlign: 'center',
  },
  buttonColumn: {
    width: '100%',
  },
  cancelButtonStacked: {
    marginTop: 10,
    backgroundColor: '#f1f1f1',
  },
  buttonRow: {
    flexDirection: 'row',
    width: '100%',
  },
  confirmButton: {
    flex: 1,
    marginLeft: 6,
  },
  cancelButton: {
    flex: 1,
    marginRight: 6,
    backgroundColor: '#f1f1f1',
  },
  cancelButtonText: {
    color: '#666',
  },
});

export default StatusPopupHost;
