import { useCallback, useEffect, useMemo, useState } from 'react';
import client from '../api/client';

// Every notification that was sent, with its full message.
//
// Reads GET /api/admin/notifications/sent-history, which merges the two places a
// send is logged: notification_broadcasts (Quick Push, free-call invites, app
// prompts) and notification_campaigns (Notification Center, scheduled sends,
// automations). The old history tables showed only the title; this shows the
// description, Hindi copy, image, where a tap opens, and who it went to.

const SOURCES = [
  { key: 'all', label: 'All' },
  { key: 'quick_push', label: 'Quick Push' },
  { key: 'campaign', label: 'Notification Center' },
  { key: 'automation', label: 'Automations' },
  { key: 'live_alert', label: 'Live alerts (automatic)' },
  { key: 'free_call_invite', label: 'Free-call invites' },
  { key: 'app_prompt', label: 'App prompts' },
];
const SOURCE_LABEL = Object.fromEntries(SOURCES.map((s) => [s.key, s.label]));

const AUDIENCE_LABEL = {
  all_customers: 'All customers',
  all_astrologers: 'All astrologers',
  customer: 'Specific customers',
  customers: 'Specific customers',
  astrologer: 'Specific astrologers',
  free_call_invite: 'Free-call invite',
};

const STATUS_COLOR = {
  sent: '#16a34a', sending: '#2563eb', scheduled: '#7c3aed', paused: '#d97706',
  cancelled: '#6b7280', failed: '#dc2626',
};

const IST = 'Asia/Kolkata';
const dayKey = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: IST });
const dayLabel = (iso) => new Date(iso).toLocaleDateString('en-IN', {
  timeZone: IST, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});
const timeLabel = (iso) => new Date(iso).toLocaleTimeString('en-IN', {
  timeZone: IST, hour: 'numeric', minute: '2-digit',
});
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'));
const isoDay = (d) => d.toLocaleDateString('en-CA', { timeZone: IST });

function audienceText(r) {
  let a = AUDIENCE_LABEL[r.audience] || r.audience || '—';
  if (r.source === 'free_call_invite' && r.segments?.length) a = `Free-call invite (${r.segments.join(', ')})`;
  else if (r.segments?.length) a += ` · groups: ${r.segments.join(', ')}`;
  return a;
}

function Field({ label, children }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div className="muted" style={{ fontSize: 11.5, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 13.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{children}</div>
    </div>
  );
}

function Detail({ r }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${r.title}\n\n${r.body}`);
      setCopied(true); setTimeout(() => setCopied(false), 1500);
    } catch (_) { /* clipboard blocked */ }
  };
  const nums = [
    ['Matched', r.recipients], ['Reached', r.reached], ['Failed', r.failed],
    ['Held back', r.held_back], ['Opened', r.opened], ['Tapped', r.clicked],
  ].filter(([, v]) => v != null);

  return (
    <div style={{ borderTop: '1px solid var(--border, #e5e7eb)', marginTop: 12, paddingTop: 12, display: 'flex', gap: 24, flexWrap: 'wrap' }}>
      <div style={{ flex: '1 1 360px', minWidth: 0 }}>
        <Field label="Title">{r.title}</Field>
        <Field label="Description">{r.body || '—'}</Field>
        {r.title_hi && <Field label="Title (Hindi)">{r.title_hi}</Field>}
        {r.body_hi && <Field label="Description (Hindi)">{r.body_hi}</Field>}
        {Array.isArray(r.variants) && r.variants.length > 0 && (
          <Field label="A/B versions">
            {r.variants.map((v, i) => (
              <div key={v.key || i} style={{ marginBottom: 6 }}>
                <strong>{v.key || `Version ${i + 1}`}:</strong> {v.title} — {v.body}
              </div>
            ))}
          </Field>
        )}
        <button type="button" className="btn secondary" onClick={copy}>{copied ? 'Copied ✓' : 'Copy title + description'}</button>
      </div>
      <div style={{ flex: '1 1 280px', minWidth: 0 }}>
        <Field label="Sent">{dayLabel(r.sent_at)}, {timeLabel(r.sent_at)} IST</Field>
        <Field label="Sent from">{SOURCE_LABEL[r.source] || r.source}{r.name ? ` · “${r.name}”` : ''}</Field>
        {r.sent_by && r.sent_by !== 'live_alerts' && <Field label="Sent by">{r.sent_by}</Field>}
        <Field label="Audience">{audienceText(r)}</Field>
        {r.target && <Field label="Sent to">{r.target}</Field>}
        {r.filters && <Field label="Filters">{Object.entries(r.filters).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : JSON.stringify(v)}`).join('\n')}</Field>}
        {r.category && <Field label="Type">{r.category}</Field>}
        {r.deep_link && <Field label="Tap opens">{r.deep_link}</Field>}
        {r.error && <Field label="Error"><span style={{ color: '#dc2626' }}>{r.error}</span></Field>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
          {nums.map(([k, v]) => (
            <div key={k} style={{ border: '1px solid var(--border, #e5e7eb)', borderRadius: 8, padding: '6px 10px', minWidth: 74 }}>
              <div className="muted" style={{ fontSize: 11 }}>{k}</div>
              <div style={{ fontWeight: 700 }}>{fmt(v)}</div>
            </div>
          ))}
        </div>
      </div>
      {r.image_url && (
        <div style={{ flex: '0 0 220px' }}>
          <Field label="Image">
            <a href={r.image_url} target="_blank" rel="noreferrer">
              <img src={r.image_url} alt="" style={{ width: 220, borderRadius: 8, display: 'block' }} />
            </a>
          </Field>
        </div>
      )}
    </div>
  );
}

