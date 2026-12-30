// Puja Analytics, Booking Funnel: each step from looking to a completed puja, where
// people leave the form, and how fast the team moves. One surface at a time.
import { Screen, Tile, Panel, Table, Bars, grid, num, pct, hrs, n0 } from './shared';

export default function Funnel({ surface }) {
  return (
    <Screen surface={surface} screen="funnel">
      {(d) => {
        // People steps compare with people, booking steps with bookings: a customer can
        // send several requests, so mixing the two gives nonsense like 200%.
        const people = d.steps.filter((x) => x.people != null);
        const bookings = d.steps.filter((x) => x.bookings != null);
        const topPeople = Math.max(1, ...people.map((x) => x.people || 0));
        const topBookings = Math.max(1, ...bookings.map((x) => x.bookings || 0));
        const row = (st, v, unit, prev, top, colour) => (
          <div key={`${st.key}-${unit}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(170px, 30%) 1fr 170px', gap: 10, alignItems: 'center', fontSize: 13 }}>
            <span>{st.label}</span>
            <span style={{ background: 'var(--border)', borderRadius: 5, height: 16, overflow: 'hidden' }}>
              <span style={{ display: 'block', height: '100%', width: `${v ? Math.max(2, (v / top) * 100) : 0}%`, background: colour, borderRadius: 5 }} />
            </span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              <b>{n0(v)}</b> {unit}
              {prev ? <span className="muted"> · {pct(v / prev)} of above</span> : null}
            </span>
          </div>
        );
        return (
          <>
            <Panel title="People: from looking to sending a request" style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0 10px' }}>
                {people.map((st, i) => row(st, st.people, 'people', i > 0 ? people[i - 1].people : null, topPeople, st.source === 'database' ? '#15803d' : '#d97706'))}
              </div>
              <div className="muted" style={{ fontSize: 11, paddingBottom: 6 }}>
                Orange: from analytics. Green: from our bookings (exact).
                {d.waitlistPeople ? ` ${num(d.waitlistPeople)} people tapped Notify me for a place that is not open yet.` : ''}
              </div>
            </Panel>
            <Panel title="Bookings: from request to a completed puja" style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0 10px' }}>
                {bookings.map((st, i) => row(st, st.bookings, 'bookings', i > 0 ? bookings[i - 1].bookings : null, topBookings, '#15803d'))}
              </div>
              <div className="muted" style={{ fontSize: 11, paddingBottom: 6 }}>
                Every booking sent in this period, and how far each one has got so far.
              </div>
            </Panel>

            <div style={grid(170)}>
              <Tile label="Time to assign a pandit" value={hrs(d.speed.medianHoursToAssign)} accent="#2563eb" sub="median" />
              <Tile label="Time to confirm" value={hrs(d.speed.medianHoursToConfirm)} accent="#2563eb" sub="median" />
              <Tile label="Request to puja done" value={d.speed.medianDaysToComplete != null ? `${Math.round(d.speed.medianDaysToComplete * 10) / 10} days` : '—'} accent="#15803d" sub="median" />
              <Tile label="Waiting over a day" value={num(d.speed.waitingOver24h)} accent={d.speed.waitingOver24h ? '#b91c1c' : '#15803d'} sub="still 'requested', not called" />
              {d.signIn && <Tile label="Signed in inside the form" value={num(d.signIn.signedIn)} accent="#d97706" sub={`${num(d.signIn.otpSent)} OTPs sent · ${num(d.signIn.failed)} failed`} />}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
              <Panel title="Where people closed the form without booking">
                <Table columns={[
                  { key: 'label', label: 'Last step they were on' },
                  { key: 'people', label: 'People', align: 'right', render: (r) => num(r.people) },
                  { key: 'count', label: 'Times', align: 'right', render: (r) => num(r.count) },
                ]} rows={d.closedAt} empty="Nobody left the form, or there is no data for this period yet." />
              </Panel>
              <Panel title="Fields people got wrong">
                <Table columns={[
                  { key: 'label', label: 'Step' },
                  { key: 'fields', label: 'Fields', render: (r) => r.fields.split(',').join(', ') },
                  { key: 'count', label: 'Times', align: 'right', render: (r) => num(r.count) },
                ]} rows={d.fieldErrors} empty="No form errors in this period." />
              </Panel>
              <Panel title="Requests that failed to send">
                <Table columns={[
                  { key: 'code', label: 'Reason code' },
                  { key: 'count', label: 'Times', align: 'right', render: (r) => num(r.count) },
                ]} rows={d.failures} empty="No failed requests." />
              </Panel>
              <Panel title="Cancelled bookings">
                <Bars rows={d.cancellations} colour="#b91c1c" empty="No cancellations." />
              </Panel>
            </div>
          </>
        );
      }}
    </Screen>
  );
}
