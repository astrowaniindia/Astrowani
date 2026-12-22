// My Pujas tab: every puja the customer has requested, newest first, and where
// each one stands. Read-only: a customer cannot cancel a booking (owner's rule,
// 2026-12-13); only our team changes one.

import React, { useCallback, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../api';
import { useSession } from '../session';
import { STATUS, fmtDate, pujaTitle } from '../data/catalogHelpers';
import { Button, Empty, Loading, Pill, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';

export default function MyPujasScreen({ navigation }) {
  const session = useSession();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!session.signedIn) return;
    try {
      const r = await api.get('/api/puja/bookings');
      setList(r.bookings || []);
      setError('');
    } catch (e) {
      setError(e.message);
      setList((x) => x || []);
    }
  }, [session.signedIn]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!session.signedIn) {
    return (
      <Screen>
        <Empty title="Your pujas appear here" body="Sign in with your mobile number to see the pujas you have booked."
          action={<Button title="Sign in" onPress={() => navigation.navigate('SignIn')} />} />
      </Screen>
    );
  }
  if (list === null) return <Screen><Loading /></Screen>;

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
      {error ? <Text style={[type.footnote, { color: color.red, margin: space.l }]}>{error}</Text> : null}
      {!list.length ? (
        <Empty title="No pujas yet" body="When you book a pandit, you can follow the booking here."
          action={<Button title="Book a pandit" onPress={() => navigation.navigate('Pujas')} />} />
      ) : (
        <Section>
          {list.map((b) => {
            const st = STATUS[b.status] || STATUS.requested;
            const when = b.pandit_decides ? 'Muhurat to be suggested' : fmtDate(b.preferred_date);
            return (
              <Row
                key={b.id}
                title={pujaTitle(b)}
                subtitle={`${when} · ${b.reference}`}
                right={<View style={{ marginLeft: space.s }}><Pill label={st.label} tone={st.tone} /></View>}
                chevron
                onPress={() => navigation.navigate('Booking', { booking: b })}
              />
            );
          })}
        </Section>
      )}
    </Screen>
  );
}
