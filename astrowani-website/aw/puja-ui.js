/**
 * Behaviour for the generated "Book a Pandit" pages (aw/puja-pages.js):
 *   - the "Without / With samagri" toggle, which swaps every package price and
 *     carries the choice into each Book link;
 *   - the hub's search box and category filter.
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

wireSamagri();
wireHubFilter();
