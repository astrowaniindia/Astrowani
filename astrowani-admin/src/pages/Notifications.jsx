import { useEffect, useMemo, useState } from 'react';
import client from '../api/client';
import NotificationHistory from '../components/NotificationHistory';

const AUDIENCES = [
  { value: 'all_customers', label: 'All Customers' },
  { value: 'all_astrologers', label: 'All Astrologers' },
  { value: 'customer', label: 'Specific Customer' },
  { value: 'astrologer', label: 'Specific Astrologer' },
];

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
// Firebase's reasons, in words. Uninstalled phones are taken off the list the moment
// they are refused, so the same ones are not tried again next time.
const FAIL_LABEL = {
  'registration-token-not-registered': 'app uninstalled (removed from list)',
  'invalid-registration-token': 'broken token (removed from list)',
  'invalid-argument': 'broken token',
  'message-rate-exceeded': 'too many at once',
  'internal-error': 'Firebase error',
  'server-unavailable': 'Firebase busy',
  unavailable: 'Firebase busy',
};

function personLabel(p, isAstrologer) {
  const name = isAstrologer
    ? `${p.first_name || ''} ${p.last_name || ''}`.trim() || 'Astrologer'
    : (p.name || 'Customer');
  const phone = p.phone_number || p.mobile || '—';
  return `${name} (${phone})`;
}

