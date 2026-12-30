// Booking a pandit: the same three steps as the website (aw/puja-booking.js),
// shown as an iOS sheet.
//
//   1 Your details   mobile number verified by OTP right here, name, language
//   2 Puja details   puja, with or without samagri, date or "Pandit Ji decides", time, notes
//   3 Address        where Pandit Ji comes (or, online, country and city), summary, confirm
//   then "Request sent" with the booking number and what happens next.
//
// A booking is a REQUEST: nothing is charged. Our team calls back, a pandit is
// assigned and the price agreed, and the customer pays the pandit after the puja.
// Only open places take bookings; anywhere else shows "Coming soon" and Notify me,
// exactly as on the website, and the server refuses the booking too.

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Switch, Text, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, TERMS_URL } from '../api';
import { useSession } from '../session';
import {
  CATALOG, LIVE_CITIES, cityBySlug, countryBySlug, fmtDate, nextDays, pujaBySlug, slotLabel, todayIso,
} from '../data/catalogHelpers';
import { Button, Check, Field, Row, Screen, Section, Segmented, s as ui } from '../ui';
import { color, radius, space, type } from '../theme';
import Icon from '../Icon';

const STEPS = ['Your details', 'Puja details', 'Address'];
const RESEND_SECONDS = 30;
const DAYS = nextDays(90);
const FIELD_STEP = {
  name: 0, phone: 0, puja: 1, otherPuja: 1, date: 1,
  city: 2, otherCity: 2, state: 2, house: 2, locality: 2, pincode: 2, country: 2, abroadCity: 2, agree: 2,
};

/** A row that opens into a list of choices with a checkmark, like iOS Settings. */
function Choice({ title, value, options, onChange, error }) {
  const [open, setOpen] = useState(false);
  const current = options.find(([v]) => v === value);
  return (
    <View>
      <Row title={title} value={current ? current[1] : 'Choose'} chevron onPress={() => setOpen(!open)} accessibilityHint="Shows the choices" />
      {error ? <Text style={[type.footnote, { color: color.red, paddingHorizontal: space.l, paddingBottom: 8 }]}>{error}</Text> : null}
      {open ? options.map(([v, label, sub]) => (
        <View key={v}>
          <View style={[ui.sep, { marginLeft: space.xxl + space.l }]} />
          <Pressable
            onPress={() => { onChange(v); setOpen(false); }}
            accessibilityRole="radio"
            accessibilityState={{ checked: v === value }}
            style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingLeft: space.xxl, paddingRight: space.l, paddingVertical: 8 }, pressed && { backgroundColor: color.fill }]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[type.body, { color: color.text }]}>{label}</Text>
              {sub ? <Text style={[type.footnote, { color: color.text2 }]}>{sub}</Text> : null}
            </View>
            <Check checked={v === value} />
          </Pressable>
        </View>
      )) : null}
    </View>
  );
}

function Stepper({ step, online }) {
  return (
    <View style={{ flexDirection: 'row', gap: space.s, paddingHorizontal: space.l, marginTop: space.m }} accessibilityLabel={`Step ${step + 1} of 3`}>
      {STEPS.map((label, i) => (
        <View key={label} style={{ flex: 1, gap: 6 }}>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: i <= step ? color.accent : color.fill }} />
          <Text style={[type.caption, { color: i === step ? color.text : color.text2, fontWeight: i === step ? '600' : '400' }]} numberOfLines={1}>
            {i === 2 && online ? 'Where you are' : label}
          </Text>
        </View>
      ))}
    </View>
  );
}

