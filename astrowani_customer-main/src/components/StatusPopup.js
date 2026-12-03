// Themed, app-wide status popup (replaces the default Android Alert for
// call/chat outcomes like "missed" / "busy"). Imperative API so any screen or
// hook can show it without wiring local state:
//
//   import { showStatusPopup } from '../../components/StatusPopup';
//   showStatusPopup({ variant: 'missed', title: 'Not Answered', message: '…' });
//
// Also supports a two-button confirm (e.g. "pay to send this gift" / "end this
// call?") by passing onConfirm — a single onPress button is shown otherwise,
// exactly as before:
//
//   showStatusPopup({
//     variant: 'confirmPay', title: 'Confirm', message: '…',
//     confirmText: 'Pay ₹25', cancelText: 'Cancel', onConfirm: () => { … },
//   });
//
// And a three-button stacked layout (e.g. "insufficient balance — recharge, or
// refer a friend instead?") by additionally passing onExtra/extraText:
//
//   showStatusPopup({
//     variant: 'insufficient', title: 'Insufficient Balance', message: '…',
//     confirmText: 'Recharge', onConfirm: () => { … },
//     extraText: 'Invite a friend', extraSubtitle: 'Earn ₹50 for every friend you bring',
//     extraIcon: 'card-giftcard',
//     onExtra: () => { … },
//     cancelText: 'Cancel', onCancel: () => { … },
//   });
//
// Mount <StatusPopupHost /> ONCE near the navigation root.
import React, { useEffect, useState, useRef } from 'react';
import { Modal, View, Text, TouchableOpacity, StyleSheet, Animated, Easing } from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../utils/Scaling';
import { LanguageContext } from '../context/LanguageContext';
import { captureEvent } from '../utils/Analytics';
import {useDeferredPresent, useModalPresence} from '../utils/modalPresentation';
import MascotTip from './MascotTip';

let listener = null;
// Reasons a consult never became a request row at all. These attempts leave NO trace
// in Postgres — call_requests/chat_requests are only written after these checks pass —
// so without an event here they were invisible everywhere, including the low-balance
// case, which is a direct revenue leak. Instrumented centrally on the popup rather
// than at the ~21 individual call sites, because every one of those paths ends here.
const BLOCK_REASON_BY_VARIANT = {
  busy: 'astrologer_busy',
  insufficient: 'low_balance',
  unavailable: 'service_off',
  blocked: 'blocked',
};

export const showStatusPopup = (opts) => {
  const o = opts || {};
  const reason = o.blockedReason || BLOCK_REASON_BY_VARIANT[o.variant];
  if (reason) {
    captureEvent('consult_blocked', {
      reason,
      // 'chat' | 'call' | 'video' where the caller knows it. Not every path can say
      // (some popups are shown from shared list components), hence the fallback.
      intent: o.intent || 'unknown',
      ...(o.blockedMeta || {}),
    });
  }
  if (listener) listener(o);
};

const VARIANTS = {
  missed: { icon: 'phone-missed', color: '#C0392B', tint: 'rgba(192,57,43,0.12)' },
  busy:   { icon: 'schedule',     color: COLORS.AstroGold, tint: 'rgba(212,160,23,0.15)' },
  info:   { icon: 'info-outline', color: COLORS.AstroMaroon, tint: 'rgba(107,31,42,0.12)' },
  success:{ icon: 'check-circle', color: '#1a8f4c', tint: 'rgba(26,143,76,0.12)' },
  insufficient: { icon: 'account-balance-wallet', color: COLORS.AstroMaroon, tint: 'rgba(107,31,42,0.12)' },
  confirmPay:   { icon: 'payments', color: COLORS.AstroMaroon, tint: 'rgba(107,31,42,0.12)' },
  endCall:      { icon: 'call-end', color: '#C0392B', tint: 'rgba(192,57,43,0.12)' },
  // Soft amber, not red: a failed action is something to retry, not an alarm.
  error:        { icon: 'error-outline', color: '#D9822B', tint: 'rgba(217,130,43,0.14)' },
  // A block is not a failure, so it does not get the amber error treatment: it is a
  // state the customer themselves created and can undo.
  blocked:      { icon: 'block', color: '#8c2f2f', tint: 'rgba(140,47,47,0.12)' },
  // Customer backed out of a payment. Neutral — nothing went wrong.
  cancelled:    { icon: 'cancel', color: '#7d6b64', tint: 'rgba(125,107,100,0.14)' },
  // A review that can't be posted yet.
  delivery:     { icon: 'local-shipping', color: COLORS.AstroMaroon, tint: 'rgba(107,31,42,0.12)' },
  review:       { icon: 'rate-review', color: COLORS.AstroGold, tint: 'rgba(212,160,23,0.15)' },
};

