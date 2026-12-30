// One booking: its progress, the details, the time the pandit fixed, photos of the
// puja once our team shares them, and a rating after it is completed.

import React, { useEffect, useState } from 'react';
import { Image, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { api } from '../api';
import { ORDER, STATUS, fmtDate, pujaTitle, slotLabel } from '../data/catalogHelpers';
import { Button, Field, Row, Screen, Section } from '../ui';
import { color, radius, space, type } from '../theme';
import Icon from '../Icon';

function Track({ status }) {
  if (status === 'cancelled') return null;
  const idx = ORDER.indexOf(status);
  return (
    <Section>
      {ORDER.map((k, i) => (
        <Row key={k} title={STATUS[k].label}
          left={<Icon name={i <= idx ? 'checkmark.circle.fill' : 'clock'} size={20} tint={i <= idx ? color.green : color.gray} />} />
      ))}
    </Section>
  );
}

function Stars({ value, onChange }) {
  return (
    <View style={{ flexDirection: 'row', gap: space.s, padding: space.l, justifyContent: 'center' }} accessibilityRole="adjustable"
      accessibilityLabel={`Rating, ${value || 0} of 5 stars`}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => onChange(Math.max(1, Math.min(5, (value || 0) + (e.nativeEvent.actionName === 'increment' ? 1 : -1))))}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Pressable key={n} onPress={() => onChange(n)} hitSlop={6} accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`}>
          <Icon name={n <= (value || 0) ? 'star.fill' : 'star'} size={32} tint={color.orange} />
        </Pressable>
      ))}
    </View>
  );
}

export default function BookingScreen({ route }) {
  const b = route.params.booking;
  const st = STATUS[b.status] || STATUS.requested;
  const [visit, setVisit] = useState(null);
  const [rating, setRating] = useState(b.review ? b.review.rating : 0);
  const [comment, setComment] = useState(b.review ? b.review.comment || '' : '');
  const [saved, setSaved] = useState(!!b.review);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (b.status !== 'confirmed' && b.status !== 'completed') return;
    // The time the pandit fixed lives outside the booking list (backend src/panditRoutes.js).
    api.get(`/api/puja/bookings/${b.id}/visit`).then(setVisit).catch(() => {});
  }, [b.id, b.status]);

  async function rate() {
    if (!rating) { setMsg('Please choose 1 to 5 stars.'); return; }
    setBusy(true);
    try {
      await api.post(`/api/puja/bookings/${b.id}/review`, { rating, comment: comment.trim() || null });
      setSaved(true);
      setMsg('Thank you for your rating.');
    } catch (e) { setMsg(e.message); } finally { setBusy(false); }
  }

  const when = b.pandit_decides ? 'Muhurat to be suggested by Pandit Ji' : fmtDate(b.preferred_date);
  const time = visit && visit.muhuratTime ? visit.muhuratTime : slotLabel(b.time_slot);
  const where = b.mode === 'online' ? `Online · ${b.city_name || ''}` : [b.locality, b.city_name].filter(Boolean).join(', ');

  return (
    <Screen keyboard>
      <View style={{ paddingHorizontal: space.l, marginTop: space.l, gap: 4 }}>
        <Text style={[type.title2, { color: color.text }]}>{pujaTitle(b)}</Text>
        <Text style={[type.headline, { color: color[st.tone] || color.text2 }]}>{st.label}</Text>
        {st.hint ? <Text style={[type.subhead, { color: color.text2 }]}>{st.hint}</Text> : null}
      </View>

      <Track status={b.status} />

      <Section header="Details">
        <Row title="Booking number" value={copied ? 'Copied' : b.reference}
          onPress={async () => { await Clipboard.setStringAsync(b.reference); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
          accessibilityHint="Copies the booking number" />
        <Row title="Date" value={when} />
        <Row title="Time" value={time} />
        <Row title="Where" value={where} />
        <Row title="Samagri" value={b.samagri ? 'Pandit Ji brings it' : 'You arrange it'} />
        {b.language ? <Row title="Language" value={b.language} /> : null}
        {b.pandit_name ? <Row title="Pandit" value={b.pandit_name} /> : null}
        {visit && visit.panditExperienceYears ? <Row title="Experience" value={`${visit.panditExperienceYears} years`} /> : null}
        {b.final_price ? <Row title="Agreed price" value={`₹${Number(b.final_price).toLocaleString('en-IN')}`} /> : null}
      </Section>
      {b.final_price && b.status !== 'completed' ? (
        <Section footer="Pay Pandit Ji directly after the puja. Nothing is charged in the app." />
      ) : null}

      {b.proof && b.proof.length ? (
        <Section header="Photos of your puja">
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: space.m, gap: space.s }}>
            {b.proof.map((p, i) => (
              <Pressable key={i} onPress={() => Linking.openURL(p.url)} accessibilityRole="imagebutton"
                accessibilityLabel={p.kind === 'video' ? 'Play the video of your puja' : 'Open the photo'}>
                {p.kind === 'video' ? (
                  <View style={{ width: 120, height: 120, borderRadius: radius.cell, backgroundColor: color.fill, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="video" size={34} />
                  </View>
                ) : (
                  <Image source={{ uri: p.url }} style={{ width: 120, height: 120, borderRadius: radius.cell, backgroundColor: color.fill }} />
                )}
              </Pressable>
            ))}
          </ScrollView>
        </Section>
      ) : null}

      {b.status === 'completed' ? (
        <Section header={saved ? 'Your rating' : 'How was the puja?'} footer={msg || 'Your first name is shown with your rating.'}>
          <Stars value={rating} onChange={(n) => { setRating(n); setMsg(''); }} />
          <Field multiline maxLength={600} placeholder="Tell others about the puja (optional)" value={comment}
            onChangeText={setComment} style={{ minHeight: 80 }} />
          <View style={{ padding: space.m }}><Button title={saved ? 'Update rating' : 'Submit rating'} busy={busy} onPress={rate} /></View>
        </Section>
      ) : null}
    </Screen>
  );
}
