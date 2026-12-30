// First screen for a signed-out pandit: mobile number, then the SMS code.

import React, { useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { PRIVACY_URL, TERMS_URL } from '../api';
import { useSession } from '../session';
import { Button, Field, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

const RESEND_SECONDS = 30;

export default function SignInScreen() {
  const session = useSession();
  const [phase, setPhase] = useState('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (phase !== 'otp') return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  async function send() {
    if (phone.length !== 10) { setError('Please enter a valid 10-digit mobile number.'); return; }
    setBusy(true); setError('');
    try {
      await session.requestOtp(phone);
      setPhase('otp'); setCode(''); setResendAt(Date.now() + RESEND_SECONDS * 1000);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function verify(c) {
    setBusy(true); setError('');
    try { await session.verifyOtp(phone, c); } catch (e) { setCode(''); setError(e.message); setBusy(false); }
  }

  const left = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
  return (
    <Screen keyboard>
      <View style={{ alignItems: 'center', marginTop: 72, gap: space.s, paddingHorizontal: space.xl }}>
        <Icon name="flame" size={56} />
        <Text style={[type.largeTitle, { color: color.text, textAlign: 'center' }]}>Pandit Partner</Text>
        <Text style={[type.callout, { color: color.text2, textAlign: 'center' }]}>
          Get puja bookings near you, fix the date and price with the family, and keep your schedule in one place.
        </Text>
      </View>

      <Section header={phase === 'phone' ? 'Your mobile number' : `Code sent to +91 ${phone}`}>
        {phase === 'phone' ? (
          <Field label="+91" placeholder="10-digit mobile number" keyboardType="number-pad" textContentType="telephoneNumber"
            autoComplete="tel" maxLength={10} value={phone} onChangeText={(v) => { setPhone(v.replace(/\D/g, '')); setError(''); }} error={error} />
        ) : (
          <Field label="Code" placeholder="6-digit code" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="sms-otp"
            maxLength={6} autoFocus value={code} error={error}
            onChangeText={(v) => { const c = v.replace(/\D/g, ''); setCode(c); setError(''); if (c.length === 6) verify(c); }} />
        )}
      </Section>

      <View style={{ padding: space.l, gap: space.l }}>
        {phase === 'phone'
          ? <Button title="Send code" busy={busy} onPress={send} />
          : <Button title="Verify" busy={busy} disabled={code.length !== 6} onPress={() => verify(code)} />}
        {phase === 'otp' ? (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Pressable onPress={() => { setPhase('phone'); setError(''); }} accessibilityRole="button">
              <Text style={[type.subhead, { color: color.accent }]}>Change number</Text>
            </Pressable>
            <Pressable onPress={send} disabled={left > 0 || busy} accessibilityRole="button">
              <Text style={[type.subhead, { color: left > 0 ? color.text3 : color.accent }]}>{left > 0 ? `Resend in ${left}s` : 'Resend code'}</Text>
            </Pressable>
          </View>
        ) : null}
        <Text style={[type.footnote, { color: color.text2, textAlign: 'center' }]}>
          By continuing you agree to the{' '}
          <Text style={{ color: color.accent }} onPress={() => Linking.openURL(TERMS_URL)} accessibilityRole="link">Terms</Text>
          {' '}and{' '}
          <Text style={{ color: color.accent }} onPress={() => Linking.openURL(PRIVACY_URL)} accessibilityRole="link">Privacy Policy</Text>.
        </Text>
      </View>
    </Screen>
  );
}
