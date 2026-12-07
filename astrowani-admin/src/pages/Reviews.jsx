import { useEffect, useMemo, useState } from 'react';
import client from '../api/client';
import Modal from '../components/Modal';

// Inline 5-star render (yellow filled, grey empty) — matches the customer app's look.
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

export default function Reviews() {
  const [rows, setRows] = useState([]);
  const [astrologers, setAstrologers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('all');
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await client.get('/api/admin/reviews');
      setRows(data.data || []);
    } catch (e) {
      alert(e.response?.data?.message || e.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
    client.get('/api/admin/astrologers')
      .then(({ data }) => setAstrologers(data.data || []))
      .catch(() => setAstrologers([]));
  }, []);

  const filtered = useMemo(() => {
    if (tab === 'visible') return rows.filter((r) => !r.is_hidden);
    if (tab === 'hidden') return rows.filter((r) => r.is_hidden);
    return rows;
  }, [rows, tab]);

  const toggleHide = async (r) => {
    try {
      await client.patch(`/api/admin/reviews/${r.id}`, { is_hidden: !r.is_hidden });
    } catch (e) { alert(e.response?.data?.message || e.message); }
    await load();
  };

  const saveEdit = async () => {
    setBusy(true);
    try {
      const body = {
        rating: Number(editing.rating) || 1,
        comment: editing.comment || '',
        admin_note: editing.admin_note || '',
        admin_reply: editing.admin_reply || '',
        is_hidden: !!editing.is_hidden,
      };
      // Renaming the displayed reviewer only makes sense for an admin-added
      // review — a real customer review keeps their account name.
      if (!editing.customer_id) body.author_name = editing.author_name || 'Customer';
      await client.patch(`/api/admin/reviews/${editing.id}`, body);
      setEditing(null);
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const saveNew = async () => {
    setBusy(true);
    try {
      await client.post('/api/admin/reviews', {
        astrologerId: adding.astrologerId,
        rating: Number(adding.rating) || 5,
        comment: adding.comment || '',
        authorName: adding.authorName || 'Customer',
        isHidden: !!adding.isHidden,
      });
      setAdding(null);
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const set = (k, v) => setEditing((p) => ({ ...p, [k]: v }));
  const setNew = (k, v) => setAdding((p) => ({ ...p, [k]: v }));
  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB') : '—');
  const astroLabel = (a) => `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Astrologer';
  const sortedAstrologers = useMemo(
    () => [...astrologers].sort((a, b) => astroLabel(a).localeCompare(astroLabel(b))),
    [astrologers],
  );

  return (
    <div>
      <h1 className="page-title">Reviews</h1>

      <div className="btn-group" style={{ marginBottom: 14, justifyContent: 'space-between', display: 'flex' }}>
        <div className="btn-group">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`btn sm ${tab === t.key ? '' : 'ghost'}`}
              onClick={() => setTab(t.key)}
            >{t.label}</button>
          ))}
        </div>
        <button
          className="btn sm"
          onClick={() => setAdding({ astrologerId: '', rating: 5, comment: '', authorName: 'Customer', isHidden: false })}
        >+ Add Review</button>
      </div>

      <div className="table-wrap">
        <table>
          <thead><tr>
            <th>Rating</th><th>Comment</th><th>Astrologer</th><th>Customer</th>
            <th>Status</th><th>Date</th><th></th>
          </tr></thead>
          <tbody>
            {loading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {!loading && filtered.length === 0 && <tr><td colSpan={7} className="empty">No reviews.</td></tr>}
            {filtered.map((r) => (
              <tr key={r.id}>
                <td><Stars value={r.rating} /></td>
                <td style={{ maxWidth: 320 }} className="muted">
                  {r.comment || <em>(no comment)</em>}
                  {r.admin_reply ? <div style={{ color: '#6b1f2a', fontStyle: 'italic' }}>↳ {r.admin_reply}</div> : null}
                </td>
                <td>{r.astrologerName}</td>
                <td className="muted">{r.customerName}{r.is_admin_added ? <span className="badge" style={{ marginLeft: 6 }}>Admin</span> : null}</td>
                <td>{r.is_hidden ? <span className="badge red">Hidden</span> : <span className="badge green">Visible</span>}</td>
                <td className="muted">{fmtDate(r.created_at)}</td>
                <td><div className="btn-group">
                  <button className="btn secondary sm" onClick={() => toggleHide(r)}>{r.is_hidden ? 'Unhide' : 'Hide'}</button>
                  <button className="btn ghost sm" onClick={() => setEditing({ ...r })}>Edit</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <Modal title={`Review — ${editing.astrologerName}`} onClose={() => setEditing(null)}>
          {!editing.customer_id && (
            <div className="field"><label>Reviewer name (shown to customers)</label>
              <input type="text" value={editing.author_name || ''} onChange={(e) => set('author_name', e.target.value)} /></div>
          )}
          <div className="field"><label>Rating (1–5)</label>
            <select value={editing.rating} onChange={(e) => set('rating', e.target.value)}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} ★</option>)}
            </select></div>
          <div className="field"><label>Comment</label>
            <textarea value={editing.comment || ''} onChange={(e) => set('comment', e.target.value)} /></div>
          <div className="field"><label>Public reply (shown under the review)</label>
            <textarea value={editing.admin_reply || ''} onChange={(e) => set('admin_reply', e.target.value)} /></div>
          <div className="field"><label>Internal note (admin only)</label>
            <textarea value={editing.admin_note || ''} onChange={(e) => set('admin_note', e.target.value)} /></div>
          <div className="field checkbox-row">
            <input id="hidden" type="checkbox" checked={!!editing.is_hidden} onChange={(e) => set('is_hidden', e.target.checked)} />
            <label htmlFor="hidden" style={{ margin: 0 }}>Hidden (excluded from app + average)</label></div>
          <div className="actions">
            <button className="btn secondary" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn" onClick={saveEdit} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </Modal>
      )}

      {adding && (
        <Modal title="Add a review" onClose={() => setAdding(null)}>
          <div className="field"><label>Astrologer</label>
            <select value={adding.astrologerId} onChange={(e) => setNew('astrologerId', e.target.value)}>
              <option value="">{astrologers.length ? 'Select astrologer…' : 'Loading astrologers…'}</option>
              {sortedAstrologers.map((a) => <option key={a.id} value={a.id}>{astroLabel(a)}{a.approval_status && a.approval_status !== 'approved' ? ` (${a.approval_status})` : ''}</option>)}
            </select></div>
          <div className="field"><label>Reviewer name (shown to customers)</label>
            <input type="text" value={adding.authorName} onChange={(e) => setNew('authorName', e.target.value)} /></div>
          <div className="field"><label>Rating (1–5)</label>
            <select value={adding.rating} onChange={(e) => setNew('rating', e.target.value)}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} ★</option>)}
            </select></div>
          <div className="field"><label>Comment</label>
            <textarea value={adding.comment} onChange={(e) => setNew('comment', e.target.value)} /></div>
          <div className="field checkbox-row">
            <input id="addHidden" type="checkbox" checked={!!adding.isHidden} onChange={(e) => setNew('isHidden', e.target.checked)} />
            <label htmlFor="addHidden" style={{ margin: 0 }}>Hidden (don't show yet)</label></div>
          <div className="actions">
            <button className="btn secondary" onClick={() => setAdding(null)}>Cancel</button>
            <button className="btn" onClick={saveNew} disabled={busy || !adding.astrologerId}>{busy ? 'Saving…' : 'Add Review'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
