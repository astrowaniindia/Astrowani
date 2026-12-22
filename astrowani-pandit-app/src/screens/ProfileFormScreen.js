// The pandit application: the SAME form as the website's "Join as a Pandit" page,
// sent to the same POST /api/pandit/applications (marked source 'app'). Our team
// reviews it on Admin -> Pandit Applications; an approved application opens the app.
//
// It can be changed only while the team has not looked at it yet (status 'new'):
// the server refuses an edit after that, and the status screen says so.

import React, { useEffect, useState } from 'react';
import { Image, Pressable, Switch, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { api } from '../api';
import { useSession } from '../session';
import { Button, Check, Field, Loading, Row, Screen, Section } from '../ui';
import { color, space, type } from '../theme';
import Icon from '../Icon';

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
  const lists = session.lists || { pujas: [], cities: [], languages: [] };
  const editing = !!session.pandit;

  const [loaded, setLoaded] = useState(!editing);
  const [f, setF] = useState({
    fullName: '', gothra: '', jaati: '', languages: ['Hindi'], experienceYears: '', currentCity: '',
    cities: [], otherCities: '', onlineOk: false, pujas: [], otherPujas: '', about: '',
  });
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const [photo, setPhoto] = useState(null);       // { uri, dataUrl } chosen now
  const [photoUrl, setPhotoUrl] = useState(null); // the one already on the application
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);

  // Editing: start from the saved application.
  useEffect(() => {
    if (!editing) return;
    api.get('/api/pandit/applications/me').then((r) => {
      const a = r.application;
      if (a) {
        setF({
          fullName: a.full_name || '', gothra: a.gothra || '', jaati: a.jaati || '', languages: a.languages || [],
          experienceYears: a.experience_years != null ? String(a.experience_years) : '', currentCity: a.current_city || '',
          cities: a.cities || [], otherCities: a.other_cities || '', onlineOk: !!a.online_ok, pujas: a.pujas || [],
          otherPujas: a.other_pujas || '', about: a.about || '',
        });
        setPhotoUrl(a.photoUrl || null);
      }
      setLoaded(true);
    }).catch((e) => { setErrors({ form: e.message }); setLoaded(true); });
  }, [editing]);

  async function pickPhoto(fromCamera) {
    const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { setErrors({ photo: fromCamera ? 'Allow the camera in Settings to take a photo.' : 'Allow Photos in Settings to choose a photo.' }); return; }
    const opts = { mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.7, base64: true };
    const r = fromCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (r.canceled || !r.assets || !r.assets[0] || !r.assets[0].base64) return;
    const a = r.assets[0];
    const mime = a.mimeType && /png|webp/.test(a.mimeType) ? a.mimeType : 'image/jpeg';
    setPhoto({ uri: a.uri, dataUrl: `data:${mime};base64,${a.base64}` });
    setErrors((e) => ({ ...e, photo: null }));
  }

  function validate() {
    const e = {};
    if (!photo && !photoUrl) e.photo = 'Please add a clear photo of yourself.';
    if (f.fullName.trim().length < 2) e.fullName = 'Please enter your full name.';
    if (f.gothra.trim().length < 2) e.gothra = 'Please enter your gothra.';
    if (f.jaati.trim().length < 2) e.jaati = 'Please enter your jaati.';
    if (!f.languages.length) e.languages = 'Choose at least one language.';
    if (f.experienceYears && !/^\d{1,2}$/.test(f.experienceYears)) e.experienceYears = 'Please enter a number of years.';
    if (!f.currentCity.trim()) e.currentCity = 'Please tell us where you live now.';
    if (!f.cities.length && !f.otherCities.trim() && !f.onlineOk) e.cities = 'Choose at least one city you can go to, or online puja.';
    return e;
  }

  async function submit() {
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      await api.post('/api/pandit/applications', {
        source: 'app',
        fullName: f.fullName.trim(), gothra: f.gothra.trim(), jaati: f.jaati.trim(), languages: f.languages,
        experienceYears: f.experienceYears === '' ? null : Number(f.experienceYears), currentCity: f.currentCity.trim(),
        cities: f.cities, otherCities: f.otherCities.trim() || null, onlineOk: f.onlineOk, pujas: f.pujas,
        otherPujas: f.otherPujas.trim() || null, about: f.about.trim() || null,
        ...(photo ? { photo: photo.dataUrl } : {}),
      }, { timeoutMs: 45000 });
      await session.refresh();
      if (editing && navigation.canGoBack()) navigation.goBack();
    } catch (err) {
      setErrors(err.field ? { [err.field]: err.message } : { form: err.message });
    } finally { setBusy(false); }
  }

  if (!loaded) return <Screen><Loading /></Screen>;
  const err = (k) => errors[k] ? <Text style={[type.footnote, { color: color.red, paddingHorizontal: space.l, paddingBottom: 8 }]}>{errors[k]}</Text> : null;
  const shown = photo ? photo.uri : photoUrl;

  return (
    <Screen keyboard>
      {!editing ? (
        <View style={{ paddingHorizontal: space.l, marginTop: space.l }}>
          <Text style={[type.callout, { color: color.text2 }]}>
            Tell us about yourself. Our team reads every application and calls you before you are approved.
          </Text>
        </View>
      ) : null}

      <Section header="Your photo" footer="A clear photo of your face. Families see it when you are assigned to their puja.">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.l, padding: space.l }}>
          {shown
            ? <Image source={{ uri: shown }} style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: color.fill }} accessibilityLabel="Your photo" />
            : <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: color.fill, alignItems: 'center', justifyContent: 'center' }}><Icon name="person.crop.circle" size={44} tint={color.gray} /></View>}
          <View style={{ flex: 1, gap: space.s }}>
            <Button title="Take a photo" kind="tinted" onPress={() => pickPhoto(true)} />
            <Button title="Choose from Photos" kind="tinted" onPress={() => pickPhoto(false)} />
          </View>
        </View>
        {err('photo')}
      </Section>

      <Section header="About you">
        <Field label="Full name" textContentType="name" maxLength={80} value={f.fullName} onChangeText={(v) => set({ fullName: v })} error={errors.fullName} />
        <Field label="Gothra" maxLength={40} value={f.gothra} onChangeText={(v) => set({ gothra: v })} error={errors.gothra} />
        <Field label="Jaati" maxLength={60} value={f.jaati} onChangeText={(v) => set({ jaati: v })} error={errors.jaati}
          hint="Only our team sees your gothra and jaati." />
        <Field label="Years of experience (optional)" keyboardType="number-pad" maxLength={2} value={f.experienceYears}
          onChangeText={(v) => set({ experienceYears: v.replace(/\D/g, '') })} error={errors.experienceYears} />
        <Field label="Where you live now" placeholder="City, town or village" maxLength={200} value={f.currentCity}
          onChangeText={(v) => set({ currentCity: v })} error={errors.currentCity} />
      </Section>

      <Section header="Languages you perform pujas in">
        <MultiPick options={lists.languages.map((l) => [l, l])} value={f.languages} onChange={(v) => set({ languages: v })} />
        {err('languages')}
      </Section>

      <Section header="Cities you can go to">
        <MultiPick options={lists.cities.map((c) => [c.slug, c.name, c.state])} value={f.cities} onChange={(v) => set({ cities: v })} />
        <Field label="Other places (optional)" placeholder="Separate with ;" maxLength={1000} value={f.otherCities}
          onChangeText={(v) => set({ otherCities: v })} />
        <Row title="I can do online pujas" right={
          <Switch value={f.onlineOk} onValueChange={(v) => set({ onlineOk: v })} trackColor={{ true: color.accent }} accessibilityLabel="I can do online pujas" />
        } />
        {err('cities')}
      </Section>

      <Section header="Pujas you perform">
        <MultiPick options={lists.pujas.map((x) => [x.slug, x.name, x.hi])} value={f.pujas} onChange={(v) => set({ pujas: v })} />
        <Field label="Other pujas (optional)" maxLength={300} value={f.otherPujas} onChangeText={(v) => set({ otherPujas: v })} />
      </Section>

      <Section header="Introduction" footer="Optional. Your training, the traditions you follow.">
        <Field multiline maxLength={600} placeholder="A few lines about you" value={f.about} onChangeText={(v) => set({ about: v })} style={{ minHeight: 90 }} />
      </Section>

      {errors.form ? <Text style={[type.subhead, { color: color.red, margin: space.l }]} accessibilityLiveRegion="polite">{errors.form}</Text> : null}
      <View style={{ padding: space.l }}>
        <Button title={editing ? 'Save application' : 'Send application'} busy={busy} onPress={submit} />
      </View>
    </Screen>
  );
}
