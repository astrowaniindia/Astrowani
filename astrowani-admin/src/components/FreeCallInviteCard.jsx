import { useEffect, useMemo, useState } from 'react';
import client from '../api/client';

// "Give a free call": one card for both jobs (backend: /api/admin/free-call-invites/*).
//
//   - Everyone who hasn't had one yet: a bulk invite. People who already used their
//     free call are left out on purpose, so one click can never hand a second free
//     call to everybody who already had one.
//   - Specific customers: the admin picked these people, so anyone who already used
//     their free call gets it back (their old booking is cancelled, history kept).
//     Someone with a free call still coming up is skipped.
//
// Works whether the public offer is on or off: the invite itself opens the offer.

const DEFAULT_TITLE = 'A free 7-minute call is waiting for you';
const DEFAULT_BODY = 'Talk to a verified astrologer for 7 minutes, free. Open the app to start your call.';

const customerLabel = (c) => `${c.name || 'Customer'} (${c.mobile || c.phone || '—'})`;

export default function FreeCallInviteCard() {
  const [open, setOpen] = useState(false);
  const [audience, setAudience] = useState('customers');
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [body, setBody] = useState(DEFAULT_BODY);
  const [validDays, setValidDays] = useState(7);
  const [customers, setCustomers] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [filter, setFilter] = useState('');
  const [preview, setPreview] = useState(null);
  const [summary, setSummary] = useState(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const loadSummary = () => {
    client.get('/api/admin/free-call-invites/summary')
      .then(({ data }) => setSummary(data))
      .catch(() => {});
  };
  useEffect(loadSummary, []);

  useEffect(() => {
    if (open && audience === 'customers' && customers.length === 0) {
      client.get('/api/admin/customers').then(({ data }) => setCustomers(data.data || [])).catch(() => {});
    }
  }, [open, audience, customers.length]);

  // Live count so the admin knows who a send reaches, and who gets it back.
  useEffect(() => {
    if (!open) return undefined;
    setPreview(null);
    if (audience === 'customers' && selectedIds.length === 0) return undefined;
    let cancelled = false;
    client.post('/api/admin/free-call-invites/preview', { audience, targetIds: audience === 'customers' ? selectedIds : undefined })
      .then(({ data }) => { if (!cancelled) setPreview(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, audience, selectedIds]);

  // Nothing is listed until the admin types, so the list stays short and the
  // ticked people stay visible at the top.
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return [];
    return customers.filter((c) => customerLabel(c).toLowerCase().includes(q)).slice(0, 50);
  }, [customers, filter]);

  const selected = useMemo(
    () => customers.filter((c) => selectedIds.includes(c.id)),
    [customers, selectedIds],
  );

  const toggle = (id) => {
    setResult(null);
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const send = async () => {
    setError('');
    setResult(null);
    if (!title.trim() || !body.trim()) { setError('Title and message are both required.'); return; }
    if (audience === 'customers' && !selectedIds.length) { setError('Pick at least one customer.'); return; }

    let who;
    if (audience === 'customers') {
      const count = preview?.recipientCount ?? selectedIds.length;
      who = `${count} customer(s)`;
      if (preview?.regrantCount) who += `, ${preview.regrantCount} of whom already used their free call and will get it again`;
    } else {
      who = `${preview?.recipientCount ?? 'all'} customers who haven't had a free call yet`;
    }
    if (!window.confirm(`Give a free call to ${who}? It stays valid for ${validDays} day(s).`)) return;

    setSending(true);
    try {
      const { data } = await client.post('/api/admin/free-call-invites/send', {
        audience,
        targetIds: audience === 'customers' ? selectedIds : undefined,
        title,
        body,
        validDays,
      });
      setResult(data);
      setSelectedIds([]);
      setFilter('');
      loadSummary();
    } catch (e) {
      setError(e.response?.data?.message || 'Could not give the free call.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0 }}>🎁 Give a free call</h3>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Puts the free-call bubble on their Home screen and sends them a notification. Works even
            while the offer is switched off. Customers you pick get it even if they already used
            their free call (their old one is kept in history).
            {summary && !summary.tableMissing && (
              <> · <strong>{summary.active}</strong> active · <strong>{summary.bookedFromInvites}</strong> used after being given</>
            )}
          </p>
        </div>
        <button className="btn secondary sm" onClick={() => setOpen((v) => !v)}>
          {open ? 'Close' : 'Give a free call'}
        </button>
      </div>

      {summary?.tableMissing && (
        <p style={{ color: '#c0392b', margin: '10px 0 0' }}>
          Run <code>astrowani-backend/sql/free_call_invites.sql</code> first.
        </p>
      )}

      {open && (
        <div style={{ marginTop: 16 }}>
          <div className="btn-group" style={{ marginBottom: 12 }}>
            <button className={`btn sm ${audience === 'customers' ? '' : 'ghost'}`} onClick={() => { setAudience('customers'); setResult(null); }}>
              Specific customers
            </button>
            <button className={`btn sm ${audience === 'all_not_booked' ? '' : 'ghost'}`} onClick={() => { setAudience('all_not_booked'); setResult(null); }}>
              Everyone who hasn't had one
            </button>
          </div>

          {audience === 'all_not_booked' && (
            <p className="muted" style={{ margin: '0 0 12px' }}>
              Everyone who has never had a free call. People who already used theirs are left out;
              pick them under "Specific customers" to give it again.
            </p>
          )}

          {audience === 'customers' && (
            <div style={{ marginBottom: 12 }}>
              {selected.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {selected.map((c) => (
                    <button key={c.id} className="btn ghost sm" onClick={() => toggle(c.id)} title="Remove">
                      {customerLabel(c)} ✕
                    </button>
                  ))}
                </div>
              )}
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Search customers by name or phone…"
                style={{ width: '100%', marginBottom: 8 }}
              />
              {filter.trim() && (
                <div style={{ border: '1px solid var(--border)', borderRadius: 8, maxHeight: 200, overflowY: 'auto' }}>
                  {filtered.map((c) => (
                    <label key={c.id} style={{ display: 'flex', gap: 8, padding: '6px 10px', cursor: 'pointer' }}>
                      <input type="checkbox" checked={selectedIds.includes(c.id)} onChange={() => toggle(c.id)} />
                      {customerLabel(c)}
                    </label>
                  ))}
                  {!filtered.length && (
                    <div className="muted" style={{ padding: 10 }}>
                      {customers.length ? 'No customers found.' : 'Loading customers…'}
                    </div>
                  )}
                </div>
              )}
              <div className="muted" style={{ marginTop: 6 }}>{selectedIds.length} selected</div>
            </div>
          )}

          <label style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>Notification title</label>
          <input type="text" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} style={{ width: '100%', marginBottom: 10 }} />
          <label style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>Notification message</label>
          <textarea value={body} maxLength={500} rows={3} onChange={(e) => setBody(e.target.value)} style={{ width: '100%', marginBottom: 10 }} />
          <label style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>Valid for (days)</label>
          <input
            type="number"
            min={1}
            max={60}
            value={validDays}
            onChange={(e) => setValidDays(Math.max(1, Math.min(60, parseInt(e.target.value, 10) || 1)))}
            style={{ width: 100, marginBottom: 12 }}
          />

          {preview && (
            <p className="muted" style={{ margin: '0 0 12px' }}>
              Will reach <strong>{preview.recipientCount}</strong> customer(s)
              ({preview.withPushToken} can get a push; everyone gets it in their in-app notifications).
              {preview.regrantCount > 0 && <> <strong>{preview.regrantCount}</strong> already used their free call and will get it again.</>}
              {preview.skippedUpcoming > 0 && <> {preview.skippedUpcoming} skipped: a free call is already coming up.</>}
              {preview.skippedBooked > 0 && <> {preview.skippedBooked} left out: already had one.</>}
            </p>
          )}

          {error && <p style={{ color: '#c0392b', margin: '0 0 10px' }}>{error}</p>}
          {result && (
            <p style={{ color: '#1e8449', margin: '0 0 10px' }}>
              Given to {result.recipientCount} customer(s)
              {result.regrantCount > 0 && <> ({result.regrantCount} got it again)</>}.
              Push delivered {result.pushSuccess}, failed {result.pushFailure}, no push token {result.noPushToken}.
              Valid until {new Date(result.expiresAt).toLocaleString()}.
            </p>
          )}

          <button className="btn" onClick={send} disabled={sending || (audience === 'customers' && !selectedIds.length)}>
            {sending ? 'Giving…' : 'Give free call'}
          </button>
        </div>
      )}
    </div>
  );
}
