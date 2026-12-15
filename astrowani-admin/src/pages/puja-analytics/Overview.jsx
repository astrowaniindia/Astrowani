// Puja Analytics, Overview: the headline numbers for one surface (website OR app).
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { Screen, Tile, Delta, Panel, Bars, grid, money, num, pct, hrs, n0, COLOURS } from './shared';

export default function Overview({ surface }) {
  return (
    <Screen surface={surface} screen="overview">
      {(d) => {
        const s = d.summary;
        const p = d.previous || {};
        return (
          <>
            <div style={grid(165)}>
              <Tile label={surface === 'website' ? 'Visitors to puja pages' : 'People who opened Pujas'} value={n0(s.visitors)} accent={COLOURS.visitors}
                sub={s.visitorToRequest != null ? `${pct(s.visitorToRequest)} sent a request` : 'from analytics'} />
              <Tile label="Booking requests" value={num(s.requests)} accent={COLOURS.requests}
                delta={<Delta now={s.requests} before={p.requests} />} sub={`${num(s.customers)} customers`} />
              <Tile label="Confirmed" value={num(s.confirmed)} accent="#2563eb" sub={s.requests ? `${pct(s.confirmed / s.requests)} of requests` : ''} />
              <Tile label="Completed" value={num(s.completed)} accent={COLOURS.completed}
                delta={<Delta now={s.completed} before={p.completed} />} sub={s.completionRate != null ? `${pct(s.completionRate)} of requests` : ''} />
              <Tile label="Earned (completed)" value={money(s.revenue)} accent={COLOURS.revenue}
                delta={<Delta now={s.revenue} before={p.revenue} format={money} />} sub={s.avgPrice ? `average ${money(s.avgPrice)} a puja` : 'no prices yet'} />
              <Tile label="Still open" value={num(s.open)} accent="#a16207" sub="requested, assigned or confirmed" />
              <Tile label="Cancelled" value={num(s.cancelled)} accent={COLOURS.cancelled} sub={s.requests ? `${pct(s.cancelled / s.requests)} of requests` : ''} />
              <Tile label="Time to confirm" value={hrs(s.medianHoursToConfirm)} accent="#2563eb" sub="median, from the request" />
              <Tile label="Rating" value={s.avgRating != null ? `${(Math.round(s.avgRating * 10) / 10).toFixed(1)} ★` : '—'} accent="#ca8a04" sub={`${num(s.reviews)} reviews`} />
              <Tile label="With samagri" value={num(s.withSamagri)} accent="#9333ea" sub={s.requests ? `${pct(s.withSamagri / s.requests)} of requests` : ''} />
            </div>

            <Panel title="Day by day (IST)" style={{ marginBottom: 12 }}>
              <div style={{ height: 260 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={d.daily} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="day" tick={{ fontSize: 10 }} tickFormatter={(v) => String(v).slice(5)} />
                    <YAxis yAxisId="l" tick={{ fontSize: 10 }} allowDecimals={false} />
                    <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10 }} allowDecimals={false} />
                    <Tooltip contentStyle={{ fontSize: 12 }} />
                    <Bar yAxisId="l" dataKey="requests" name="Requests" fill={COLOURS.requests} radius={[3, 3, 0, 0]} />
                    <Bar yAxisId="l" dataKey="completed" name="Completed" fill={COLOURS.completed} radius={[3, 3, 0, 0]} />
                    <Line yAxisId="r" dataKey="visitors" name="Visitors" stroke={COLOURS.visitors} dot={false} strokeWidth={2} connectNulls />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className="muted" style={{ fontSize: 11, padding: '4px 2px 6px' }}>
                Bars: requests (orange) and completed pujas (green, on the day they were completed). Line: visitors, on the right axis.
              </div>
            </Panel>

            <Panel title="Where the requests stand now">
              <Bars rows={d.statuses.map((x) => ({ ...x, key: x.key.charAt(0).toUpperCase() + x.key.slice(1) }))} />
            </Panel>
          </>
        );
      }}
    </Screen>
  );
}
