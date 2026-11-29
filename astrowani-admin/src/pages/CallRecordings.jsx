import { Fragment, useEffect, useRef, useState } from 'react';
import client from '../api/client';
import { mixSides } from '../lib/mixCallAudio';
import { Pager } from '../components/ConsultationList';

// Every recorded call, newest first, split into Free and Paid, filterable by day, astrologer
// and customer. Click a name on any call to see all of that person's recordings.
// Audio is deleted 10 days after the call, so this list only reaches back that far.
// The on/off switch for recording lives on the Off-platform Contact Flags page.

const IST_MS = 5.5 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
/** Start of an IST day as an instant; daysAgo 0 is today. */
const istDayStart = (daysAgo = 0) => Math.floor((Date.now() + IST_MS) / DAY_MS) * DAY_MS - IST_MS - daysAgo * DAY_MS;
const iso = (ms) => new Date(ms).toISOString();

const RANGES = [
  { key: 'today', label: 'Today', bounds: () => ({ from: iso(istDayStart(0)) }) },
  { key: 'yesterday', label: 'Yesterday', bounds: () => ({ from: iso(istDayStart(1)), to: iso(istDayStart(0)) }) },
  { key: 'week', label: 'Last 7 days', bounds: () => ({ from: iso(istDayStart(6)) }) },
  { key: 'all', label: 'All 10 days', bounds: () => ({}) },
];
const boundsFor = (range, day) => {
  if (range !== 'date') return RANGES.find((r) => r.key === range).bounds();
  const start = Date.parse(`${day}T00:00:00+05:30`);
  return { from: iso(start), to: iso(start + DAY_MS) };
};

