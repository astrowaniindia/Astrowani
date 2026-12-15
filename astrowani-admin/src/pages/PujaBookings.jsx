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

// Photos and videos of the puja (backend src/pujaFeedback.js). The team uploads them
// straight from this browser into the PRIVATE puja-proof bucket through a signed upload
// URL, then presses "Share with customer", which shows them in the customer's My Pujas
// and sends a notification. Nothing is visible to the customer before that press.
function Proof({ b }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  const [sharedAt, setSharedAt] = useState(b.proof_shared_at || null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => {
    client.get(`/api/admin/puja-bookings/${b.id}/proof`)
      .then((r) => { setItems(r.data.items || []); setSharedAt(r.data.sharedAt || null); })
      .catch((e) => setMsg(e.response?.data?.message || 'Could not load the files.'));
  }, [b.id]);
  useEffect(() => { if (open) load(); }, [open, load]);

  const upload = async (files) => {
    setMsg('');
    for (const file of Array.from(files || [])) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const kind = file.type.startsWith('video/') ? 'video' : 'photo';
      setBusy(`Uploading ${file.name}…`);
      try {
        const u = await client.post(`/api/admin/puja-bookings/${b.id}/proof/upload-url`, { kind, ext });
        const fd = new FormData();
        fd.append('cacheControl', '3600');
        fd.append('', file, file.name);
        const put = await fetch(u.data.signedUrl, { method: 'PUT', body: fd });
        if (!put.ok) throw new Error(`Upload failed (${put.status})`);
        await client.post(`/api/admin/puja-bookings/${b.id}/proof`, { path: u.data.path, kind });
      } catch (e) {
        setMsg(`${file.name}: ${e.response?.data?.message || e.message || 'could not upload'}`);
        break;
      }
    }
    setBusy('');
    load();
  };
  const remove = async (id) => {
    if (!window.confirm('Delete this file? It cannot be undone.')) return;
    setBusy('Deleting…');
    try { await client.delete(`/api/admin/puja-proof/${id}`); } catch (e) { setMsg(e.response?.data?.message || 'Could not delete'); }
    setBusy(''); load();
  };
  const share = async () => {
    if (!window.confirm('Share these with the customer? They will be notified.')) return;
    setBusy('Sharing…');
    try { const r = await client.post(`/api/admin/puja-bookings/${b.id}/proof/share`); setSharedAt(r.data.sharedAt); setMsg('Shared with the customer'); }
    catch (e) { setMsg(e.response?.data?.message || 'Could not share'); }
    setBusy('');
  };

  if (!open) {
    return (
      <div style={{ marginTop: 8 }}>
        <button className="btn secondary" onClick={() => setOpen(true)}>Photos and videos{sharedAt ? ' (shared)' : ''}</button>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 10, padding: 12, border: '1px dashed #cbd5e0', borderRadius: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <b>Photos and videos of the puja</b>
        <span className="muted">{sharedAt ? `Shared with the customer on ${new Date(sharedAt).toLocaleString()}` : 'Not shared with the customer yet'}</span>
        <button className="btn secondary" onClick={() => setOpen(false)}>Close</button>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
        <label className="btn secondary" style={{ cursor: busy ? 'default' : 'pointer' }}>
          Add photos or videos
          <input type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime" style={{ display: 'none' }}
            disabled={!!busy} onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
        </label>
        {items && items.length > 0 && <button className="btn" disabled={!!busy} onClick={share}>{sharedAt ? 'Share again' : 'Share with customer'}</button>}
        {busy && <span className="muted">{busy}</span>}
        {msg && <span className="muted">{msg}</span>}
      </div>
      {!items && <div className="muted" style={{ marginTop: 8 }}>Loading…</div>}
      {items && items.length === 0 && <div className="muted" style={{ marginTop: 8 }}>No files yet. Photos: jpg, png, webp. Videos: mp4, mov. Up to 30 per booking.</div>}
      {items && items.length > 0 && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
          {items.map((it) => (
            <div key={it.id} style={{ width: 140 }}>
              {it.kind === 'video'
                ? <video src={it.url} controls style={{ width: 140, height: 105, objectFit: 'cover', background: '#000', borderRadius: 6 }} />
                : <a href={it.url} target="_blank" rel="noreferrer"><img src={it.url} alt="" style={{ width: 140, height: 105, objectFit: 'cover', borderRadius: 6 }} /></a>}
              <button className="btn secondary" style={{ marginTop: 4, width: '100%' }} disabled={!!busy} onClick={() => remove(it.id)}>Delete</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Customer ratings of completed pujas (backend GET/PATCH /api/admin/puja-reviews). They
// show on the website's puja pages and in the app. Hide one that holds abuse, a phone
// number or a complaint that belongs with support; hidden reviews are never served.
function Reviews({ pujas }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(() => {
    client.get('/api/admin/puja-reviews')
      .then((r) => setRows(r.data.reviews || []))
      .catch((e) => setError(e.response?.data?.message || e.message || 'Failed to load.'));
  }, []);
  useEffect(() => { load(); }, [load]);
  const toggle = async (r) => {
    setBusy(r.id);
    try { await client.patch(`/api/admin/puja-reviews/${r.id}`, { hidden: !r.hidden }); load(); }
    catch (e) { window.alert(e.response?.data?.message || 'Could not save'); }
    setBusy('');
  };
  return (
    <div>
      <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
        Ratings customers left after a completed puja. They appear on the puja pages on the website and in the app.
        Hide one that contains abuse or belongs with support.
      </p>
      {error && <div className="card" style={{ color: '#c0392b' }}>{error}</div>}
      {!error && !rows && <div className="muted">Loading…</div>}
      {rows && rows.length === 0 && <div className="card muted">No reviews yet.</div>}
      {rows && rows.length > 0 && (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table>
            <thead><tr><th>Puja</th><th>Rating</th><th>Comment</th><th>Name shown</th><th>Date</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={{ opacity: r.hidden ? 0.5 : 1 }}>
                  <td><b>{pujas[r.puja_slug] || r.puja_slug}</b>{r.city_name ? <span className="muted"> · {r.city_name}</span> : null}</td>
                  <td>{'★'.repeat(r.rating)}<span className="muted">{'★'.repeat(5 - r.rating)}</span></td>
                  <td style={{ maxWidth: 360 }}>{r.comment || <span className="muted">No comment</span>}</td>
                  <td className="muted">{r.reviewer_name || '-'}</td>
                  <td className="muted">{new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</td>
                  <td><button className="btn secondary" disabled={busy === r.id} onClick={() => toggle(r)}>{r.hidden ? 'Show again' : 'Hide'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
            <thead><tr><th>Place</th><th>Type</th><th>Waiting</th><th>Already told</th><th>From website / app</th><th>Pujas asked for</th><th>Latest</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.kind}:${r.slug}:${r.name}`}>
                  <td><b>{r.name}</b>{r.slug === 'other' && <span className="muted"> (not on our list)</span>}</td>
                  <td>{r.kind === 'country' ? 'Online, abroad' : 'City'}</td>
                  <td><b>{r.waiting}</b></td>
                  <td>{r.notified}</td>
                  <td style={{ whiteSpace: 'nowrap' }}><SourceTag source="website" /> {r.website || 0} &nbsp; <SourceTag source="app" /> {r.app || 0}</td>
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
  }, [status, source]);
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

// One component, four screens: each has its own item in the sidebar's Astrowani Puja
// Bookings section (App.jsx passes `view`), so there are no tabs on the page itself.
const TITLES = { bookings: 'Puja Bookings', referrals: 'Referral Gifts', reviews: 'Puja Reviews', waitlist: 'City Waitlist' };

// Where a booking came from: the website or the Astrowani app (owner, 2026-12-15). Both
// sit in one list; the tag tells them apart at a glance. puja_bookings.source is set by the
// server from what sent it, and a database check allows only these two values.
const SOURCE = { website: { l: 'Website', c: '#1d6fb8' }, app: { l: 'App', c: '#7c4dcc' } };
export function SourceTag({ source }) {
  const s = SOURCE[source] || { l: source || 'Unknown', c: '#718096' };
  return <span title={`Booked on the ${s.l.toLowerCase()}`} style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 6, fontSize: 12, fontWeight: 800, color: '#fff', background: s.c, verticalAlign: 'middle', letterSpacing: '.02em' }}>{s.l}</span>;
}

// A website booking also records where the visitor first came from (aw/analytics.js firstVisit).
function cameFrom(b) {
  if (b.source !== 'website') return null;
  const parts = [];
  if (b.utm_source) parts.push([b.utm_source, b.utm_medium].filter(Boolean).join(' / ') + (b.utm_campaign ? ` (${b.utm_campaign})` : ''));
  else if (b.referrer_host) parts.push(b.referrer_host);
  else if (b.first_visit_at) parts.push('typed the address or a bookmark');
  if (b.landing_page) parts.push(`first page ${b.landing_page}`);
  if (b.device_class) parts.push(b.device_class);
  if (b.gclid || b.gbraid || b.wbraid) parts.push('Google ad click saved');
  return parts.length ? parts.join(' · ') : null;
}

// Completed pujas from Google Ads clicks, as Google Ads' upload file (backend
// GET /api/admin/puja-bookings/google-ads.csv). Uploading it tells Performance Max which
// clicks became a real, paid puja and for how much: a far better signal than requests.
function GoogleAdsUpload() {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(60);
  const [name, setName] = useState('Puja completed');
  const [sum, setSum] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    client.get('/api/admin/puja-bookings/google-ads.csv', { params: { days, summary: 1 } })
      .then((r) => setSum(r.data)).catch(() => setSum(null));
  }, [open, days]);
  const download = async () => {
    setBusy(true);
    try {
      const r = await client.get('/api/admin/puja-bookings/google-ads.csv', { params: { days, name }, responseType: 'blob' });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `astrowani-puja-completed-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      window.alert('Could not download the file.');
    }
    setBusy(false);
  };
  if (!open) {
    return <button className="btn secondary" style={{ marginBottom: 14 }} onClick={() => setOpen(true)}>Google Ads: completed pujas file</button>;
  }
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <b>Google Ads: tell it which clicks became a real puja</b>
        <button className="btn secondary" onClick={() => setOpen(false)}>Close</button>
      </div>
      <p className="muted" style={{ margin: '8px 0 12px' }}>
        Website bookings from a Google ad keep the ad's click id. Download the completed ones and upload the file in
        Google Ads (Goals, Conversions, Uploads). The conversion name must match the action's name in Google Ads exactly.
        Upload every week or two; a row already uploaded is ignored by Google.
      </p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <label>Conversion name <input value={name} onChange={(e) => setName(e.target.value)} style={{ minWidth: 180 }} /></label>
        <label>Completed in the last <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} days</option>)}
        </select></label>
        <button className="btn" disabled={busy || (sum && sum.rows === 0)} onClick={download}>{busy ? 'Preparing…' : 'Download file'}</button>
      </div>
      {sum && (
        <p className="muted" style={{ margin: '10px 0 0' }}>
          {sum.completed} website pujas completed in this period, {sum.fromAds} of them from a Google ad, {sum.rows} ready to upload.
          {sum.iphoneOnly ? ` ${sum.iphoneOnly} came from iPhones with a different kind of click id and are not in the file.` : ''}
        </p>
      )}
    </div>
  );
}

export default function PujaBookings({ view = 'bookings' }) {
  const [rows, setRows] = useState(null);
  const [pujas, setPujas] = useState({});
  const [status, setStatus] = useState('requested');
  const [source, setSource] = useState('');
  const [counts, setCounts] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    client.get('/api/admin/puja-bookings', { params: { ...(status ? { status } : {}), ...(source ? { source } : {}) } })
      .then((r) => { setRows(r.data.bookings); setCounts(r.data.sourceCounts || null); setPujas(Object.fromEntries((r.data.catalog?.pujas || []).map((p) => [p.slug, p.name]))); })
      .catch((e) => setError(e.response?.status === 503
        ? 'Puja booking is not live yet: run sql/puja_bookings.sql in the Supabase SQL editor to switch it on.'
        : (e.response?.data?.message || e.message || 'Failed to load.')));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const replace = (nb) => setRows((rs) => rs.map((x) => (x.id === nb.id ? nb : x)));

  return (
    <div>
      <h1 className="page-title">{TITLES[view] || TITLES.bookings}</h1>
      {view === 'bookings' && (
        <p className="muted" style={{ marginTop: -8, marginBottom: 16 }}>
          Doorstep pandit requests from the website and the app. Call the customer, assign a pandit, agree the price,
          and move the booking along. Customers pay the pandit after the puja; nothing is collected online.
        </p>
      )}
      {view === 'reviews' ? <Reviews pujas={pujas} /> : view === 'waitlist' ? <Waitlist /> : view === 'referrals' ? <ReferralGifts /> : <>
      <GoogleAdsUpload />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <button className={`btn ${status === '' ? '' : 'secondary'}`} onClick={() => setStatus('')}>All</button>
        {STATUS.map(([k, l]) => <button key={k} className={`btn ${status === k ? '' : 'secondary'}`} onClick={() => setStatus(k)}>{l}</button>)}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <span className="muted" style={{ fontSize: 13 }}>Came from:</span>
        {[['', 'Website and app'], ['website', 'Website'], ['app', 'App']].map(([k, l]) => (
          <button key={k || 'all'} className={`btn ${source === k ? '' : 'secondary'}`} onClick={() => setSource(k)}>
            {l}{counts ? ` (${k ? counts[k] : counts.website + counts.app})` : ''}
          </button>
        ))}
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
              <div className="muted"><SourceTag source={b.source} /> {b.reference} · {new Date(b.created_at).toLocaleString()}</div>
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
          {cameFrom(b) && <div className="muted" style={{ marginTop: 4 }}>Website visitor came from: {cameFrom(b)}</div>}
          <Editor b={b} onSaved={replace} />
          {(b.status === 'completed' || b.proof_shared_at) && <Proof b={b} />}
        </div>
      ))}
      </>}
    </div>
  );
}
