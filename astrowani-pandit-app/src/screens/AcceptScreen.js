// Accepting a puja, as a sheet: the date, the exact time (muhurat) and the price
// agreed with the family on the call. Accepting confirms the booking, and the
// family is told straight away.

import React, { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { api } from '../api';
import { fmtDate, nextDays } from '../session';
import { Button, Field, Screen, Section } from '../ui';
import { color, radius, space, type } from '../theme';

const DAYS = nextDays(120);
const TIMES = [];
for (let m = 5 * 60; m <= 21 * 60; m += 30) {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  const h12 = ((h + 11) % 12) + 1;
  TIMES.push(`${h12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`);
}

function Chip({ on, onPress, label, children }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={label}
      style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.cell, backgroundColor: on ? color.accent : color.fill, alignItems: 'center', minWidth: 56 }}>
      {children}
    </Pressable>
  );
}

export default function AcceptScreen({ route, navigation }) {
  const b = route.params.booking;
  const [date, setDate] = useState(b.preferredDate && DAYS.includes(b.preferredDate) ? b.preferredDate : '');
  const [time, setTime] = useState('');
  const [price, setPrice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function accept() {
    setError('');
    if (!date) return setError('Please choose the puja date.');
    if (!time) return setError('Please choose the time.');
    if (!(Number(price) >= 1)) return setError('Please enter the price agreed with the family.');
    setBusy(true);
    try {
      await api.post(`/api/pandit/bookings/${b.id}/accept`, { date, time, price: Number(price) });
      navigation.popToTop();
    } catch (e) { setError(e.message); setBusy(false); }
  }

  return (
    <Screen keyboard>
      <Section header="Date" footer={b.preferredDate ? `The family asked for ${fmtDate(b.preferredDate)}.` : 'The family asked you to fix the muhurat.'}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: space.m, gap: space.s }}>
          {DAYS.map((iso) => {
            const on = date === iso;
            return (
              <Chip key={iso} on={on} onPress={() => setDate(iso)} label={fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long' })}>
                <Text style={[type.caption, { color: on ? color.onAccent : color.text2 }]}>{fmtDate(iso, { weekday: 'short' })}</Text>
                <Text style={[type.title3, { color: on ? color.onAccent : color.text }]}>{Number(iso.slice(8))}</Text>
                <Text style={[type.caption, { color: on ? color.onAccent : color.text2 }]}>{fmtDate(iso, { month: 'short' })}</Text>
              </Chip>
            );
          })}
        </ScrollView>
      </Section>

      <Section header="Time">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s, padding: space.m }}>
          {TIMES.map((t) => (
            <Chip key={t} on={time === t} onPress={() => setTime(t)} label={t}>
              <Text style={[type.subhead, { color: time === t ? color.onAccent : color.text }]}>{t}</Text>
            </Chip>
          ))}
        </View>
      </Section>

      <Section header="Price agreed with the family" footer="Including samagri if you bring it. The family pays you after the puja.">
        <Field label="₹" placeholder="Amount" keyboardType="number-pad" maxLength={7} value={price}
          onChangeText={(v) => setPrice(v.replace(/\D/g, ''))} />
      </Section>

      {error ? <Text style={[type.subhead, { color: color.red, margin: space.l }]} accessibilityLiveRegion="polite">{error}</Text> : null}
      <View style={{ padding: space.l }}>
        <Button title="Accept puja" busy={busy} onPress={accept} />
      </View>
    </Screen>
  );
}
