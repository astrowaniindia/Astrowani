// Puja Analytics, Where They Came From. Website: the campaign tags and the site that
// sent each booking's customer on their FIRST visit. App: how that customer installed the
// app. Never mixed.
import { Screen, Tile, Panel, Table, Bars, grid, money, num, pct, n0 } from './shared';

export default function Sources({ surface }) {
  return (
    <Screen surface={surface} screen="sources">
      {(d) => (
        <>
          <div style={grid(190)}>
            <Tile label="Bookings in this period" value={num(d.total)} accent="#d97706" />
            <Tile label="From a friend's share code" value={num(d.referralBookings)} accent="#15803d" sub={d.total ? `${pct(d.referralBookings / d.total)} of bookings` : ''} />
            {surface === 'website' && <Tile label="With a known source" value={num(d.tracked)} accent="#2563eb" sub="campaign, referring site or first page" />}
            {surface === 'website' && <Tile label="First visit to booking" value={d.medianDaysFirstVisitToBooking != null ? `${Math.round(d.medianDaysFirstVisitToBooking * 10) / 10} days` : '—'} accent="#64748b" sub="median" />}
          </div>

          <Panel title={surface === 'website' ? 'Channels: visitors, bookings and money' : 'How the customers who booked installed the app'} style={{ marginBottom: 12 }}>
            <Table columns={[
              { key: 'group', label: 'Group' },
              { key: 'label', label: 'Channel' },
              ...(surface === 'website' ? [{ key: 'visitors', label: 'Visitors to puja pages', align: 'right', render: (r) => n0(r.visitors) }] : []),
              { key: 'requests', label: 'Requests', align: 'right', render: (r) => num(r.requests) },
              ...(surface === 'website' ? [{ key: 'conversion', label: 'Visitor to request', align: 'right', render: (r) => pct(r.conversion) }] : []),
              { key: 'completed', label: 'Completed', align: 'right', render: (r) => num(r.completed) },
              { key: 'revenue', label: 'Earned', align: 'right', render: (r) => money(r.revenue) },
            ]} rows={d.channels} />
          </Panel>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
            <Panel title="Bookings by group"><Bars rows={d.groups} /></Panel>
            {surface === 'website' && (
              <Panel title="Campaigns (utm_campaign)">
                <Table columns={[
                  { key: 'campaign', label: 'Campaign' },
                  { key: 'requests', label: 'Requests', align: 'right', render: (r) => num(r.requests) },
                  { key: 'completed', label: 'Completed', align: 'right', render: (r) => num(r.completed) },
                  { key: 'revenue', label: 'Earned', align: 'right', render: (r) => money(r.revenue) },
                ]} rows={d.campaigns} empty="No bookings came through a tagged campaign link yet." />
              </Panel>
            )}
            {surface === 'website' && (
              <Panel title="First page of their first visit"><Bars rows={d.landingPages} colour="#2563eb" /></Panel>
            )}
            {surface === 'app' && (
              <Panel title="How people reached pujas in the app">
                <Bars rows={d.appEntry} labelKey="label" valueKey="people" colour="#2563eb" empty="No analytics for this period yet." />
              </Panel>
            )}
          </div>
          {surface === 'website' && (
            <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
              A booking is credited to the visitor&apos;s first visit in the last 90 days. A visit from a campaign link replaces a first visit that had none. Bookings made before 15 December 2026 have no source recorded.
            </div>
          )}
        </>
      )}
    </Screen>
  );
}
