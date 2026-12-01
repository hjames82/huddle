/**
 * The home hero's "break": a noisy team chat, cut along the logo's 16° line, that mends into the calm
 * Today view (the interactive demo in demos.js). The page's head script adds html.break-intro before the
 * first paint, so the cracked state shows from the start; without JavaScript, or with reduced motion,
 * the mended view shows and the Before / With Broken switch swaps them without animation.
 */
const TAN16 = Math.tan((16 * Math.PI) / 180);

const NOTE_BEFORE = 'Sound familiar? Most team chat, late on a Sunday.';
const NOTE_AFTER = 'The same team in Broken. Click the preview, then try <kbd>j</kbd> <kbd>k</kbd> <kbd>e</kbd> <kbd>s</kbd>.';
const NOTE_AFTER_TOUCH = 'The same team in Broken. Tap an item, then Done or Snooze.';
const CAP_BEFORE = '47 unread · Sunday, 11:16 PM';
const CAP_AFTER = '4 in Today · Monday, 9:12 AM';

type State = 'before' | 'mending' | 'after';

export function initHeroBreak() {
  const root = document.documentElement;
  const stage = document.getElementById('break');
  const a = document.getElementById('shardA');
  const b = document.getElementById('shardB');
  const calm = document.getElementById('calm');
  if (!stage || !a || !b || !calm) {
    root.classList.remove('break-intro');
    return;
  }
  const note = document.getElementById('breakNote');
  const cap = document.getElementById('breakCap');
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-break]');
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const touch = !!window.matchMedia?.('(hover: none)').matches;
  let state: State = 'after';
  let timer = 0;
  /** Stops the intro from mending on its own (once the visitor has used the switch). */
  let endIntro = () => {};

  // The cut, in pixels so the angle stays 16° whatever the size. The margin keeps the shadows.
  function cut() {
    const w = stage!.offsetWidth;
    const h = stage!.offsetHeight;
    if (!w || !h) return;
    const m = 48;
    const cx = w * (w < 560 ? 0.55 : 0.6);
    const top = cx + TAN16 * (h / 2 + m);
    const bot = cx - TAN16 * (h / 2 + m);
    a!.style.clipPath = `polygon(${-m}px ${-m}px, ${top}px ${-m}px, ${bot}px ${h + m}px, ${-m}px ${h + m}px)`;
    b!.style.clipPath = `polygon(${top}px ${-m}px, ${w + m}px ${-m}px, ${w + m}px ${h + m}px, ${bot}px ${h + m}px)`;
    stage!.style.setProperty('--cut-x', `${cx}px`);
  }
  cut();
  if (typeof ResizeObserver === 'function') new ResizeObserver(cut).observe(stage);
  else window.addEventListener('resize', cut);

  function set(s: State) {
    state = s;
    stage!.dataset.state = s;
    const after = s !== 'before';
    buttons.forEach((btn) => btn.setAttribute('aria-pressed', String((btn.dataset.break === 'after') === after)));
    calm!.inert = !after;
    if (note) note.innerHTML = after ? (touch ? NOTE_AFTER_TOUCH : NOTE_AFTER) : NOTE_BEFORE;
    if (cap) {
      cap.textContent = after ? CAP_AFTER : CAP_BEFORE;
      cap.classList.toggle('hot', !after);
    }
  }

  function mend() {
    clearTimeout(timer);
    if (state !== 'before') return;
    if (reduced) return set('after');
    set('mending');
    timer = window.setTimeout(() => set('after'), 950);
  }

  buttons.forEach((btn) =>
    btn.addEventListener('click', () => {
      endIntro();
      if (btn.dataset.break === 'after') mend();
      else {
        clearTimeout(timer);
        set('before');
      }
    }),
  );

  if (root.classList.contains('break-intro') && !reduced) {
    set('before');
    root.classList.remove('break-intro');
    // Mend after a beat once the preview is in view (on a phone that's when it's scrolled to), or as
    // soon as the visitor reaches for it.
    const go = () => {
      endIntro();
      mend();
    };
    let io: IntersectionObserver | null = null;
    let inView = true;
    const beat = () => {
      if (document.visibilityState !== 'visible') return;
      clearTimeout(timer);
      timer = window.setTimeout(go, window.innerWidth < 960 ? 1400 : 2200);
    };
    endIntro = () => {
      io?.disconnect();
      stage.removeEventListener('pointerdown', go);
      document.removeEventListener('visibilitychange', onVisible);
    };
    const onVisible = () => inView && beat();
    stage.addEventListener('pointerdown', go);
    document.addEventListener('visibilitychange', onVisible);
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(
        (es) => {
          inView = es.some((e) => e.isIntersecting);
          if (inView) beat();
          else clearTimeout(timer);
        },
        { threshold: 0.6 },
      );
      io.observe(stage);
    } else beat();
  } else {
    root.classList.remove('break-intro');
    set('after');
  }
}
