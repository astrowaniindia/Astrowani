// Book a Pandit: the app's version of the website's 3-step booking
// (astrowani-website/aw/puja-booking.js), posting to the same endpoint.
//
//   1 Puja        which puja, at home or online, with or without samagri
//   2 When        a date or "Pandit Ji decides", time of day, language, notes
//   3 Where       name, address (home) or country and city (online), confirm
//
// The customer is already signed in, so the website's OTP step is not needed:
// the server takes the phone number from the account.
//
// Only cities (and countries) marked live take bookings. Any other place shows
// "coming soon" and a Notify me button instead of Confirm, the same as the website.
//
// A booking is a request: nothing is charged and there is no cancel button here.
// Only the team can cancel a puja booking (owner's rule).
import React, { useContext, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { LanguageContext } from '../../context/LanguageContext';
import DateTimePicker from '../../components/ThemedDateTimePicker';
import { captureEvent } from '../../utils/Analytics';
import { getPujaCatalog, createPujaBooking, joinPujaWaitlist } from '../../api/PujaApi';
import FALLBACK from './pujaCatalogFallback';
import { pujaName, todayIst, isoDate, prettyDate } from './pujaHelpers';

// Which step each server field lives on, so an error from the server opens the
// step that can fix it.
const FIELD_STEP = {
  puja: 0, otherPuja: 0, mode: 0,
  date: 1,
  name: 2, city: 2, state: 2, house: 2, locality: 2, pincode: 2, country: 2, abroadCity: 2,
};

const STEPS = ['puja.stepPuja', 'puja.stepWhen', 'puja.stepWhere'];

// Top-level on purpose: a component declared inside the screen is a new type on
// every render, which remounts each TextInput and closes the keyboard per keystroke.
const Err = ({ msg }) => (msg ? <Text style={styles.err}>{msg}</Text> : null);

const Chip = ({ on, label, sub, onPress, muted }) => (
  <TouchableOpacity activeOpacity={0.85} onPress={onPress} style={[styles.chip, on && styles.chipOn]}>
    <Text style={[styles.chipTxt, on && styles.chipTxtOn, muted && !on && styles.chipMuted]}>{label}</Text>
    {sub ? <Text style={[styles.chipSub, on && styles.chipTxtOn]}>{sub}</Text> : null}
  </TouchableOpacity>
);

const Segment = ({ value, options, onChange }) => (
  <View style={styles.segment}>
    {options.map(([key, label, sub]) => (
      <TouchableOpacity key={key} activeOpacity={0.85} onPress={() => onChange(key)}
        style={[styles.segItem, value === key && styles.segItemOn]}>
        <Text style={[styles.segTxt, value === key && styles.segTxtOn]}>{label}</Text>
        {sub ? <Text style={[styles.segSub, value === key && styles.segTxtOn]}>{sub}</Text> : null}
      </TouchableOpacity>
    ))}
  </View>
);

const Field = ({ label, error, children }) => (
  <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    {children}
    <Err msg={error} />
  </View>
);

const PujaBooking = ({ navigation, route }) => {
  const { t, language } = useContext(LanguageContext);
  const [catalog, setCatalog] = useState(FALLBACK);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const [done, setDone] = useState(null);
  const [showPicker, setShowPicker] = useState(false);
  const [notified, setNotified] = useState(false);
  const [phone, setPhone] = useState('');

  const [d, setD] = useState({
    puja: route?.params?.pujaSlug || '',
    otherPuja: '',
    // The puja home's city and country cards open booking with the place already chosen.
    mode: route?.params?.mode === 'online' ? 'online' : 'home',
    samagri: 'without',
    date: '',
    panditDecides: false,
    slot: 'any',
    // Pandit Ji's language starts as the app's own when a pandit can speak it (Tamil,
    // Telugu, Kannada, English...), else Hindi. The customer can change it.
    language: (FALLBACK.languages || []).includes(language) ? language : 'Hindi',
    notes: '',
    name: '',
    city: route?.params?.citySlug || '',
    house: '',
    locality: '',
    landmark: '',
    pincode: '',
    country: route?.params?.countrySlug || 'india',
    abroadCity: '',
    // A friend's share code (Share Astrowani, get a gift). Optional. The server decides
    // whether it counts (a NEW customer's first booking); nothing is promised here.
    friendCode: route?.params?.referralCode || '',
    agree: false,
  });
  const set = (patch) => {
    setD((prev) => ({ ...prev, ...patch }));
    setErrors((prev) => {
      const next = { ...prev };
      Object.keys(patch).forEach((k) => { delete next[k]; });
      delete next.form;
      return next;
    });
  };

  useEffect(() => {
    let alive = true;
    getPujaCatalog().then((c) => { if (alive) setCatalog(c); });
    (async () => {
      try {
        const u = JSON.parse((await AsyncStorage.getItem('userData')) || 'null');
        if (!alive || !u) return;
        if (u.name) setD((prev) => (prev.name ? prev : { ...prev, name: String(u.name) }));
        setPhone(String(u.phoneNumber || u.mobile || u.phone || ''));
      } catch (_) {
        // no stored profile: the name field simply starts empty
      }
    })();
    captureEvent('puja_booking_opened', { puja: route?.params?.pujaSlug || null, surface: 'app' });
    return () => { alive = false; };
  }, [route?.params?.pujaSlug]);

  const cityObj = useMemo(() => (catalog.cities || []).find((c) => c.slug === d.city), [catalog, d.city]);
  const countryObj = useMemo(() => (catalog.countries || []).find((c) => c.slug === d.country), [catalog, d.country]);
  const pujaObj = useMemo(() => (catalog.pujas || []).find((p) => p.slug === d.puja), [catalog, d.puja]);

  // null: no place chosen yet; true: bookable; false: coming soon.
  const placeOpen = () => {
    if (d.mode === 'home') return d.city ? !!(cityObj && cityObj.live) : null;
    return d.country ? !!(countryObj && countryObj.live) : null;
  };

  const chosenPujaName = () => (d.puja === 'other' ? d.otherPuja : pujaName(pujaObj, language));

  function validate(s) {
    const e = {};
    if (s === 0) {
      if (!d.puja) e.puja = t('puja.errChoosePuja');
      if (d.puja === 'other' && d.otherPuja.trim().length < 3) e.otherPuja = t('puja.errOtherPuja');
    } else if (s === 1) {
      if (!d.panditDecides) {
        if (!d.date) e.date = t('puja.errDate');
        else if (d.date < todayIst()) e.date = t('puja.errDatePast');
      }
    } else if (s === 2) {
      if (d.name.trim().length < 2) e.name = t('puja.errName');
      if (d.mode === 'home') {
        if (!d.city) e.city = t('puja.errCity');
        if (!d.house.trim()) e.house = t('puja.errHouse');
        if (!d.locality.trim()) e.locality = t('puja.errLocality');
        if (!/^[1-9]\d{5}$/.test(d.pincode)) e.pincode = t('puja.errPincode');
      } else {
        if (!d.country) e.country = t('puja.errCountry');
        if (!d.abroadCity.trim()) e.abroadCity = t('puja.errAbroadCity');
      }
      if (!d.agree) e.agree = t('puja.errAgree');
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  const next = () => {
    if (!validate(step)) return;
    if (step < 2) setStep(step + 1);
    else submit();
  };

  async function submit() {
    if (busy) return;
    setBusy(true);
    try {
      const body = {
        pujaSlug: d.puja,
        otherPuja: d.puja === 'other' ? d.otherPuja.trim() : undefined,
        samagri: d.samagri === 'with',
        mode: d.mode,
        language: d.language,
        preferredDate: d.panditDecides ? null : d.date,
        panditDecides: !!d.panditDecides,
        timeSlot: d.slot,
        notes: d.notes.trim() || undefined,
        customerName: d.name.trim(),
        referralCode: d.friendCode.trim().toUpperCase() || undefined,
      };
      if (d.mode === 'home') {
        Object.assign(body, {
          citySlug: d.city,
          addressLine: d.house.trim(),
          locality: d.locality.trim(),
          landmark: d.landmark.trim() || undefined,
          pincode: d.pincode,
        });
      } else {
        Object.assign(body, { countrySlug: d.country, cityName: d.abroadCity.trim() });
      }
      const booking = await createPujaBooking(body);
      captureEvent('puja_booking_requested', { puja: d.puja, samagri: d.samagri, mode: d.mode, city: d.city || d.country, surface: 'app' });
      setDone(booking || { reference: '' });
    } catch (err) {
      const field = err?.field;
      const msg = err?.message || t('puja.errGeneric');
      if (field && FIELD_STEP[field] != null) {
        setStep(FIELD_STEP[field]);
        setErrors({ [field]: msg });
      } else {
        setErrors({ form: msg });
      }
      captureEvent('puja_booking_failed', { code: err?.code || null, field: field || null, surface: 'app' });
    } finally {
      setBusy(false);
    }
  }

  async function notifyMe() {
    if (busy) return;
    setBusy(true);
    try {
      await joinPujaWaitlist(d.mode === 'home'
        ? { kind: 'city', place: d.city, puja: d.puja || undefined }
        : { kind: 'country', place: d.country, puja: d.puja || undefined });
      setNotified(true);
      captureEvent('puja_waitlist_joined', { place: d.mode === 'home' ? d.city : d.country, surface: 'app' });
    } catch (err) {
      Alert.alert(t('common.error'), err?.message || t('puja.errGeneric'));
    } finally {
      setBusy(false);
    }
  }

  const input = (k, props = {}) => (
    <TextInput
      value={d[k]}
      onChangeText={(v) => set({ [k]: v })}
      style={[styles.input, errors[k] && styles.inputErr, props.multiline && styles.inputMulti]}
      placeholderTextColor="#a8978f"
      {...props}
    />
  );

  // ── steps ─────────────────────────────────────────────────────────────────
  // Plain functions, not components: a component defined inside the screen would
  // remount every input on each keystroke and close the keyboard.
  const stepPuja = () => (
    <>
      <Field label={t('puja.whichPuja')} error={errors.puja}>
        <View style={styles.chips}>
          {(catalog.pujas || []).map((p) => (
            <Chip key={p.slug} on={d.puja === p.slug} label={pujaName(p, language)} onPress={() => set({ puja: p.slug })} />
          ))}
          <Chip on={d.puja === 'other'} label={t('puja.otherPuja')} onPress={() => set({ puja: 'other' })} />
        </View>
      </Field>
      {d.puja === 'other' ? (
        <Field label={t('puja.otherPujaName')} error={errors.otherPuja}>
          {input('otherPuja', { placeholder: t('puja.otherPujaPlaceholder'), maxLength: 80 })}
        </Field>
      ) : null}
      <Field label={t('puja.whereLabel')} error={errors.mode}>
        <Segment value={d.mode} onChange={(v) => set({ mode: v })}
          options={[['home', t('puja.modeHome'), t('puja.modeHomeSub')], ['online', t('puja.modeOnline'), t('puja.modeOnlineSub')]]} />
      </Field>
      <Field label={t('puja.samagriLabel')}>
        <Segment value={d.samagri} onChange={(v) => set({ samagri: v })}
          options={[['with', t('puja.samagriWith'), t('puja.samagriWithSub')], ['without', t('puja.samagriWithout'), t('puja.samagriWithoutSub')]]} />
      </Field>
    </>
  );

  const stepWhen = () => (
    <>
      <Field label={t('puja.dateLabel')} error={errors.date}>
        <TouchableOpacity
          activeOpacity={0.85}
          disabled={d.panditDecides}
          onPress={() => setShowPicker(true)}
          style={[styles.input, styles.dateBtn, errors.date && styles.inputErr, d.panditDecides && styles.disabled]}>
          <Icon name="event" size={moderateScale(18)} color={COLORS.AstroMaroon} />
          <Text style={styles.dateTxt}>{d.date ? prettyDate(d.date, language) : t('puja.chooseDate')}</Text>
        </TouchableOpacity>
        <TouchableOpacity activeOpacity={0.85} style={styles.check} onPress={() => set({ panditDecides: !d.panditDecides, date: '' })}>
          <Icon name={d.panditDecides ? 'check-box' : 'check-box-outline-blank'} size={moderateScale(20)} color={COLORS.AstroMaroon} />
          <Text style={styles.checkTxt}>{t('puja.panditDecides')}</Text>
        </TouchableOpacity>
      </Field>
      <Field label={t('puja.timeLabel')}>
        <View style={styles.chips}>
          {(catalog.slots || []).map((s) => (
            <Chip key={s.key} on={d.slot === s.key} label={t(`puja.slot_${s.key}`)} onPress={() => set({ slot: s.key })} />
          ))}
        </View>
      </Field>
      <Field label={t('puja.languageLabel')}>
        <View style={styles.chips}>
          {(catalog.languages || []).map((l) => (
            <Chip key={l} on={d.language === l} label={t(`puja.lang_${l}`)} onPress={() => set({ language: l })} />
          ))}
        </View>
      </Field>
      <Field label={t('puja.notesLabel')}>
        {input('notes', { placeholder: t('puja.notesPlaceholder'), maxLength: 600, multiline: true })}
      </Field>
    </>
  );

  const summary = () => {
    const when = d.panditDecides ? t('puja.panditSuggests') : prettyDate(d.date, language);
    const rows = [
      [t('puja.sumPuja'), `${chosenPujaName()} · ${d.samagri === 'with' ? t('puja.withSamagri') : t('puja.withoutSamagri')}`, 0],
      [t('puja.sumWhen'), `${when} · ${t(`puja.slot_${d.slot}`)}`, 1],
      [t('puja.sumLanguage'), t(`puja.lang_${d.language}`), 1],
    ];
    return (
      <View style={styles.summary}>
        {rows.map(([k, v, s]) => (
          <View key={k} style={styles.sumRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sumKey}>{k}</Text>
              <Text style={styles.sumVal}>{v}</Text>
            </View>
            <TouchableOpacity onPress={() => setStep(s)}><Text style={styles.link}>{t('puja.edit')}</Text></TouchableOpacity>
          </View>
        ))}
      </View>
    );
  };

  const soonBox = () => (
    <View style={styles.soon}>
      <Icon name="schedule" size={moderateScale(20)} color={COLORS.AstroMaroon} />
      <View style={{ flex: 1, marginLeft: scale(8) }}>
        <Text style={styles.soonTitle}>
          {d.mode === 'home' ? t('puja.cityNotOpen', { city: cityObj ? cityObj.name : '' }) : t('puja.onlineNotOpen')}
        </Text>
        <Text style={styles.soonSub}>{notified ? t('puja.notifyDone') : t('puja.notifySub')}</Text>
        {!notified ? (
          <TouchableOpacity style={styles.notifyBtn} onPress={notifyMe} disabled={busy}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.notifyTxt}>{t('puja.notifyMe')}</Text>}
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );

  const stepWhere = () => {
    const open = placeOpen();
    return (
      <>
        <Field label={t('puja.yourName')} error={errors.name}>
          {input('name', { placeholder: t('puja.fullName'), maxLength: 80, autoComplete: 'name' })}
        </Field>
        {phone ? (
          <View style={styles.field}>
            <Text style={styles.label}>{t('puja.mobile')}</Text>
            <Text style={styles.phone}>+91 {phone}  <Text style={styles.verified}>✓ {t('puja.verified')}</Text></Text>
          </View>
        ) : null}

        {d.mode === 'home' ? (
          <Field label={t('puja.cityLabel')} error={errors.city}>
            <View style={styles.chips}>
              {(catalog.cities || []).map((c) => (
                <Chip key={c.slug} on={d.city === c.slug} muted={!c.live}
                  label={c.name} sub={c.live ? t('puja.open') : t('puja.soon')}
                  onPress={() => { set({ city: c.slug }); setNotified(false); }} />
              ))}
            </View>
          </Field>
        ) : (
          <Field label={t('puja.countryLabel')} error={errors.country}>
            <View style={styles.chips}>
              {[{ slug: 'india', name: t('puja.india'), live: !!(catalog.countries || []).find((c) => c.slug === 'india' && c.live) },
                ...(catalog.countries || [])].map((c) => (
                <Chip key={c.slug} on={d.country === c.slug} muted={!c.live}
                  label={c.name} sub={c.live ? t('puja.open') : t('puja.soon')}
                  onPress={() => { set({ country: c.slug }); setNotified(false); }} />
              ))}
            </View>
          </Field>
        )}

        {open === false ? soonBox() : null}

        {open === true && d.mode === 'home' ? (
          <>
            <Field label={t('puja.house')} error={errors.house}>
              {input('house', { placeholder: t('puja.housePlaceholder'), maxLength: 120 })}
            </Field>
            <Field label={t('puja.locality')} error={errors.locality}>
              {input('locality', { placeholder: t('puja.localityPlaceholder'), maxLength: 120 })}
            </Field>
            <Field label={t('puja.pincode')} error={errors.pincode}>
              {input('pincode', { placeholder: t('puja.pincodePlaceholder'), maxLength: 6, keyboardType: 'number-pad' })}
            </Field>
            <Field label={t('puja.landmark')}>
              {input('landmark', { placeholder: t('puja.landmarkPlaceholder'), maxLength: 120 })}
            </Field>
          </>
        ) : null}

        {open === true && d.mode === 'online' ? (
          <Field label={t('puja.abroadCity')} error={errors.abroadCity}>
            {input('abroadCity', { placeholder: t('puja.abroadCityPlaceholder'), maxLength: 80 })}
          </Field>
        ) : null}

        {open === true ? (
          <>
            <Field label={t('puja.friendCode')}>
              {input('friendCode', { placeholder: t('puja.friendCodePlaceholder'), maxLength: 16, autoCapitalize: 'characters', autoCorrect: false })}
            </Field>
            {summary()}
            <TouchableOpacity activeOpacity={0.85} style={styles.check} onPress={() => set({ agree: !d.agree })}>
              <Icon name={d.agree ? 'check-box' : 'check-box-outline-blank'} size={moderateScale(20)} color={errors.agree ? '#c62828' : COLORS.AstroMaroon} />
              <Text style={styles.checkTxt}>{t('puja.agree')}</Text>
            </TouchableOpacity>
            <Err msg={errors.agree} />
          </>
        ) : null}
        {errors.form ? <Text style={[styles.err, styles.formErr]}>{errors.form}</Text> : null}
      </>
    );
  };

  // ── done ──────────────────────────────────────────────────────────────────
  if (done) {
    const timeline = [
      [t('puja.tlReceived'), t('puja.tlReceivedSub'), true],
      [t('puja.tlCall'), t('puja.tlCallSub'), false],
      [t('puja.tlAssigned'), t('puja.tlAssignedSub'), false],
      [t('puja.tlPerformed'), t('puja.tlPerformedSub'), false],
    ];
    return (
      <ScrollView style={styles.page} contentContainerStyle={styles.doneWrap}>
        <View style={styles.tick}><Icon name="check" size={moderateScale(34)} color="#fff" /></View>
        <Text style={styles.doneTitle}>{t('puja.doneTitle')}</Text>
        {done.reference ? (
          <Text style={styles.doneRef}>{t('puja.bookingNumber')} <Text style={styles.doneRefB}>{done.reference}</Text></Text>
        ) : null}
        <View style={styles.timeline}>
          {timeline.map(([a, b, ok]) => (
            <View key={a} style={styles.tlRow}>
              <Icon name={ok ? 'check-circle' : 'radio-button-unchecked'} size={moderateScale(18)} color={ok ? '#2e7d32' : '#b9a79e'} />
              <View style={{ flex: 1, marginLeft: scale(8) }}>
                <Text style={styles.tlTitle}>{a}</Text>
                <Text style={styles.tlSub}>{b}</Text>
              </View>
            </View>
          ))}
        </View>
        <Text style={styles.note}>{phone ? t('puja.doneNotePhone', { phone: `+91 ${phone}` }) : t('puja.doneNote')}</Text>
        <View style={styles.footRow}>
          <TouchableOpacity style={[styles.btn, styles.btnGhost]} onPress={() => navigation.replace('MyPujas')}>
            <Text style={styles.btnGhostTxt}>{t('puja.seeMyBookings')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.btn, styles.btnMain]} onPress={() => navigation.goBack()}>
            <Text style={styles.btnMainTxt}>{t('puja.done')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    );
  }

  const body = [stepPuja, stepWhen, stepWhere][step]();
  const hideNext = step === 2 && placeOpen() !== true;

  return (
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.stepper}>
        {STEPS.map((k, i) => (
          <View key={k} style={styles.stepItem}>
            <View style={[styles.dot, i < step && styles.dotDone, i === step && styles.dotOn]}>
              <Text style={[styles.dotTxt, i <= step && styles.dotTxtOn]}>{i < step ? '✓' : i + 1}</Text>
            </View>
            <Text style={[styles.stepLabel, i === step && styles.stepLabelOn]} numberOfLines={1}>
              {i === 2 && d.mode === 'online' ? t('puja.stepWhereOnline') : t(k)}
            </Text>
          </View>
        ))}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {body}
        <View style={styles.trustRow}>
          {['puja.trustNothingNow', 'puja.trustVerified', 'puja.trustPayAfter'].map((k) => (
            <Text key={k} style={styles.trustTxt}>✓ {t(k)}</Text>
          ))}
        </View>
      </ScrollView>
      <View style={styles.foot}>
        {step > 0 ? (
          <TouchableOpacity style={[styles.btn, styles.btnGhost]} onPress={() => { setErrors({}); setStep(step - 1); }}>
            <Text style={styles.btnGhostTxt}>{t('puja.back')}</Text>
          </TouchableOpacity>
        ) : <View style={styles.btnSpacer} />}
        {hideNext ? <View style={styles.btnSpacer} /> : (
          <TouchableOpacity style={[styles.btn, styles.btnMain]} onPress={next} disabled={busy}>
            {busy ? <ActivityIndicator color="#fff" /> : (
              <Text style={styles.btnMainTxt}>{step === 2 ? t('puja.confirm') : t('puja.continue')}</Text>
            )}
          </TouchableOpacity>
        )}
      </View>
      {showPicker ? (
        <DateTimePicker
          value={d.date ? new Date(`${d.date}T00:00:00`) : new Date()}
          mode="date"
          minimumDate={new Date()}
          maximumDate={new Date(Date.now() + 365 * 24 * 3600 * 1000)}
          onChange={(event, date) => {
            setShowPicker(false);
            if (event?.type === 'set' && date) set({ date: isoDate(date) });
          }}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.AstroSoftOrange },
  stepper: {
    flexDirection: 'row', backgroundColor: '#fff', paddingVertical: verticalScale(10), paddingHorizontal: scale(10),
    borderBottomWidth: 1, borderBottomColor: 'rgba(89,42,25,0.1)',
  },
  stepItem: { flex: 1, alignItems: 'center' },
  dot: {
    width: moderateScale(26), height: moderateScale(26), borderRadius: moderateScale(13),
    borderWidth: 1.5, borderColor: '#c9b5ab', alignItems: 'center', justifyContent: 'center',
  },
  dotOn: { backgroundColor: COLORS.AstroMaroon, borderColor: COLORS.AstroMaroon },
  dotDone: { backgroundColor: '#2e7d32', borderColor: '#2e7d32' },
  dotTxt: { fontFamily: 'Lato-Bold', fontSize: moderateScale(12), color: '#8a766c' },
  dotTxtOn: { color: '#fff' },
  stepLabel: { marginTop: verticalScale(4), fontSize: moderateScale(11.5), fontFamily: 'Lato-Regular', color: '#8a766c' },
  stepLabelOn: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold' },
  body: { padding: scale(15), paddingBottom: verticalScale(30) },
  field: { marginBottom: verticalScale(14) },
  label: { fontSize: moderateScale(13.5), fontFamily: 'Lato-Bold', color: '#3a2318', marginBottom: verticalScale(6) },
  input: {
    backgroundColor: '#fff', borderRadius: moderateScale(10), borderWidth: 1, borderColor: 'rgba(89,42,25,0.2)',
    paddingHorizontal: scale(12), paddingVertical: verticalScale(Platform.OS === 'ios' ? 11 : 8),
    fontSize: moderateScale(14), color: '#2a1810', fontFamily: 'Lato-Regular',
  },
  inputMulti: { minHeight: verticalScale(70), textAlignVertical: 'top' },
  inputErr: { borderColor: '#c62828' },
  disabled: { opacity: 0.5 },
  dateBtn: { flexDirection: 'row', alignItems: 'center' },
  dateTxt: { marginLeft: scale(8), fontSize: moderateScale(14), color: '#2a1810', fontFamily: 'Lato-Regular' },
  err: { marginTop: verticalScale(4), color: '#c62828', fontSize: moderateScale(12), fontFamily: 'Lato-Regular' },
  formErr: { marginTop: verticalScale(8), fontSize: moderateScale(13) },
  chips: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -scale(3) },
  chip: {
    margin: scale(3), paddingVertical: verticalScale(7), paddingHorizontal: scale(11), borderRadius: moderateScale(18),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.25)', backgroundColor: '#fff',
  },
  chipOn: { backgroundColor: COLORS.AstroMaroon, borderColor: COLORS.AstroMaroon },
  chipTxt: { fontSize: moderateScale(13), fontFamily: 'Lato-Bold', color: '#3a2318' },
  chipTxtOn: { color: '#fff' },
  chipMuted: { color: '#8a766c' },
  chipSub: { fontSize: moderateScale(10.5), fontFamily: 'Lato-Regular', color: '#8a766c' },
  segment: { flexDirection: 'row' },
  segItem: {
    flex: 1, marginHorizontal: scale(3), paddingVertical: verticalScale(9), paddingHorizontal: scale(8),
    borderRadius: moderateScale(10), borderWidth: 1, borderColor: 'rgba(89,42,25,0.25)', backgroundColor: '#fff', alignItems: 'center',
  },
  segItemOn: { backgroundColor: COLORS.AstroMaroon, borderColor: COLORS.AstroMaroon },
  segTxt: { fontSize: moderateScale(13.5), fontFamily: 'Lato-Bold', color: '#3a2318' },
  segSub: { marginTop: verticalScale(2), fontSize: moderateScale(11), fontFamily: 'Lato-Regular', color: '#8a766c', textAlign: 'center' },
  segTxtOn: { color: '#fff' },
  check: { flexDirection: 'row', alignItems: 'flex-start', marginTop: verticalScale(8) },
  checkTxt: { flex: 1, marginLeft: scale(6), fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: '#3a2318', lineHeight: moderateScale(18) },
  phone: { fontSize: moderateScale(14), fontFamily: 'Lato-Bold', color: '#3a2318' },
  verified: { color: '#2e7d32', fontSize: moderateScale(12) },
  soon: {
    flexDirection: 'row', backgroundColor: '#fff6ec', borderRadius: moderateScale(12), padding: scale(12),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.2)', marginBottom: verticalScale(14),
  },
  soonTitle: { fontSize: moderateScale(14), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon },
  soonSub: { marginTop: verticalScale(3), fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: '#5b4a42' },
  notifyBtn: {
    marginTop: verticalScale(10), alignSelf: 'flex-start', backgroundColor: COLORS.AstroMaroon,
    borderRadius: moderateScale(18), paddingVertical: verticalScale(7), paddingHorizontal: scale(16), minWidth: scale(110), alignItems: 'center',
  },
  notifyTxt: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(13) },
  summary: {
    backgroundColor: '#fff', borderRadius: moderateScale(12), padding: scale(12),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.12)', marginBottom: verticalScale(6),
  },
  sumRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: verticalScale(5) },
  sumKey: { fontSize: moderateScale(11.5), fontFamily: 'Lato-Regular', color: '#8a766c' },
  sumVal: { fontSize: moderateScale(13.5), fontFamily: 'Lato-Bold', color: '#3a2318' },
  link: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(13), textDecorationLine: 'underline' },
  trustRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', marginTop: verticalScale(10) },
  trustTxt: { marginHorizontal: scale(6), fontSize: moderateScale(11.5), fontFamily: 'Lato-Bold', color: '#2e4d2f' },
  foot: {
    flexDirection: 'row', padding: scale(12), backgroundColor: '#fff',
    borderTopWidth: 1, borderTopColor: 'rgba(89,42,25,0.1)',
  },
  footRow: { flexDirection: 'row', marginTop: verticalScale(18) },
  btn: {
    flex: 1, marginHorizontal: scale(5), borderRadius: moderateScale(22), paddingVertical: verticalScale(11),
    alignItems: 'center', justifyContent: 'center',
  },
  btnSpacer: { flex: 1, marginHorizontal: scale(5) },
  btnMain: { backgroundColor: COLORS.AstroMaroon },
  btnMainTxt: { color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5) },
  btnGhost: { borderWidth: 1.5, borderColor: COLORS.AstroMaroon, backgroundColor: '#fff' },
  btnGhostTxt: { color: COLORS.AstroMaroon, fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5) },
  doneWrap: { padding: scale(20), alignItems: 'stretch' },
  tick: {
    alignSelf: 'center', width: moderateScale(64), height: moderateScale(64), borderRadius: moderateScale(32),
    backgroundColor: '#2e7d32', alignItems: 'center', justifyContent: 'center', marginTop: verticalScale(10),
  },
  doneTitle: { marginTop: verticalScale(12), textAlign: 'center', fontSize: moderateScale(20), fontFamily: 'Lato-Bold', color: COLORS.AstroMaroon },
  doneRef: { marginTop: verticalScale(4), textAlign: 'center', fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: '#5b4a42' },
  doneRefB: { fontFamily: 'Lato-Bold', color: '#3a2318' },
  timeline: {
    marginTop: verticalScale(18), backgroundColor: '#fff', borderRadius: moderateScale(12), padding: scale(14),
    borderWidth: 1, borderColor: 'rgba(89,42,25,0.12)',
  },
  tlRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: verticalScale(10) },
  tlTitle: { fontSize: moderateScale(13.5), fontFamily: 'Lato-Bold', color: '#3a2318' },
  tlSub: { fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: '#7a6a62' },
  note: { marginTop: verticalScale(14), fontSize: moderateScale(13), fontFamily: 'Lato-Regular', color: '#5b4a42', textAlign: 'center', lineHeight: moderateScale(19) },
});

export default PujaBooking;