// Opens on ALL history, not a recent window: hiding older sends behind a date
// filter read as "the history is missing". The earliest send is 2026-07-17.
const HISTORY_START = '2026-06-01';

export default function NotificationHistory({ reload = 0 }) {
  const today = new Date();
  const [from, setFrom] = useState(HISTORY_START);
  const [to, setTo] = useState(isoDay(today));
  const [q, setQ] = useState('');
  const [source, setSource] = useState('all');
  const [rows, setRows] = useState([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(() => new Set());

  const load = useCallback(() => {
    setLoading(true); setError('');
    client.get('/api/admin/notifications/sent-history', { params: { from, to } })
      .then(({ data }) => { setRows(data.data || []); setTruncated(!!data.truncated); })
      .catch((e) => { setRows([]); setError(e.response?.data?.message || 'Could not load the history.'); })
      .finally(() => setLoading(false));
  }, [from, to]);
  useEffect(load, [load, reload]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => (source === 'all' || r.source === source)
      && (!needle || [r.title, r.body, r.title_hi, r.body_hi, r.target, r.name]
        .some((v) => v && String(v).toLowerCase().includes(needle))));
  }, [rows, q, source]);

  const counts = useMemo(() => rows.reduce((acc, r) => {
    acc[r.source] = (acc[r.source] || 0) + 1; acc.all = (acc.all || 0) + 1; return acc;
  }, {}), [rows]);

  const groups = useMemo(() => {
    const out = [];
    for (const r of shown) {
      const k = dayKey(r.sent_at);
      if (!out.length || out[out.length - 1].key !== k) out.push({ key: k, label: dayLabel(r.sent_at), rows: [] });
      out[out.length - 1].rows.push(r);
    }
    return out;
  }, [shown]);

  const toggle = (key) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <div>
      <div className="card" style={{ padding: 14, marginBottom: 14, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, gap: 4 }}>
          From
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, gap: 4 }}>
          To
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, gap: 4, flex: '1 1 240px' }}>
          Search title, description or person
          <input type="search" value={q} placeholder="e.g. Diwali, offer, Ansh" onChange={(e) => setQ(e.target.value)} />
        </label>
        <button type="button" className="btn secondary" onClick={() => { setFrom(HISTORY_START); setTo(isoDay(new Date())); }}>All time</button>
        <button type="button" className="btn secondary" onClick={load}>Refresh</button>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        {SOURCES.map((s) => (
          <button key={s.key} type="button" className={`btn ${source === s.key ? '' : 'secondary'}`} onClick={() => setSource(s.key)}>
            {s.label} <span style={{ opacity: 0.7 }}>({counts[s.key] || 0})</span>
          </button>
        ))}
      </div>

      {truncated && <p className="muted" style={{ fontSize: 12.5 }}>Showing the newest 1,000 of each kind in this range. Pick a shorter date range to see older ones.</p>}
      {error && <p style={{ color: '#dc2626' }}>{error}</p>}
      {loading && <p className="muted">Loading…</p>}
      {!loading && !error && !shown.length && <p className="muted">No notifications sent in this range.</p>}

      {!loading && groups.map((g) => (
        <div key={g.key} style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 700, fontSize: 14, margin: '6px 0 8px' }}>
            {g.label} <span className="muted" style={{ fontWeight: 400 }}>· {g.rows.length} sent</span>
          </div>
          {g.rows.map((r) => {
            const isOpen = open.has(r.key);
            return (
              <div key={r.key} className="card" style={{ padding: 14, marginBottom: 8, cursor: 'pointer' }} onClick={(e) => { if (!e.target.closest('button,a,input')) toggle(r.key); }}>
                <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
                  <div className="muted" style={{ fontSize: 12.5, width: 70, flexShrink: 0, paddingTop: 2 }}>{timeLabel(r.sent_at)}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{r.title}</div>
                    <div style={{
                      fontSize: 13, marginTop: 2, color: 'var(--muted, #4b5563)',
                      ...(isOpen ? {} : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }),
                    }}>
                      {r.body}
                    </div>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                      {SOURCE_LABEL[r.source] || r.source} · {audienceText(r)}
                      {r.target ? ` · ${r.target.length > 60 ? `${r.target.slice(0, 60)}…` : r.target}` : ''}
                      {r.image_url ? ' · 🖼 image' : ''}
                      {r.title_hi || r.body_hi ? ' · हिंदी' : ''}
                      {r.status !== 'sent' && <span style={{ color: STATUS_COLOR[r.status] || '#6b7280', fontWeight: 600 }}> · {r.status}</span>}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontWeight: 700 }}>{fmt(r.reached)}</div>
                    <div className="muted" style={{ fontSize: 11 }}>reached of {fmt(r.recipients)}</div>
                    <button type="button" className="btn secondary" style={{ marginTop: 6, fontSize: 12, padding: '3px 10px' }} onClick={() => toggle(r.key)}>
                      {isOpen ? 'Hide' : 'Details'}
                    </button>
                  </div>
                </div>
                {isOpen && <Detail r={r} />}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
