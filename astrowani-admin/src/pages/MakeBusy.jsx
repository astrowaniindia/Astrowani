import { useCallback, useEffect, useMemo, useState } from 'react';
import client from '../api/client';

/**
 * MAKE ASTROLOGER BUSY. One button per astrologer: customers then see that astrologer
 * as busy (chat, call and video refused with the normal "busy right now" message), so
 * the app looks busy.
 *
 * Two kinds of busy are shown DIFFERENTLY on purpose, so nobody switches the wrong one:
 *   RED    = really busy: on a real chat / call / video, ringing, or live. Leave alone.
 *   ORANGE = shown busy by admin (this page). "Make free" turns it off.
 *
 * Data: astrowani-backend/src/adminBusyRoutes.js. Refreshes every 15s.
 */

const DURATIONS = [
  { value: 15, label: '15 min' },
  { value: 30, label: '30 min' },
  { value: 60, label: '1 hour' },
  { value: 120, label: '2 hours' },
  { value: 0, label: 'Until I turn it off' },
];

const REAL_LABEL = {
  chat: 'On a real CHAT',
  call: 'On a real CALL',
  video: 'On a real VIDEO call',
  ringing: 'A customer is ringing them',
  live: 'Doing a LIVE stream',
  held: 'Reserved for a customer',
};

const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');
const mins = (iso) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000)) : null);

const PILL = {
  real: { bg: 'rgba(220, 38, 38, 0.14)', fg: 'var(--crimson, #dc2626)', border: 'var(--crimson, #dc2626)' },
  admin: { bg: 'rgba(245, 158, 11, 0.16)', fg: 'var(--amber, #d97706)', border: 'var(--amber, #d97706)' },
  free: { bg: 'rgba(16, 185, 129, 0.14)', fg: 'var(--emerald, #059669)', border: 'var(--emerald, #059669)' },
  off: { bg: 'rgba(148, 163, 184, 0.16)', fg: 'var(--text-muted, #64748b)', border: 'var(--border, #cbd5e1)' },
};

function Pill({ kind, children }) {
  const c = PILL[kind];
  return (
    <span style={{
      display: 'inline-block', padding: '4px 10px', borderRadius: 999, fontWeight: 700, fontSize: 13,
      background: c.bg, color: c.fg, border: `1px solid ${c.border}`,
    }}>{children}</span>
  );
}

function Row({ a, onBusy, onFree, working }) {
  const [minutes, setMinutes] = useState(30);
  let pill;
  let accent;
  if (a.real) {
    const m = mins(a.realSince);
    pill = <Pill kind="real">🔴 REALLY BUSY: {REAL_LABEL[a.real] || 'Busy'}{m != null ? ` (${m} min)` : ''}</Pill>;
    accent = PILL.real.border;
  } else if (a.adminBusy) {
    pill = <Pill kind="admin">🟠 Shown busy by admin · {a.adminUntil ? `until ${fmtTime(a.adminUntil)}` : 'until turned off'}</Pill>;
    accent = PILL.admin.border;
  } else if (a.online) {
    pill = <Pill kind="free">🟢 Free</Pill>;
    accent = PILL.free.border;
  } else {
    pill = <Pill kind="off">⚫ Offline</Pill>;
    accent = 'transparent';
  }

  return (
    <div className="card" style={{
      display: 'flex', alignItems: 'center', gap: 14, padding: '12px 14px', marginBottom: 10,
      borderLeft: `5px solid ${accent}`, flexWrap: 'wrap',
    }}>
      {a.image
        ? <img src={a.image} alt="" style={{ width: 46, height: 46, borderRadius: '50%', objectFit: 'cover' }} />
        : <div style={{ width: 46, height: 46, borderRadius: '50%', background: 'var(--border, #e2e8f0)' }} />}
      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
        <div style={{ fontWeight: 700, fontSize: 15 }}>{a.name}</div>
        <div style={{ marginTop: 6 }}>{pill}</div>
        {a.real && a.adminBusy && (
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            Your admin busy is also on ({a.adminUntil ? `until ${fmtTime(a.adminUntil)}` : 'until turned off'}).
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        {a.adminBusy ? (
          <button className="btn" disabled={working} onClick={() => onFree(a)}>✅ Make free</button>
        ) : a.real ? (
          <span className="muted" style={{ fontSize: 13 }}>Really working. Nothing to do.</span>
        ) : (
          <>
            <select className="input" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} disabled={working}>
              {DURATIONS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
            <button className="btn danger" disabled={working} onClick={() => onBusy(a, minutes)}>⛔ Make busy</button>
          </>
        )}
      </div>
    </div>
  );
}

const FILTERS = [
  { id: 'online', label: 'Online' },
  { id: 'admin', label: 'Shown busy by admin' },
  { id: 'real', label: 'Really busy' },
  { id: 'all', label: 'All' },
];

export default function MakeBusy() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('online');
  const [q, setQ] = useState('');
  const [workingId, setWorkingId] = useState(null);

  const load = useCallback(async () => {
    try {
      const { data } = await client.get('/api/admin/make-busy');
      setRows(data.astrologers || []);
      setError('');
    } catch (e) {
      setError(e?.response?.data?.message || 'Could not load astrologers');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  const act = async (a, fn) => {
    setWorkingId(a.id);
    try { await fn(); await load(); } catch (e) {
      alert(e?.response?.data?.message || 'That did not work. Try again.');
    } finally { setWorkingId(null); }
  };
  const onBusy = (a, minutes) => act(a, () => client.post(`/api/admin/make-busy/${a.id}`, { minutes }));
  const onFree = (a) => act(a, () => client.post(`/api/admin/make-busy/${a.id}/free`));

  const counts = useMemo(() => ({
    online: rows.filter((r) => r.online || r.real).length,
    admin: rows.filter((r) => r.adminBusy).length,
    real: rows.filter((r) => r.real).length,
    all: rows.length,
  }), [rows]);

  const shown = rows.filter((r) => {
    if (filter === 'online' && !(r.online || r.real)) return false;
    if (filter === 'admin' && !r.adminBusy) return false;
    if (filter === 'real' && !r.real) return false;
    return !q || r.name.toLowerCase().includes(q.toLowerCase());
  });

  return (
    <div>
      <div className="page-header">
        <h1>Make Astrologer Busy</h1>
      </div>

      <div className="card" style={{ padding: 14, marginBottom: 14, lineHeight: 1.6 }}>
        Press <b>⛔ Make busy</b> and customers will see that astrologer as <b>busy</b> (they can't chat or call them).
        It turns itself off after the time you pick.
        <div style={{ marginTop: 8, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <Pill kind="real">🔴 Really busy (real customer): don't touch</Pill>
          <Pill kind="admin">🟠 Shown busy by admin: you can make free</Pill>
          <Pill kind="free">🟢 Free</Pill>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <div className="btn-group">
          {FILTERS.map((f) => (
            <button key={f.id} className={`btn sm ${filter === f.id ? '' : 'secondary'}`} onClick={() => setFilter(f.id)}>
              {f.label} ({counts[f.id]})
            </button>
          ))}
        </div>
        <input className="input" placeholder="Search astrologer name…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 260 }} />
      </div>

      {error && <div className="card" style={{ padding: 12, color: 'var(--crimson, #dc2626)', marginBottom: 12 }}>{error}</div>}
      {loading ? <div className="muted">Loading…</div> : shown.length === 0
        ? <div className="muted">Nobody here.</div>
        : shown.map((a) => (
          <Row key={a.id} a={a} onBusy={onBusy} onFree={onFree} working={workingId === a.id} />
        ))}
    </div>
  );
}
