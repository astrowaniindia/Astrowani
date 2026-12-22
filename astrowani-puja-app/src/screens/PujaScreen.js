// One puja: what it is, what is included, how it is done, common questions, and a
// Book button pinned above the home indicator.

import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { hoursText, pujaBySlug } from '../data/catalogHelpers';
import { Button, Inset, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

function Faq({ q, a }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }}
      style={{ paddingHorizontal: space.l, paddingVertical: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
        <Text style={[type.body, { color: color.text, flex: 1, fontWeight: '500' }]}>{q}</Text>
        <Text style={[type.body, { color: color.text3, marginLeft: space.s }]}>{open ? '−' : '+'}</Text>
      </View>
      {open ? <Text style={[type.subhead, { color: color.text2, marginTop: 6 }]}>{a}</Text> : null}
    </Pressable>
  );
}

export default function PujaScreen({ route, navigation }) {
  const p = pujaBySlug(route.params.slug);
  const insets = useSafeAreaInsets();
  if (!p) return null;
  const about = p.about.length ? p.about : [p.short].filter(Boolean);

  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <Screen contentStyle={{ paddingBottom: 110 + insets.bottom }}>
        <Inset style={{ marginTop: space.l, gap: space.s }}>
          <Text style={[type.subhead, { color: color.text2 }]}>{p.hi}</Text>
          {about.map((para, i) => <Text key={i} style={[type.body, { color: color.text, lineHeight: 24 }]}>{para}</Text>)}
        </Inset>

        <Section>
          <Row title="Usually takes" value={hoursText(p.hours)} left={<Icon name="clock" size={20} />} />
          <Row title="Samagri" value="Pandit Ji can bring it" left={<Icon name="flame" size={20} />} />
          <Row title="Payment" value="After the puja" left={<Icon name="checkmark.circle.fill" size={20} />} />
        </Section>

        {p.includes.length ? (
          <Section header="Included">
            {p.includes.map((x) => <Row key={x} title={x} />)}
          </Section>
        ) : null}

        {p.steps.length ? (
          <Section header="How the puja is done">
            {p.steps.map((x, i) => (
              <Row key={i} title={x} left={<Text style={[type.headline, { color: color.accent, width: 18 }]}>{i + 1}</Text>} />
            ))}
          </Section>
        ) : null}

        {p.faqs.length ? (
          <Section header="Questions">
            {p.faqs.map(([q, a]) => <Faq key={q} q={q} a={a} />)}
          </Section>
        ) : null}
      </Screen>

      <View style={{
        position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: space.l, paddingTop: space.m,
        paddingBottom: Math.max(insets.bottom, space.l), backgroundColor: color.bg,
        borderTopWidth: 0.5, borderTopColor: color.line,
      }}>
        <Button title="Book this puja" onPress={() => navigation.navigate('Book', { puja: p.slug })} />
      </View>
    </View>
  );
}
