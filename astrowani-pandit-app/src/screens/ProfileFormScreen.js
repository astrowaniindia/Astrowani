// Registration, and editing the profile later: name, city, languages, the pujas
// the pandit performs, years of experience and a short introduction.
// A new account goes to our team for approval before any puja is assigned.

import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api } from '../api';
import { useSession } from '../session';
import { Button, Check, Field, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';

function MultiPick({ options, value, onChange }) {
  return options.map(([v, label, sub]) => {
    const on = value.includes(v);
    return (
      <Pressable key={v} onPress={() => onChange(on ? value.filter((x) => x !== v) : [...value, v])}
        accessibilityRole="checkbox" accessibilityState={{ checked: on }}
        style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: space.l, paddingVertical: 8 }, pressed && { backgroundColor: color.fill }]}>
        <View style={{ flex: 1 }}>
          <Text style={[type.body, { color: color.text }]}>{label}</Text>
          {sub ? <Text style={[type.footnote, { color: color.text2 }]}>{sub}</Text> : null}
        </View>
        <Check checked={on} />
      </Pressable>
    );
  });
}

export default function ProfileFormScreen({ navigation }) {
  const session = useSession();
  const p = session.pandit;
  const lists = session.lists || { pujas: [], cities: [], languages: [] };
  const editing = !!p;

  const [name, setName] = useState(p ? p.name : '');
  const [city, setCity] = useState(p ? p.citySlug : (lists.cities.find((c) => c.live) || {}).slug || '');
  const [languages, setLanguages] = useState(p ? p.languages : ['Hindi']);
  const [pujas, setPujas] = useState(p ? p.pujas : []);
  const [years, setYears] = useState(p && p.experienceYears != null ? String(p.experienceYears) : '');
  const [about, setAbout] = useState(p ? p.about : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    setError('');
    if (name.trim().length < 2) return setError('Please enter your full name.');
    if (!city) return setError('Please choose your city.');
    if (!languages.length) return setError('Choose at least one language.');
    if (!pujas.length) return setError('Choose at least one puja you perform.');
    if (!/^\d{1,2}$/.test(years)) return setError('Please enter your years of experience.');
    setBusy(true);
    try {
      const body = { name: name.trim(), citySlug: city, languages, pujas, experienceYears: Number(years), about: about.trim() };
      const r = editing ? await api.put('/api/pandit/me', body) : await api.post('/api/pandit/register', body);
      session.setPandit(r.pandit);
      if (editing && navigation.canGoBack()) navigation.goBack();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Screen keyboard>
      {!editing ? (
        <View style={{ paddingHorizontal: space.l, marginTop: space.l }}>
          <Text style={[type.callout, { color: color.text2 }]}>
            Tell families about yourself. Our team checks every new pandit before assigning pujas, usually within two working days.
          </Text>
        </View>
      ) : null}

      <Section header="About you">
        <Field label="Full name" textContentType="name" maxLength={80} value={name} onChangeText={setName} />
        <Field label="Years of experience" keyboardType="number-pad" maxLength={2} value={years} onChangeText={(v) => setYears(v.replace(/\D/g, ''))} />
        <Row title="Mobile number" value={`+91 ${(session.me && session.me.phone) || ''}`} />
      </Section>

      <Section header="Introduction" footer="Optional. Your gurukul or training, the traditions you follow. Shown to our team.">
        <Field multiline maxLength={600} placeholder="A few lines about you" value={about} onChangeText={setAbout} style={{ minHeight: 90 }} />
      </Section>

      <Section header="City you work in">
        <MultiPick options={lists.cities.map((c) => [c.slug, c.name, `${c.state}${c.live ? '' : ' · opening soon'}`])}
          value={city ? [city] : []} onChange={(v) => setCity(v.filter((x) => x !== city)[0] || city)} />
      </Section>

      <Section header="Languages you perform pujas in">
        <MultiPick options={lists.languages.map((l) => [l, l])} value={languages} onChange={setLanguages} />
      </Section>

      <Section header="Pujas you perform">
        <MultiPick options={lists.pujas.map((x) => [x.slug, x.name, x.hi])} value={pujas} onChange={setPujas} />
      </Section>

      {error ? <Text style={[type.subhead, { color: color.red, margin: space.l }]} accessibilityLiveRegion="polite">{error}</Text> : null}
      <View style={{ padding: space.l }}>
        <Button title={editing ? 'Save' : 'Send for approval'} busy={busy} onPress={submit} />
      </View>
    </Screen>
  );
}
