// Shown while the account is not approved: pending review, rejected, or on hold.

import React, { useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { useSession } from '../session';
import { Button, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

const COPY = {
  pending: ['Your profile is with our team', 'We check every pandit before assigning pujas. We will call you on your number, usually within two working days. Pull down to check again.', 'hourglass'],
  rejected: ['We could not approve your profile yet', 'Please check your details and send them again, or wait for our team to call you.', 'xmark.circle'],
  suspended: ['Your account is on hold', 'Please wait for our team to contact you.', 'xmark.circle'],
};

export default function StatusScreen({ navigation }) {
  const session = useSession();
  const p = session.pandit;
  const [refreshing, setRefreshing] = useState(false);
  const [title, body, icon] = COPY[p.status] || COPY.pending;

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await session.refresh(); setRefreshing(false); }} />}>
      <View style={{ alignItems: 'center', gap: space.m, marginTop: space.xxl, paddingHorizontal: space.xl }}>
        <Icon name={icon} size={56} tint={p.status === 'pending' ? color.orange : color.red} />
        <Text style={[type.title2, { color: color.text, textAlign: 'center' }]}>{title}</Text>
        <Text style={[type.callout, { color: color.text2, textAlign: 'center' }]}>{body}</Text>
      </View>
      <Section header="Your profile">
        <Row title={p.name} subtitle={`${p.cityName || ''} · ${p.experienceYears} years`} />
        <Row title="Pujas" value={`${p.pujas.length}`} />
        <Row title="Languages" value={p.languages.join(', ')} />
      </Section>
      {p.status !== 'suspended' ? (
        <View style={{ padding: space.l }}>
          <Button title="Edit profile" kind="tinted" onPress={() => navigation.navigate('EditProfile')} />
        </View>
      ) : null}
      <Section>
        <Row title="Settings" chevron onPress={() => navigation.navigate('Settings')} />
      </Section>
    </Screen>
  );
}
