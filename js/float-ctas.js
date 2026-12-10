/*
  "How it's made" — hero circle + floating pill handoff (Home only;
  frozen 2026-10-07, Nilesh). See css/float-ctas.css and css/home.css.

  - In the hero: #madeDock, a kadhai circle in the CTA row, left of
    "Shop now". A normal in-flow element: it scrolls away with the hero.
    Its diameter is the pill's height (--cta-h, measured here).
  - Once the hero has scrolled fully out of view, the separate fixed pill
    #madeFab (icon + "How it's made", sized to the hero "Shop now" pill)
    fades in at bottom right with a SLIDE px upward slide over SHOW
    seconds. Scrolling back into the hero reverses it. It never moves
    horizontally.
  - Hidden while any part of the footer (.site-footer) is in view.
  - Reduced motion: shown/hidden instantly.

  Drawer
  - Opened from either button. Closes via the close button, a tap on the
    scrim, or Esc. Focus moves into the drawer on open, Tab/Shift+Tab are
    trapped inside it, and focus returns to the opener on close.
*/

function initFloatCtas() {
  const fab = document.getElementById('madeFab');
  const dock = document.getElementById('madeDock');
  const drawer = document.getElementById('madeDrawer');
  if (!fab || !dock || !drawer) return;

  const row = dock.closest('.hero__actions');
  const heroPill = row.querySelector('.hero__cta .btn__face');
  // Jar hero (2026-12-06): the hero is now several screens tall, so the
  // handoff watches .hero__handoff (the copy's fade distance) instead.
  const hero = document.querySelector('[data-made-handoff]') || document.querySelector('.hero');
  const panel = drawer.querySelector('.made-drawer__panel');
  const scrim = document.getElementById('madeScrim');
  const closeBtn = document.getElementById('madeClose');
  const footer = document.querySelector('.site-footer');

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SHOW = 0.5;   // seconds
  const SLIDE = 20;   // px of upward slide on the way in (down on the way out)

  let pastHero = false;
  let footerInView = false;
  let shown = false;
  // 2026-12-10: the jar's end buttons ("Shop now" + "How it's made") replace
  // the pill once the jar has landed, and a chapter card sits where the
  // pill would float during each hold — the pill steps aside for both.
  let jarLanded = false;
  let jarHold = false;
  let endInView = false; // landed only matters while the end buttons are on screen
  const endBtn = document.getElementById('madeEnd');
  const endRow = endBtn && endBtn.closest('.ckc-jar__end');

  /* ---- sizes: circle = pill height; floating pill = hero pill ---- */
  let lastSize = '';
  function measure() {
    const r = heroPill.getBoundingClientRect(); // sub-pixel exact, not rounded
    const size = r.width + 'x' + r.height;
    if (size === lastSize) return;
    lastSize = size;
    row.style.setProperty('--cta-h', r.height + 'px');
    fab.style.setProperty('--made-w', r.width + 'px');
    fab.style.setProperty('--made-h', r.height + 'px');
  }

  /* ---- show / hide: opacity + vertical slide only ---- */
  gsap.set(fab, { autoAlpha: 0, y: SLIDE });
  function sync() {
    const want = pastHero && !footerInView && !(jarLanded && endInView) && !jarHold;
    if (want === shown) return;
    shown = want;
    if (shown) updateTheme();
    const to = shown ? { autoAlpha: 1, y: 0 } : { autoAlpha: 0, y: SLIDE };
    if (reduced) gsap.set(fab, to);
    else gsap.to(fab, { ...to, duration: SHOW, ease: shown ? 'power3.out' : 'power2.in', overwrite: 'auto' });
  }

  // IntersectionObserver rather than ScrollTrigger positions: it tracks the
  // sections themselves, so later layout shifts can't skew the triggers.
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.target === hero) {
        pastHero = !entry.isIntersecting && entry.boundingClientRect.bottom <= 0;
      } else if (entry.target === endRow) {
        endInView = entry.isIntersecting;
      } else if (entry.target === footer) {
        footerInView = entry.isIntersecting;
      }
    });
    sync();
  }, { threshold: 0 });
  document.addEventListener('ckc:jar-landed', () => { jarLanded = true; sync(); });
  document.addEventListener('ckc:jar-reverse', () => { jarLanded = false; sync(); });
  document.addEventListener('ckc:jar-hold', (e) => { jarHold = !!(e.detail && e.detail.frame); sync(); });
  measure();
  if (hero) io.observe(hero);
  if (footer) io.observe(footer);
  if (endRow) io.observe(endRow);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);

  /* ---- ground under the floating pill (focus-ring colour only) ---- */
  const grounds = Array.from(document.querySelectorAll('[data-header-theme]'));
  function updateTheme() {
    const r = fab.getBoundingClientRect();
    const y = r.top + r.height / 2;
    let theme = 'light';
    for (const s of grounds) {
      const b = s.getBoundingClientRect();
      if (y >= b.top && y < b.bottom) { theme = s.dataset.headerTheme; }
    }
    fab.classList.toggle('is-on-dark', theme === 'dark');
  }
  let queued = false;
  function onScrollOrResize() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      measure(); // the hero pill's width follows the viewport on phones
      updateTheme();
    });
  }
  window.addEventListener('scroll', onScrollOrResize, { passive: true });
  window.addEventListener('resize', onScrollOrResize);

  /* ---- drawer ---- */
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  let lastFocus = null;

  function isOpen() { return drawer.classList.contains('is-open'); }

  function setOpen(open) {
    if (open === isOpen()) return;
    drawer.classList.toggle('is-open', open);
    drawer.setAttribute('aria-hidden', String(!open));
    drawer.inert = !open; // closed drawer is unreachable by keyboard / screen readers
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) {
      lastFocus = document.activeElement;
      closeBtn.focus({ preventScroll: true });
    } else {
      const fallback = shown ? fab : dock;
      (lastFocus && document.contains(lastFocus) ? lastFocus : fallback).focus({ preventScroll: true });
      lastFocus = null;
    }
  }

  // 2026-12-10: the pill, the hero circle and the jar's end button are now
  // links to how-it-is-made.html, so nothing opens the drawer any more. The
  // drawer code below is kept, dormant, until the drawer is removed for good.
  scrim.addEventListener('click', () => setOpen(false));
  closeBtn.addEventListener('click', () => setOpen(false));

  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.from(panel.querySelectorAll(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (!panel.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

document.addEventListener('DOMContentLoaded', initFloatCtas);
