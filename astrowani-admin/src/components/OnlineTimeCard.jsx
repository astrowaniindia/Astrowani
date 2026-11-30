import { useCallback, useEffect, useState } from 'react';
import client from '../api/client';

/**
 * How long each astrologer was online, for a chosen day or range.
 * Reads GET /api/admin/astrologer-online-time (adminAstrologerTimeNotesRoutes.js).
 * Exact recording started 2026-12-01 01:08 IST. 4 Sep to then is ESTIMATED, rebuilt from
 * the app's switch events, and labelled so in the card.
 */
export function formatOnline(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (s < 60) return s > 0 ? '<1m' : '0m';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

const time = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—');

function todayIst() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}

function Avatar({ src, name }) {
  const initial = (name || '?').trim().charAt(0).toUpperCase();
  return src ? (
    <img src={src} alt="" style={{ width: 30, height: 30, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
  ) : (
    <div style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--maroon-50)', color: 'var(--maroon)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 13, flexShrink: 0 }}>
      {initial}
    </div>
  );
}

export default function OnlineTimeCard() {
  const [range, setRange] = useState('today');
  const [date, setDate] = useState(todayIst());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [show, setShow] = useState('online'); // 'online' = only those with time; 'all'
  const [q, setQ] = useState('');

  const load = useCallback(() => {
    const params = range === 'date' ? { range, date } : { range };
    client.get('/api/admin/astrologer-online-time', { params })
      .then(({ data: d }) => { setData(d); setError(''); })
      .catch((e) => setError(e.response?.data?.message || e.message));
  }, [range, date]);

  useEffect(() => {
    load();
    if (range !== 'today' && range !== '7d' && range !== '30d') return undefined;
    const t = setInterval(() => { if (!document.hidden) load(); }, 60000);
    return () => clearInterval(t);
  }, [load, range]);

  const list = (data?.astrologers || [])
    .filter((a) => (show === 'all' ? true : a.seconds > 0))
    .filter((a) => !q.trim() || a.name.toLowerCase().includes(q.trim().toLowerCase()));
  const total = (data?.astrologers || []).reduce((n, a) => n + a.seconds, 0);
  const withTime = (data?.astrologers || []).filter((a) => a.seconds > 0).length;
  const days = data?.range?.days || 1;
  const multiDay = days > 1;

  return (
    <div className="card" style={{ marginTop: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>⏱️ Time online — {data?.range?.label || '…'}</h3>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <select value={range} onChange={(e) => setRange(e.target.value)} style={{ fontSize: 12.5, padding: '4px 8px', borderRadius: 8, width: 'auto' }}>
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="date">Pick a date…</option>
          </select>
          {range === 'date' && (
            <input type="date" value={date} max={todayIst()} min="2026-09-04" onChange={(e) => setDate(e.target.value)} style={{ fontSize: 12.5, padding: '3px 6px', borderRadius: 8, width: 'auto' }} />
          )}
          <select value={show} onChange={(e) => setShow(e.target.value)} style={{ fontSize: 12.5, padding: '4px 8px', borderRadius: 8, width: 'auto' }}>
            <option value="online">Only who came online</option>
            <option value="all">All approved astrologers</option>
          </select>
          <input placeholder="Search name" value={q} onChange={(e) => setQ(e.target.value)} style={{ fontSize: 12.5, padding: '4px 8px', borderRadius: 8, width: 130 }} />
        </div>
      </div>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 11.5 }}>
        {error ? `Could not load: ${error}` : data
          ? `${withTime} astrologers came online · ${formatOnline(total)} in total${multiDay ? ` · daily average shown per person` : ''}.${data.estimated ? ' ≈ Includes estimated time from before 1 Dec 2026 (rebuilt from the app’s Online switch history; may miss some offline moments).' : ''}`
          : 'Loading…'}
      </p>
      {!data ? null : list.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>Nobody was online in this period.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 460, overflowY: 'auto' }}>
          {list.map((a) => (
            <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Avatar src={a.image} name={a.name} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                  {a.name}
                  {a.onlineNow && <span style={{ marginLeft: 6, color: '#16a34a', fontSize: 11 }}>● online now</span>}
                </div>
                <div className="muted" style={{ fontSize: 11.5 }}>
                  {a.seconds > 0
                    ? multiDay
                      ? `${a.sessions} times online · avg ${formatOnline(a.seconds / days)}/day`
                      : `${a.sessions} time${a.sessions === 1 ? '' : 's'} online · first on ${time(a.firstOn)}${a.lastOff ? ` · last off ${time(a.lastOff)}` : ''}`
                    : 'Not online'}
                </div>
              </div>
              <span style={{ background: a.seconds > 0 ? '#dcfce7' : '#f3f4f6', color: a.seconds > 0 ? '#15803d' : '#6b7280', fontSize: 12, fontWeight: 800, padding: '3px 10px', borderRadius: 20, whiteSpace: 'nowrap' }}>
                {a.estimated ? '≈ ' : ''}{formatOnline(a.seconds)}
              </span>
            </div>
          ))}
        </div>
      )}
      <p className="muted" style={{ margin: '12px 0 0', fontSize: 11.5 }}>
        Counts the astrologer's own Online toggle. A phone that died without going offline keeps counting until it is switched off.
      </p>
    </div>
  );
}
