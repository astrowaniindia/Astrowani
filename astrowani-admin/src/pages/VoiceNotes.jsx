import { useCallback, useEffect, useState } from 'react';
import client from '../api/client';

// Every voice note an astrologer has sent, newest first, with its transcript.
// Notes are transcribed in the background a few minutes after they are sent, and
// checked for phone numbers and other contact details like calls and chats are.
// A flagged note also appears on the Off-platform Contact Flags page.

const TZ = 'Asia/Kolkata';
const when = (d) => new Date(d).toLocaleString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// Only one note plays at a time.
const pauseOthers = (e) => document.querySelectorAll('audio').forEach((a) => { if (a !== e.target) a.pause(); });

const STATUS = {
  waiting: <span className="badge amber">Transcribing soon</span>,
  failed: <span className="badge red">Could not transcribe</span>,
};

export default function VoiceNotes() {
  const [notes, setNotes] = useState([]);
  const [summary, setSummary] = useState(null);
  const [astrologers, setAstrologers] = useState([]);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(null);
  const [astrologerId, setAstrologerId] = useState('');
  const [flagged, setFlagged] = useState(false);
  const [customer, setCustomer] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (offset = 0) => {
    setLoading(true);
    setError('');
    try {
      const { data } = await client.get('/api/admin/voice-notes', {
        params: { offset, astrologerId: astrologerId || undefined, flagged: flagged || undefined, customer: search || undefined },
      });
      setNotes((prev) => (offset ? [...prev, ...data.data] : data.data));
      setTotal(data.total);
      setNextOffset(data.nextOffset);
      if (data.summary) setSummary(data.summary);
      if (data.astrologers?.length) setAstrologers(data.astrologers);
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load voice notes.');
    }
    setLoading(false);
  }, [astrologerId, flagged, search]);

  useEffect(() => { load(0); }, [load]);

  return (
    <div>
      <h1 className="page-title">Voice Notes</h1>
      <p className="muted" style={{ marginTop: -8, marginBottom: 16 }}>
        Voice notes astrologers have sent to customers, with what was said. Each note is transcribed a few minutes after
        it is sent and checked for phone numbers and other contact details; a match also appears on Off-platform
        Contact Flags.
      </p>

      {summary && (
        <div className="card" style={{ marginBottom: 12 }}>
          <b>{summary.all}</b> voice notes · {summary.transcribed} transcribed
          {summary.waiting > 0 && <> · {summary.waiting} waiting</>}
          {summary.failed > 0 && <> · <span style={{ color: '#c0392b' }}>{summary.failed} could not be transcribed</span></>}
          {' · '}<span className={summary.flagged ? 'badge red' : 'badge green'}>{summary.flagged} flagged</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={astrologerId} onChange={(e) => setAstrologerId(e.target.value)}>
          <option value="">All astrologers</option>
          {astrologers.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.count})</option>)}
        </select>
        <form onSubmit={(e) => { e.preventDefault(); setSearch(customer.trim()); }} style={{ display: 'flex', gap: 6 }}>
          <input placeholder="Customer name or mobile" value={customer} onChange={(e) => setCustomer(e.target.value)} />
          <button className="btn secondary" type="submit">Search</button>
          {search && <button className="btn secondary" type="button" onClick={() => { setCustomer(''); setSearch(''); }}>Clear</button>}
        </form>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} /> Flagged only
        </label>
      </div>

      {error && <div className="card" style={{ color: '#c0392b', marginBottom: 12 }}>{error}</div>}
      {!error && !loading && notes.length === 0 && <div className="card">No voice notes match.</div>}

      {notes.length > 0 && (
        <p className="muted">Showing {notes.length} of {total}.</p>
      )}

      {notes.map((n) => (
        <div
          key={n.id}
          className="card"
          style={{ marginBottom: 10, borderLeft: n.flagged ? '4px solid #c0392b' : '4px solid transparent' }}
        >
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
            <b>{when(n.createdAt)}</b>
            <span>
              <button type="button" title="Show only this astrologer" style={{ background: "none", border: 0, padding: 0, color: "inherit", textDecoration: "underline", cursor: "pointer", font: "inherit" }} onClick={() => setAstrologerId(n.astrologer.id)}>{n.astrologer.name}</button>
              {' '}<span className="muted">{n.astrologer.phone || ''}</span>
              {' → '}{n.customer.name} <span className="muted">{n.customer.mobile || ''}</span>
            </span>
            {n.durationSeconds ? <span className="muted">{n.durationSeconds}s</span> : null}
            <span className="muted">{n.listenedAt ? 'Customer listened' : 'Not listened to yet'}</span>
            {n.flagged && <span className="badge red">Flagged</span>}
            {STATUS[n.status]}
          </div>
          {n.audioUrl
            ? <audio controls preload="none" src={n.audioUrl} onPlay={pauseOthers} style={{ display: 'block', width: '100%', maxWidth: 520, marginTop: 8 }} />
            : <div className="muted" style={{ marginTop: 8 }}>Audio not available.</div>}
          {n.transcript && <div style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>{n.transcript}</div>}
          {n.status === 'failed' && n.error && <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>{n.error}</div>}
        </div>
      ))}

      {loading && <p className="muted">Loading…</p>}
      {!loading && nextOffset !== null && (
        <button className="btn secondary" onClick={() => load(nextOffset)}>Load more</button>
      )}
    </div>
  );
}
