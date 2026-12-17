/**
 * Behaviour for the generated "Book a Pandit" pages (aw/puja-pages.js):
 *   - the "With / Without samagri" choice in the booking box, carried into every
 *     Book link on the page;
 *   - every Book link opens the booking popup (aw/puja-booking.js) over the page,
 *     as on 99pandit.com. A modified click (new tab) and a page without this
 *     script still go to book-puja.html, which shows the same form inline;
 *   - the hub's search box and category filter;
 *   - the "How it works" scroll story, which switches the phone screen step by step.
 */

// The hub search forgives spelling the same way the app's does ("satyanarayn pooja",
// "grah pravesh", "house warming"). aw/puja-search.js is a byte-for-byte copy of the
// app's src/screens/Puja/pujaSearch.js: copy it again after changing that file.
import { searchPujas } from './puja-search.js?v=135';
import { T } from './i18n.js?v=135';

function wireSamagri() {
  const btns = [...document.querySelectorAll('[data-pj-samagri]')];
  if (!btns.length) return;
  const set = (mode) => {
    btns.forEach((b) => {
      const on = b.dataset.pjSamagri === mode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    });
    document.querySelectorAll('[data-pj-book]').forEach((a) => {
      const url = new URL(a.getAttribute('href'), location.href);
      url.searchParams.set('samagri', mode);
      a.setAttribute('href', url.pathname.split('/').pop() + url.search);
    });
  };
  btns.forEach((b) => b.addEventListener('click', () => set(b.dataset.pjSamagri)));
}

