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

// Referral gifts (backend src/pujaReferrals.js). A customer shares their link; when a
// NEW customer books with it and that puja is marked Completed, the sharer has earned
// a physical gift from Astrowani. The team sends it to the address shown here and
// marks it sent, which tells the customer. Nothing is paid or credited automatically.
const REF_STATUS = [
  ['earned', 'Gift due', '#b7791f'],
  ['gift_sent', 'Gift sent', '#2f855a'],
  ['pending', 'Friend booked, puja not done', '#2b6cb0'],
  ['void', 'Booking cancelled', '#a0aec0'],
];
const REF_LABEL = Object.fromEntries(REF_STATUS.map(([k, l, c]) => [k, { l, c }]));

// Waitlist (backend GET /api/admin/puja-waitlist): only Jaipur takes bookings for now
// (owner, 2026-12-13). Everywhere else has a coming-soon page with a "Notify me" button,
// and this counts who tapped it, per place, so the team can see which city to open next.
function Waitlist() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    client.get('/api/admin/puja-waitlist')
      .then((r) => setRows(r.data.places))
      .catch((e) => setError(e.response?.data?.message || e.message || 'Failed to load.'));
  }, []);
  return (
    <div>
      <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
        People who asked to be told when pandit booking opens in their city or country. The busiest places are at the top.
        To open a city, set it live in astrowani-website/aw/puja-content.js and rebuild the pages.
      </p>
      {error && <div className="card" style={{ color: '#c0392b' }}>{error}</div>}
      {!error && !rows && <div className="muted">Loading…</div>}
      {rows && rows.length === 0 && <div className="card muted">Nobody has asked yet.</div>}
      {rows && rows.length > 0 && (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table>
            <thead><tr><th>Place</th><th>Type</th><th>Waiting</th><th>Already told</th><th>Pujas asked for</th><th>Latest</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.kind}:${r.slug}:${r.name}`}>
                  <td><b>{r.name}</b>{r.slug === 'other' && <span className="muted"> (not on our list)</span>}</td>
                  <td>{r.kind === 'country' ? 'Online, abroad' : 'City'}</td>
                  <td><b>{r.waiting}</b></td>
                  <td>{r.notified}</td>
                  <td className="muted">{Object.entries(r.pujas).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k.replace(/-/g, ' ')} (${n})`).join(', ') || '-'}</td>
                  <td className="muted">{r.latest ? new Date(r.latest).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ReferralGifts() {
  const [rows, setRows] = useState(null);
  const [status, setStatus] = useState('earned');
  const [error, setError] = useState('');
  const [notes, setNotes] = useState({});
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    setError(''); setRows(null);
    client.get('/api/admin/puja-referrals', { params: status ? { status } : {} })
      .then((r) => setRows(r.data.referrals))
      .catch((e) => setError(e.response?.data?.message || e.message || 'Failed to load.'));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const markSent = async (r) => {
    if (!window.confirm(`Mark the gift for ${r.referrer.name || 'this customer'} as sent? They will be notified.`)) return;
    setBusy(r.id);
    try {
      await client.patch(`/api/admin/puja-referrals/${r.id}`, { status: 'gift_sent', giftNote: notes[r.id] || '' });
      load();
    } catch (e) { window.alert(e.response?.data?.message || 'Could not save'); }
    setBusy('');
  };

  return (
    <div>
      <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
        A customer earns a gift when a new customer books with their link and that puja is marked Completed.
        Send the gift to the address below, then mark it sent; the customer is told.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        {REF_STATUS.map(([k, l]) => <button key={k} className={`btn ${status === k ? '' : 'secondary'}`} onClick={() => setStatus(k)}>{l}</button>)}
        <button className={`btn ${status === '' ? '' : 'secondary'}`} onClick={() => setStatus('')}>All</button>
      </div>
      {error && <div className="card" style={{ color: '#c0392b' }}>{error}</div>}
      {!error && !rows && <div className="muted">Loading…</div>}
      {rows && rows.length === 0 && <div className="card muted">Nothing here.</div>}
      {rows && rows.map((r) => (
        <div key={r.id} className="card" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 17, fontWeight: 700 }}>{r.referrer.name || 'Customer'} <span className="muted" style={{ fontWeight: 400 }}>· code {r.code}</span></div>
              <div className="muted">Referred {r.friend.name || 'a new customer'}{r.booking ? ` · ${r.booking.puja} · ${r.booking.reference}` : ''}</div>
            </div>
            <span style={{ background: REF_LABEL[r.status]?.c, color: '#fff', borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 700, alignSelf: 'flex-start' }}>{REF_LABEL[r.status]?.l}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, marginTop: 10, fontSize: 14 }}>
            <div>Phone<br /><a href={`tel:${r.referrer.mobile || ''}`}>{r.referrer.mobile || '—'}</a></div>
            <div>Send the gift to<br /><span className="muted">{r.address || 'No saved address: call them for it'}</span></div>
            <div>{r.earned_at ? `Earned ${new Date(r.earned_at).toLocaleDateString()}` : `Booked ${new Date(r.created_at).toLocaleDateString()}`}
              {r.gift_sent_at && <><br /><span className="muted">Sent {new Date(r.gift_sent_at).toLocaleDateString()}{r.gift_note ? `: ${r.gift_note}` : ''}</span></>}</div>
          </div>
          {r.status === 'earned' && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
              <input placeholder="What was sent (e.g. rudraksha mala, courier ref)" style={{ width: 320 }}
                value={notes[r.id] || ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
              <button className="btn" disabled={busy === r.id} onClick={() => markSent(r)}>{busy === r.id ? 'Saving…' : 'Mark gift sent'}</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export default function PujaBookings() {
  const [view, setView] = useState('bookings');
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
      <div style={{ display: 'flex', gap: 8, marginBottom: 18, borderBottom: '1px solid #e2e8f0', paddingBottom: 12 }}>
        <button className={`btn ${view === 'bookings' ? '' : 'secondary'}`} onClick={() => setView('bookings')}>Bookings</button>
        <button className={`btn ${view === 'referrals' ? '' : 'secondary'}`} onClick={() => setView('referrals')}>Referral gifts</button>
        <button className={`btn ${view === 'waitlist' ? '' : 'secondary'}`} onClick={() => setView('waitlist')}>Waitlist</button>
      </div>
      {view === 'waitlist' ? <Waitlist /> : view === 'referrals' ? <ReferralGifts /> : <>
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
                <span className="muted" style={{ fontWeight: 400 }}> · {b.samagri ? 'with samagri' : 'without samagri'}</span>
              </div>
              <div className="muted">{b.reference} · {new Date(b.created_at).toLocaleString()}</div>
            </div>
            <span style={{ background: LABEL[b.status]?.c, color: '#fff', borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 700, alignSelf: 'flex-start' }}>{LABEL[b.status]?.l}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, marginTop: 10, fontSize: 14 }}>
            <div><b>{b.customer_name}</b><br /><a href={`tel:${b.customer_phone || ''}`}>{b.customer_phone || '—'}</a></div>
            <div>{b.pandit_decides ? 'Pandit to suggest muhurat' : b.preferred_date} · {SLOT[b.time_slot] || b.time_slot}<br /><span className="muted">{b.language} · {b.mode === 'online' ? `Online (${b.country_slug})` : 'At home'}</span></div>
            <div>{b.mode === 'online' ? b.city_name : [b.address_line, b.locality, b.landmark, b.city_name, b.state, b.pincode].filter(Boolean).join(', ')}</div>
            <div>Agreed price<br /><span className="muted">{b.final_price ? inr(b.final_price) : 'Not agreed yet'}</span></div>
          </div>
          {b.notes && <div className="muted" style={{ marginTop: 8 }}>Customer note: {b.notes}</div>}
          {b.referral_code && <div className="muted" style={{ marginTop: 4 }}>Came through referral code {b.referral_code}</div>}
          <Editor b={b} onSaved={replace} />
        </div>
      ))}
      </>}
    </div>
  );
}
