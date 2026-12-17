import { useEffect, useState, useCallback, useMemo } from 'react';
import client from '../api/client';

// Pandit Applications (Astrowani Puja Bookings section). Pandits apply on the website's
// "Join as a Pandit" page (astrowani-website/pandit-registration.html). Backend:
// astrowani-backend/src/panditApplications.js. Jaati and gothra are shown here and
// nowhere else. Photos come as links that work for an hour.

const STATUS = [
  ['new', 'New', '#b7791f'],
  ['contacted', 'Contacted', '#2b6cb0'],
  ['approved', 'Approved', '#2f855a'],
  ['rejected', 'Not taken', '#718096'],
];
const STATUS_LABEL = Object.fromEntries(STATUS.map(([k, l, c]) => [k, { l, c }]));

function Pill({ status }) {
  const s = STATUS_LABEL[status] || { l: status, c: '#718096' };
  return <span style={{ display: 'inline-block', padding: '2px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700, color: '#fff', background: s.c }}>{s.l}</span>;
}

function Detail({ a, names, onSaved }) {
  const [notes, setNotes] = useState(a.admin_notes || '');
  const [busy, setBusy] = useState(false);
  const save = async (patch) => {
    setBusy(true);
    try {
      const r = await client.patch(`/api/admin/pandit-applications/${a.id}`, patch);
      onSaved(r.data.application);
    } catch (e) {
      window.alert(e.response?.data?.message || 'Could not save');
    }
    setBusy(false);
  };
  const places = [...(a.cities || []).map((c) => names.cities[c] || c), a.other_cities, a.online_ok ? 'Online puja' : null].filter(Boolean);
  const pujas = (a.pujas || []).map((p) => names.pujas[p] || p);
  return (
    <div style={{ display: 'grid', gap: 14, padding: '6px 4px 14px' }}>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {a.photo_url
          ? <a href={a.photo_url} target="_blank" rel="noreferrer"><img src={a.photo_url} alt="" style={{ width: 120, height: 120, borderRadius: 12, objectFit: 'cover' }} /></a>
          : <div className="muted" style={{ width: 120 }}>No photo</div>}
        <div style={{ display: 'grid', gap: 4, minWidth: 220 }}>
          <div><span className="muted">Mobile:</span> <b>{a.phone ? <a href={`tel:+91${a.phone}`}>+91 {a.phone}</a> : '-'}</b></div>
          <div><span className="muted">Gothra:</span> {a.gothra}</div>
          <div><span className="muted">Jaati:</span> {a.jaati}</div>
          <div><span className="muted">Lives in:</span> <b>{a.current_city || '-'}</b></div>
          <div><span className="muted">Experience:</span> {a.experience_years != null ? `${a.experience_years} years` : '-'}</div>
          <div><span className="muted">Languages:</span> {(a.languages || []).join(', ') || '-'}</div>
          <div><span className="muted">Applied:</span> {new Date(a.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
            {a.updated_at && a.updated_at !== a.created_at ? <span className="muted"> (updated {new Date(a.updated_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})</span> : null}</div>
        </div>
      </div>
      <div><b>Can go to</b><div style={{ marginTop: 4 }}>{places.join(', ') || <span className="muted">Nothing chosen</span>}</div></div>
      <div><b>Pujas ({pujas.length})</b>
        <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {pujas.map((p) => <span key={p} style={{ padding: '2px 9px', borderRadius: 999, background: 'rgba(183,121,31,.12)', fontSize: 13 }}>{p}</span>)}
        </div>
        {a.other_pujas ? <div style={{ marginTop: 6 }}><span className="muted">Also:</span> {a.other_pujas}</div> : null}
      </div>
      {a.about ? <div><b>About</b><div style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{a.about}</div></div> : null}
      <div>
        <b>Team notes</b>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={1000}
          style={{ display: 'block', width: '100%', marginTop: 4, boxSizing: 'border-box' }} placeholder="Called on…, interview on…, references…" />
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn secondary" disabled={busy} onClick={() => save({ adminNotes: notes })}>Save notes</button>
        {STATUS.filter(([k]) => k !== a.status).map(([k, l]) => (
          <button key={k} className={k === 'approved' ? 'btn' : 'btn secondary'} disabled={busy}
            onClick={() => save({ status: k, adminNotes: notes })}>Mark {l.toLowerCase()}</button>
        ))}
      </div>
    </div>
  );
}

export default function PanditApplications() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('new');
  const [city, setCity] = useState('');
  const [puja, setPuja] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (city) params.set('city', city);
    if (puja) params.set('puja', puja);
    client.get(`/api/admin/pandit-applications?${params}`)
      .then((r) => { setData(r.data); setError(''); })
      .catch((e) => setError(e.response?.data?.message || e.message || 'Failed to load.'));
  }, [status, city, puja]);
  useEffect(() => { load(); }, [load]);

  const names = useMemo(() => ({
    cities: Object.fromEntries((data?.catalog?.cities || []).map((c) => [c.slug, c.name])),
    pujas: Object.fromEntries((data?.catalog?.pujas || []).map((p) => [p.slug, p.name])),
  }), [data]);

  const rows = useMemo(() => {
    const list = data?.applications || [];
    const t = q.trim().toLowerCase();
    if (!t) return list;
    return list.filter((a) => [a.full_name, a.phone, a.gothra, a.jaati, a.current_city, a.other_cities].join(' ').toLowerCase().includes(t));
  }, [data, q]);

  const saved = (a) => {
    setData((d) => ({ ...d, applications: d.applications.map((x) => (x.id === a.id ? { ...x, ...a } : x)) }));
    load();
  };

  const counts = data?.counts || {};
  const total = Object.values(counts).reduce((s, n) => s + n, 0);

  return (
    <div>
      <h1 className="page-title">Pandit Applications</h1>
      <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
        Pandits who applied on the website's "Join as a Pandit" page. Call them, note what you agreed, and mark each one.
        Their mobile number was checked with an OTP.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <button className={status === '' ? 'btn' : 'btn secondary'} onClick={() => setStatus('')}>All ({total})</button>
        {STATUS.map(([k, l]) => (
          <button key={k} className={status === k ? 'btn' : 'btn secondary'} onClick={() => setStatus(k)}>{l} ({counts[k] || 0})</button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <input placeholder="Search name, mobile, gothra, jaati, where they live" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240 }} />
        <select value={city} onChange={(e) => setCity(e.target.value)}>
          <option value="">Any city</option>
          {(data?.catalog?.cities || []).map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
        <select value={puja} onChange={(e) => setPuja(e.target.value)}>
          <option value="">Any puja</option>
          {(data?.catalog?.pujas || []).map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}
        </select>
      </div>
      {error && <div className="card" style={{ color: '#c0392b' }}>{error}</div>}
      {!error && !data && <div className="muted">Loading…</div>}
      {data && rows.length === 0 && <div className="card muted">No applications here.</div>}
      {data && rows.length > 0 && (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table>
            <thead><tr><th></th><th>Name</th><th>Mobile</th><th>Lives in</th><th>Can go to</th><th>Pujas</th><th>Applied</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((a) => [
                <tr key={a.id} onClick={() => setOpen(open === a.id ? '' : a.id)} style={{ cursor: 'pointer' }}>
                  <td style={{ width: 48 }}>{a.photo_url
                    ? <img src={a.photo_url} alt="" style={{ width: 38, height: 38, borderRadius: '50%', objectFit: 'cover' }} />
                    : <span className="muted">-</span>}</td>
                  <td><b>{a.full_name}</b><div className="muted" style={{ fontSize: 12 }}>{a.gothra} · {a.jaati}</div></td>
                  <td>{a.phone ? `+91 ${a.phone}` : '-'}</td>
                  <td style={{ maxWidth: 180 }}>{a.current_city || <span className="muted">-</span>}</td>
                  <td style={{ maxWidth: 220 }}>{[...(a.cities || []).map((c) => names.cities[c] || c), a.online_ok ? 'Online' : null].filter(Boolean).join(', ') || a.other_cities || '-'}</td>
                  <td>{(a.pujas || []).length}{a.other_pujas ? ' +' : ''}</td>
                  <td className="muted">{new Date(a.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</td>
                  <td><Pill status={a.status} /></td>
                </tr>,
                open === a.id && (
                  <tr key={`${a.id}-d`}><td colSpan={8}><Detail a={a} names={names} onSaved={saved} /></td></tr>
                ),
              ])}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
