import { useEffect, useState, useCallback } from 'react';
import client from '../api/client';

// Book a Pandit: the requests customers send from the website (and later the app).
// Nothing is paid online. The team calls the customer, assigns a pandit, agrees the
// final price, and moves the booking along: Requested -> Pandit assigned ->
// Confirmed -> Completed. Backend: src/pujaBookingRoutes.js, sql/puja_bookings.sql.

const STATUS = [
  ['requested', 'New request', '#b7791f'],
  ['assigned', 'Pandit assigned', '#2b6cb0'],
  ['confirmed', 'Confirmed', '#2f855a'],
  ['completed', 'Completed', '#4a5568'],
  ['cancelled', 'Cancelled', '#a0aec0'],
];
const LABEL = Object.fromEntries(STATUS.map(([k, l, c]) => [k, { l, c }]));
const SLOT = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', any: 'Any time' };
const inr = (n) => (n == null ? '—' : '₹' + Number(n).toLocaleString('en-IN'));

function Editor({ b, onSaved }) {
  const [f, setF] = useState({ status: b.status, panditName: b.pandit_name || '', panditPhone: b.pandit_phone || '', finalPrice: b.final_price ?? '', adminNotes: b.admin_notes || '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const save = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await client.patch(`/api/admin/puja-bookings/${b.id}`, f);
      onSaved(r.data.booking); setMsg('Saved');
    } catch (e) { setMsg(e.response?.data?.message || 'Could not save'); }
    setBusy(false);
  };
  const inp = (k, ph, w = 160) => <input value={f[k]} placeholder={ph} style={{ width: w }} onChange={(e) => setF({ ...f, [k]: e.target.value })} />;
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
      <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
        {STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {inp('panditName', 'Pandit name')}
      {inp('panditPhone', 'Pandit phone', 130)}
      {inp('finalPrice', 'Final ₹', 90)}
      {inp('adminNotes', 'Notes', 220)}
      <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      {msg && <span className="muted">{msg}</span>}
    </div>
  );
}

export default function PujaBookings() {
  const [rows, setRows] = useState(null);
  const [pujas, setPujas] = useState({});
  const [status, setStatus] = useState('requested');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    client.get('/api/admin/puja-bookings', { params: status ? { status } : {} })
      .then((r) => { setRows(r.data.bookings); setPujas(Object.fromEntries((r.data.catalog?.pujas || []).map((p) => [p.slug, p.name]))); })
      .catch((e) => setError(e.response?.status === 503
        ? 'Puja booking is not live yet: run sql/puja_bookings.sql in the Supabase SQL editor to switch it on.'
        : (e.response?.data?.message || e.message || 'Failed to load.')));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const replace = (nb) => setRows((rs) => rs.map((x) => (x.id === nb.id ? nb : x)));

  return (
    <div>
      <h1 className="page-title">Puja Bookings</h1>
      <p className="muted" style={{ marginTop: -8, marginBottom: 16 }}>
        Doorstep pandit requests from the website. Call the customer, assign a pandit, agree the price,
        and move the booking along. Customers pay the pandit after the puja; nothing is collected online.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <button className={`btn ${status === '' ? '' : 'secondary'}`} onClick={() => setStatus('')}>All</button>
        {STATUS.map(([k, l]) => <button key={k} className={`btn ${status === k ? '' : 'secondary'}`} onClick={() => setStatus(k)}>{l}</button>)}
      </div>
      {error && <div className="card" style={{ color: '#c0392b' }}>{error}</div>}
      {!error && !rows && <div className="muted">Loading…</div>}
      {rows && rows.length === 0 && <div className="card muted">No bookings here.</div>}
      {rows && rows.map((b) => (
        <div key={b.id} className="card" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 17, fontWeight: 700 }}>
                {pujas[b.puja_slug] || b.other_puja || b.puja_slug}
                {b.package && <span className="muted" style={{ fontWeight: 400 }}> · {b.package}{b.samagri ? ', with samagri' : ''}</span>}
              </div>
              <div className="muted">{b.reference} · {new Date(b.created_at).toLocaleString()}</div>
            </div>
            <span style={{ background: LABEL[b.status]?.c, color: '#fff', borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 700, alignSelf: 'flex-start' }}>{LABEL[b.status]?.l}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, marginTop: 10, fontSize: 14 }}>
            <div><b>{b.customer_name}</b><br /><a href={`tel:${b.customer_phone || ''}`}>{b.customer_phone || '—'}</a></div>
            <div>{b.pandit_decides ? 'Pandit to suggest muhurat' : b.preferred_date} · {SLOT[b.time_slot] || b.time_slot}<br /><span className="muted">{b.language} · {b.mode === 'online' ? `Online (${b.country_slug})` : 'At home'}</span></div>
            <div>{b.mode === 'online' ? b.city_name : [b.address_line, b.locality, b.landmark, b.city_name, b.state, b.pincode].filter(Boolean).join(', ')}</div>
            <div>Quoted from {inr(b.quoted_from)}<br /><span className="muted">Final {inr(b.final_price)}</span></div>
          </div>
          {b.notes && <div className="muted" style={{ marginTop: 8 }}>Customer note: {b.notes}</div>}
          <Editor b={b} onSaved={replace} />
        </div>
      ))}
    </div>
  );
}
