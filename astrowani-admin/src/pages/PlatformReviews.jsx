import { useEffect, useMemo, useState } from 'react';
import client from '../api/client';
import Modal from '../components/Modal';
import ImageField from '../components/ImageField';

// Reviews ABOUT THE ASTROWANI APP ITSELF — not tied to any astrologer. Fully
// admin-authored: name, photo, rating and comment are all editable, and the
// admin may add or delete freely (there is no real customer behind a row here).
function Stars({ value = 0 }) {
  const filled = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
  return (
    <span style={{ color: '#FFB400', letterSpacing: 1, whiteSpace: 'nowrap' }}>
      {'★'.repeat(filled)}
      <span style={{ color: '#ccc' }}>{'★'.repeat(5 - filled)}</span>
    </span>
  );
}

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'visible', label: 'Visible' },
  { key: 'hidden', label: 'Hidden' },
];

const emptyForm = { customerName: 'Customer', customerPhoto: '', rating: 5, comment: '', isHidden: false, sortOrder: 0 };

export default function PlatformReviews() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('all');
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await client.get('/api/admin/platform-reviews');
      setRows(data.data || []);
    } catch (e) {
      alert(e.response?.data?.message || e.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const filtered = useMemo(() => {
    if (tab === 'visible') return rows.filter((r) => !r.is_hidden);
    if (tab === 'hidden') return rows.filter((r) => r.is_hidden);
    return rows;
  }, [rows, tab]);

  const toggleHide = async (r) => {
    try {
      await client.patch(`/api/admin/platform-reviews/${r.id}`, { is_hidden: !r.is_hidden });
    } catch (e) { alert(e.response?.data?.message || e.message); }
    await load();
  };

  const remove = async (r) => {
    if (!confirm(`Delete this platform review by ${r.customer_name}?`)) return;
    try {
      await client.delete(`/api/admin/platform-reviews/${r.id}`);
    } catch (e) { alert(e.response?.data?.message || e.message); }
    await load();
  };

  const saveEdit = async () => {
    setBusy(true);
    try {
      await client.patch(`/api/admin/platform-reviews/${editing.id}`, {
        customer_name: editing.customer_name || 'Customer',
        customer_photo: editing.customer_photo || null,
        rating: Number(editing.rating) || 5,
        comment: editing.comment || '',
        is_hidden: !!editing.is_hidden,
        sort_order: Number(editing.sort_order) || 0,
      });
      setEditing(null);
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const saveNew = async () => {
    setBusy(true);
    try {
      await client.post('/api/admin/platform-reviews', {
        customerName: adding.customerName || 'Customer',
        customerPhoto: adding.customerPhoto || null,
        rating: Number(adding.rating) || 5,
        comment: adding.comment || '',
        isHidden: !!adding.isHidden,
        sortOrder: Number(adding.sortOrder) || 0,
      });
      setAdding(null);
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const set = (k, v) => setEditing((p) => ({ ...p, [k]: v }));
  const setNew = (k, v) => setAdding((p) => ({ ...p, [k]: v }));
  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB') : '—');

  return (
    <div>
      <h1 className="page-title">Platform Reviews</h1>
      <p className="muted" style={{ marginTop: -6, marginBottom: 14 }}>
        Reviews about the Astrowani app itself — not tied to any astrologer. Fully admin-authored:
        set the customer's name, photo, rating and comment yourself.
      </p>

      <div className="btn-group" style={{ marginBottom: 14, justifyContent: 'space-between', display: 'flex' }}>
        <div className="btn-group">
          {TABS.map((t) => (
            <button key={t.key} className={`btn sm ${tab === t.key ? '' : 'ghost'}`} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </div>
        <button className="btn sm" onClick={() => setAdding({ ...emptyForm })}>+ Add Review</button>
      </div>

      <div className="table-wrap">
        <table>
          <thead><tr>
            <th>Photo</th><th>Name</th><th>Rating</th><th>Comment</th><th>Status</th><th>Date</th><th></th>
          </tr></thead>
          <tbody>
            {loading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {!loading && filtered.length === 0 && <tr><td colSpan={7} className="empty">No platform reviews yet.</td></tr>}
            {filtered.map((r) => (
              <tr key={r.id}>
                <td>{r.customer_photo ? <img src={r.customer_photo} alt="" className="thumb" style={{ width: 36, height: 36, borderRadius: 18, objectFit: 'cover' }} /> : <span className="muted">—</span>}</td>
                <td>{r.customer_name}</td>
                <td><Stars value={r.rating} /></td>
                <td style={{ maxWidth: 320 }} className="muted">{r.comment || <em>(no comment)</em>}</td>
                <td>{r.is_hidden ? <span className="badge red">Hidden</span> : <span className="badge green">Visible</span>}</td>
                <td className="muted">{fmtDate(r.created_at)}</td>
                <td><div className="btn-group">
                  <button className="btn secondary sm" onClick={() => toggleHide(r)}>{r.is_hidden ? 'Unhide' : 'Hide'}</button>
                  <button className="btn ghost sm" onClick={() => setEditing({ ...r })}>Edit</button>
                  <button className="btn danger sm" onClick={() => remove(r)}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <Modal title="Edit platform review" onClose={() => setEditing(null)}>
          <div className="field"><label>Customer name</label>
            <input type="text" value={editing.customer_name || ''} onChange={(e) => set('customer_name', e.target.value)} /></div>
          <ImageField value={editing.customer_photo} onChange={(v) => set('customer_photo', v)} label="Customer photo (URL or upload)" />
          <div className="field"><label>Rating (1–5)</label>
            <select value={editing.rating} onChange={(e) => set('rating', e.target.value)}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} ★</option>)}
            </select></div>
          <div className="field"><label>Comment</label>
            <textarea value={editing.comment || ''} onChange={(e) => set('comment', e.target.value)} /></div>
          <div className="field"><label>Sort order (lower shows first)</label>
            <input type="number" value={editing.sort_order ?? 0} onChange={(e) => set('sort_order', e.target.value)} /></div>
          <div className="field checkbox-row">
            <input id="phidden" type="checkbox" checked={!!editing.is_hidden} onChange={(e) => set('is_hidden', e.target.checked)} />
            <label htmlFor="phidden" style={{ margin: 0 }}>Hidden (excluded from the app)</label></div>
          <div className="actions">
            <button className="btn secondary" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn" onClick={saveEdit} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </Modal>
      )}

      {adding && (
        <Modal title="Add a platform review" onClose={() => setAdding(null)}>
          <div className="field"><label>Customer name</label>
            <input type="text" value={adding.customerName} onChange={(e) => setNew('customerName', e.target.value)} /></div>
          <ImageField value={adding.customerPhoto} onChange={(v) => setNew('customerPhoto', v)} label="Customer photo (URL or upload)" />
          <div className="field"><label>Rating (1–5)</label>
            <select value={adding.rating} onChange={(e) => setNew('rating', e.target.value)}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} ★</option>)}
            </select></div>
          <div className="field"><label>Comment</label>
            <textarea value={adding.comment} onChange={(e) => setNew('comment', e.target.value)} /></div>
          <div className="field"><label>Sort order (lower shows first)</label>
            <input type="number" value={adding.sortOrder} onChange={(e) => setNew('sortOrder', e.target.value)} /></div>
          <div className="field checkbox-row">
            <input id="paddHidden" type="checkbox" checked={!!adding.isHidden} onChange={(e) => setNew('isHidden', e.target.checked)} />
            <label htmlFor="paddHidden" style={{ margin: 0 }}>Hidden (don't show yet)</label></div>
          <div className="actions">
            <button className="btn secondary" onClick={() => setAdding(null)}>Cancel</button>
            <button className="btn" onClick={saveNew} disabled={busy}>{busy ? 'Saving…' : 'Add Review'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