function wireHubFilter() {
  const grid = document.querySelector('[data-pj-grid]');
  if (!grid) return;
  const input = document.querySelector('[data-pj-q]');
  const empty = document.querySelector('[data-pj-empty]');
  const filters = [...document.querySelectorAll('[data-pj-cat]')];
  // The page opens on the most common pujas only (owner, 2026-12-15: "only the most
  // common ones should come here"). A search or a category chip still reaches every
  // puja, and "See all" opens the whole list.
  const seeAll = document.querySelector('[data-pj-seeall]');
  let all = false;
  let cat = '';
  // Each card as the search sees it: its slug (from the link), its name and its words.
  const items = [...grid.querySelectorAll('.pj-card')].map((card) => ({
    card,
    slug: (card.getAttribute('href') || '').split('/').pop().replace(/(\.html)?([?#].*)?$/, ''),
    name: (card.querySelector('.pj-card-title')?.textContent || '').trim(),
    text: card.dataset.pjSearch || '',
    more: card.hasAttribute('data-pj-more'),
  }));
  const apply = () => {
    const q = (input?.value || '').trim();
    // Best match first: matches are ranked with CSS order, which leaves the DOM alone.
    const rank = new Map();
    if (q) searchPujas(items, q, (it) => `${it.name} ${it.text}`).forEach((it, i) => rank.set(it, i));
    let shown = 0;
    items.forEach((it) => {
      const ok = (!cat || it.card.dataset.pjCatkey === cat) && (!q || rank.has(it)) && (all || q || cat || !it.more);
      it.card.hidden = !ok;
      it.card.style.order = q && rank.has(it) ? String(rank.get(it)) : '';
      if (ok) shown++;
    });
    if (empty) empty.hidden = shown > 0;
    if (seeAll) {
      seeAll.hidden = !!(q || cat);
      seeAll.textContent = all ? T('Show popular pujas only') : T('See all {n} pujas', { n: seeAll.dataset.count });
    }
  };
  seeAll?.addEventListener('click', () => {
    all = !all;
    apply();
    if (!all) grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  input?.addEventListener('input', () => {
    // A search spans every category: narrowing to one while typing hides matches.
    if (input.value && cat) {
      cat = '';
      filters.forEach((f) => f.classList.toggle('is-on', f.dataset.pjCat === ''));
    }
    apply();
  });
  // Suggestions under the search box (owner, 2026-12-16): only once something is typed,
  // the 5 best matches (fewer if fewer match), each opening that puja's page. The list
  // further down still filters too. Same forgiving search as the list.
  const form = input?.closest('form');
  let box = null, picks = [], at = -1;
  if (form) {
    box = document.createElement('div');
    box.className = 'pj-suggest';
    box.id = 'pj-suggest';
    box.setAttribute('role', 'listbox');
    box.hidden = true;
    form.appendChild(box);
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-controls', 'pj-suggest');
    input.setAttribute('aria-autocomplete', 'list');
  }
  const close = () => { if (box) { box.hidden = true; at = -1; input.setAttribute('aria-expanded', 'false'); } };
  const mark = (i) => {
    at = i;
    [...box.children].forEach((el, k) => el.classList.toggle('is-on', k === i));
  };
  const suggest = () => {
    if (!box) return;
    const q = input.value.trim();
    if (!q) { close(); return; }
    picks = searchPujas(items, q, (it) => `${it.name} ${it.text}`).slice(0, 5);
    box.innerHTML = '';
    if (!picks.length) {
      const none = document.createElement('div');
      none.className = 'pj-suggest-none';
      none.textContent = T('No puja matches that search.');
      box.appendChild(none);
    }
    picks.forEach((it, i) => {
      const a = document.createElement('a');
      a.className = 'pj-suggest-item';
      a.href = it.card.getAttribute('href');
      a.setAttribute('role', 'option');
      const img = it.card.querySelector('.pj-card-photo img');
      if (img) {
        const t = document.createElement('img');
        t.src = img.getAttribute('src');
        t.alt = '';
        t.width = 44; t.height = 44;
        a.appendChild(t);
      }
      const txt = document.createElement('span');
      const nm = document.createElement('b');
      nm.textContent = it.name;
      const cat = document.createElement('small');
      cat.textContent = (it.card.querySelector('.pj-card-cat')?.textContent || '').trim();
      txt.append(nm, cat);
      a.appendChild(txt);
      a.addEventListener('mousemove', () => mark(i));
      box.appendChild(a);
    });
    at = -1;
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  input?.addEventListener('input', suggest);
  input?.addEventListener('focus', suggest);
  input?.addEventListener('keydown', (e) => {
    if (!box || box.hidden || !picks.length) { if (e.key === 'Escape') close(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); mark((at + 1) % picks.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); mark(at <= 0 ? picks.length - 1 : at - 1); }
    else if (e.key === 'Escape') close();
  });
  document.addEventListener('pointerdown', (e) => { if (form && !form.contains(e.target)) close(); });
  // Enter / the phone keyboard's Go: the highlighted suggestion opens; otherwise it goes to
  // the list, which sits below the 3 steps and the cities and is far from the search box.
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (at >= 0 && picks[at]) { location.href = picks[at].card.href; return; }
    close();
    input.blur();
    grid.closest('.band')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  filters.forEach((f) => f.addEventListener('click', () => {
    cat = f.dataset.pjCat;
    filters.forEach((x) => x.classList.toggle('is-on', x === f));
    apply();
  }));
}

// "How it works" scroll story: as each step reaches the middle of the screen, it becomes
// the active one and the sticky phone switches to that step's screen (whose animation then
// plays from the start). On narrow screens each step has its own small phone, which plays
// when its step becomes active. Without this script the first step and screen are shown.
function wireStory() {
  const steps = [...document.querySelectorAll('.pj-story-step')];
  if (!steps.length || !('IntersectionObserver' in window)) return;
  const screens = [...document.querySelectorAll('.pj-phone .pj-screen')];
  const dots = [...document.querySelectorAll('.pj-phone-dots span')];
  const show = (n) => {
    steps.forEach((s, k) => s.classList.toggle('is-active', k === n));
    screens.forEach((s, k) => s.classList.toggle('is-on', k === n));
    dots.forEach((d, k) => d.classList.toggle('on', k === n));
  };
  // Restart a small phone's animation each time its step comes back into the middle.
  const replay = (step) => {
    step.classList.remove('is-active');
    void step.offsetWidth;
    step.classList.add('is-active');
  };
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      if (e.target.classList.contains('is-active')) replay(e.target);
      show(steps.indexOf(e.target));
    });
  }, { rootMargin: '-45% 0px -45% 0px' });
  steps.forEach((s) => io.observe(s));
}

// The hub's search box types out the most-booked pujas in its placeholder, one after
// another, then backspaces and moves on (owner, 2026-12-13). Five that pandit-booking
// sites list most often, all of them pages here. It pauses while the box is focused or
// has text, and with reduced motion the original placeholder simply stays.
// The row of three phones on a puja page: each phone replays its screen every few seconds,
// by itself, while the row is on screen (no scrolling needed). Re-adding is-on restarts the
// screen's CSS animations (aw.css). Still, with no replays, for reduced motion.
function wireStepRow() {
  const rows = [...document.querySelectorAll('.pj-steprow')];
  if (!rows.length) return;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const narrow = window.matchMedia?.('(max-width: 900px)');
  const CYCLE = 6000;
  const replay = (sc) => { sc.classList.remove('is-on'); void sc.offsetWidth; sc.classList.add('is-on'); };
  rows.forEach((row) => {
    const items = [...row.querySelectorAll('.pj-steprow-item')];
    const screens = items.map((it) => it.querySelector('.pj-screen'));
    let timer = null, at = 0, visible = false;
    // Phone: one step at a time, in turn. Desktop: all three replay together.
    const show = (n) => {
      at = n;
      items.forEach((it, k) => it.classList.toggle('is-active', k === n));
      // restart the filling bar on the active step button
      const bar = items[n].querySelector('.pj-steprow-bar');
      if (bar) { bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; }
      if (screens[n]) replay(screens[n]);
    };
    const tick = () => {
      if (narrow?.matches) show((at + 1) % items.length);
      else screens.forEach((sc) => sc && replay(sc));
    };
    const start = () => {
      if (timer || still) return;
      if (narrow?.matches) show(at); else screens.forEach((sc) => sc && replay(sc));
      timer = setInterval(tick, CYCLE);
    };
    const stop = () => { clearInterval(timer); timer = null; };
    items.forEach((it, k) => it.querySelector('.pj-steprow-head')?.addEventListener('click', () => {
      if (!narrow?.matches) return;
      stop(); show(k); if (visible && !still) timer = setInterval(tick, CYCLE);
    }));
    if (still || !('IntersectionObserver' in window)) { if (!still) start(); return; }
    new IntersectionObserver((es) => es.forEach((e) => { visible = e.isIntersecting; visible ? start() : stop(); }), { threshold: 0.15 }).observe(row);
  });
}

const TYPED_PUJAS = {
  en: { prefix: 'Search ', names: ['Satyanarayan Puja', 'Griha Pravesh Puja', 'Rudrabhishek Puja', 'Lakshmi Puja', 'Vastu Shanti Puja'] },
  hi: { prefix: 'खोजें: ', names: ['सत्यनारायण पूजा', 'गृह प्रवेश पूजा', 'रुद्राभिषेक पूजा', 'लक्ष्मी पूजा', 'वास्तु शांति पूजा'] },
};

function wireTypingPlaceholder() {
  const input = document.querySelector('[data-pj-q]');
  if (!input || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const { prefix, names } = TYPED_PUJAS[document.documentElement.lang === 'hi' ? 'hi' : 'en'];
  const original = input.getAttribute('placeholder');
  // Split by grapheme so a Devanagari letter and its vowel sign appear together.
  const chars = (t) => (window.Intl?.Segmenter ? [...new Intl.Segmenter('hi', { granularity: 'grapheme' }).segment(t)].map((x) => x.segment) : [...t]);
  let word = 0, shown = 0, deleting = false, timer = null;
  const paused = () => document.activeElement === input || input.value !== '';
  const tick = () => {
    if (paused()) { input.setAttribute('placeholder', original); timer = null; return; }
    const letters = chars(names[word]);
    shown += deleting ? -1 : 1;
    input.setAttribute('placeholder', prefix + letters.slice(0, shown).join('') + '|');
    let wait = deleting ? 45 : 95;
    if (!deleting && shown >= letters.length) { deleting = true; wait = 1600; }
    else if (deleting && shown <= 0) { deleting = false; word = (word + 1) % names.length; wait = 400; }
    timer = setTimeout(tick, wait);
  };
  const start = () => { if (!timer && !paused()) timer = setTimeout(tick, 300); };
  input.addEventListener('focus', () => { clearTimeout(timer); timer = null; input.setAttribute('placeholder', original); });
  input.addEventListener('blur', start);
  input.addEventListener('input', () => { if (!input.value) start(); });
  start();
}

// Any link to book-puja.html opens the popup with the choices that link carries.
// The booking code (and its Hindi) loads on the first tap, not with the page.
function wireBookPopup() {
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const url = new URL(a.getAttribute('href'), location.href);
    if (!/(^|\/)book-puja(\.html)?$/.test(url.pathname)) return;
    e.preventDefault();
    const v = new URL(import.meta.url).search;
    import(`./puja-booking.js${v}`)
      .then((m) => m.openPujaBooking(m.intentFromUrl(url.search)))
      .catch(() => { location.href = url.href; });
  });
}

// The hero fills the rest of the first screen (aw.css .pj-header); how far down it starts
// depends on the menu bar's height on this screen, so measure it rather than guess.
function fitHero() {
  const hero = document.querySelector('.pj-header');
  if (!hero) return;
  const set = () => { const nav = document.getElementById('site-nav'); hero.style.setProperty('--pj-nav-h', `${nav ? Math.round(nav.getBoundingClientRect().height) : 0}px`); hero.style.setProperty('--pj-hero-top', `${Math.round(hero.getBoundingClientRect().top + window.scrollY)}px`); };
  set();
  window.addEventListener('resize', set, { passive: true });
}

// Ratings on a puja page: real reviews from completed bookings only (backend
// src/pujaFeedback.js). The block stays hidden when there are none, or if the request fails.
function wireReviews() {
  const box = document.querySelector('[data-pj-reviews]');
  if (!box) return;
  const v = new URL(import.meta.url).search;
  const hi = document.documentElement.lang === 'hi';
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const stars = (n) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
  import(`./config.js${v}`).then(({ BACKEND_URL }) => fetch(`${BACKEND_URL}/api/puja/reviews?puja=${encodeURIComponent(box.dataset.pjReviews)}`))
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (!d || !d.count) return;
      box.querySelector('[data-pj-reviews-sum]').innerHTML = `<span class="pj-stars">${stars(Math.round(d.average))}</span> <b>${d.average.toFixed(1)}</b> ${hi ? `· ${d.count} समीक्षाएँ` : `· ${d.count} review${d.count === 1 ? '' : 's'}`}`;
      box.querySelector('[data-pj-reviews-list]').innerHTML = d.reviews.map((r) => `<figure class="pj-review aw-card">
        <div class="pj-stars" aria-label="${r.rating} / 5">${stars(r.rating)}</div>
        ${r.comment ? `<blockquote>${esc(r.comment)}</blockquote>` : ''}
        <figcaption>${esc(r.name || (hi ? 'एक ग्राहक' : 'A customer'))}${r.city ? `, ${esc(r.city)}` : ''} · ${new Date(r.date).toLocaleDateString(hi ? 'hi-IN' : 'en-IN', { month: 'short', year: 'numeric' })}</figcaption>
      </figure>`).join('');
      box.hidden = false;
    })
    .catch(() => {});
}

