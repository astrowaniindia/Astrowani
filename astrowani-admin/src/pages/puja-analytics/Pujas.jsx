// Puja Analytics, Pujas & Cities: which pujas and places people look at and book, where
// they are waiting for us to open, and the choices they make. One surface at a time.
import { Screen, Panel, Table, Bars, money, num, pct, n0 } from './shared';

const stars = (v) => (v == null ? '—' : `${(Math.round(v * 10) / 10).toFixed(1)} ★`);

export default function Pujas({ surface }) {
  return (
    <Screen surface={surface} screen="pujas">
      {(d) => (
        <>
          <Panel title="By puja" style={{ marginBottom: 12 }}>
            <Table max={60} columns={[
              { key: 'name', label: 'Puja' },
              { key: 'viewed', label: surface === 'website' ? 'Visitors' : 'Looked at it', align: 'right', render: (r) => n0(r.viewed) },
              { key: 'opened', label: 'Opened booking', align: 'right', render: (r) => n0(r.opened) },
              { key: 'requests', label: 'Requests', align: 'right', render: (r) => num(r.requests) },
              { key: 'viewToRequest', label: 'Visitor to request', align: 'right', render: (r) => pct(r.viewToRequest) },
              { key: 'completed', label: 'Completed', align: 'right', render: (r) => num(r.completed) },
              { key: 'revenue', label: 'Earned', align: 'right', render: (r) => money(r.revenue) },
              { key: 'samagriShare', label: 'With samagri', align: 'right', render: (r) => pct(r.samagriShare) },
              { key: 'avgRating', label: 'Rating', align: 'right', render: (r) => `${stars(r.avgRating)}${r.reviews ? ` (${r.reviews})` : ''}` },
            ]} rows={d.byPuja} />
          </Panel>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 12, marginBottom: 12 }}>
            <Panel title="By city or country">
              <Table max={40} columns={[
                { key: 'name', label: 'Place' },
                { key: 'open', label: 'Status', render: (r) => (r.open ? <span style={{ color: '#15803d', fontWeight: 700 }}>Open</span> : <span className="muted">Coming soon</span>) },
                { key: 'viewed', label: 'Visitors', align: 'right', render: (r) => n0(r.viewed) },
                { key: 'requests', label: 'Requests', align: 'right', render: (r) => num(r.requests) },
                { key: 'completed', label: 'Completed', align: 'right', render: (r) => num(r.completed) },
                { key: 'waitlist', label: 'Notify me', align: 'right', render: (r) => num(r.waitlist) },
              ]} rows={d.byPlace} />
            </Panel>
            <Panel title="Where to open next (Notify me taps)">
              <Bars rows={d.demand} labelKey="name" colour="#7c3aed" empty="Nobody has asked for a place that is not open yet." />
            </Panel>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
            <Panel title="At home or online"><Bars rows={d.choices.mode} /></Panel>
            <Panel title="Samagri"><Bars rows={d.choices.samagri} colour="#9333ea" /></Panel>
            <Panel title="Language"><Bars rows={d.choices.language} colour="#0f766e" /></Panel>
            <Panel title="Time of day"><Bars rows={d.choices.timeSlot} colour="#2563eb" /></Panel>
            <Panel title="Day of the puja"><Bars rows={d.choices.weekday} colour="#a16207" /></Panel>
            <Panel title="Device used to book"><Bars rows={d.choices.device} colour="#475569" /></Panel>
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            {d.medianDaysAhead != null ? `People book a median of ${Math.round(d.medianDaysAhead * 10) / 10} days before the puja date.` : ''}
          </div>
        </>
      )}
    </Screen>
  );
}