export default function BookScreen({ route, navigation }) {
  const session = useSession();
  const insets = useSafeAreaInsets();
  const scroller = useRef(null);
  const intent = route.params || {};

  const [d, setD] = useState({
    name: (session.user && session.user.name) || '',
    language: 'Hindi',
    puja: intent.puja || '',
    otherPuja: intent.otherPuja || '',
    samagri: 'without',
    mode: 'home',
    date: '',
    panditDecides: false,
    slot: 'morning',
    notes: '',
    addrId: null,
    city: LIVE_CITIES.length === 1 ? LIVE_CITIES[0].slug : '',
    otherCity: '', state: '', house: '', locality: '', landmark: '', pincode: '',
    country: 'india', abroadCity: '',
    agree: false,
  });
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [otp, setOtp] = useState({ phase: 'phone', phone: '', code: '', resendAt: 0, error: '' });
  const [tick, setTick] = useState(0);
  const [addresses, setAddresses] = useState(null);
  const [notified, setNotified] = useState({});

  useLayoutEffect(() => {
    navigation.setOptions({
      title: done ? 'Request sent' : 'Book a Pandit',
      headerLeft: done ? () => null : undefined,
    });
  }, [navigation, done]);

  // The resend countdown.
  useEffect(() => {
    if (otp.phase !== 'otp') return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [otp.phase]);

  // The account's saved addresses, once signed in. The default fills the form.
  useEffect(() => {
    if (!session.signedIn) { setAddresses(null); return; }
    let live = true;
    api.get('/api/addresses').then((r) => {
      if (!live) return;
      const list = r.data || [];
      setAddresses(list);
      if (list.length) applyAddress(list.find((a) => a.is_default) || list[0]);
    }).catch(() => live && setAddresses([]));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.signedIn]);

  function applyAddress(a) {
    const c = CATALOG.cities.find((x) => x.name.toLowerCase() === String(a.city || '').trim().toLowerCase());
    set({
      addrId: a.id, city: c ? c.slug : 'other', otherCity: c ? '' : (a.city || ''), state: c ? c.state : (a.state || ''),
      house: a.house_flat || '', locality: a.street_area || '', landmark: a.landmark || '', pincode: a.pincode || '',
    });
  }

  const puja = pujaBySlug(d.puja);
  const pujaName = puja ? puja.name : d.puja === 'other' && d.otherPuja ? d.otherPuja : '';

  function placeOpen() {
    if (d.mode === 'online') { const k = countryBySlug(d.country); return !!(k && k.live); }
    if (!d.city) return null;
    const c = cityBySlug(d.city);
    return !!(c && c.live);
  }

  // ── OTP ──────────────────────────────────────────────────────────────────
  async function sendOtp() {
    const digits = otp.phone.replace(/\D/g, '').slice(-10);
    if (digits.length !== 10) { setOtp({ ...otp, error: 'Please enter a valid 10-digit mobile number.' }); return; }
    setBusy(true);
    try {
      await session.requestOtp(digits);
      setOtp({ phase: 'otp', phone: digits, code: '', resendAt: Date.now() + RESEND_SECONDS * 1000, error: '' });
    } catch (e) {
      setOtp({ ...otp, error: e instanceof ApiError ? e.message : 'Could not send the OTP. Please try again.' });
    } finally { setBusy(false); }
  }

  async function verifyOtp(code) {
    setBusy(true);
    try {
      const user = await session.verifyOtp(otp.phone, code, d.name);
      if (!d.name && user.name) set({ name: user.name });
      setOtp({ phase: 'phone', phone: '', code: '', resendAt: 0, error: '' });
    } catch (e) {
      setOtp((o) => ({ ...o, code: '', error: e instanceof ApiError ? e.message : 'Could not verify that OTP.' }));
    } finally { setBusy(false); }
  }

  // ── validation, the same rules as the website and the server ─────────────
  function validate(n) {
    const e = {};
    if (n === 0) {
      if (!session.signedIn) e.phone = otp.phase === 'otp' ? 'Please enter the OTP you received.' : 'Please verify your mobile number.';
      if (!d.name || d.name.trim().length < 2) e.name = 'Please enter your name.';
    } else if (n === 1) {
      if (!d.puja) e.puja = 'Please choose a puja.';
      if (d.puja === 'other' && d.otherPuja.trim().length < 3) e.otherPuja = 'Please tell us which puja.';
      if (!d.panditDecides) {
        if (!d.date) e.date = 'Choose a date, or let Pandit Ji decide.';
        else if (d.date < todayIso()) e.date = 'That date has passed.';
      }
    } else if (n === 2) {
      if (d.mode === 'online') {
        if (!d.abroadCity.trim()) e.abroadCity = 'Please enter your city.';
      } else {
        if (!d.city) e.city = 'Please choose your city.';
        if (d.city === 'other' && !d.otherCity.trim()) e.otherCity = 'Please enter the city.';
        if (d.city === 'other' && !d.state.trim()) e.state = 'Please enter the state.';
        if (!d.house.trim()) e.house = 'Please enter the house or flat number.';
        if (!d.locality.trim()) e.locality = 'Please enter the area or locality.';
        if (!/^[1-9][0-9]{5}$/.test(d.pincode)) e.pincode = 'Please enter a 6-digit pincode.';
      }
      if (!d.agree) e.agree = 'Please tick to continue.';
    }
    return e;
  }

  function payload() {
    const c = cityBySlug(d.city);
    return {
      pujaSlug: d.puja,
      otherPuja: d.puja === 'other' ? d.otherPuja.trim() : null,
      samagri: d.samagri === 'with',
      mode: d.mode,
      preferredDate: d.panditDecides ? null : d.date,
      panditDecides: !!d.panditDecides,
      timeSlot: d.slot,
      language: d.language,
      customerName: d.name.trim(),
      notes: d.notes.trim() || null,
      citySlug: d.mode === 'home' && c ? c.slug : null,
      cityName: d.mode === 'home' ? (c ? c.name : d.otherCity.trim()) : d.abroadCity.trim(),
      state: d.mode === 'home' ? (c ? c.state : d.state.trim()) : null,
      countrySlug: d.mode === 'online' ? (d.country || 'india') : 'india',
      addressLine: d.mode === 'home' ? d.house.trim() : null,
      locality: d.mode === 'home' ? d.locality.trim() : null,
      landmark: d.mode === 'home' ? (d.landmark.trim() || null) : null,
      pincode: d.mode === 'home' ? d.pincode : null,
    };
  }

  // A newly typed home address is kept on the account (best effort), as on the website.
  async function rememberAddress() {
    if (d.mode !== 'home') return;
    const list = addresses || [];
    if (list.some((a) => a.id === d.addrId)) return;
    const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (list.some((a) => norm(a.house_flat) === norm(d.house) && String(a.pincode) === d.pincode)) return;
    const c = cityBySlug(d.city);
    try {
      await api.post('/api/addresses', {
        label: 'home', full_name: d.name.trim(), phone: (session.user && session.user.phone) || '',
        house_flat: d.house.trim(), street_area: d.locality.trim(), landmark: d.landmark.trim() || null,
        city: c ? c.name : d.otherCity.trim(), state: c ? c.state : d.state.trim(), pincode: d.pincode,
      });
    } catch (_) { /* the booking already went through */ }
  }

  async function next() {
    const e = validate(step);
    setErrors(e);
    if (Object.keys(e).length) return;
    if (step < 2) {
      if (step === 0 && session.user && d.name.trim() !== session.user.name) session.updateUser({ name: d.name.trim() });
      setStep(step + 1);
      scroller.current && scroller.current.scrollTo({ y: 0, animated: false });
      return;
    }
    setBusy(true);
    try {
      const r = await api.post('/api/puja/bookings', payload());
      setDone(r.booking);
      rememberAddress();
    } catch (err) {
      const field = err instanceof ApiError && err.field;
      if (field && FIELD_STEP[field] !== undefined) {
        setErrors({ [field]: err.message });
        setStep(FIELD_STEP[field]);
      } else {
        setErrors({ form: err.message || 'Could not send your request. Please try again.' });
      }
    } finally { setBusy(false); }
  }

  async function notifyMe() {
    const c = cityBySlug(d.city);
    const k = countryBySlug(d.country);
    const body = d.mode === 'online'
      ? { kind: 'country', place: k ? k.slug : (d.country === 'india' ? 'india' : 'other'), placeName: k ? k.name : (d.country === 'india' ? 'India (online)' : d.abroadCity), puja: d.puja }
      : { kind: 'city', place: c ? c.slug : 'other', placeName: c ? c.name : d.otherCity, puja: d.puja };
    setBusy(true);
    try {
      await api.post('/api/puja/waitlist', body);
      setNotified({ ...notified, [`${body.kind}:${body.place}:${body.placeName}`]: true });
      setErrors({});
    } catch (e) {
      setErrors({ notify: e.message });
    } finally { setBusy(false); }
  }

  // ── views ────────────────────────────────────────────────────────────────
  function stepDetails() {
    const left = Math.max(0, Math.ceil((otp.resendAt - Date.now()) / 1000));
    return (
      <>
        <Section header="Mobile number" footer={session.signedIn ? null : 'Our team calls you on this number about the puja.'}>
          {session.signedIn ? (
            <Row title={`+91 ${session.user.phone || ''}`} right={<Text style={[type.subhead, { color: color.green, fontWeight: '600' }]}>Verified</Text>} />
          ) : otp.phase === 'phone' ? (
            <View>
              <Field
                label="+91"
                placeholder="10-digit mobile number"
                keyboardType="number-pad"
                textContentType="telephoneNumber"
                autoComplete="tel"
                maxLength={10}
                value={otp.phone}
                onChangeText={(v) => setOtp({ ...otp, phone: v.replace(/\D/g, ''), error: '' })}
                error={otp.error || errors.phone}
              />
              <View style={{ padding: space.m }}><Button title="Get OTP" kind="tinted" busy={busy} onPress={sendOtp} /></View>
            </View>
          ) : (
            <View>
              <Field
                label={`Code sent to +91 ${otp.phone}`}
                placeholder="6-digit code"
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete="sms-otp"
                maxLength={6}
                autoFocus
                value={otp.code}
                onChangeText={(v) => {
                  const code = v.replace(/\D/g, '');
                  setOtp({ ...otp, code, error: '' });
                  if (code.length === 6) verifyOtp(code);
                }}
                error={otp.error || errors.phone}
              />
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.l, paddingBottom: space.m }}>
                <Pressable onPress={() => setOtp({ phase: 'phone', phone: otp.phone, code: '', resendAt: 0, error: '' })} accessibilityRole="button">
                  <Text style={[type.subhead, { color: color.accent }]}>Change number</Text>
                </Pressable>
                <Pressable onPress={sendOtp} disabled={left > 0 || busy} accessibilityRole="button">
                  <Text style={[type.subhead, { color: left > 0 ? color.text3 : color.accent }]}>{left > 0 ? `Resend in ${left}s` : 'Resend OTP'}</Text>
                </Pressable>
              </View>
            </View>
          )}
        </Section>

        <Section header="Your name">
          <Field placeholder="Full name" textContentType="name" autoComplete="name" maxLength={80}
            value={d.name} onChangeText={(v) => set({ name: v })} error={errors.name} />
        </Section>

        <Section>
          <Choice title="Pandit Ji should speak" value={d.language} onChange={(v) => set({ language: v })}
            options={CATALOG.languages.map((l) => [l, l])} />
        </Section>
      </>
    );
  }

  function stepPuja() {
    return (
      <>
        <Section header="Puja">
          <Choice title="Which puja?" value={d.puja} error={errors.puja} onChange={(v) => set({ puja: v })}
            options={[...CATALOG.pujas.map((p) => [p.slug, p.name, p.hi]), ['other', 'Another puja', 'Describe it below']]} />
          {d.puja === 'other' ? (
            <Field label="Name of the puja" placeholder="e.g. Durga Saptashati Path" maxLength={80}
              value={d.otherPuja} onChangeText={(v) => set({ otherPuja: v })} error={errors.otherPuja} />
          ) : null}
        </Section>

        <Section header="Samagri (puja materials)">
          <View style={{ padding: space.m }}>
            <Segmented accessibilityLabel="Samagri" value={d.samagri} onChange={(v) => set({ samagri: v })}
              options={[['with', 'Pandit Ji brings it'], ['without', 'I will arrange it']]} />
          </View>
        </Section>

        <Section header="Date" footer={errors.date ? null : 'Not sure of the date? Let Pandit Ji suggest an auspicious time.'}>
          <Row title="Let Pandit Ji decide the muhurat" right={
            <Switch value={d.panditDecides} onValueChange={(v) => set({ panditDecides: v })}
              trackColor={{ true: color.accent }} accessibilityLabel="Let Pandit Ji decide the muhurat" />
          } />
          {!d.panditDecides ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: space.m, gap: space.s }}>
              {DAYS.map((iso) => {
                const on = d.date === iso;
                const [, , day] = iso.split('-');
                return (
                  <Pressable key={iso} onPress={() => set({ date: iso })} accessibilityRole="button"
                    accessibilityState={{ selected: on }} accessibilityLabel={fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long' })}
                    style={{ width: 56, paddingVertical: 8, borderRadius: radius.cell, alignItems: 'center', backgroundColor: on ? color.accent : color.fill }}>
                    <Text style={[type.caption, { color: on ? color.onAccent : color.text2 }]}>{fmtDate(iso, { weekday: 'short' })}</Text>
                    <Text style={[type.title3, { color: on ? color.onAccent : color.text }]}>{Number(day)}</Text>
                    <Text style={[type.caption, { color: on ? color.onAccent : color.text2 }]}>{fmtDate(iso, { month: 'short' })}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}
          {errors.date ? <Text style={[type.footnote, { color: color.red, padding: space.l, paddingTop: 0 }]}>{errors.date}</Text> : null}
        </Section>

        <Section>
          <Choice title="Time of day" value={d.slot} onChange={(v) => set({ slot: v })}
            options={CATALOG.slots.map((x) => [x.key, x.label])} />
        </Section>

        <Section header="Anything Pandit Ji should know?" footer="Optional. Your community or tradition, number of people, gotra, a nearby landmark.">
          <Field multiline maxLength={600} placeholder="Notes" value={d.notes} onChangeText={(v) => set({ notes: v })}
            style={{ minHeight: 90 }} />
        </Section>
      </>
    );
  }

  function soonBox() {
    const c = cityBySlug(d.city);
    const name = d.mode === 'online' ? '' : (c ? c.name : (d.otherCity || 'your city'));
    const key = d.mode === 'online'
      ? `country:${countryBySlug(d.country) ? d.country : (d.country === 'india' ? 'india' : 'other')}:${(countryBySlug(d.country) || {}).name || (d.country === 'india' ? 'India (online)' : d.abroadCity)}`
      : `city:${c ? c.slug : 'other'}:${c ? c.name : d.otherCity}`;
    const open = LIVE_CITIES.map((x) => x.name).join(', ');
    return (
      <View style={{ margin: space.l, marginTop: space.xl, padding: space.l, borderRadius: radius.card, backgroundColor: color.card, gap: space.s }}>
        <Text style={[type.caption, { color: color.orange, fontWeight: '700' }]}>COMING SOON</Text>
        <Text style={[type.title3, { color: color.text }]}>{d.mode === 'online' ? 'Online puja is coming soon' : `Coming soon to ${name}`}</Text>
        <Text style={[type.subhead, { color: color.text2 }]}>
          {d.mode === 'online'
            ? 'We are preparing live online pujas with pandits in India. Tap below and we will tell you the day it opens.'
            : `We are bringing verified pandits to ${name}. Tap below and we will tell you the day bookings open there.`}
        </Text>
        {open && d.mode !== 'online' ? <Text style={[type.footnote, { color: color.text2 }]}>Pandit at home is open in {open} today.</Text> : null}
        {notified[key]
          ? <Text style={[type.subhead, { color: color.green, fontWeight: '600' }]}>Done. We will tell you as soon as it opens.</Text>
          : <Button title="Notify me when it opens" busy={busy} onPress={notifyMe} style={{ marginTop: space.s }} />}
        {errors.notify ? <Text style={[type.footnote, { color: color.red }]}>{errors.notify}</Text> : null}
      </View>
    );
  }

  function cityChoice() {
    return (
      <Choice title="City" value={d.city} error={errors.city} onChange={(v) => set({ city: v, addrId: null })}
        options={[...CATALOG.cities.map((c) => [c.slug, c.name, `${c.state}${c.live ? '' : ' · coming soon'}`]), ['other', 'Other city']]} />
    );
  }

  function stepAddress() {
    const open = placeOpen();
    const savedPicked = !!(addresses && addresses.some((a) => a.id === d.addrId));
    const addressErr = ['city', 'otherCity', 'state', 'house', 'locality', 'pincode'].some((k) => errors[k]);
    const showFields = !savedPicked || addressErr;

    const countryChoice = (
      <Choice title="Country" value={d.country} error={errors.country} onChange={(v) => set({ country: v })}
        options={[['india', 'India'], ...CATALOG.countries.map((c) => [c.slug, c.name, c.live ? c.tz : 'coming soon']), ['other', 'Other country']]} />
    );

    const saved = addresses && addresses.length && d.mode === 'home' ? (
      <Section header="Where should Pandit Ji come?">
        {addresses.map((a) => (
          <Row key={a.id} title={a.house_flat || 'Address'} subtitle={[a.street_area, a.city, a.pincode].filter(Boolean).join(', ')}
            right={<Check checked={d.addrId === a.id} />} onPress={() => applyAddress(a)} />
        ))}
        <Row title="Add a new address" subtitle="It will be saved to your account" right={<Check checked={!savedPicked} />}
          onPress={() => set({ addrId: 'new', house: '', locality: '', landmark: '', pincode: '' })} />
      </Section>
    ) : null;

    if (open === false) {
      return (
        <>
          {d.mode === 'online' ? <Section>{countryChoice}</Section> : <>{saved}<Section>{cityChoice()}{d.city === 'other' ? <Field label="City name" maxLength={60} value={d.otherCity} onChangeText={(v) => set({ otherCity: v })} error={errors.otherCity} /> : null}</Section></>}
          {soonBox()}
        </>
      );
    }

    const when = d.panditDecides ? 'Pandit Ji will suggest the muhurat' : fmtDate(d.date);
    return (
      <>
        {d.mode === 'online' ? (
          <Section footer="For an online puja the pandit joins a video call. We only need your country and city to schedule it in your time.">
            {countryChoice}
            <Field label="City" placeholder="e.g. New Jersey" maxLength={80} value={d.abroadCity}
              onChangeText={(v) => set({ abroadCity: v })} error={errors.abroadCity} />
          </Section>
        ) : (
          <>
            {saved}
            {showFields ? (
              <Section header={saved ? 'New address' : 'Where should Pandit Ji come?'}>
                {cityChoice()}
                {d.city === 'other' ? <Field label="City name" maxLength={60} value={d.otherCity} onChangeText={(v) => set({ otherCity: v })} error={errors.otherCity} /> : null}
                {d.city === 'other' ? <Field label="State" maxLength={60} value={d.state} onChangeText={(v) => set({ state: v })} error={errors.state} /> : null}
                <Field label="House / flat no., floor, building" placeholder="e.g. Flat 204, Tower B" maxLength={120}
                  textContentType="streetAddressLine1" value={d.house} onChangeText={(v) => set({ house: v })} error={errors.house} />
                <Field label="Area / locality" placeholder="e.g. Malviya Nagar" maxLength={120}
                  textContentType="streetAddressLine2" value={d.locality} onChangeText={(v) => set({ locality: v })} error={errors.locality} />
                <Field label="Pincode" placeholder="6 digits" keyboardType="number-pad" maxLength={6} textContentType="postalCode"
                  value={d.pincode} onChangeText={(v) => set({ pincode: v.replace(/\D/g, '') })} error={errors.pincode} />
                <Field label="Landmark (optional)" placeholder="e.g. near the Shiv temple" maxLength={120}
                  value={d.landmark} onChangeText={(v) => set({ landmark: v })} />
              </Section>
            ) : null}
          </>
        )}

        <Section header="Summary">
          <Row title="Puja" value={`${pujaName} · ${d.samagri === 'with' ? 'with samagri' : 'without samagri'}`} onPress={() => setStep(1)} />
          <Row title="When" value={`${when} · ${slotLabel(d.slot)}`} onPress={() => setStep(1)} />
          <Row title="Name" value={`${d.name} · ${d.language}`} onPress={() => setStep(0)} />
        </Section>

        <Section>
          <Row
            title="I agree that our team may call me about this booking, and to the Terms."
            right={<Switch value={d.agree} onValueChange={(v) => set({ agree: v })} trackColor={{ true: color.accent }} accessibilityLabel="Agree to be called and to the Terms" />}
          />
          <Row title="Read the Terms" chevron onPress={() => Linking.openURL(TERMS_URL)} />
        </Section>
        {errors.agree ? <Text style={[type.footnote, { color: color.red, marginHorizontal: space.xxl, marginTop: 6 }]}>{errors.agree}</Text> : null}
        {errors.form ? <Text style={[type.subhead, { color: color.red, margin: space.l }]}>{errors.form}</Text> : null}
      </>
    );
  }

  function doneView() {
    const steps = [
      ['Request received', 'Just now', true],
      ['Our team calls you', 'Usually within 30 to 40 minutes, 8 am to 9 pm', false],
      ['Pandit assigned and confirmed', 'Name, date and final price agreed with you', false],
      ['Puja performed', 'Pay Pandit Ji after the puja', false],
    ];
    return (
      <Screen>
        <View style={{ alignItems: 'center', marginTop: space.xxl, gap: space.s, paddingHorizontal: space.l }}>
          <Icon name="checkmark.circle.fill" size={64} tint={color.green} />
          <Text style={[type.title2, { color: color.text, textAlign: 'center' }]}>Your request has been sent</Text>
          <Text style={[type.callout, { color: color.text2 }]} selectable>Booking number {done.reference}</Text>
        </View>
        <Section header="What happens next">
          {steps.map(([t, sub, ok]) => (
            <Row key={t} title={t} subtitle={sub}
              left={<Icon name={ok ? 'checkmark.circle.fill' : 'clock'} size={20} tint={ok ? color.green : color.gray} />} />
          ))}
        </Section>
        <Section footer={`Nothing has been charged. Keep your phone nearby: our team will call you on +91 ${(session.user && session.user.phone) || ''}.`} />
        <View style={{ padding: space.l, gap: space.m }}>
          <Button title="See my bookings" onPress={() => { navigation.goBack(); navigation.navigate('Tabs', { screen: 'MyPujas' }); }} />
          <Button title="Done" kind="tinted" onPress={() => navigation.goBack()} />
        </View>
      </Screen>
    );
  }

  if (done) return doneView();

  const blocked = step === 2 && placeOpen() === false;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={56}>
      <View style={{ paddingHorizontal: space.l, paddingTop: space.m }}>
        <Text style={[type.title2, { color: color.text }]} numberOfLines={2}>{pujaName || 'Choose your puja'}</Text>
        <View style={{ marginTop: space.m }}>
          <Segmented accessibilityLabel="Where the puja happens" value={d.mode} onChange={(v) => set({ mode: v })}
            options={[['home', 'Pandit at home'], ['online', 'Online puja']]} />
        </View>
      </View>
      <Stepper step={step} online={d.mode === 'online'} />
      <ScrollView ref={scroller} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentContainerStyle={{ paddingBottom: space.xl }}>
        {[stepDetails, stepPuja, stepAddress][step]()}
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: space.l, marginTop: space.xl }}>
          {['Nothing to pay now', 'Verified pandits', 'Pay after the puja'].map((t) => (
            <Text key={t} style={[type.caption, { color: color.text2 }]}>✓ {t}</Text>
          ))}
        </View>
      </ScrollView>
      <View style={{
        flexDirection: 'row', gap: space.m, paddingHorizontal: space.l, paddingTop: space.m,
        paddingBottom: Math.max(insets.bottom, space.l), borderTopWidth: 0.5, borderTopColor: color.line, backgroundColor: color.bg,
      }}>
        {step > 0 ? <Button title="Back" kind="tinted" onPress={() => { setErrors({}); setStep(step - 1); }} style={{ flex: 1 }} /> : null}
        {!blocked ? (
          <Button title={step === 2 ? 'Confirm booking' : 'Continue'} busy={busy && step === 2} onPress={next} style={{ flex: 2 }} />
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}
