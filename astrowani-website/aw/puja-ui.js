/**
 * Behaviour for the generated "Book a Pandit" pages (aw/puja-pages.js):
 *   - the "Without / With samagri" toggle, which swaps every package price and
 *     carries the choice into each Book link;
 *   - the hub's search box and category filter;
 *   - the "How it works" walkthrough, which lights the four steps up in turn.
 * Everything works without it: prices default to "without samagri" and every
 * card is a plain link.
 */

function wireSamagri() {
  const btns = [...document.querySelectorAll('[data-pj-samagri]')];
  if (!btns.length) return;
  const set = (mode) => {
    btns.forEach((b) => {
      const on = b.dataset.pjSamagri === mode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    });
    document.querySelectorAll('[data-pj-price]').forEach((el) => {
      el.textContent = mode === 'with' ? el.dataset.with : el.dataset.without;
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
  let cat = '';
  const apply = () => {
    const q = (input?.value || '').trim().toLowerCase();
    let shown = 0;
    grid.querySelectorAll('.pj-card').forEach((card) => {
      const ok = (!cat || card.dataset.pjCatkey === cat) && (!q || card.dataset.pjSearch.includes(q));
      card.hidden = !ok;
      if (ok) shown++;
    });
    if (empty) empty.hidden = shown > 0;
  };
  input?.addEventListener('input', () => {
    // A search spans every category: narrowing to one while typing hides matches.
    if (input.value && cat) {
      cat = '';
      filters.forEach((f) => f.classList.toggle('is-on', f.dataset.pjCat === ''));
    }
    apply();
  });
  filters.forEach((f) => f.addEventListener('click', () => {
    cat = f.dataset.pjCat;
    filters.forEach((x) => x.classList.toggle('is-on', x === f));
    apply();
  }));
}

// "How it works" walkthrough: a gold line runs along the track and lights each step's card
// in turn (choose, request, puja, pay), looping while the section is on screen. Hovering
// or focusing a card shows that step. With reduced motion asked for, nothing moves and
// every card stays as it is.
function wireStepWalkthrough() {
  const wrap = document.querySelector('.pj-steps');
  const track = document.querySelector('.pj-walk');
  const cards = wrap ? [...wrap.querySelectorAll('.pj-step-card')] : [];
  if (!track || cards.length < 2) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const dots = [...track.querySelectorAll('.pj-walk-step')];
  const fill = track.querySelector('.pj-walk-fill');
  const STEP_MS = 2600;
  let i = 0;
  let timer = null;
  let visible = false;
  let held = false;
  const show = (n) => {
    i = n;
    cards.forEach((c, k) => c.classList.toggle('is-active', k === n));
    dots.forEach((d, k) => {
      d.classList.toggle('is-done', k <= n);
      d.classList.toggle('is-current', k === n);
    });
    if (fill) fill.style.width = `${(n / (cards.length - 1)) * 100}%`;
  };
  const stop = () => { clearInterval(timer); timer = null; };
  const start = () => {
    if (timer || held || !visible) return;
    timer = setInterval(() => show((i + 1) % cards.length), STEP_MS);
  };
  wrap.classList.add('is-animated');
  show(0);
  cards.forEach((c, k) => {
    const hold = () => { held = true; stop(); show(k); };
    const release = () => { held = false; start(); };
    c.addEventListener('mouseenter', hold);
    c.addEventListener('mouseleave', release);
    c.addEventListener('focusin', hold);
    c.addEventListener('focusout', release);
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting);
      if (visible) { show(0); start(); } else stop();
    }, { threshold: 0.35 }).observe(wrap);
  } else {
    visible = true;
    start();
  }
}

wireSamagri();
wireHubFilter();
wireStepWalkthrough();
