/**
 * Behaviour for the generated "Book a Pandit" pages (aw/puja-pages.js):
 *   - the "Without / With samagri" toggle, which swaps every package price and
 *     carries the choice into each Book link;
 *   - the hub's search box and category filter;
 *   - the "How it works" scroll story, which switches the phone screen step by step.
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

wireSamagri();
wireHubFilter();
wireStory();
