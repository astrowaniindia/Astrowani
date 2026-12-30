// One puja, from the pandit's side: the family, where to go, what is needed,
// and the one action that is due now (accept or decline, or mark it done).
// The family's number and full address are shown only while the puja is ahead.

import React, { useState } from 'react';
import { Alert, Linking, Platform, Text, View } from 'react-native';
import { api } from '../api';
import { useSession, fmtDate, todayIso, SLOT_LABEL } from '../session';
import { Button, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';
import { pujaName } from './BookingsScreen';

const DECLINE_REASONS = ['Not available on that date', 'Too far from me', 'I do not perform this puja', 'Other reason'];

export default function BookingScreen({ route, navigation }) {
  const session = useSession();
  const [b, setB] = useState(route.params.booking);
  const [busy, setBusy] = useState(false);
  const a = b.address || {};
  const fullAddress = [a.line, a.locality, a.landmark, a.city, a.state, a.pincode].filter(Boolean).join(', ');

  function openMaps() {
    const q = encodeURIComponent(fullAddress);
    Linking.openURL(Platform.OS === 'ios' ? `maps://?q=${q}` : `geo:0,0?q=${q}`);
  }

  function decline() {
    Alert.alert('Decline this puja?', 'It goes back to our team, who will find another pandit. Why are you declining?', [
      ...DECLINE_REASONS.map((reason) => ({
        text: reason,
        onPress: async () => {
          setBusy(true);
          try {
            await api.post(`/api/pandit/bookings/${b.id}/decline`, { reason });
            navigation.goBack();
          } catch (e) { Alert.alert('Could not decline', e.message); } finally { setBusy(false); }
        },
      })),
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  function complete() {
    Alert.alert('Mark this puja as done?', 'The family will be asked to rate the puja.', [
      { text: 'Not yet', style: 'cancel' },
      {
        text: 'Mark done',
        onPress: async () => {
          setBusy(true);
          try {
            const r = await api.post(`/api/pandit/bookings/${b.id}/complete`);
            setB(r.booking);
          } catch (e) { Alert.alert('Could not update', e.message); } finally { setBusy(false); }
        },
      },
    ]);
  }

  const when = b.preferredDate ? fmtDate(b.preferredDate) : 'The family asked you to fix the muhurat';
  const canComplete = b.status === 'confirmed' && (!b.preferredDate || b.preferredDate <= todayIso());

  return (
    <Screen>
      <View style={{ paddingHorizontal: space.l, marginTop: space.l, gap: 4 }}>
        <Text style={[type.title2, { color: color.text }]}>{pujaName(b, session.lists)}</Text>
        <Text style={[type.subhead, { color: color.text2 }]} selectable>Booking {b.reference}</Text>
      </View>

      {b.status === 'assigned' ? (
        <Section footer="Call the family, agree the date, time and price, then accept. The family pays you directly after the puja.">
          <View style={{ padding: space.m, gap: space.m }}>
            <Button title="Accept and fix the time" onPress={() => navigation.navigate('Accept', { booking: b })} />
            <Button title="Decline" kind="destructive" busy={busy} onPress={decline} />
          </View>
        </Section>
      ) : null}

      <Section header="Family">
        <Row title={b.customerName} left={<Icon name="person.crop.circle" size={22} />} />
        {b.customerPhone ? (
          <Row title={`Call +91 ${b.customerPhone}`} left={<Icon name="phone" size={20} />}
            onPress={() => Linking.openURL(`tel:${b.customerPhone}`)} accessibilityHint="Opens the phone to call the family" />
        ) : null}
        {b.language ? <Row title="Language" value={b.language} /> : null}
      </Section>

      <Section header="When">
        <Row title="Date" value={when} />
        <Row title="Time" value={b.muhuratTime || SLOT_LABEL[b.timeSlot] || ''} />
        {b.finalPrice ? <Row title="Agreed price" value={`₹${Number(b.finalPrice).toLocaleString('en-IN')}`} /> : null}
      </Section>

      <Section header={b.mode === 'online' ? 'Online puja' : 'Where'}>
        {b.mode === 'online' ? (
          <Row title="Video call" value={[a.city, (a.country || '').toUpperCase()].filter(Boolean).join(', ')} />
        ) : (
          <>
            <Row title={fullAddress || [a.locality, a.city].filter(Boolean).join(', ')} />
            {a.line ? <Row title="Open in Maps" left={<Icon name="map" size={20} />} chevron onPress={openMaps} /> : null}
          </>
        )}
      </Section>

      <Section header="Puja">
        <Row title="Samagri" value={b.samagri ? 'You bring it' : 'The family arranges it'} />
        {b.notes ? <Row title="Notes from the family" subtitle={b.notes} /> : null}
      </Section>

      {b.status === 'confirmed' ? (
        <View style={{ padding: space.l, gap: space.s }}>
          <Button title="Mark puja as done" disabled={!canComplete} busy={busy} onPress={complete} />
          {!canComplete ? <Text style={[type.footnote, { color: color.text2, textAlign: 'center' }]}>You can mark it done on the puja date.</Text> : null}
        </View>
      ) : null}
      {b.status === 'completed' ? (
        <Section footer="Thank you. This puja is complete.">
          <Row title="Completed" left={<Icon name="checkmark.circle.fill" size={20} tint={color.green} />} />
        </Section>
      ) : null}
    </Screen>
  );
}
