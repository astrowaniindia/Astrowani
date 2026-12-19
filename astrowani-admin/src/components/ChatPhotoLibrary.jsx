import { useEffect, useState } from 'react';
import client from '../api/client';
import { TranscriptModal } from './ConsultationList';
import PhotoViewer from './PhotoViewer';

// ─────────────────────────────────────────────────────────────────────────────
// Every photo sent in a consultation chat, newest first, as a grid.
//
// Tapping a photo opens it in a full-screen viewer (zoom, drag, next/previous).
// Going to the conversation is a separate choice: the viewer's "Go to this chat"
// button opens the transcript popup the Sessions list uses. Closing that
// transcript returns to the same photo.
//
// The grid shows a resized thumbnail from the server; only the viewer loads the
// original, so browsing does not pull hundreds of full photos.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE_SIZE = 48;
const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

export default function ChatPhotoLibrary() {
  const [page, setPage] = useState(1);
  const [state, setState] = useState({ loading: true, items: [], total: 0 });
  const [viewIndex, setViewIndex] = useState(null);   // photo open in the viewer
  const [openSession, setOpenSession] = useState(null); // chat opened from the viewer

  useEffect(() => {
    let dead = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    setViewIndex(null);
    client.get('/api/admin/chat-images', { params: { page, limit: PAGE_SIZE } })
      .then(({ data }) => { if (!dead) setState({ loading: false, items: data.items || [], total: data.total || 0 }); })
      .catch((e) => { if (!dead) setState({ loading: false, items: [], total: 0, error: e.response?.data?.message || e.message }); });
    return () => { dead = true; };
  }, [page]);

  const pages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));

  return (
    <div>
      <div className="card" style={{ padding: '14px 18px', marginBottom: 18, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <div style={{ fontWeight: 700 }}>🖼️ Photos sent in chats</div>
          <div className="muted" style={{ fontSize: 12.5 }}>
            {state.total.toLocaleString('en-IN')} photo{state.total === 1 ? '' : 's'}, newest first.
            Tap a photo to view and zoom it; from there you can go to its chat.
          </div>
        </div>
        <Pager page={page} pages={pages} setPage={setPage} disabled={state.loading} />
      </div>

      {state.error && <div style={{ color: 'var(--red, #c0392b)', marginBottom: 12 }}>{state.error}</div>}
      {state.loading && <div className="muted">Loading…</div>}
      {!state.loading && !state.error && state.items.length === 0 && (
        <div className="muted" style={{ textAlign: 'center', padding: 32 }}>No photos have been sent in chats yet.</div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 14 }}>
        {state.items.map((it, idx) => (
          <div key={it.id} className="card" style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <button
              type="button"
              onClick={() => setViewIndex(idx)}
              title="View photo"
              style={{ padding: 0, border: 0, background: 'var(--border-light)', cursor: 'zoom-in', aspectRatio: '1 / 1', display: 'block' }}
            >
              <img
                src={it.thumbUrl || it.imageUrl}
                alt={it.caption || 'Photo sent in a chat'}
                loading="lazy"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </button>
            <div style={{ padding: '8px 10px', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
              <div style={{ fontWeight: 700 }}>
                {it.senderName || 'Unknown'}{' '}
                <span className="muted" style={{ fontWeight: 400 }}>({it.from || '—'})</span>
              </div>
              {it.astrologer && (
                <div className="muted">🔮 {it.astrologer} · 👤 {it.customer}</div>
              )}
              <div className="muted">{fmt(it.at)}</div>
              {it.caption && <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>“{it.caption}”</div>}
            </div>
          </div>
        ))}
      </div>

      {pages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 18 }}>
          <Pager page={page} pages={pages} setPage={setPage} disabled={state.loading} />
        </div>
      )}

      {viewIndex !== null && !openSession && (
        <PhotoViewer
          items={state.items}
          index={viewIndex}
          setIndex={setViewIndex}
          onClose={() => setViewIndex(null)}
          onGoToChat={(it) => it.sessionId && setOpenSession(it.sessionId)}
        />
      )}

      {/* Closing the chat goes back to the photo it was opened from. */}
      {openSession && (
        <TranscriptModal sessionId={openSession} onClose={() => setOpenSession(null)} />
      )}
    </div>
  );
}

function Pager({ page, pages, setPage, disabled }) {
  return (
    <div className="btn-group" style={{ alignItems: 'center', gap: 8 }}>
      <button className="btn secondary sm" disabled={disabled || page <= 1} onClick={() => setPage((p) => p - 1)}>← Newer</button>
      <span className="muted" style={{ fontSize: 12.5 }}>Page {page} of {pages}</span>
      <button className="btn secondary sm" disabled={disabled || page >= pages} onClick={() => setPage((p) => p + 1)}>Older →</button>
    </div>
  );
}
