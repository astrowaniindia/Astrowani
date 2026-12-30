// The pandit's pujas: New (assigned, waiting for them to accept), Upcoming
// (confirmed) and Done. Refreshes every time the tab comes into view.

import React, { useCallback, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../api';
import { useSession, fmtDate, todayIso } from '../session';
import { Empty, Loading, Pill, Row, Screen, Section, Segmented } from '../ui';
import { color, space, type } from '../theme';

export function pujaName(b, lists) {
  const p = lists && lists.pujas.find((x) => x.slug === b.pujaSlug);
  return p ? p.name : (b.otherPuja || 'Puja');
}

const TABS = {
  new: { label: 'New', match: (b) => b.status === 'assigned', empty: ['No new pujas', 'When our team assigns you a puja it appears here for you to accept.'] },
  upcoming: { label: 'Upcoming', match: (b) => b.status === 'confirmed', empty: ['Nothing coming up', 'Pujas you accept appear here.'] },
  done: { label: 'Done', match: (b) => b.status === 'completed', empty: ['No completed pujas yet', ''] },
};

export default function BookingsScreen({ navigation }) {
  const session = useSession();
  const [tab, setTab] = useState('new');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.get('/api/pandit/bookings');
      setList(r.bookings || []);
      setError('');
    } catch (e) { setError(e.message); setList((x) => x || []); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const t = TABS[tab];
  const shown = (list || []).filter(t.match).sort((a, b) => tab === 'done'
    ? String(b.completedAt || '').localeCompare(String(a.completedAt || ''))
    : String(a.preferredDate || '9').localeCompare(String(b.preferredDate || '9')));
  const counts = Object.fromEntries(Object.entries(TABS).map(([k, v]) => [k, (list || []).filter(v.match).length]));
  const today = todayIso();

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
      <View style={{ paddingHorizontal: space.l, marginTop: space.s }}>
        <Segmented accessibilityLabel="Which pujas" value={tab} onChange={setTab}
          options={Object.entries(TABS).map(([k, v]) => [k, counts[k] ? `${v.label} (${counts[k]})` : v.label])} />
      </View>
      {error ? <Text style={[type.footnote, { color: color.red, margin: space.l }]}>{error}</Text> : null}
      {list === null ? <Loading /> : !shown.length ? (
        <Empty title={t.empty[0]} body={t.empty[1]} />
      ) : (
        <Section>
          {shown.map((b) => {
            const when = b.preferredDate ? fmtDate(b.preferredDate) : 'Date to be fixed by you';
            const isToday = b.preferredDate === today && b.status === 'confirmed';
            return (
              <Row key={b.id} title={pujaName(b, session.lists)}
                subtitle={[when, b.muhuratTime, b.mode === 'online' ? 'Online' : [b.address.locality, b.address.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                right={isToday ? <View style={{ marginLeft: space.s }}><Pill label="Today" tone="accent" /></View> : null}
                chevron onPress={() => navigation.navigate('Booking', { id: b.id, booking: b })} />
            );
          })}
        </Section>
      )}
    </Screen>
  );
}