export default function Notifications() {
  const [audience, setAudience] = useState('all_customers');
  // Acquisition-group targeting for an untargeted CUSTOMER broadcast. Empty = everyone,
  // which is the default and the behaviour this page has always had.
  const [segments, setSegments] = useState([]);
  const [allSegments, setAllSegments] = useState([]);
  const [reach, setReach] = useState(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const [customers, setCustomers] = useState([]);
  const [astrologers, setAstrologers] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [personFilter, setPersonFilter] = useState('');


  const isPersonal = audience === 'customer' || audience === 'astrologer';
  // Only customers carry an acquisition source; astrologers never do.
  const canSegment = audience === 'all_customers';

  useEffect(() => {
    client.get('/api/admin/audience/rules')
      .then(({ data }) => setAllSegments(data.rules?.segments || data.defaultSegments || []))
      .catch(() => setAllSegments([]));
  }, []);

  // Reach is computed by the SAME builder the send uses, so the number shown is the
  // number that gets hit.
  useEffect(() => {
    if (isPersonal) { setReach(null); return; }
    let alive = true;
    client.post('/api/admin/notifications/preview', { audience, segments: canSegment ? segments : [] })
      .then(({ data }) => { if (alive) setReach(data); })
      .catch(() => { if (alive) setReach(null); });
    return () => { alive = false; };
  }, [audience, segments, isPersonal, canSegment]);
  const isAstrologer = audience === 'astrologer';
  const people = isAstrologer ? astrologers : customers;

  // The list itself lives in NotificationHistory; bumping this refreshes it after a send.
  const [historyTick, setHistoryTick] = useState(0);
  const loadHistory = () => setHistoryTick((n) => n + 1);

  useEffect(() => {
    if (audience === 'customer' && customers.length === 0) {
      client.get('/api/admin/customers').then(({ data }) => setCustomers(data.data || []));
    }
    if (audience === 'astrologer' && astrologers.length === 0) {
      client.get('/api/admin/astrologers').then(({ data }) => setAstrologers(data.data || []));
    }
    setSelectedIds([]);
    setPersonFilter('');
  }, [audience]);

  const filteredPeople = useMemo(() => {
    const q = personFilter.trim().toLowerCase();
    if (!q) return people;
    return people.filter((p) => personLabel(p, isAstrologer).toLowerCase().includes(q));
  }, [isAstrologer, people, personFilter]);

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectedPeople = useMemo(
    () => selectedIds.map((id) => people.find((p) => p.id === id)).filter(Boolean),
    [selectedIds, people],
  );

  const send = async () => {
    if (!title.trim() || !body.trim()) {
      setError('Title and message are both required.');
      return;
    }
    if (isPersonal && selectedIds.length === 0) {
      setError('Pick at least one person to send this to.');
      return;
    }
    setError('');
    setResult(null);
    setSending(true);
    try {
      const { data } = await client.post('/api/admin/notifications/send', {
        audience,
        targetIds: isPersonal ? selectedIds : undefined,
        segments: canSegment && segments.length ? segments : undefined,
        title,
        body,
      });
      setResult(data);
      setTitle('');
      setBody('');
      setSelectedIds([]);
      loadHistory();
    } catch (e) {
      setError(e.response?.data?.message || 'Could not send notification.');
    } finally {
      setSending(false);
    }
  };


  return (
    <div>
      <h1 className="page-title">Notifications</h1>
      <p className="muted" style={{ marginTop: -8, marginBottom: 16 }}>
        Send an in-app + push notification to all customers, all astrologers, or specific people.
      </p>

      <div className="card" style={{ maxWidth: 560, padding: 20, marginBottom: 24 }}>
        <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>Audience</label>
        <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
          {AUDIENCES.map((a) => (
            <button
              key={a.value}
              className={`btn ${audience === a.value ? '' : 'secondary'}`}
              onClick={() => setAudience(a.value)}
              type="button"
            >
              {a.label}
            </button>
          ))}
        </div>

        {canSegment && (
          <div style={{ marginBottom: 14 }}>
            <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>
              Limit to customer groups <span className="muted" style={{ fontWeight: 400 }}>(optional)</span>
            </label>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              {allSegments.map((seg) => (
                <label key={seg.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={segments.includes(seg.id)}
                    onChange={() => setSegments((cur) => (
                      cur.includes(seg.id) ? cur.filter((x) => x !== seg.id) : [...cur, seg.id]
                    ))}
                  />
                  {seg.label || seg.id}
                </label>
              ))}
              {!allSegments.length && <span className="muted" style={{ fontSize: 12 }}>No groups configured.</span>}
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              Tick none to reach everyone. Groups come from Audience Targeting.
            </div>
          </div>
        )}

        {!isPersonal && reach && (
          <div className="muted" style={{ fontSize: 13, marginBottom: 14, lineHeight: 1.6 }}>
            <div>
              In-app bell list: <strong>{fmtN(reach.recipientCount)}</strong>{' '}
              {audience === 'all_astrologers' ? 'astrologers' : 'customers'}
              {reach.skippedSegment > 0 && <> &middot; {fmtN(reach.skippedSegment)} excluded by group</>}
              {reach.skippedDeleted > 0 && <> &middot; {fmtN(reach.skippedDeleted)} deleted account{reach.skippedDeleted === 1 ? '' : 's'} skipped</>}
            </div>
            {reach.withPushToken != null && (
              <div>
                Pop-up on the phone: <strong style={{ color: '#16a34a' }}>{fmtN(reach.withPushToken)}</strong>
                {reach.phones > reach.withPushToken && <> ({fmtN(reach.phones)} phones)</>}
                {reach.uninstalled > 0 && <> &middot; {fmtN(reach.uninstalled)} have uninstalled the app</>}
                {reach.noToken > 0 && <> &middot; {fmtN(reach.noToken)} never turned on notifications</>}
              </div>
            )}
            {reach.truncated && <div><strong>Counts may under-report</strong></div>}
          </div>
        )}

        {isPersonal && (
          <>
            <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>
              Search {isAstrologer ? 'astrologers' : 'customers'} by name or phone — click to add, click again to remove
            </label>
            <input
              type="text"
              value={personFilter}
              onChange={(e) => setPersonFilter(e.target.value)}
              placeholder="Type to filter…"
              style={{ width: '100%', marginBottom: 8 }}
            />

            {selectedPeople.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                {selectedPeople.map((p) => (
                  <span
                    key={p.id}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      background: '#fdecea', color: '#7d1f1f', border: '1px solid #f3c8c4',
                      borderRadius: 999, padding: '4px 6px 4px 10px', fontSize: 13,
                    }}
                  >
                    {personLabel(p, isAstrologer)}
                    <button
                      type="button"
                      onClick={() => toggleSelect(p.id)}
                      aria-label={`Remove ${personLabel(p, isAstrologer)}`}
                      style={{
                        background: 'none', border: 'none', cursor: 'pointer', color: '#7d1f1f',
                        fontWeight: 700, lineHeight: 1, padding: '0 2px', fontSize: 15,
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div style={{ border: '1px solid #ddd', borderRadius: 8, maxHeight: 190, overflowY: 'auto', marginBottom: 14 }}>
              {filteredPeople.map((p) => {
                const checked = selectedIds.includes(p.id);
                return (
                  <div
                    key={p.id}
                    onClick={() => toggleSelect(p.id)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      padding: '8px 12px', cursor: 'pointer',
                      background: checked ? '#fdecea' : 'transparent',
                      borderBottom: '1px solid #f1f1f1',
                    }}
                  >
                    <input type="checkbox" checked={checked} readOnly style={{ pointerEvents: 'none' }} />
                    <span>{personLabel(p, isAstrologer)}</span>
                  </div>
                );
              })}
              {filteredPeople.length === 0 && (
                <div style={{ padding: 12, color: '#999' }}>No matches</div>
              )}
            </div>
          </>
        )}

        <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>Title</label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Diwali Offer"
          style={{ width: '100%', marginBottom: 14 }}
        />

        <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>Message</label>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="e.g. Get 20% off your first consultation today!"
          rows={4}
          style={{ width: '100%', marginBottom: 14 }}
        />

        {error && <p style={{ color: '#dc2626', marginBottom: 12 }}>{error}</p>}
        {result && (
          <div className="muted" style={{ marginBottom: 12, lineHeight: 1.6 }}>
            <div>
              Sent to {fmtN(result.recipientCount)} recipient(s)
              {result.targetNames?.length ? ` (${result.targetNames.join(', ')})` : ''} in the app's bell list.
            </div>
            {result.pushReady === false ? (
              <div>Push is switched off on the server (Firebase not configured).</div>
            ) : (
              <div>
                Pop-up: <strong style={{ color: '#16a34a' }}>{fmtN(result.pushSuccess)}</strong> phones accepted it
                {result.pushFailure > 0 && <>, {fmtN(result.pushFailure)} refused</>}
                {result.failureCodes && Object.keys(result.failureCodes).length > 0 && (
                  <> ({Object.entries(result.failureCodes).map(([k, v]) => `${FAIL_LABEL[k] || k}: ${v}`).join(', ')})</>
                )}
                {result.uninstalled > 0 && <> &middot; {fmtN(result.uninstalled)} have uninstalled</>}
                {result.noToken > 0 && <> &middot; {fmtN(result.noToken)} never turned on notifications</>}
              </div>
            )}
          </div>
        )}

        <button className="btn" onClick={send} disabled={sending}>
          {sending ? 'Sending…' : 'Send Notification'}
        </button>
      </div>

      <h2 className="page-title" style={{ fontSize: 18 }}>Sent history</h2>
      <NotificationHistory reload={historyTick} />
    </div>
  );
}
