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
//
// Look (owner, 2026-12-14: "make it like the puja profiles"): photo tiles for the
// pujas, white section cards with an icon each, option cards instead of plain chips,
// city photo cards, and a photo card for "coming soon". As on the puja home, the
// city cards carry no open/soon label: choosing the city is what tells you.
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
  Image,
  useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Icon from 'react-native-vector-icons/MaterialIcons';
import MCIcon from 'react-native-vector-icons/MaterialCommunityIcons';
import { COLORS } from '../../Theme/Colors';
import { moderateScale, scale, verticalScale } from '../../utils/Scaling';
import { LanguageContext } from '../../context/LanguageContext';
import DateTimePicker from '../../components/ThemedDateTimePicker';
import { captureEvent } from '../../utils/Analytics';
import { getPujaCatalog, createPujaBooking, joinPujaWaitlist } from '../../api/PujaApi';
import FALLBACK from './pujaCatalogFallback';
import PUJA_IMAGES from './pujaImages';
import { searchPujas } from './pujaSearch';
import { CITY_PHOTOS, COUNTRY_PHOTOS } from './pujaPhotos';
import { pujaName, pujaAltName, hoursText, searchText, todayIst, isoDate, prettyDate, CATEGORY_ICON, GOLD, CREAM } from './pujaHelpers';

const MAROON = COLORS.AstroMaroon;
const INK = '#3a2318';
const SOFT = '#7a6a62';
const TINT = '#fbeee0';
// Shown under the search box before anything is typed (owner, 2026-12-14: a search bar
// and only the most common pujas, not all of them at once).
const POPULAR = ['griha-pravesh-puja', 'satyanarayan-puja', 'rudrabhishek-puja'];
const SLOT_ICON = { morning: 'weather-sunset-up', afternoon: 'white-balance-sunny', evening: 'weather-sunset', any: 'clock-outline' };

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

const Chip = ({ on, label, onPress }) => (
  <TouchableOpacity activeOpacity={0.85} onPress={onPress} style={[styles.chip, on && styles.chipOn]}>
    <Text style={[styles.chipTxt, on && styles.chipTxtOn]}>{label}</Text>
  </TouchableOpacity>
);

// A white card per question, with a small icon, so each choice reads as its own block.
const Section = ({ icon, title, error, children }) => (
  <View style={styles.section}>
    {title ? (
      <View style={styles.secHead}>
        <View style={styles.secIcon}><MCIcon name={icon} size={moderateScale(17)} color={MAROON} /></View>
        <Text style={styles.secTitle}>{title}</Text>
      </View>
    ) : null}
    {children}
    <Err msg={error} />
  </View>
);

// Side-by-side choice cards: an icon, a label, a short line, and a tick when chosen.
const Options = ({ value, options, onChange }) => (
  <View style={styles.optRow}>
    {options.map(([key, icon, label, sub]) => {
      const on = value === key;
      return (
        <TouchableOpacity key={key} activeOpacity={0.85} onPress={() => onChange(key)} style={[styles.opt, on && styles.optOn]}>
          <View style={[styles.optIcon, on && styles.optIconOn]}>
            <MCIcon name={icon} size={moderateScale(22)} color={on ? GOLD : MAROON} />
          </View>
          <Text style={styles.optTxt}>{label}</Text>
          {sub ? <Text style={styles.optSub}>{sub}</Text> : null}
          <View style={[styles.radio, on && styles.radioOn]}>{on ? <Icon name="check" size={moderateScale(13)} color="#fff" /> : null}</View>
        </TouchableOpacity>
      );
    })}
  </View>
);

