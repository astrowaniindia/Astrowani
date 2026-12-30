// Pujas tab: every puja that can be booked, grouped by kind, with a native
// search field in the navigation bar (pull down to reveal it, as in Mail).

import React, { useLayoutEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { CATALOG, LIVE_CITIES, ONLINE_OPEN, hoursText } from '../data/catalogHelpers';
import { Inset, Row, Screen, Section } from '../ui';
import { color, radius, space, type } from '../theme';
import Icon from '../Icon';

const HOW = [
  ['Send a request', 'Choose the puja, the date and where. Nothing to pay now.'],
  ['Our team calls you', 'Usually within 30 to 40 minutes, 8 am to 9 pm.'],
  ['Your pandit confirms', 'Date, time and the final price are agreed with you.'],
  ['Puja at your home', 'Pay Pandit Ji after the puja.'],
];

export default function HomeScreen({ navigation }) {
  const [query, setQuery] = useState('');

  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions: {
        placeholder: 'Search pujas',
        onChangeText: (e) => setQuery(e.nativeEvent.text),
        onCancelButtonPress: () => setQuery(''),
      },
    });
  }, [navigation]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (p) => !q || p.name.toLowerCase().includes(q) || (p.hi || '').includes(q) || (p.short || '').toLowerCase().includes(q);
    return Object.entries(CATALOG.categories)
      .map(([key, label]) => ({ key, label, pujas: CATALOG.pujas.filter((p) => p.category === key && match(p)) }))
      .filter((g) => g.pujas.length);
  }, [query]);

  const openIn = LIVE_CITIES.map((c) => c.name).join(', ');

  return (
    <Screen>
      {!query ? (
        <Inset style={{ marginTop: space.s }}>
          <View style={{ backgroundColor: color.accentSoft, borderRadius: radius.card, padding: space.l, gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
              <Icon name="house" size={20} />
              <Text style={[type.headline, { color: color.text }]}>Verified pandits at your home</Text>
            </View>
            <Text style={[type.subhead, { color: color.text2 }]}>
              {openIn ? `Now in ${openIn}. More cities soon.` : 'Opening soon in your city.'}
              {ONLINE_OPEN ? ' Online pujas are open too.' : ''}
            </Text>
            <Text style={[type.subhead, { color: color.text2 }]}>Nothing to pay now. Pay Pandit Ji after the puja.</Text>
          </View>
        </Inset>
      ) : null}

      {groups.map((g) => (
        <Section key={g.key} header={g.label}>
          {g.pujas.map((p) => (
            <Row
              key={p.slug}
              title={p.name}
              subtitle={[p.short, hoursText(p.hours)].filter(Boolean).join(' · ')}
              chevron
              onPress={() => navigation.navigate('Puja', { slug: p.slug, title: p.name })}
            />
          ))}
        </Section>
      ))}

      {!groups.length ? (
        <Section footer="Tell us the puja you need and our team will arrange a pandit.">
          <Row title={`Book “${query.trim()}”`} chevron onPress={() => navigation.navigate('Book', { puja: 'other', otherPuja: query.trim() })} />
        </Section>
      ) : (
        <Section footer="Not in the list? Tell us the puja and we will arrange a pandit.">
          <Row title="Another puja" chevron onPress={() => navigation.navigate('Book', { puja: 'other' })} />
        </Section>
      )}

      {!query ? (
        <Section header="How it works">
          {HOW.map(([t, b], i) => (
            <Row key={t} title={t} subtitle={b} left={<View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' }}><Text style={[type.footnote, { color: color.onAccent, fontWeight: '700' }]}>{i + 1}</Text></View>} />
          ))}
        </Section>
      ) : null}
    </Screen>
  );
}
