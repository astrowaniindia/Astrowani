// Shared parts of the Puja Analytics screens (sidebar: "Puja Analytics: Website" and
// "Puja Analytics: App"). Each screen is used twice, once per surface, and the two are
// NEVER mixed: every request names its surface and the server reads only that surface's
// bookings and events (astrowani-backend/src/pujaAnalyticsRoutes.js).
import { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import client from '../../api/client';
import { Tile, Delta, Panel, money, num } from '../../components/birdEye/shared';

export { Tile, Delta, Panel, money, num };

export const SURFACE_LABEL = { website: 'Website (astrowani.com)', app: 'Customer app' };

export const SCREENS = [
  { key: 'overview', label: 'Overview' },
  { key: 'funnel', label: 'Booking Funnel' },
  { key: 'pujas', label: 'Pujas & Cities' },
  { key: 'sources', label: 'Where They Came From' },
  { key: 'customers', label: 'Customers & Ratings' },
];

// One path segment per screen (the admin is served with base './', so a nested path
// would be a blank page on reload).
export const pathFor = (surface, screen) => `/puja-${surface === 'website' ? 'web' : 'app'}-${screen}`;

const RANGES = [
  { days: 1, label: 'Today' },
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
];

export const pct = (n) => (n == null ? '—' : `${Math.round(n * 1000) / 10}%`);
export const hrs = (h) => {
  if (h == null) return '—';
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round(h / 24)} days`;
};
export const n0 = (v) => (v == null ? '—' : num(v));

/** Load one screen for one surface and keep it in step with the chosen range. */
export function usePujaAnalytics(surface, screen) {
  const [range, setRange] = useState({ days: 30 });
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    const q = range.from ? `from=${range.from}&to=${range.to}` : `days=${range.days}`;
    client.get(`/api/admin/puja-analytics/${surface}/${screen}?${q}`)
      .then((r) => { if (alive) { setData(r.data); setLoading(false); } })
      .catch((e) => { if (alive) { setError(e.response?.data?.message || 'Could not load this screen.'); setLoading(false); } });
    return () => { alive = false; };
  }, [surface, screen, range, tick]);

  return { data, error, loading, range, setRange, refresh: () => setTick((t) => t + 1) };
}

/** Title, the surface's five screens as tabs, and the date range. */
export function Header({ surface, screen, range, setRange, refresh, loading, data }) {
  const [from, setFrom] = useState(range.from || '');
  const [to, setTo] = useState(range.to || '');
  const other = surface === 'website' ? 'app' : 'website';
  const failed = data && data.errors ? Object.keys(data.errors) : [];
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', color: '#b45309' }}>
            Puja Analytics · {SURFACE_LABEL[surface]}
          </div>
          <h1 style={{ margin: '2px 0 0', fontSize: 22 }}>{SCREENS.find((s) => s.key === screen).label}</h1>
          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
            Only {surface === 'website' ? 'website' : 'app'} bookings and visits are counted here.{' '}
            <NavLink to={pathFor(other, screen)}>See the {other === 'app' ? 'app' : 'website'} version</NavLink>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {RANGES.map((r) => (
            <button key={r.days} type="button" className={`btn ${!range.from && range.days === r.days ? '' : 'secondary'}`}
              style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setRange({ days: r.days })}>{r.label}</button>
          ))}
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ fontSize: 12, padding: 4 }} aria-label="From" />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ fontSize: 12, padding: 4 }} aria-label="To" />
          <button type="button" className={`btn ${range.from ? '' : 'secondary'}`} style={{ padding: '5px 10px', fontSize: 12 }}
            disabled={!from || !to || from > to} onClick={() => setRange({ from, to })}>Apply</button>
          <button type="button" className="btn secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={refresh} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 4, marginTop: 12, borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        {SCREENS.map((s) => (
          <NavLink key={s.key} to={pathFor(surface, s.key)} style={({ isActive }) => ({
            padding: '7px 12px', fontSize: 13, fontWeight: 700, textDecoration: 'none',
            color: isActive ? '#7c2d12' : 'var(--text-muted)',
            borderBottom: isActive ? '2px solid #b45309' : '2px solid transparent', marginBottom: -1,
          })}>{s.label}</NavLink>
        ))}
      </div>
      {data && data.analyticsConfigured === false && (
        <div className="card" style={{ marginTop: 10, fontSize: 12 }}>PostHog is not configured on this server, so visits and form steps are blank. Booking numbers are complete.</div>
      )}
      {failed.length > 0 && (
        <div className="card" style={{ marginTop: 10, fontSize: 12, color: '#b45309' }}>Some cards could not load ({failed.join(', ')}). The rest of the screen is correct.</div>
      )}
    </div>
  );
}

/** The wrapper every screen uses: header, then the body once data is there. */
export function Screen({ surface, screen, children }) {
  const st = usePujaAnalytics(surface, screen);
  return (
    <div style={{ padding: '4px 2px 30px' }}>
      <Header surface={surface} screen={screen} {...st} />
      {st.error && <div className="card" style={{ color: '#c0392b' }}>{st.error}</div>}
      {!st.data && !st.error && <div className="card muted">Loading…</div>}
      {st.data && <div style={{ opacity: st.loading ? 0.55 : 1 }}>{children(st.data)}</div>}
    </div>
  );
}

export const grid = (min = 170) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`, gap: 10, marginBottom: 12 });

/** A table: columns [{ key, label, align, render }]. */
export function Table({ columns, rows, empty = 'Nothing in this period yet.', max }) {
  const list = max ? (rows || []).slice(0, max) : rows || [];
  if (!list.length) return <div className="muted" style={{ fontSize: 12, padding: '8px 2px' }}>{empty}</div>;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr>{columns.map((c) => (
            <th key={c.key} style={{ textAlign: c.align || 'left', padding: '6px 8px', fontSize: 10.5, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--text-muted)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{c.label}</th>
          ))}</tr>
        </thead>
        <tbody>
          {list.map((r, i) => (
            <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
              {columns.map((c) => (
                <td key={c.key} style={{ textAlign: c.align || 'left', padding: '6px 8px', fontVariantNumeric: 'tabular-nums' }}>
                  {c.render ? c.render(r) : r[c.key] == null ? '—' : r[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Horizontal bars, each with its count and share. */
export function Bars({ rows, labelKey = 'key', valueKey = 'count', colour = '#d97706', format = num, empty }) {
  const list = rows || [];
  if (!list.length) return <div className="muted" style={{ fontSize: 12, padding: '8px 2px' }}>{empty || 'Nothing in this period yet.'}</div>;
  const max = Math.max(1, ...list.map((r) => Number(r[valueKey]) || 0));
  const total = list.reduce((s, r) => s + (Number(r[valueKey]) || 0), 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 0 8px' }}>
      {list.map((r, i) => {
        const v = Number(r[valueKey]) || 0;
        return (
          <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, 38%) 1fr auto', gap: 8, alignItems: 'center', fontSize: 12.5 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={String(r[labelKey])}>{r[labelKey]}</span>
            <span style={{ background: 'var(--border)', borderRadius: 4, height: 10, overflow: 'hidden' }}>
              <span style={{ display: 'block', height: '100%', width: `${(v / max) * 100}%`, background: colour, borderRadius: 4 }} />
            </span>
            <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{format(v)}{total ? <span className="muted"> · {Math.round((v / total) * 100)}%</span> : null}</span>
          </div>
        );
      })}
    </div>
  );
}

export const COLOURS = { requests: '#d97706', completed: '#15803d', visitors: '#64748b', revenue: '#7c2d12', cancelled: '#b91c1c' };
