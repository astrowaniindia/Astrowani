// Account tab: who is signed in, invite friends, places the customer asked to be
// told about, the legal pages, sign out, and DELETE ACCOUNT (App Store rule 5.1.1(v):
// an app that lets you create an account must let you delete it, in the app).

import React, { useCallback, useState } from 'react';
import { Alert, Linking, Share, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api, PRIVACY_URL, TERMS_URL } from '../api';
import { useSession } from '../session';
import { Button, Empty, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

const REF_STATUS = { pending: 'Booked', earned: 'Gift earned', gift_sent: 'Gift sent', void: 'Cancelled' };

export default function AccountScreen({ navigation }) {
  const session = useSession();
  const [ref, setRef] = useState(null);
  const [places, setPlaces] = useState([]);
  const [busy, setBusy] = useState(false);

  useFocusEffect(useCallback(() => {
    if (!session.signedIn) return;
    api.get('/api/puja/referrals/me').then(setRef).catch(() => {});
    api.get('/api/puja/waitlist/me').then((r) => setPlaces(r.places || [])).catch(() => {});
  }, [session.signedIn]));

  if (!session.signedIn) {
    return (
      <Screen>
        <Empty title="Sign in" body="Use your mobile number to book a pandit and follow your bookings."
          action={<Button title="Sign in" onPress={() => navigation.navigate('SignIn')} />} />
        <Section>
          <Row title="Terms" chevron onPress={() => Linking.openURL(TERMS_URL)} />
          <Row title="Privacy Policy" chevron onPress={() => Linking.openURL(PRIVACY_URL)} />
        </Section>
      </Screen>
    );
  }

  function confirmDelete() {
    Alert.alert(
      'Delete your account?',
      'This deletes your account and personal details. It is the same account as on our website and our other apps that use this mobile number, so it is deleted there too. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete account', style: 'destructive', onPress: doDelete },
      ],
    );
  }

  async function doDelete() {
    setBusy(true);
    try {
      await api.post('/api/account/delete', {});
      await session.signOut();
      Alert.alert('Account deleted', 'Your account has been deleted.');
    } catch (e) {
      Alert.alert('Could not delete the account', e.message);
    } finally { setBusy(false); }
  }

  return (
    <Screen>
      <Section>
        <Row title={session.user.name || 'Your account'} subtitle={`+91 ${session.user.phone || ''}`}
          left={<Icon name="person.crop.circle" size={40} />} />
      </Section>

      {ref && ref.link ? (
        <Section header="Invite friends" footer="When a friend books their first puja with your link and it is completed, you get a gift from us.">
          <Row title="Share your link" left={<Icon name="square.and.arrow.up" size={20} />} chevron
            onPress={() => Share.share({ message: `Book a verified pandit for your puja at home: ${ref.link}` })} />
          {(ref.referrals || []).map((x) => (
            <Row key={x.id} title={x.friend || 'A friend'} value={REF_STATUS[x.status] || x.status} />
          ))}
        </Section>
      ) : null}

      {places.length ? (
        <Section header="We will tell you when these open">
          {places.map((p) => <Row key={`${p.place_kind}:${p.place_slug}:${p.place_name}`} title={p.place_name} left={<Icon name="bell" size={20} />} />)}
        </Section>
      ) : null}

      <Section>
        <Row title="Terms" chevron onPress={() => Linking.openURL(TERMS_URL)} />
        <Row title="Privacy Policy" chevron onPress={() => Linking.openURL(PRIVACY_URL)} />
      </Section>

      <Section>
        <Row title="Sign out" onPress={() => Alert.alert('Sign out?', '', [
          { text: 'Cancel', style: 'cancel' }, { text: 'Sign out', onPress: () => session.signOut() },
        ])} />
      </Section>

      <Section footer="Deletes your account and personal details.">
        <Row title={busy ? 'Deleting…' : 'Delete account'} destructive disabled={busy} onPress={confirmDelete} />
      </Section>
      <View style={{ height: space.xl }} />
      <Text style={[type.caption, { color: color.text3, textAlign: 'center' }]}>Book a Pandit · version 1.0</Text>
    </Screen>
  );
}
