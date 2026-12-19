import { useCallback, useEffect, useRef, useState } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// Full-screen viewer for one chat photo.
//
// Opening a photo only SHOWS it. Going to the conversation is a separate, explicit
// choice: the "Go to this chat" button in the top bar.
//
// Zoom: + / − buttons, the mouse wheel, double-click (fit ↔ 2.5x) or the + / − keys.
// When zoomed in, drag to move around. ← / → step through the photos on this page,
// Esc closes.
// ─────────────────────────────────────────────────────────────────────────────

const MIN = 1;
const MAX = 6;
const clamp = (n) => Math.min(MAX, Math.max(MIN, n));
const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

const barBtn = {
  background: 'rgba(255,255,255,0.12)', color: '#fff', border: '1px solid rgba(255,255,255,0.22)',
  borderRadius: 8, padding: '7px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
};

export default function PhotoViewer({ items, index, setIndex, onClose, onGoToChat }) {
  const item = items[index];
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [loaded, setLoaded] = useState(false);
  const stageRef = useRef(null);
  const drag = useRef(null);

  // A new photo starts at "fit", centred.
  useEffect(() => { setZoom(1); setPan({ x: 0, y: 0 }); setLoaded(false); }, [index]);

  const zoomTo = useCallback((next) => {
    const z = clamp(next);
    setZoom(z);
    if (z === 1) setPan({ x: 0, y: 0 });
  }, []);

  const hasPrev = index > 0;
  const hasNext = index < items.length - 1;

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && hasPrev) setIndex(index - 1);
      else if (e.key === 'ArrowRight' && hasNext) setIndex(index + 1);
      else if (e.key === '+' || e.key === '=') zoomTo(zoom + 0.5);
      else if (e.key === '-') zoomTo(zoom - 0.5);
      else if (e.key === '0') zoomTo(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, hasPrev, hasNext, zoom, onClose, setIndex, zoomTo]);

  // Wheel zoom. Registered by hand because React's onWheel is passive and cannot
  // stop the page behind from scrolling.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      setZoom((z) => {
        const n = clamp(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
        if (n === 1) setPan({ x: 0, y: 0 });
        return n;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Stop the page behind scrolling while the viewer is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  const onPointerDown = (e) => {
    if (zoom === 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
  };
  const onPointerMove = (e) => {
    if (!drag.current) return;
    setPan({ x: drag.current.px + (e.clientX - drag.current.x), y: drag.current.py + (e.clientY - drag.current.y) });
  };
  const onPointerUp = () => { drag.current = null; };

  if (!item) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Photo viewer"
      style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(10,6,5,0.94)', display: 'flex', flexDirection: 'column' }}
    >
      {/* Top bar: who/when on the left, actions on the right. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 16px', color: '#fff', flexWrap: 'wrap', borderBottom: '1px solid rgba(255,255,255,0.12)' }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <div style={{ fontWeight: 700, fontSize: 14 }}>
            {item.senderName || 'Unknown'}{item.from ? <span style={{ opacity: 0.7, fontWeight: 400 }}> ({item.from})</span> : null}
          </div>
          <div style={{ fontSize: 12, opacity: 0.75 }}>
            {item.astrologer ? `🔮 ${item.astrologer} · 👤 ${item.customer} · ` : ''}{fmt(item.at)} · {index + 1} of {items.length}
          </div>
        </div>

        <button
          type="button"
          style={{ ...barBtn, background: '#c9a14a', color: '#2b1208', border: '1px solid #c9a14a' }}
          disabled={!item.sessionId}
          title={item.sessionId ? 'Open the chat history where this photo was sent' : 'No chat recorded for this photo'}
          onClick={() => onGoToChat(item)}
        >
          💬 Go to this chat
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" style={barBtn} onClick={() => zoomTo(zoom - 0.5)} disabled={zoom <= MIN} aria-label="Zoom out">−</button>
          <button type="button" style={{ ...barBtn, minWidth: 64 }} onClick={() => zoomTo(1)} title="Fit to screen">{Math.round(zoom * 100)}%</button>
          <button type="button" style={barBtn} onClick={() => zoomTo(zoom + 0.5)} disabled={zoom >= MAX} aria-label="Zoom in">+</button>
        </div>

        <a href={item.imageUrl} target="_blank" rel="noreferrer" style={{ ...barBtn, textDecoration: 'none' }}>Open original</a>
        <button type="button" style={barBtn} onClick={onClose} aria-label="Close">✕</button>
      </div>

      {/* The photo. */}
      <div
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => zoomTo(zoom > 1 ? 1 : 2.5)}
        style={{ flex: 1, position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: zoom > 1 ? (drag.current ? 'grabbing' : 'grab') : 'zoom-in', touchAction: 'none', userSelect: 'none' }}
      >
        {!loaded && <div style={{ position: 'absolute', color: '#fff', opacity: 0.7, fontSize: 13 }}>Loading photo…</div>}
        <img
          src={item.imageUrl}
          alt={item.caption || 'Photo sent in a chat'}
          draggable={false}
          onLoad={() => setLoaded(true)}
          style={{
            maxWidth: '92%', maxHeight: '92%', objectFit: 'contain',
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transition: drag.current ? 'none' : 'transform 0.12s ease-out',
            opacity: loaded ? 1 : 0,
          }}
        />

        {hasPrev && (
          <button type="button" aria-label="Previous photo" onClick={(e) => { e.stopPropagation(); setIndex(index - 1); }}
            onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
            style={{ ...barBtn, position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', fontSize: 20, padding: '10px 14px' }}>‹</button>
        )}
        {hasNext && (
          <button type="button" aria-label="Next photo" onClick={(e) => { e.stopPropagation(); setIndex(index + 1); }}
            onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
            style={{ ...barBtn, position: 'absolute', right: 14, top: '50%', transform: 'translateY(-50%)', fontSize: 20, padding: '10px 14px' }}>›</button>
        )}
      </div>

      {item.caption && (
        <div style={{ color: '#fff', textAlign: 'center', padding: '8px 16px 14px', fontSize: 13.5, whiteSpace: 'pre-wrap' }}>“{item.caption}”</div>
      )}
      <div style={{ color: '#fff', opacity: 0.5, textAlign: 'center', fontSize: 11.5, paddingBottom: 10 }}>
        Scroll or double-click to zoom · drag to move · ← → next photo · Esc to close
      </div>
    </div>
  );
}