// The secondary action in the three-button layout (e.g. "Invite a friend").
// A quiet offer strip: cream card, maroon icon, title + one-line subtitle,
// chevron. One colour family on purpose, so it never competes with the primary.
function ExtraButton({ text, subtitle, icon, onPress }) {
  return (
    <TouchableOpacity style={styles.extraButton} activeOpacity={0.8} onPress={onPress}>
      {icon ? (
        <MaterialIcons name={icon} size={moderateScale(24)} color={COLORS.AstroMaroon} style={styles.extraIcon} />
      ) : null}
      <View style={styles.extraTextWrap}>
        <Text style={styles.extraText} numberOfLines={1}>{text}</Text>
        {subtitle ? <Text style={styles.extraSubtitle} numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      <MaterialIcons name="chevron-right" size={moderateScale(22)} color={COLORS.AstroMaroon} />
    </TouchableOpacity>
  );
}

export function StatusPopupHost() {
  const { t } = React.useContext(LanguageContext);
  const [state, setState] = useState(null); // { title, message, variant, buttonText }
  const scaleAnim = useRef(new Animated.Value(0.9)).current;

  useEffect(() => {
    listener = (opts) => {
      setState({
        title: opts.title || 'Notice',
        message: opts.message || '',
        variant: opts.variant || 'info',
        buttonText: opts.buttonText || t('common.ok'),
        // Two-button confirm mode — only active when the caller passes onConfirm.
        onConfirm: typeof opts.onConfirm === 'function' ? opts.onConfirm : null,
        onCancel: typeof opts.onCancel === 'function' ? opts.onCancel : null,
        confirmText: opts.confirmText || t('common.ok'),
        cancelText: opts.cancelText || t('common.cancel'),
        // Three-button stacked mode — only active when the caller ALSO passes
        // onExtra (on top of onConfirm above), e.g. "Recharge" / "Refer & Earn" / "Cancel".
        onExtra: typeof opts.onExtra === 'function' ? opts.onExtra : null,
        extraText: opts.extraText || '',
        // Optional icon (MaterialIcons name) and one-line subtitle for the extra button.
        extraIcon: opts.extraIcon || '',
        extraSubtitle: opts.extraSubtitle || '',
        onClose: typeof opts.onClose === 'function' ? opts.onClose : null,
        // Guide mascot line (utils/mascotTips.js). When set, the mascot says it in a
        // speech bubble in place of the plain icon + message.
        mascotText: opts.mascotText || '',
      });
    };
    return () => { listener = null; };
  }, [t]);

  useEffect(() => {
    if (state) {
      scaleAnim.setValue(0.9);
      Animated.timing(scaleAnim, {
        toValue: 1, duration: 180, easing: Easing.out(Easing.ease), useNativeDriver: true,
      }).start();
    }
  }, [state]);

  // Root-level popup: this component sits BELOW any screen modal, so presenting
  // while one is up is exactly the case iOS refuses — see utils/modalPresentation.
  const ready = useDeferredPresent(!!state);
  useModalPresence(ready);

  if (!state) return null;
  const v = VARIANTS[state.variant] || VARIANTS.info;
  const isConfirm = !!state.onConfirm;
  const isThreeButton = isConfirm && !!state.onExtra;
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
    close();
    onConfirm?.();
  };
  const handleCancel = () => {
    const { onCancel } = state;
    close();
    onCancel?.();
  };
  const handleExtra = () => {
    const { onExtra } = state;
    close();
    onExtra?.();
  };

  return (
    <Modal transparent visible={ready} animationType="fade" onRequestClose={isConfirm ? handleCancel : close}>
      <View style={styles.overlay}>
        <Animated.View style={[styles.card, { transform: [{ scale: scaleAnim }] }]}>
          {state.mascotText ? (
            <>
              <Text style={styles.title}>{state.title}</Text>
              <MascotTip text={state.mascotText} style={styles.mascot} />
            </>
          ) : (
            <>
              <View style={[styles.iconCircle, { backgroundColor: v.tint }]}>
                <MaterialIcons name={v.icon} size={moderateScale(34)} color={v.color} />
              </View>
              <Text style={styles.title}>{state.title}</Text>
              <Text style={styles.message}>{state.message}</Text>
            </>
          )}
          {isThreeButton ? (
            <View style={styles.stackedButtons}>
              <TouchableOpacity style={styles.button} activeOpacity={0.85} onPress={handleConfirm}>
                <Text style={styles.buttonText}>{state.confirmText}</Text>
              </TouchableOpacity>
              <ExtraButton
                text={state.extraText}
                icon={state.extraIcon}
                subtitle={state.extraSubtitle}
                onPress={handleExtra}
              />
              <TouchableOpacity style={styles.ghostButton} activeOpacity={0.7} onPress={handleCancel}>
                <Text style={styles.ghostButtonText}>{state.cancelText}</Text>
              </TouchableOpacity>
            </View>
          ) : isConfirm && stacked ? (
            // Side by side only while both labels are short. A long label (in any
            // language) wraps inside half a card and the pair goes lopsided, so then
            // they stack: the main action on top, full width.
            <View style={styles.stackedButtons}>
              <TouchableOpacity style={styles.button} activeOpacity={0.85} onPress={handleConfirm}>
                <Text style={styles.buttonText}>{state.confirmText}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.button, styles.cancelButtonStacked]} activeOpacity={0.85} onPress={handleCancel}>
                <Text style={[styles.buttonText, styles.cancelButtonText]}>{state.cancelText}</Text>
              </TouchableOpacity>
            </View>
          ) : isConfirm ? (
            <View style={styles.buttonRow}>
              <TouchableOpacity style={[styles.button, styles.cancelButton]} activeOpacity={0.85} onPress={handleCancel}>
                <Text style={[styles.buttonText, styles.cancelButtonText]} numberOfLines={1} adjustsFontSizeToFit>{state.cancelText}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.button, styles.confirmButton]} activeOpacity={0.85} onPress={handleConfirm}>
                <Text style={styles.buttonText} numberOfLines={1} adjustsFontSizeToFit>{state.confirmText}</Text>
              </TouchableOpacity>
            </View>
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
    paddingHorizontal: scale(30),
  },
  card: {
    width: '100%',
    backgroundColor: '#fff',
    borderRadius: moderateScale(20),
    paddingVertical: verticalScale(24),
    paddingHorizontal: scale(22),
    alignItems: 'center',
    elevation: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
  },
  iconCircle: {
    width: scale(64),
    height: scale(64),
    borderRadius: scale(32),
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: verticalScale(14),
  },
  title: {
    fontSize: moderateScale(18),
    fontWeight: 'bold',
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Bold',
    marginBottom: verticalScale(6),
    textAlign: 'center',
  },
  mascot: {
    alignSelf: 'stretch',
    marginTop: verticalScale(6),
    marginBottom: verticalScale(12),
  },
  message: {
    fontSize: moderateScale(14),
    color: '#555',
    fontFamily: 'Lato-Regular',
    textAlign: 'center',
    lineHeight: moderateScale(20),
    marginBottom: verticalScale(20),
  },
  button: {
    backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(25),
    paddingVertical: verticalScale(11),
    paddingHorizontal: scale(14),
    minHeight: verticalScale(44),
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: moderateScale(15),
    fontFamily: 'Lato-Bold',
    textAlign: 'center',
  },
  buttonRow: {
    flexDirection: 'row',
    width: '100%',
  },
  confirmButton: {
    flex: 1,
    marginLeft: scale(6),
  },
  cancelButton: {
    flex: 1,
    marginRight: scale(6),
    backgroundColor: '#f1f1f1',
  },
  cancelButtonText: {
    color: '#666',
  },
  stackedButtons: {
    width: '100%',
  },
  cancelButtonStacked: {
    marginTop: verticalScale(10),
    backgroundColor: '#f1f1f1',
  },
  extraButton: {
    marginTop: verticalScale(12),
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FBF3E6',
    borderRadius: moderateScale(12),
    paddingVertical: verticalScale(10),
    paddingHorizontal: scale(12),
  },
  extraIcon: {
    marginRight: scale(10),
  },
  extraTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  extraText: {
    color: COLORS.AstroMaroon,
    fontFamily: 'Lato-Bold',
    fontWeight: 'bold',
    fontSize: moderateScale(15),
  },
  extraSubtitle: {
    color: '#8A6A55',
    fontFamily: 'Lato-Regular',
    fontSize: moderateScale(12),
    marginTop: verticalScale(1),
  },
  ghostButton: {
    alignItems: 'center',
    paddingVertical: verticalScale(11),
    marginTop: verticalScale(4),
  },
  ghostButtonText: {
    color: '#888',
    fontFamily: 'Lato-Bold',
    fontSize: moderateScale(14),
  },
});

export default StatusPopupHost;
