// Profile tab: "taking new pujas" switch, the application, legal pages, sign out,
// and delete account (App Store rule 5.1.1(v)).
//
// Deleting does two things, in order: DELETE /api/pandit/me hands any upcoming pujas
// back to the team and removes the application and photo; then POST
// /api/account/delete deletes the account itself (the same account as the website).

import React, { useState } from 'react';
import { Alert, Linking, Switch, Text, View } from 'react-native';
import { api, PRIVACY_URL, TERMS_URL } from '../api';
import { useSession } from '../session';
import { Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

export default function SettingsScreen() {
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
      'Delete your account?',
      'Your pandit application and photo are removed, and pujas you have not done yet go back to our team so the families still get a pandit. Your account is deleted too, including on our website. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete account', style: 'destructive', onPress: async () => {
            setBusy(true);
            try {
              await api.del('/api/pandit/me');
              await api.post('/api/account/delete', {});
              await session.signOut();
            } catch (e) { Alert.alert('Could not delete the account', e.message); setBusy(false); }
          },
        },
      ],
    );
  }

  return (
    <Screen>
      <Section>
        <Row title={p.name} subtitle={[p.phone ? `+91 ${p.phone}` : null, p.currentCity].filter(Boolean).join(' · ')}
          left={<Icon name="person.crop.circle" size={40} />} />
      </Section>

      {p.status === 'approved' ? (
        <Section footer="Turn this off when you are travelling or busy. Our team sees it before assigning a puja.">
          <Row title="Taking new pujas" right={
            <Switch value={!!p.isAvailable} onValueChange={setAvailable} trackColor={{ true: color.accent }} accessibilityLabel="Taking new pujas" />
          } />
        </Section>
      ) : null}

      <Section header="Your application" footer="To change your application after approval, please talk to our team.">
        {p.experienceYears != null ? <Row title="Experience" value={`${p.experienceYears} years`} /> : null}
        <Row title="Languages" value={p.languages.join(', ')} />
        <Row title="Pujas you perform" value={String(p.pujas.length)} />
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

      <Section footer="Deletes your pandit application and your account.">
        <Row title={busy ? 'Deleting…' : 'Delete account'} destructive disabled={busy} onPress={confirmDelete} />
      </Section>
      <View style={{ height: space.xl }} />
      <Text style={[type.caption, { color: color.text3, textAlign: 'center' }]}>Pandit Partner · version 1.0</Text>
    </Screen>
  );
}
