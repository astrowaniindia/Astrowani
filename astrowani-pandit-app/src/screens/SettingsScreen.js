// Profile tab: "taking new pujas" switch, the profile, the legal pages, sign out,
// and delete account (App Store rule 5.1.1(v)).

import React, { useState } from 'react';
import { Alert, Linking, Switch, Text, View } from 'react-native';
import { api, PRIVACY_URL, TERMS_URL } from '../api';
import { useSession } from '../session';
import { Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

export default function SettingsScreen({ navigation }) {
  const session = useSession();
  const p = session.pandit;
  const [busy, setBusy] = useState(false);

  async function setAvailable(v) {
    session.setPandit({ ...p, isAvailable: v });
    try {
      const r = await api.patch('/api/pandit/availability', { isAvailable: v });
      session.setPandit(r.pandit);
    } catch (e) {
      session.setPandit({ ...p, isAvailable: !v });
      Alert.alert('Could not change it', e.message);
    }
  }

  function confirmDelete() {
    Alert.alert(
      'Delete your pandit account?',
      'Your profile is removed. Pujas you have not done yet go back to our team so the families still get a pandit. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete account', style: 'destructive', onPress: async () => {
            setBusy(true);
            try { await api.del('/api/pandit/me'); await session.signOut(); } catch (e) { Alert.alert('Could not delete the account', e.message); setBusy(false); }
          },
        },
      ],
    );
  }

  return (
    <Screen>
      <Section>
        <Row title={p.name} subtitle={`+91 ${p.phone} · ${p.cityName || ''}`} left={<Icon name="person.crop.circle" size={40} />} />
      </Section>

      {p.status === 'approved' ? (
        <Section footer="Turn this off when you are travelling or busy, and our team will not assign you new pujas.">
          <Row title="Taking new pujas" right={
            <Switch value={!!p.isAvailable} onValueChange={setAvailable} trackColor={{ true: color.accent }} accessibilityLabel="Taking new pujas" />
          } />
        </Section>
      ) : null}

      <Section header="Profile">
        <Row title="Experience" value={`${p.experienceYears} years`} />
        <Row title="Languages" value={p.languages.join(', ')} />
        <Row title="Pujas you perform" value={String(p.pujas.length)} />
        {p.status !== 'suspended' ? <Row title="Edit profile" chevron onPress={() => navigation.navigate('EditProfile')} /> : null}
      </Section>

      <Section>
        <Row title="Terms" chevron onPress={() => Linking.openURL(TERMS_URL)} />
        <Row title="Privacy Policy" chevron onPress={() => Linking.openURL(PRIVACY_URL)} />
      </Section>

      <Section>
        <Row title="Sign out" onPress={() => Alert.alert('Sign out?', '', [
          { text: 'Cancel', style: 'cancel' }, { text: 'Sign out', onPress: () => session.signOut() },
        ])} />
      </Section>

      <Section footer="Removes your pandit profile.">
        <Row title={busy ? 'Deleting…' : 'Delete account'} destructive disabled={busy} onPress={confirmDelete} />
      </Section>
      <View style={{ height: space.xl }} />
      <Text style={[type.caption, { color: color.text3, textAlign: 'center' }]}>Pandit Partner · version 1.0</Text>
    </Screen>
  );
}