// A photo card for a city or country. Chosen: a maroon ring and a tick.
const PlaceCard = ({ name, photo, on, onPress }) => (
  <TouchableOpacity activeOpacity={0.88} onPress={onPress} style={[styles.place, on && styles.placeOn]}>
    {photo ? <Image source={photo} style={styles.placeImg} resizeMode="cover" /> : <View style={[styles.placeImg, styles.placeBlank]} />}
    <View style={styles.placeShade} />
    <Text style={styles.placeName} numberOfLines={1}>{name}</Text>
    {on ? <View style={styles.placeTick}><Icon name="check" size={moderateScale(14)} color="#fff" /></View> : null}
  </TouchableOpacity>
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
  // The puja grid starts folded when the customer came from a puja's own page.
  const [picking, setPicking] = useState(!route?.params?.pujaSlug);
  const [q, setQ] = useState('');
  const { width } = useWindowDimensions();
  const tileW = (width - scale(32) - scale(32) - scale(20)) / 3;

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
  const pujaTile = (slug, label, img, icon) => {
    const on = d.puja === slug;
    return (
      <TouchableOpacity key={slug} activeOpacity={0.88} style={[styles.tile, { width: tileW }]}
        onPress={() => choose(slug)}>
        <View style={[styles.tileImgWrap, { height: tileW }, on && styles.tileOn]}>
          {img ? <Image source={img} style={styles.tileImg} resizeMode="cover" /> : (
            <View style={[styles.tileImg, styles.tileBlank]}><MCIcon name={icon} size={moderateScale(28)} color={MAROON} /></View>
          )}
          {on ? <View style={styles.tileTick}><Icon name="check" size={moderateScale(14)} color="#fff" /></View> : null}
        </View>
        <Text style={[styles.tileTxt, on && styles.tileTxtOn]} numberOfLines={2}>{label}</Text>
      </TouchableOpacity>
    );
  };

  const choose = (slug) => {
    set({ puja: slug });
    if (slug !== 'other') { setPicking(false); setQ(''); }
  };

  // The search box, then either the popular three (nothing typed) or the matches.
  const pickList = () => {
    const all = catalog.pujas || [];
    const typed = q.trim();
    const results = typed ? searchPujas(all, typed, searchText).slice(0, 6) : [];
    return (
      <>
        <View style={styles.search}>
          <Icon name="search" size={moderateScale(21)} color={MAROON} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('puja.searchPlaceholder')}
            placeholderTextColor="#a8978f"
            style={styles.searchInput}
            returnKeyType="search"
            autoCorrect={false}
            accessibilityLabel={t('puja.searchLabel')}
          />
          {q ? (
            <TouchableOpacity onPress={() => setQ('')} hitSlop={8} accessibilityLabel={t('puja.clearSearch')}>
              <Icon name="close" size={moderateScale(19)} color={SOFT} />
            </TouchableOpacity>
          ) : null}
        </View>

        {!typed ? (
          <>
            <Text style={styles.popularLabel}>{t('puja.popularPujas')}</Text>
            <View style={styles.grid}>
              {POPULAR.map((slug) => all.find((p) => p.slug === slug)).filter(Boolean)
                .map((p) => pujaTile(p.slug, pujaName(p, language), PUJA_IMAGES[p.slug]?.cover, CATEGORY_ICON[p.category] || 'flower'))}
            </View>
          </>
        ) : results.length ? (
          <View style={styles.results}>
            {results.map((p, i) => {
              const alt = pujaAltName(p, language);
              return (
                <TouchableOpacity key={p.slug} activeOpacity={0.85} style={[styles.result, i ? styles.resultLine : null]} onPress={() => choose(p.slug)}>
                  {PUJA_IMAGES[p.slug] ? <Image source={PUJA_IMAGES[p.slug].cover} style={styles.resultImg} /> : <View style={[styles.resultImg, styles.tileBlank]} />}
                  <View style={styles.resultBody}>
                    <Text style={styles.resultName} numberOfLines={1}>{pujaName(p, language)}</Text>
                    {alt ? <Text style={styles.resultAlt} numberOfLines={1}>{alt}</Text> : null}
                  </View>
                  <Icon name="chevron-right" size={moderateScale(22)} color={SOFT} />
                </TouchableOpacity>
              );
            })}
          </View>
        ) : (
          <Text style={styles.noMatch}>{t('puja.noMatch')}</Text>
        )}

        {/* Anything not in the list: booked as "Other puja", with what they typed as its name. */}
        <TouchableOpacity activeOpacity={0.85} style={[styles.otherRow, d.puja === 'other' && styles.optOn]}
          onPress={() => set({ puja: 'other', otherPuja: typed && !results.length ? typed : d.otherPuja })}>
          <View style={styles.otherPlus}><Icon name="add" size={moderateScale(20)} color={MAROON} /></View>
          <Text style={styles.otherTxt}>{typed && !results.length ? t('puja.bookAsOther', { name: typed }) : t('puja.otherPuja')}</Text>
          {d.puja === 'other' ? <Icon name="check-circle" size={moderateScale(20)} color={MAROON} /> : null}
        </TouchableOpacity>
      </>
    );
  };

  const stepPuja = () => {
    const chosen = pujaObj && !picking;
    const alt = chosen ? pujaAltName(pujaObj, language) : '';
    return (
      <>
        <Section icon="hands-pray" title={t('puja.whichPuja')} error={errors.puja}>
          {chosen ? (
            <View style={styles.picked}>
              {PUJA_IMAGES[d.puja] ? <Image source={PUJA_IMAGES[d.puja].cover} style={styles.pickedImg} /> : <View style={[styles.pickedImg, styles.tileBlank]} />}
              <View style={styles.pickedBody}>
                <Text style={styles.pickedName} numberOfLines={2}>{pujaName(pujaObj, language)}</Text>
                {alt ? <Text style={styles.pickedAlt} numberOfLines={1}>{alt}</Text> : null}
                <View style={styles.pickedMeta}>
                  <MCIcon name="clock-outline" size={moderateScale(13)} color={SOFT} />
                  <Text style={styles.pickedHours}>{hoursText(pujaObj.hours, t)}</Text>
                </View>
              </View>
              <TouchableOpacity onPress={() => setPicking(true)} hitSlop={10}>
                <Text style={styles.link}>{t('puja.change')}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            pickList()
          )}
          {d.puja === 'other' ? (
            <View style={styles.otherBox}>
              <Field label={t('puja.otherPujaName')} error={errors.otherPuja}>
                {input('otherPuja', { placeholder: t('puja.otherPujaPlaceholder'), maxLength: 80 })}
              </Field>
            </View>
          ) : null}
        </Section>
        <Section icon="map-marker-outline" title={t('puja.whereLabel')} error={errors.mode}>
          <Options value={d.mode} onChange={(v) => set({ mode: v })}
            options={[['home', 'home-outline', t('puja.modeHome'), t('puja.modeHomeSub')], ['online', 'video-outline', t('puja.modeOnline'), t('puja.modeOnlineSub')]]} />
        </Section>
        <Section icon="basket-outline" title={t('puja.samagriLabel')}>
          <Options value={d.samagri} onChange={(v) => set({ samagri: v })}
            options={[['with', 'basket-outline', t('puja.samagriWith'), t('puja.samagriWithSub')], ['without', 'hand-heart-outline', t('puja.samagriWithout'), t('puja.samagriWithoutSub')]]} />
        </Section>
      </>
    );
  };

  const stepWhen = () => (
    <>
      <Section icon="calendar-month-outline" title={t('puja.dateLabel')} error={errors.date}>
        <TouchableOpacity
          activeOpacity={0.85}
          disabled={d.panditDecides}
          onPress={() => setShowPicker(true)}
          style={[styles.dateCard, errors.date && styles.inputErr, d.panditDecides && styles.disabled]}>
          <View style={styles.optIcon}><MCIcon name="calendar-month-outline" size={moderateScale(22)} color={MAROON} /></View>
          <Text style={[styles.dateTxt, !d.date && styles.datePlaceholder]}>{d.date ? prettyDate(d.date, language) : t('puja.chooseDate')}</Text>
          <Icon name="chevron-right" size={moderateScale(22)} color={SOFT} />
        </TouchableOpacity>
        <TouchableOpacity activeOpacity={0.85} style={styles.check} onPress={() => set({ panditDecides: !d.panditDecides, date: '' })}>
          <Icon name={d.panditDecides ? 'check-box' : 'check-box-outline-blank'} size={moderateScale(22)} color={MAROON} />
          <Text style={styles.checkTxt}>{t('puja.panditDecides')}</Text>
        </TouchableOpacity>
      </Section>
      <Section icon="clock-outline" title={t('puja.timeLabel')}>
        <View style={styles.slotGrid}>
          {(catalog.slots || []).map((sl) => {
            const on = d.slot === sl.key;
            return (
              <TouchableOpacity key={sl.key} activeOpacity={0.85} onPress={() => set({ slot: sl.key })} style={[styles.slot, on && styles.optOn]}>
                <MCIcon name={SLOT_ICON[sl.key] || 'clock-outline'} size={moderateScale(22)} color={on ? MAROON : '#b07a2a'} />
                <Text style={[styles.slotTxt, on && styles.slotTxtOn]}>{t(`puja.slot_${sl.key}`)}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </Section>
      <Section icon="translate" title={t('puja.languageLabel')}>
        <View style={styles.chips}>
          {(catalog.languages || []).map((l) => (
            <Chip key={l} on={d.language === l} label={t(`puja.lang_${l}`)} onPress={() => set({ language: l })} />
          ))}
        </View>
      </Section>
      <Section icon="note-text-outline" title={t('puja.notesLabel')}>
        {input('notes', { placeholder: t('puja.notesPlaceholder'), maxLength: 600, multiline: true })}
      </Section>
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
        <View style={styles.secHead}>
          <View style={styles.secIcon}><MCIcon name="clipboard-check-outline" size={moderateScale(17)} color={MAROON} /></View>
          <Text style={styles.secTitle}>{t('puja.summaryTitle')}</Text>
        </View>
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

  const soonBox = () => {
    const photo = d.mode === 'home' ? CITY_PHOTOS[d.city]?.image : COUNTRY_PHOTOS[d.country]?.image;
    return (
      <View style={styles.soon}>
        {photo ? <Image source={photo} style={styles.soonImg} resizeMode="cover" /> : <View style={[styles.soonImg, styles.placeBlank]} />}
        <View style={styles.soonShade} />
        <View style={styles.soonBody}>
          <View style={styles.soonBadge}>
            <MCIcon name="clock-outline" size={moderateScale(13)} color={MAROON} />
            <Text style={styles.soonBadgeTxt}>{t('puja.comingSoonBadge')}</Text>
          </View>
          <Text style={styles.soonTitle}>
            {d.mode === 'home' ? t('puja.cityNotOpen', { city: cityObj ? cityObj.name : '' }) : t('puja.onlineNotOpen')}
          </Text>
          <Text style={styles.soonSub}>{notified ? t('puja.notifyDone') : t('puja.notifySub')}</Text>
          {!notified ? (
            <TouchableOpacity style={styles.notifyBtn} onPress={notifyMe} disabled={busy} activeOpacity={0.85}>
              {busy ? <ActivityIndicator color={MAROON} /> : (
                <>
                  <MCIcon name="bell-ring-outline" size={moderateScale(17)} color={MAROON} />
                  <Text style={styles.notifyTxt}>{t('puja.notifyMe')}</Text>
                </>
              )}
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    );
  };

  const stepWhere = () => {
    const open = placeOpen();
    return (
      <>
        <Section icon="account-outline" title={t('puja.yourName')} error={errors.name}>
          {input('name', { placeholder: t('puja.fullName'), maxLength: 80, autoComplete: 'name' })}
          {phone ? (
            <View style={styles.phoneRow}>
              <MCIcon name="phone-outline" size={moderateScale(16)} color={SOFT} />
              <Text style={styles.phone}>+91 {phone}</Text>
              <View style={styles.verifiedPill}>
                <MCIcon name="check-decagram" size={moderateScale(13)} color="#2e7d32" />
                <Text style={styles.verified}>{t('puja.verified')}</Text>
              </View>
            </View>
          ) : null}
        </Section>

        <Section icon="map-marker-outline" title={d.mode === 'home' ? t('puja.cityLabel') : t('puja.countryLabel')} error={d.mode === 'home' ? errors.city : errors.country}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.placeScroll} contentContainerStyle={styles.placeRow}>
            {d.mode === 'home'
              ? (catalog.cities || []).map((c) => (
                <PlaceCard key={c.slug} name={c.name} photo={CITY_PHOTOS[c.slug]?.image} on={d.city === c.slug}
                  onPress={() => { set({ city: c.slug }); setNotified(false); }} />
              ))
              : [{ slug: 'india', name: t('puja.india') }, ...(catalog.countries || [])].map((c) => (
                <PlaceCard key={c.slug} name={c.name} photo={COUNTRY_PHOTOS[c.slug]?.image} on={d.country === c.slug}
                  onPress={() => { set({ country: c.slug }); setNotified(false); }} />
              ))}
          </ScrollView>
        </Section>

        {open === false ? soonBox() : null}

        {open === true && d.mode === 'home' ? (
          <Section icon="home-outline" title={t('puja.addressTitle')}>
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
          </Section>
        ) : null}

        {open === true && d.mode === 'online' ? (
          <Section icon="city-variant-outline" title={t('puja.abroadCity')} error={errors.abroadCity}>
            {input('abroadCity', { placeholder: t('puja.abroadCityPlaceholder'), maxLength: 80 })}
          </Section>
        ) : null}

        {open === true ? (
          <>
            <Section icon="gift-outline" title={t('puja.friendCode')}>
              {input('friendCode', { placeholder: t('puja.friendCodePlaceholder'), maxLength: 16, autoCapitalize: 'characters', autoCorrect: false })}
            </Section>
            {summary()}
            <TouchableOpacity activeOpacity={0.85} style={[styles.check, styles.agreeRow]} onPress={() => set({ agree: !d.agree })}>
              <Icon name={d.agree ? 'check-box' : 'check-box-outline-blank'} size={moderateScale(22)} color={errors.agree ? '#c62828' : MAROON} />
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
            <View style={[styles.stepBar, i <= step && styles.stepBarOn]} />
            <Text style={[styles.stepLabel, i === step && styles.stepLabelOn]} numberOfLines={1}>
              {i + 1}. {i === 2 && d.mode === 'online' ? t('puja.stepWhereOnline') : t(k)}
            </Text>
          </View>
        ))}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {body}
        <View style={styles.trustRow}>
          {[['wallet-outline', 'puja.trustNothingNow'], ['check-decagram', 'puja.trustVerified'], ['hand-coin-outline', 'puja.trustPayAfter']].map(([ic, k]) => (
            <View key={k} style={styles.trustItem}>
              <MCIcon name={ic} size={moderateScale(20)} color="#b07a2a" />
              <Text style={styles.trustTxt}>{t(k)}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
      <View style={styles.foot}>
        {step > 0 ? (
          <TouchableOpacity style={styles.backBtn} onPress={() => { setErrors({}); setStep(step - 1); }} accessibilityLabel={t('puja.back')}>
            <Icon name="arrow-back" size={moderateScale(22)} color={MAROON} />
          </TouchableOpacity>
        ) : null}
        {hideNext ? null : (
          <TouchableOpacity style={[styles.btn, styles.btnMain]} onPress={next} disabled={busy} activeOpacity={0.85}>
            {busy ? <ActivityIndicator color="#fff" /> : (
              <>
                <Text style={styles.btnMainTxt}>{step === 2 ? t('puja.confirm') : t('puja.continue')}</Text>
                <Icon name="arrow-forward" size={moderateScale(20)} color="#fff4e6" style={styles.btnArrow} />
              </>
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

const CARD_SHADOW = {
  shadowColor: '#592a19', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 1,
};

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: CREAM },
  stepper: {
    flexDirection: 'row', backgroundColor: CREAM, paddingTop: verticalScale(14), paddingBottom: verticalScale(10), paddingHorizontal: scale(12),
  },
  stepItem: { flex: 1, marginHorizontal: scale(4) },
  stepBar: { height: verticalScale(4), borderRadius: 2, backgroundColor: 'rgba(89,42,25,0.14)' },
  stepBarOn: { backgroundColor: MAROON },
  stepLabel: { marginTop: verticalScale(6), fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: SOFT },
  stepLabelOn: { color: MAROON, fontFamily: 'Lato-Bold' },
  body: { paddingHorizontal: scale(16), paddingTop: verticalScale(6), paddingBottom: verticalScale(30) },

  section: { backgroundColor: '#fff', borderRadius: moderateScale(18), padding: scale(16), marginBottom: verticalScale(16), ...CARD_SHADOW },
  secHead: { flexDirection: 'row', alignItems: 'center', marginBottom: verticalScale(14) },
  secIcon: {
    width: moderateScale(30), height: moderateScale(30), borderRadius: moderateScale(15), backgroundColor: TINT,
    alignItems: 'center', justifyContent: 'center', marginRight: scale(10),
  },
  secTitle: { flex: 1, fontSize: moderateScale(16), fontFamily: 'Lato-Bold', color: INK },

  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  tile: { marginBottom: verticalScale(14) },
  tileImgWrap: { borderRadius: moderateScale(14), overflow: 'hidden', borderWidth: 2, borderColor: 'transparent' },
  tileOn: { borderColor: MAROON },
  tileImg: { width: '100%', height: '100%' },
  tileBlank: { backgroundColor: TINT, alignItems: 'center', justifyContent: 'center' },
  tileTick: {
    position: 'absolute', top: scale(6), right: scale(6), width: moderateScale(22), height: moderateScale(22), borderRadius: moderateScale(11),
    backgroundColor: MAROON, alignItems: 'center', justifyContent: 'center',
  },
  tileTxt: { marginTop: verticalScale(6), fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: INK, textAlign: 'center', lineHeight: moderateScale(16) },
  tileTxtOn: { fontFamily: 'Lato-Bold', color: MAROON },
  otherBox: { marginTop: verticalScale(14) },
  search: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#fffaf4', borderRadius: moderateScale(26),
    borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.14)', paddingHorizontal: scale(14),
  },
  searchInput: { flex: 1, marginLeft: scale(8), paddingVertical: verticalScale(11), fontSize: moderateScale(14.5), fontFamily: 'Lato-Regular', color: '#2a1810' },
  popularLabel: { marginTop: verticalScale(18), marginBottom: verticalScale(10), fontSize: moderateScale(13), fontFamily: 'Lato-Bold', color: SOFT },
  results: { marginTop: verticalScale(10) },
  result: { flexDirection: 'row', alignItems: 'center', paddingVertical: verticalScale(10) },
  resultLine: { borderTopWidth: 1, borderTopColor: 'rgba(89,42,25,0.07)' },
  resultImg: { width: moderateScale(50), height: moderateScale(50), borderRadius: moderateScale(12) },
  resultBody: { flex: 1, marginHorizontal: scale(12) },
  resultName: { fontSize: moderateScale(15), fontFamily: 'Lato-Bold', color: INK },
  resultAlt: { marginTop: verticalScale(2), fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: SOFT },
  noMatch: { marginTop: verticalScale(16), fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: SOFT, textAlign: 'center' },
  otherRow: {
    flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(12), padding: scale(10), borderRadius: moderateScale(14),
    borderWidth: 1.5, borderStyle: 'dashed', borderColor: 'rgba(89,42,25,0.25)',
  },
  otherPlus: {
    width: moderateScale(34), height: moderateScale(34), borderRadius: moderateScale(17), backgroundColor: TINT,
    alignItems: 'center', justifyContent: 'center', marginRight: scale(10),
  },
  otherTxt: { flex: 1, fontSize: moderateScale(14), fontFamily: 'Lato-Bold', color: MAROON },

  picked: { flexDirection: 'row', alignItems: 'center' },
  pickedImg: { width: moderateScale(76), height: moderateScale(76), borderRadius: moderateScale(14) },
  pickedBody: { flex: 1, marginHorizontal: scale(12) },
  pickedName: { fontSize: moderateScale(16), fontFamily: 'Lato-Bold', color: INK },
  pickedAlt: { marginTop: verticalScale(2), fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: SOFT },
  pickedMeta: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(6) },
  pickedHours: { marginLeft: scale(4), fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: SOFT },

  optRow: { flexDirection: 'row', justifyContent: 'space-between' },
  opt: {
    width: '48%', paddingVertical: verticalScale(14), paddingHorizontal: scale(12), borderRadius: moderateScale(14),
    borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.14)', backgroundColor: '#fff',
  },
  optOn: { borderColor: MAROON, backgroundColor: TINT },
  optIcon: {
    width: moderateScale(40), height: moderateScale(40), borderRadius: moderateScale(20), backgroundColor: TINT,
    alignItems: 'center', justifyContent: 'center',
  },
  optIconOn: { backgroundColor: MAROON },
  optTxt: { marginTop: verticalScale(10), fontSize: moderateScale(14.5), fontFamily: 'Lato-Bold', color: INK },
  optSub: { marginTop: verticalScale(3), fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: SOFT, lineHeight: moderateScale(16) },
  radio: {
    position: 'absolute', top: scale(10), right: scale(10), width: moderateScale(20), height: moderateScale(20), borderRadius: moderateScale(10),
    borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.25)', alignItems: 'center', justifyContent: 'center',
  },
  radioOn: { backgroundColor: MAROON, borderColor: MAROON },

  dateCard: {
    flexDirection: 'row', alignItems: 'center', padding: scale(10), borderRadius: moderateScale(14),
    borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.14)',
  },
  dateTxt: { flex: 1, marginLeft: scale(12), fontSize: moderateScale(15), color: INK, fontFamily: 'Lato-Bold' },
  datePlaceholder: { color: SOFT, fontFamily: 'Lato-Regular' },
  slotGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  slot: {
    width: '48%', marginBottom: verticalScale(10), paddingVertical: verticalScale(12), paddingHorizontal: scale(10),
    borderRadius: moderateScale(14), borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.14)', alignItems: 'center',
  },
  slotTxt: { marginTop: verticalScale(6), fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: INK, textAlign: 'center', lineHeight: moderateScale(17) },
  slotTxtOn: { fontFamily: 'Lato-Bold', color: MAROON },

  field: { marginBottom: verticalScale(14) },
  label: { fontSize: moderateScale(13), fontFamily: 'Lato-Bold', color: INK, marginBottom: verticalScale(7) },
  input: {
    backgroundColor: '#fffaf4', borderRadius: moderateScale(12), borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.14)',
    paddingHorizontal: scale(14), paddingVertical: verticalScale(Platform.OS === 'ios' ? 12 : 10),
    fontSize: moderateScale(14.5), color: '#2a1810', fontFamily: 'Lato-Regular',
  },
  inputMulti: { minHeight: verticalScale(84), textAlignVertical: 'top' },
  inputErr: { borderColor: '#c62828' },
  disabled: { opacity: 0.45 },
  err: { marginTop: verticalScale(6), color: '#c62828', fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular' },
  formErr: { marginTop: verticalScale(8), fontSize: moderateScale(13), textAlign: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -scale(4) },
  chip: {
    margin: scale(4), paddingVertical: verticalScale(9), paddingHorizontal: scale(14), borderRadius: moderateScale(20),
    borderWidth: 1.5, borderColor: 'rgba(89,42,25,0.14)', backgroundColor: '#fff',
  },
  chipOn: { backgroundColor: MAROON, borderColor: MAROON },
  chipTxt: { fontSize: moderateScale(13), fontFamily: 'Lato-Bold', color: INK },
  chipTxtOn: { color: '#fff4e6' },
  check: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(14) },
  agreeRow: { marginTop: verticalScale(4), paddingHorizontal: scale(4) },
  checkTxt: { flex: 1, marginLeft: scale(8), fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: INK, lineHeight: moderateScale(19) },

  phoneRow: { flexDirection: 'row', alignItems: 'center', marginTop: verticalScale(12) },
  phone: { marginLeft: scale(6), fontSize: moderateScale(14), fontFamily: 'Lato-Bold', color: INK },
  verifiedPill: {
    flexDirection: 'row', alignItems: 'center', marginLeft: scale(10), backgroundColor: '#eaf5ea',
    borderRadius: moderateScale(12), paddingHorizontal: scale(8), paddingVertical: verticalScale(2),
  },
  verified: { marginLeft: scale(4), color: '#2e7d32', fontFamily: 'Lato-Bold', fontSize: moderateScale(11.5) },

  placeScroll: { marginHorizontal: -scale(16) },
  placeRow: { paddingHorizontal: scale(16) },
  place: {
    width: scale(118), height: verticalScale(90), marginRight: scale(10), borderRadius: moderateScale(14), overflow: 'hidden',
    borderWidth: 2.5, borderColor: 'transparent',
  },
  placeOn: { borderColor: MAROON },
  placeImg: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  placeBlank: { backgroundColor: '#8c5a46' },
  placeShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(30,10,4,0.32)' },
  placeName: { position: 'absolute', left: scale(9), right: scale(9), bottom: verticalScale(7), color: '#fff', fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },
  placeTick: {
    position: 'absolute', top: scale(6), right: scale(6), width: moderateScale(22), height: moderateScale(22), borderRadius: moderateScale(11),
    backgroundColor: MAROON, alignItems: 'center', justifyContent: 'center',
  },

  soon: { height: verticalScale(250), borderRadius: moderateScale(18), overflow: 'hidden', marginBottom: verticalScale(16) },
  soonImg: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  soonShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(40,12,4,0.58)' },
  soonBody: { flex: 1, justifyContent: 'flex-end', padding: scale(18) },
  soonBadge: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', backgroundColor: GOLD,
    borderRadius: moderateScale(12), paddingHorizontal: scale(9), paddingVertical: verticalScale(3),
  },
  soonBadgeTxt: { marginLeft: scale(4), color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(11.5) },
  soonTitle: { marginTop: verticalScale(10), fontSize: moderateScale(21), fontFamily: 'Lato-Bold', color: '#fff' },
  soonSub: { marginTop: verticalScale(6), fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: 'rgba(255,244,230,0.9)', lineHeight: moderateScale(19) },
  notifyBtn: {
    flexDirection: 'row', marginTop: verticalScale(14), alignSelf: 'flex-start', backgroundColor: '#fff4e6',
    borderRadius: moderateScale(22), paddingVertical: verticalScale(10), paddingHorizontal: scale(18), minWidth: scale(130),
    alignItems: 'center', justifyContent: 'center',
  },
  notifyTxt: { marginLeft: scale(6), color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(14) },

  summary: { backgroundColor: '#fff', borderRadius: moderateScale(18), padding: scale(16), marginBottom: verticalScale(12), ...CARD_SHADOW },
  sumRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: verticalScale(9), borderTopWidth: 1, borderTopColor: 'rgba(89,42,25,0.07)' },
  sumKey: { fontSize: moderateScale(12), fontFamily: 'Lato-Regular', color: SOFT },
  sumVal: { marginTop: verticalScale(2), fontSize: moderateScale(14), fontFamily: 'Lato-Bold', color: INK },
  link: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(13.5) },

  trustRow: { flexDirection: 'row', marginTop: verticalScale(10), paddingHorizontal: scale(4) },
  trustItem: { flex: 1, alignItems: 'center', paddingHorizontal: scale(4) },
  trustTxt: { marginTop: verticalScale(5), fontSize: moderateScale(11.5), fontFamily: 'Lato-Bold', color: SOFT, textAlign: 'center' },

  foot: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: scale(16), paddingVertical: verticalScale(12), backgroundColor: CREAM,
    borderTopWidth: 1, borderTopColor: 'rgba(89,42,25,0.08)',
  },
  backBtn: {
    width: moderateScale(50), height: moderateScale(50), borderRadius: moderateScale(25), borderWidth: 1.5, borderColor: MAROON,
    alignItems: 'center', justifyContent: 'center', marginRight: scale(12), backgroundColor: '#fff',
  },
  footRow: { flexDirection: 'row', marginTop: verticalScale(22) },
  btn: {
    flex: 1, marginHorizontal: scale(5), borderRadius: moderateScale(26), paddingVertical: verticalScale(14),
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row',
  },
  btnMain: { backgroundColor: MAROON, marginHorizontal: 0 },
  btnMainTxt: { color: '#fff4e6', fontFamily: 'Lato-Bold', fontSize: moderateScale(15.5) },
  btnArrow: { marginLeft: scale(6) },
  btnGhost: { borderWidth: 1.5, borderColor: MAROON, backgroundColor: '#fff' },
  btnGhostTxt: { color: MAROON, fontFamily: 'Lato-Bold', fontSize: moderateScale(14.5) },
  doneWrap: { padding: scale(22), alignItems: 'stretch' },
  tick: {
    alignSelf: 'center', width: moderateScale(72), height: moderateScale(72), borderRadius: moderateScale(36),
    backgroundColor: '#2e7d32', alignItems: 'center', justifyContent: 'center', marginTop: verticalScale(18),
  },
  doneTitle: { marginTop: verticalScale(16), textAlign: 'center', fontSize: moderateScale(22), fontFamily: 'Lato-Bold', color: MAROON },
  doneRef: { marginTop: verticalScale(6), textAlign: 'center', fontSize: moderateScale(14), fontFamily: 'Lato-Regular', color: SOFT },
  doneRefB: { fontFamily: 'Lato-Bold', color: INK },
  timeline: { marginTop: verticalScale(22), backgroundColor: '#fff', borderRadius: moderateScale(18), padding: scale(18), ...CARD_SHADOW },
  tlRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: verticalScale(14) },
  tlTitle: { fontSize: moderateScale(14), fontFamily: 'Lato-Bold', color: INK },
  tlSub: { marginTop: verticalScale(2), fontSize: moderateScale(12.5), fontFamily: 'Lato-Regular', color: SOFT, lineHeight: moderateScale(17) },
  note: { marginTop: verticalScale(18), fontSize: moderateScale(13.5), fontFamily: 'Lato-Regular', color: SOFT, textAlign: 'center', lineHeight: moderateScale(20) },
});

export default PujaBooking;
