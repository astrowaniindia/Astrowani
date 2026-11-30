import { useEffect, useState } from 'react';
import client from '../api/client';
import Modal from './Modal';
import { formatOnline } from './OnlineTimeCard';

/**
 * The team's own notes about one astrologer: what was discussed, promises, follow-ups.
 * Admin-only (astrologer_notes table); the astrologer never sees these.
 * Also shows how long they were online on each of the last 14 days.
 */
const when = (iso) => new Date(iso).toLocaleString('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata',
});

export default function AstrologerNotesModal({ astrologer, name, legacyNote, onClose, onCountChange }) {
  const [notes, setNotes] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [pinNew, setPinNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [days, setDays] = useState(null);

  const id = astrologer.id;

  const load = () => client.get(`/api/admin/astrologers/${id}/notes`)
    .then(({ data }) => { setNotes(data.notes || []); onCountChange?.(id, (data.notes || []).length); })
    .catch((e) => setError(e.response?.data?.message || e.message));

  useEffect(() => {
    load();
    client.get(`/api/admin/astrologers/${id}/online-days`, { params: { days: 14 } })
      .then(({ data }) => setDays(data.days || []))
      .catch(() => setDays([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try { await fn(); await load(); } catch (e) { setError(e.response?.data?.message || e.message); }
    setBusy(false);
  };

  const add = () => run(async () => {
    await client.post(`/api/admin/astrologers/${id}/notes`, { body: draft, pinned: pinNew });
    setDraft('');
    setPinNew(false);
  });
  const saveEdit = (noteId) => run(async () => {
    await client.patch(`/api/admin/astrologer-notes/${noteId}`, { body: editText });
    setEditingId(null);
  });
  const togglePin = (n) => run(() => client.patch(`/api/admin/astrologer-notes/${n.id}`, { pinned: !n.pinned }));
  const remove = (n) => {
    if (!window.confirm('Delete this note? It cannot be brought back.')) return;
    run(() => client.delete(`/api/admin/astrologer-notes/${n.id}`));
  };

  return (
    <Modal title={`Notes: ${name}`} onClose={onClose}>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 12.5 }}>
        Only the admin team sees these. Write down what you talked about, what was promised and what to follow up.
      </p>

      <div className="field">
        <textarea
          rows={3}
          value={draft}
          maxLength={4000}
          placeholder="e.g. Called on 1 Dec — agreed to come online 6–10pm daily. Asked for higher video rate, said we will review in Jan."
          onChange={(e) => setDraft(e.target.value)}
          style={{ width: '100%', resize: 'vertical' }}
          autoFocus
        />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 16 }}>
        <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={pinNew} onChange={(e) => setPinNew(e.target.checked)} /> 📌 Pin as important
        </label>
        <button className="btn sm" disabled={busy || !draft.trim()} onClick={add}>Add note</button>
      </div>

      {error && <p style={{ color: '#b91c1c', fontSize: 12.5 }}>{error}</p>}

      {legacyNote && (
        <div style={{ background: 'var(--maroon-50, #fdf2f2)', borderRadius: 10, padding: '10px 12px', marginBottom: 10 }}>
          <div className="muted" style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>Admin note (from the Edit form)</div>
          <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{legacyNote}</div>
        </div>
      )}

      {!notes ? <p className="muted">Loading…</p> : notes.length === 0 ? (
        <p className="muted" style={{ margin: '0 0 12px' }}>No notes yet.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 360, overflowY: 'auto', marginBottom: 12 }}>
          {notes.map((n) => (
            <div key={n.id} style={{ border: `1px solid ${n.pinned ? '#f87171' : 'var(--border, #e5e7eb)'}`, borderRadius: 10, padding: '10px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {n.pinned ? '📌 ' : ''}{when(n.created_at)}{n.author_email ? ` · ${n.author_email}` : ''}
                  {n.updated_at && new Date(n.updated_at) - new Date(n.created_at) > 60000 ? ' · edited' : ''}
                </span>
                <span style={{ display: 'flex', gap: 4 }}>
                  <button type="button" className="btn sm secondary" disabled={busy} onClick={() => togglePin(n)}>{n.pinned ? 'Unpin' : 'Pin'}</button>
                  <button type="button" className="btn sm secondary" disabled={busy} onClick={() => { setEditingId(n.id); setEditText(n.body); }}>Edit</button>
                  <button type="button" className="btn sm secondary" disabled={busy} onClick={() => remove(n)} style={{ color: '#b91c1c' }}>Delete</button>
                </span>
              </div>
              {editingId === n.id ? (
                <>
                  <textarea rows={3} value={editText} maxLength={4000} onChange={(e) => setEditText(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 6 }}>
                    <button type="button" className="btn sm secondary" onClick={() => setEditingId(null)}>Cancel</button>
                    <button type="button" className="btn sm" disabled={busy || !editText.trim()} onClick={() => saveEdit(n.id)}>Save</button>
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 13.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{n.body}</div>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ borderTop: '1px solid var(--border, #e5e7eb)', paddingTop: 12 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>⏱️ Time online, last 14 days</div>
        {!days ? <p className="muted">Loading…</p> : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {days.map((d) => (
              <span key={d.date} title={`${d.sessions} time(s) online`} style={{ fontSize: 11.5, padding: '3px 8px', borderRadius: 8, background: d.seconds > 0 ? '#dcfce7' : '#f3f4f6', color: d.seconds > 0 ? '#15803d' : '#6b7280' }}>
                {new Date(`${d.date}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}: <b>{d.estimated ? '≈ ' : ''}{formatOnline(d.seconds)}</b>
              </span>
            ))}
          </div>
        )}
        <p className="muted" style={{ fontSize: 11, margin: '6px 0 0' }}>≈ = estimated (before 1 Dec 2026, rebuilt from the app's Online switch history).</p>
      </div>
    </Modal>
  );
}
