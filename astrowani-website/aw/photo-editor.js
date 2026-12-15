// A small photo editor for the Join as a Pandit form (owner, 2026-12-16): crop is a must,
// plus zoom, rotate and mirror. The photo shows as a circle everywhere, so the crop is a
// square with the circle drawn over it: what is inside the circle is what families see.
// Drag (mouse or finger) moves the photo, the slider, the mouse wheel or two fingers zoom.
// Everything happens on this device; the result is one square JPEG.
import { T } from './i18n.js?v=126';

const OUT = 800; // pixels on each side of the saved photo
const MAX_SRC = 2400; // a bigger original is scaled down first, to keep phones fast
const MAX_ZOOM = 4;

// Load a File, a Blob or a URL into a canvas we can draw from. A URL from our storage is
// fetched with CORS so the canvas can still be exported.
export async function loadSource(src) {
  const url = typeof src === 'string' ? src : URL.createObjectURL(src);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      if (typeof src === 'string') i.crossOrigin = 'anonymous';
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const k = Math.min(1, MAX_SRC / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    c.getContext('2d').getImageData(0, 0, 1, 1); // throws now, not at save, if the image is not exportable
    return c;
  } finally {
    if (typeof src !== 'string') URL.revokeObjectURL(url);
  }
}

// Opens the editor over the page. Resolves with a JPEG data URL, or null if cancelled.
export function editPhoto(source) {
  return new Promise((resolve) => {
    const st = { rot: 0, flip: false, zoom: 1, x: 0, y: 0 };
    const wrap = document.createElement('div');
    wrap.className = 'pjj-ed';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', T('Edit your photo'));
    wrap.innerHTML = `
      <div class="pjj-ed-box">
        <h3 class="pjj-ed-title">${T('Edit your photo')}</h3>
        <p class="pjj-ed-hint">${T('Drag to move. Zoom so your face fits inside the circle.')}</p>
        <div class="pjj-ed-stage"><canvas class="pjj-ed-canvas"></canvas><div class="pjj-ed-ring" aria-hidden="true"></div></div>
        <label class="pjj-ed-zoom"><span>${T('Zoom')}</span>
          <input type="range" min="1" max="${MAX_ZOOM}" step="0.01" value="1" data-ed="zoom"></label>
        <div class="pjj-ed-tools">
          <button type="button" class="pjj-ed-tool" data-ed="rotate">↻ ${T('Rotate')}</button>
          <button type="button" class="pjj-ed-tool" data-ed="mirror">⇋ ${T('Mirror')}</button>
          <button type="button" class="pjj-ed-tool" data-ed="reset">${T('Reset')}</button>
        </div>
        <div class="pjj-ed-actions">
          <button type="button" class="pjb-btn pjb-btn-ghost" data-ed="cancel">${T('Cancel')}</button>
          <button type="button" class="pjb-btn pjb-btn-gold" data-ed="done">${T('Use this photo')}</button>
        </div>
      </div>`;
    document.body.append(wrap);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const stage = wrap.querySelector('.pjj-ed-stage');
    const canvas = wrap.querySelector('.pjj-ed-canvas');
    const zoomIn = wrap.querySelector('[data-ed="zoom"]');
    let S = 300; // stage size in CSS pixels, measured below

    // The image's width and height after the quarter turns.
    const dims = () => (st.rot % 2 ? [source.height, source.width] : [source.width, source.height]);
    // The scale at which the image just covers the square, before the user's zoom.
    const cover = () => { const [w, h] = dims(); return S / Math.min(w, h); };
    // Keep the photo covering the whole square, so the crop never has empty corners.
    function clamp() {
      const [w, h] = dims();
      const k = cover() * st.zoom;
      const mx = Math.max(0, (w * k - S) / 2);
      const my = Math.max(0, (h * k - S) / 2);
      st.x = Math.min(mx, Math.max(-mx, st.x));
      st.y = Math.min(my, Math.max(-my, st.y));
    }
    function paint(ctx, size) {
      const f = size / S;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, size, size);
      ctx.save();
      ctx.translate(size / 2 + st.x * f, size / 2 + st.y * f);
      const k = cover() * st.zoom * f;
      ctx.scale(st.flip ? -k : k, k);
      ctx.rotate((st.rot * Math.PI) / 2);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, -source.width / 2, -source.height / 2);
      ctx.restore();
    }
    function draw() {
      clamp();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const px = Math.round(S * dpr);
      if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
      paint(canvas.getContext('2d'), px);
      zoomIn.value = String(st.zoom);
    }
    function measure() {
      S = Math.max(160, Math.round(stage.getBoundingClientRect().width)) || 300;
      draw();
    }
    function setZoom(z, cx = 0, cy = 0) {
      const nz = Math.min(MAX_ZOOM, Math.max(1, z));
      // Zoom about the given point (relative to the centre), so the spot under the
      // fingers or the cursor stays put.
      const r = nz / st.zoom;
      st.x = cx + (st.x - cx) * r;
      st.y = cy + (st.y - cy) * r;
      st.zoom = nz;
      draw();
    }

    // Dragging and pinching, with pointer events so mouse and touch share one path.
    const pts = new Map();
    let pinch = null;
    const rel = (e) => { const b = stage.getBoundingClientRect(); return [e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2]; };
    stage.addEventListener('pointerdown', (e) => {
      stage.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, rel(e));
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: st.zoom };
      }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const prev = pts.get(e.pointerId);
      const now = rel(e);
      pts.set(e.pointerId, now);
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        setZoom(pinch.z * (d / (pinch.d || 1)), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      } else if (pts.size === 1) {
        st.x += now[0] - prev[0];
        st.y += now[1] - prev[1];
        draw();
      }
    });
    const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [cx, cy] = rel(e);
      setZoom(st.zoom * Math.exp(-e.deltaY * 0.0015), cx, cy);
    }, { passive: false });
    zoomIn.addEventListener('input', () => setZoom(Number(zoomIn.value)));

    function close(result) {
      window.removeEventListener('resize', measure);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      wrap.remove();
      resolve(result);
    }
    function onKey(e) { if (e.key === 'Escape') close(null); }
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', measure);
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) return close(null);
      const act = e.target.closest('[data-ed]')?.dataset.ed;
      if (act === 'rotate') { st.rot = (st.rot + 1) % 4; st.x = 0; st.y = 0; draw(); }
      else if (act === 'mirror') { st.flip = !st.flip; st.x = -st.x; draw(); }
      else if (act === 'reset') { Object.assign(st, { rot: 0, flip: false, zoom: 1, x: 0, y: 0 }); draw(); }
      else if (act === 'cancel') close(null);
      else if (act === 'done') {
        const out = document.createElement('canvas');
        out.width = OUT;
        out.height = OUT;
        paint(out.getContext('2d'), OUT);
        close(out.toDataURL('image/jpeg', 0.88));
      }
    });
    requestAnimationFrame(measure);
    measure();
    wrap.querySelector('[data-ed="done"]').focus();
  });
}