const TZ = 'Asia/Kolkata';
const dayLabel = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
const timeLabel = (d) => new Date(d).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const mmss = (ms) => {
  const s = Math.round((ms || 0) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const STATUS_LABEL = {
  pending_upload: 'Upload has not arrived',
  uploaded: 'Transcribing…',
  transcribed: '',
  failed: 'Failed',
  too_large: 'Too long to transcribe',
};

// Only one recording plays at a time.
const pauseOthers = (e) => document.querySelectorAll('audio').forEach((a) => { if (a !== e.target) a.pause(); });

// Both voices in one player. Each phone records only its own microphone, so the two files are
// downloaded and mixed here, in the browser.
function FullCall({ sides }) {
  const [mixed, setMixed] = useState(null); // { url, shortSides }
  const [busy, setBusy] = useState(false);

  useEffect(() => () => { if (mixed) URL.revokeObjectURL(mixed.url); }, [mixed]);

  const load = async () => {
    setBusy(true);
    try {
      const files = await Promise.all(sides.map(async (s) => {
        const { data } = await client.get(`/api/admin/call-recordings/${s.id}/file`, { responseType: 'arraybuffer' });
        return { role: s.role, startedAt: s.startedAt, durationMs: s.durationMs, data };
      }));
      const { blob, shortSides } = await mixSides(files);
      setMixed({ url: URL.createObjectURL(blob), shortSides });
    } catch (e) { window.alert('Could not combine the two recordings. You can still play each side below.'); }
    setBusy(false);
  };

  return (
    <div style={{ marginTop: 8 }}>
      {!mixed && (
        <button className="btn" onClick={load} disabled={busy}>
          {busy ? 'Combining both voices…' : '▶ Play full call (both voices)'}
        </button>
      )}
      {mixed && <audio controls autoPlay src={mixed.url} onPlay={pauseOthers} style={{ display: 'block', width: '100%', maxWidth: 520 }} />}
      {mixed && mixed.shortSides.length > 0 && (
        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
          Muted for part of the call: {mixed.shortSides.join(' and ')}. After a mute, that voice may play earlier than it
          was really said.
        </div>
      )}
    </div>
  );
}

function Side({ side, name }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [showText, setShowText] = useState(false);

  const load = async () => {
    setBusy(true);
    try {
      const { data } = await client.get(`/api/admin/call-recordings/${side.id}/audio`);
      setUrl(data.url);
    } catch (e) { window.alert(e.response?.data?.message || 'Could not load the recording.'); }
    setBusy(false);
  };

  return (
    <div style={{ padding: '8px 10px', borderRadius: 4, background: 'rgba(0,0,0,0.04)', marginTop: 6,
      borderLeft: side.flagged ? '3px solid #c0392b' : '3px solid transparent' }}>
      <b>{side.role === 'astrologer' ? 'Astrologer' : 'Customer'}&apos;s side</b> · {name}{' '}
      <span className="muted">
        {side.durationMs ? mmss(side.durationMs) : ''} {STATUS_LABEL[side.status] ?? side.status}
        {side.error ? ` (${side.error})` : ''}
      </span>
      {side.hasAudio && !url && (
        <button className="btn secondary" style={{ marginLeft: 10 }} onClick={load} disabled={busy}>
          {busy ? 'Loading…' : '▶ Play'}
        </button>
      )}
      {side.transcript && (
        <button className="btn secondary" style={{ marginLeft: 10 }} onClick={() => setShowText((v) => !v)}>
          {showText ? 'Hide transcript' : 'Transcript'}
        </button>
      )}
      {url && <audio controls autoPlay src={url} onPlay={pauseOthers} style={{ display: 'block', marginTop: 6, width: '100%', maxWidth: 420 }} />}
      {showText && <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{side.transcript}</div>}
    </div>
  );
}

const nameButton = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit', textDecoration: 'underline' };
const EMPTY_COUNTS = { all: 0, free: 0, paid: 0 };
const PAGE_SIZE = 25; // must match LIST_PAGE on the server

export default function CallRecordings() {
  const [type, setType] = useState('all');
  const [range, setRange] = useState('today');
  const [day, setDay] = useState('');
  const [astrologerId, setAstrologerId] = useState('');
  const [customer, setCustomer] = useState(''); // applied search text
  const [search, setSearch] = useState('');     // what is in the box
  const [person, setPerson] = useState(null);   // one customer picked from a row: { id, name }
  const [flagged, setFlagged] = useState(false);

  const [calls, setCalls] = useState([]);
  const [counts, setCounts] = useState(EMPTY_COUNTS);
  const [astrologers, setAstrologers] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rec, setRec] = useState(null);
  const latest = useRef(0); // ignore the answer to a request a newer one has replaced

  // The page number belongs to one set of filters: changing any filter is back to page 1.
  const filterKey = JSON.stringify([type, range, day, astrologerId, customer, person?.id, flagged]);
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const goToPage = (n) => { setPaging({ key: filterKey, page: n }); window.scrollTo(0, 0); };

  const load = async () => {
    const ticket = ++latest.current;
    setLoading(true);
    setError('');
    setCalls([]);
    try {
      const { data } = await client.get('/api/admin/call-recordings', {
        params: {
          ...boundsFor(range, day),
          type,
          astrologerId: astrologerId || undefined,
          customerId: person?.id,
          customer: person ? undefined : customer || undefined,
          flagged: flagged || undefined,
          offset: (page - 1) * PAGE_SIZE,
        },
      });
      if (ticket !== latest.current) return;
      // Old recordings expire, so the page being viewed can stop existing.
      if (!data.data?.length && data.total > 0 && page > 1) {
        setPaging({ key: filterKey, page: Math.ceil(data.total / PAGE_SIZE) });
        return;
      }
      setCalls(data.data || []);
      setCounts(data.counts || EMPTY_COUNTS);
      setAstrologers(data.astrologers || []);
      setTotal(data.total || 0);
    } catch (e) {
      if (ticket !== latest.current) return;
      setError(e.response?.data?.message || e.message || 'Could not load recordings.');
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, [filterKey, page]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    client.get('/api/admin/call-recordings/status').then(({ data }) => setRec(data)).catch(() => setRec(null));
  }, []);

  // Picking a person from a call shows everything of theirs, not just the chosen day.
  const pickAstrologer = (a) => { setAstrologerId(a.id); setRange('all'); };
  const pickCustomer = (c) => { setPerson({ id: c.id, name: c.name }); setSearch(''); setCustomer(''); setRange('all'); };
  const clearPeople = () => { setAstrologerId(''); setPerson(null); setSearch(''); setCustomer(''); setFlagged(false); };
  const filtered = !!(astrologerId || person || customer || flagged);

  const on = rec?.enabled && rec?.storageConfigured;
  const chip = (active) => `btn ${active ? '' : 'secondary'}`;

  return (
    <div>
      <h1>Call Recordings</h1>
      <p className="muted">
        Audio only, from Android phones. Each side is recorded by that person&apos;s own phone, so a call can have one
        or two recordings. Deleted after 10 days.{' '}
        {rec && <span className={`badge ${on ? 'green' : 'amber'}`}>Recording {on ? 'ON' : 'OFF'}</span>}
      </p>

      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        {[['all', 'All calls'], ['free', 'Free calls'], ['paid', 'Paid calls']].map(([key, label]) => (
          <button key={key} className={chip(type === key)} onClick={() => setType(key)}>{label} ({counts[key]})</button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {RANGES.map((r) => (
          <button key={r.key} className={chip(range === r.key)} onClick={() => setRange(r.key)}>{r.label}</button>
        ))}
        <input
          type="date"
          aria-label="Pick a date"
          value={range === 'date' ? day : ''}
          min={new Date(istDayStart(14) + IST_MS).toISOString().slice(0, 10)}
          max={new Date(istDayStart(0) + IST_MS).toISOString().slice(0, 10)}
          onChange={(e) => { if (e.target.value) { setDay(e.target.value); setRange('date'); } else setRange('today'); }}
          style={{ width: 'auto' }}
        />
      </div>

      <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={astrologerId} onChange={(e) => setAstrologerId(e.target.value)} aria-label="Astrologer" style={{ width: 'auto' }}>
          <option value="">All astrologers</option>
          {astrologers.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.count})</option>)}
        </select>
        <form onSubmit={(e) => { e.preventDefault(); setPerson(null); setCustomer(search.trim()); }} style={{ display: 'flex', gap: 8 }}>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Customer name or number" style={{ width: 240 }} />
          <button className="btn" type="submit">Search</button>
        </form>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} style={{ width: 'auto' }} />
          Flagged only
        </label>
        {person && <span className="badge amber">Customer: {person.name}</span>}
        {customer && <span className="badge amber">Search: {customer}</span>}
        {filtered && <button className="btn secondary" onClick={clearPeople}>Clear filters</button>}
        <button className="btn secondary" onClick={() => load()} disabled={loading}>Refresh</button>
      </div>

      {error && <div className="card" style={{ color: '#c0392b' }}>{error}</div>}
      {!error && !loading && calls.length === 0 && (
        <div className="card">
          No recordings here.{' '}
          {range !== 'all' && <button className="btn secondary" onClick={() => setRange('all')}>Look in all 10 days</button>}
        </div>
      )}
      {calls.length > 0 && (
        <p className="muted">
          Showing {(page - 1) * PAGE_SIZE + 1}–{(page - 1) * PAGE_SIZE + calls.length} of {total} calls. Click a name to see all their calls.
        </p>
      )}

      {calls.map((c, i) => {
        const at = c.startedAt || c.createdAt;
        const newDay = i === 0 || dayLabel(calls[i - 1].startedAt || calls[i - 1].createdAt) !== dayLabel(at);
        return (
          <Fragment key={c.sessionId}>
            {newDay && <h3 style={{ margin: '14px 0 8px' }}>{dayLabel(at)}</h3>}
            <div className="card" style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
                <b>{timeLabel(at)}</b>
                <span>
                  <button style={nameButton} onClick={() => pickAstrologer(c.astrologer)}>{c.astrologer.name}</button>{' '}
                  <span className="muted">{c.astrologer.phone}</span>
                </span>
                <span className="muted">with</span>
                <span>
                  <button style={nameButton} onClick={() => pickCustomer(c.customer)} disabled={!c.customer.id}>{c.customer.name}</button>{' '}
                  <span className="muted">{c.customer.mobile}</span>
                </span>
                {c.isFree !== null && <span className={`badge ${c.isFree ? 'amber' : 'green'}`}>{c.isFree ? 'Free' : 'Paid'}</span>}
                {c.callType && <span className="badge">{c.callType === 'video' ? 'Video' : 'Voice'}</span>}
                {c.flagged && <span className="badge red">Flagged</span>}
              </div>
              {c.sides.filter((s) => s.hasAudio).length === 2 && <FullCall sides={c.sides.filter((s) => s.hasAudio)} />}
              {c.sides.map((s) => (
                <Side key={s.id} side={s} name={s.role === 'astrologer' ? c.astrologer.name : c.customer.name} />
              ))}
            </div>
          </Fragment>
        );
      })}

      {loading && <div className="muted">Loading…</div>}
      {!loading && <Pager page={page} pages={pages} total={total} onPage={goToPage} unit="calls" />}
    </div>
  );
}
