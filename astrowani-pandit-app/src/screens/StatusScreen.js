// Shown until the application is approved. The statuses are the ones the team sets
// on Admin -> Pandit Applications: new, contacted, approved, rejected ("not taken").

import React, { useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { useSession } from '../session';
import { Button, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

const COPY = {
  new: ['Your application is with our team', 'We read every application and call you before approving it. Pull down to check again.', 'hourglass', 'orange'],
  contacted: ['Our team is talking to you', 'We have been in touch about your application. Once it is approved, your pujas appear here.', 'phone', 'blue'],
  rejected: ['We are not taking your application right now', 'Thank you for applying. Our team will contact you if this changes.', 'xmark.circle', 'red'],
};

export default function StatusScreen({ navigation }) {
  const session = useSession();
  const p = session.pandit;
  const [refreshing, setRefreshing] = useState(false);
  const [title, body, icon, tone] = COPY[p.status] || COPY.new;
  const places = [p.cities.length ? `${p.cities.length} cities` : null, p.otherCities ? 'other places' : null, p.onlineOk ? 'online' : null].filter(Boolean).join(', ');

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await session.refresh(); setRefreshing(false); }} />}>
      <View style={{ alignItems: 'center', gap: space.m, marginTop: space.xxl, paddingHorizontal: space.xl }}>
        <Icon name={icon} size={56} tint={color[tone]} />
        <Text style={[type.title2, { color: color.text, textAlign: 'center' }]}>{title}</Text>
        <Text style={[type.callout, { color: color.text2, textAlign: 'center' }]}>{body}</Text>
      </View>
      <Section header="Your application">
        <Row title={p.name} subtitle={[p.currentCity, p.experienceYears != null ? `${p.experienceYears} years` : null].filter(Boolean).join(' · ')} />
        <Row title="Pujas" value={String(p.pujas.length)} />
        <Row title="Goes to" value={places || '—'} />
        <Row title="Languages" value={p.languages.join(', ')} />
      </Section>
      {p.status === 'new' ? (
        <View style={{ padding: space.l }}>
          <Button title="Edit application" kind="tinted" onPress={() => navigation.navigate('EditProfile')} />
        </View>
      ) : (
        <Section footer="Our team has looked at your application, so it can no longer be changed here. Please talk to them about any change." />
      )}
      <Section>
        <Row title="Settings" chevron onPress={() => navigation.navigate('Settings')} />
      </Section>
    </Screen>
  );
}
