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

// Any link to book-puja.html opens the popup with the choices that link carries.
// The booking code (and its Hindi) loads on the first tap, not with the page.
function wireBookPopup() {
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const url = new URL(a.getAttribute('href'), location.href);
    if (!/(^|\/)book-puja\.html$/.test(url.pathname)) return;
    e.preventDefault();
    const v = new URL(import.meta.url).search;
    import(`./puja-booking.js${v}`)
      .then((m) => m.openPujaBooking(m.intentFromUrl(url.search)))
      .catch(() => { location.href = url.href; });
  });
}

wireSamagri();
wireBookPopup();
wireHubFilter();
wireStory();