// The photo strip on a puja page (aw/puja-pages.js pujaGallery): arrows, count and dots
// follow the swipe; the arrows step one photo.
function wireGallery() {
  document.querySelectorAll('[data-pj-gallery]').forEach((g) => {
    const track = g.querySelector('[data-pj-gallery-track]');
    const slides = [...track.children];
    const n = g.querySelector('[data-pj-gallery-n]');
    const dots = [...(g.parentElement.querySelector('.pj-gallery-dots') || g).children].filter((d) => d.tagName === 'SPAN');
    const prev = g.querySelector('[data-pj-gallery-step="-1"]');
    const next = g.querySelector('[data-pj-gallery-step="1"]');
    let at = 0;
    const show = () => {
      const left = track.scrollLeft;
      let best = 0;
      slides.forEach((s, i) => { if (Math.abs(s.offsetLeft - track.offsetLeft - left) < Math.abs(slides[best].offsetLeft - track.offsetLeft - left)) best = i; });
      at = best;
      if (n) n.textContent = String(at + 1);
      dots.forEach((d, i) => d.classList.toggle('is-on', i === at));
      if (prev) prev.disabled = at === 0;
      if (next) next.disabled = at === slides.length - 1;
    };
    const go = (i) => {
      const s = slides[Math.max(0, Math.min(slides.length - 1, i))];
      track.scrollTo({ left: s.offsetLeft - track.offsetLeft, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };
    let t;
    track.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(show, 60); }, { passive: true });
    g.querySelectorAll('[data-pj-gallery-step]').forEach((b) => b.addEventListener('click', () => go(at + Number(b.dataset.pjGalleryStep))));
    track.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(at + 1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(at - 1); }
    });
    dots.forEach((d, i) => d.addEventListener('click', () => go(i)));
    // Drag to swipe with a mouse or trackpad (owner, 2026-12-16: "I want to swipe the image").
    // A finger already scrolls the track natively, so only a mouse pointer is handled here.
    // While dragging, snapping is off so the photo follows the hand; on release it settles on
    // the next or previous photo once the drag passed 40px, otherwise back where it was.
    track.querySelectorAll('img').forEach((im) => { im.draggable = false; });
    let drag = null;
    track.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      drag = { x: e.clientX, left: track.scrollLeft, from: at, moved: false };
      track.style.scrollSnapType = 'none';
      track.style.scrollBehavior = 'auto';
      try { track.setPointerCapture(e.pointerId); } catch (_) { /* no live pointer */ }
    });
    track.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 4) { drag.moved = true; track.classList.add('is-dragging'); }
      track.scrollLeft = drag.left - dx;
    });
    const end = (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const from = drag.from;
      drag = null;
      track.classList.remove('is-dragging');
      track.style.scrollBehavior = '';
      go(Math.abs(dx) > 40 ? from + (dx < 0 ? 1 : -1) : from);
      setTimeout(() => { track.style.scrollSnapType = ''; }, 450);
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
  });
}

fitHero();
wireGallery();
wireReviews();
wireSamagri();
wireBookPopup();
wireHubFilter();
wireTypingPlaceholder();
wireStory();
wireStepRow();
