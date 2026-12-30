// Sign in with a mobile number and a one-time code, as a sheet.
// iOS fills the code from the SMS by itself (textContentType oneTimeCode).

import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ApiError } from '../api';
import { useSession } from '../session';
import { Button, Field, Screen, Section } from '../ui';
import { color, space, type } from '../theme';

const RESEND_SECONDS = 30;

export default function SignInScreen({ navigation }) {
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
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not send the code.'); } finally { setBusy(false); }
  }

  async function verify(c) {
    setBusy(true); setError('');
    try {
      await session.verifyOtp(phone, c);
      navigation.goBack();
    } catch (e) { setCode(''); setError(e instanceof ApiError ? e.message : 'Could not verify that code.'); } finally { setBusy(false); }
  }

  const left = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
  return (
    <Screen keyboard>
      <View style={{ paddingHorizontal: space.l, marginTop: space.xl, gap: space.s }}>
        <Text style={[type.title1, { color: color.text }]}>{phase === 'phone' ? 'Your mobile number' : 'Enter the code'}</Text>
        <Text style={[type.callout, { color: color.text2 }]}>
          {phase === 'phone' ? 'We send a one-time code by SMS. It is the same account you use on our website.' : `Sent to +91 ${phone}.`}
        </Text>
      </View>
      <Section>
        {phase === 'phone' ? (
          <Field label="+91" placeholder="10-digit mobile number" keyboardType="number-pad" textContentType="telephoneNumber"
            autoComplete="tel" maxLength={10} autoFocus value={phone} onChangeText={(v) => { setPhone(v.replace(/\D/g, '')); setError(''); }} error={error} />
        ) : (
          <Field label="Code" placeholder="6-digit code" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="sms-otp"
            maxLength={6} autoFocus value={code} error={error}
            onChangeText={(v) => { const c = v.replace(/\D/g, ''); setCode(c); setError(''); if (c.length === 6) verify(c); }} />
        )}
      </Section>
      <View style={{ padding: space.l, gap: space.l }}>
        {phase === 'phone'
          ? <Button title="Send code" busy={busy} onPress={send} />
          : <Button title="Verify" busy={busy} onPress={() => verify(code)} disabled={code.length !== 6} />}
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
      </View>
    </Screen>
  );
}
