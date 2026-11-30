/**
 * Keep the field you're typing in on screen, especially on phones where the on-screen keyboard
 * covers the bottom of the page.
 *
 * 1. Viewport tracking: while the visual viewport is smaller than the layout viewport (the iOS
 *    Safari keyboard, which doesn't resize the page), `--app-height` / `--vv-top` on <html> carry
 *    its height and offset so the app shell, dialogs and full-screen sheets fit above the keyboard.
 *    Android Chrome resizes the page itself (`interactive-widget=resizes-content`), and `100dvh`
 *    covers that, so the variables are removed there and on desktop.
 * 2. On focus of a text field (and as you type), once the keyboard has settled, scroll the field
 *    into view inside its scroll containers — but only if it is actually hidden, so desktop never
 *    jumps.
 */

const FIELD =
  'textarea, select, [contenteditable]:not([contenteditable="false"]), input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=range]):not([type=color]):not([type=file]):not([type=hidden]):not([type=image])';

/** Space kept between the field and the edge of what's visible. */
const MARGIN = 8;

function isField(el: EventTarget | null): el is HTMLElement {
  return el instanceof HTMLElement && el.matches(FIELD);
}

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The part of the layout viewport the user can see, in client (getBoundingClientRect) coordinates. */
function visibleRect() {
  const vv = window.visualViewport;
  const top = vv ? vv.offsetTop : 0;
  const left = vv ? vv.offsetLeft : 0;
  const height = vv ? vv.height : window.innerHeight;
  const width = vv ? vv.width : window.innerWidth;
  return { top, left, bottom: top + height, right: left + width };
}

/** The visible area for `el`: the viewport, clipped by every scrolling/clipping ancestor. */
function clipFor(el: HTMLElement) {
  const r = visibleRect();
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowY === 'visible' && s.overflowX === 'visible') continue;
    const b = p.getBoundingClientRect();
    r.top = Math.max(r.top, b.top);
    r.bottom = Math.min(r.bottom, b.bottom);
    r.left = Math.max(r.left, b.left);
    r.right = Math.min(r.right, b.right);
    if (s.position === 'fixed') break;
  }
  return r;
}

/** 'ok' when fully visible (or, for a field taller than the view, mostly visible); else how it's hidden. */
export function fieldVisibility(el: HTMLElement): 'ok' | 'below' | 'above' {
  const b = el.getBoundingClientRect();
  if (!b.width && !b.height) return 'ok'; // not rendered
  const v = clipFor(el);
  const room = v.bottom - v.top - MARGIN * 2;
  if (b.height > room) {
    // Taller than the view (a long textarea): fine as long as a good part of it shows.
    const need = Math.min(48, room);
    if (b.top > v.bottom - need) return 'below';
    if (b.bottom < v.top + need) return 'above';
    return 'ok';
  }
  if (b.bottom > v.bottom - MARGIN) return 'below';
  if (b.top < v.top + MARGIN) return 'above';
  return 'ok';
}

let baseHeight = 0;
/** The on-screen keyboard (or similar) is probably open: the viewport shrank noticeably. */
function keyboardLikelyOpen() {
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  return baseHeight > 0 && h < baseHeight - 120;
}

function reveal(el: HTMLElement, force = false) {
  if (!el.isConnected || document.activeElement !== el) return;
  const where = fieldVisibility(el);
  if (where === 'ok') return;
  if (!force && !keyboardLikelyOpen() && where === 'above') return;
  // Hidden behind the keyboard: centre it so the lines around it show too.
  const block: ScrollLogicalPosition = where === 'below' && keyboardLikelyOpen() ? 'center' : 'nearest';
  el.scrollIntoView({ block, inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
}

/** The nearest ancestor that scrolls vertically. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/**
 * Rich-text editors (canvases): the field itself can be taller than the screen, so follow the
 * caret rather than the box — nudge the scroll container until the caret line shows.
 */
function revealCaret(el: HTMLElement) {
  if (!el.isContentEditable || document.activeElement !== el) return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !el.contains(sel.focusNode)) return;
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(false);
  let c = range.getBoundingClientRect();
  if (!c.height && sel.focusNode instanceof HTMLElement) c = sel.focusNode.getBoundingClientRect();
  if (!c.height) return;
  const v = clipFor(el);
  const sp = scrollParent(el);
  const scroller = sp ?? document.scrollingElement;
  if (!scroller) return;
  const pad = 24;
  let dy = 0;
  if (c.bottom > v.bottom - pad) dy = c.bottom - (v.bottom - pad);
  else if (c.top < v.top + pad) dy = c.top - (v.top + pad);
  if (dy) scroller.scrollBy({ top: dy, behavior: 'auto' });
}

function trackViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  const update = () => {
    const ih = window.innerHeight;
    if (!vv) return;
    // Remember the "keyboard closed" height: the tallest seen, or the current one while no text
    // field is focused (window resizes, rotation).
    if (vv.height > baseHeight || !isField(document.activeElement)) baseHeight = vv.height;
    const zoomed = Math.abs(vv.scale - 1) > 0.01;
    if (!zoomed && vv.height < ih - 1) {
      root.style.setProperty('--app-height', `${Math.round(vv.height)}px`);
      root.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
      root.dataset.keyboard = 'open';
    } else {
      root.style.removeProperty('--app-height');
      root.style.removeProperty('--vv-top');
      delete root.dataset.keyboard;
    }
  };
  update();
  if (!vv) return;
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  window.addEventListener('orientationchange', () => {
    baseHeight = 0;
    setTimeout(update, 300);
  });
}

let installed = false;

export function installKeepFocusVisible() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  baseHeight = window.visualViewport?.height ?? window.innerHeight;
  trackViewport();

  let timers: number[] = [];
  let stopWatch: (() => void) | null = null;
  const clear = () => {
    timers.forEach((t) => clearTimeout(t));
    timers = [];
    stopWatch?.();
    stopWatch = null;
  };

  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!isField(el)) return;
    clear();
    // Already hidden (e.g. inside a scrolled dialog): show it once layout settles.
    requestAnimationFrame(() => reveal(el, true));
    // The keyboard animates in over ~250–400ms; check as the viewport resizes and once after.
    const vv = window.visualViewport;
    if (vv) {
      let raf = 0;
      const onResize = () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => (reveal(el), revealCaret(el)));
      };
      vv.addEventListener('resize', onResize);
      stopWatch = () => {
        vv.removeEventListener('resize', onResize);
        cancelAnimationFrame(raf);
      };
      timers.push(window.setTimeout(() => stopWatch?.(), 1000));
    }
    timers.push(window.setTimeout(() => (reveal(el), revealCaret(el)), 350));
  });
  document.addEventListener('focusout', clear);

  // As text grows (auto-growing composer, long textareas), keep the field in view.
  let typingRaf = 0;
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!isField(el)) return;
    cancelAnimationFrame(typingRaf);
    typingRaf = requestAnimationFrame(() => (el.isContentEditable ? revealCaret(el) : reveal(el)));
  });
  // Editors handle Enter themselves (no input event) and scroll the caret only to the very edge;
  // with a phone keyboard up, keep the caret line clear of it.
  document.addEventListener('selectionchange', () => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !el.isContentEditable || !keyboardLikelyOpen()) return;
    cancelAnimationFrame(typingRaf);
    typingRaf = requestAnimationFrame(() => revealCaret(el));
  });
}
