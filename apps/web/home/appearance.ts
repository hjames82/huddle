/**
 * Looks and light/dark for the website, the same way the app does it (apps/web/src/state/appearance.tsx):
 * the shared palette (packages/shared/src/design.ts) written onto <html> as --p-* properties. A visitor
 * who uses the app sees the site in their own look and colour mode (same browser storage, huddle.ui).
 */
import { mergeUiPrefs, paletteFor, type ColorMode, type ThemeName, type UiPrefs } from '../../../packages/shared/src/design';
import { inkOn } from '../src/lib/contrast';

const KEY = 'huddle.ui';
const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function load(): UiPrefs {
  try {
    return mergeUiPrefs(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return mergeUiPrefs(null);
  }
}

let prefs = load();
/** A look picked from the hero swatches: previews the site without changing the visitor's saved look. */
let preview: ThemeName | null = null;

function apply() {
  const root = document.documentElement;
  const dark = prefs.colorMode === 'dark' || (prefs.colorMode === 'system' && !!media?.matches);
  const theme = preview ?? prefs.theme;
  const pal = paletteFor(theme, dark);
  for (const [k, v] of Object.entries(pal)) root.style.setProperty(`--p-${k}`, v);
  root.style.setProperty('--p-onAccent', inkOn(pal.accent));
  root.style.setProperty('--p-onHot', inkOn(pal.hot));
  // The fixed dark bands use the look's dark accent text, so they follow the look too.
  root.style.setProperty('--ink-accent', paletteFor(theme, true).accentText);
  root.dataset.theme = theme;
  root.dataset.mode = dark ? 'dark' : 'light';
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.modePref = prefs.colorMode;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', pal.nav);
  // The footer's and mobile menu's Auto/Light/Dark buttons (aria-pressed) and the header menu (aria-checked).
  document.querySelectorAll<HTMLButtonElement>('[data-mode-set]').forEach((b) =>
    b.setAttribute(b.getAttribute('role') === 'menuitemradio' ? 'aria-checked' : 'aria-pressed', String(b.dataset.modeSet === prefs.colorMode)),
  );
  const names: Record<ColorMode, string> = { system: 'Auto', light: 'Light', dark: 'Dark' };
  document.querySelectorAll<HTMLButtonElement>('[data-theme-btn]').forEach((b) =>
    b.setAttribute('aria-label', `Colour mode: ${names[prefs.colorMode]}${prefs.colorMode === 'system' ? ` (${dark ? 'dark' : 'light'} now)` : ''}`),
  );
  document.querySelectorAll<HTMLButtonElement>('[data-look]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.look === theme)));
}

export function initAppearance() {
  apply();
  media?.addEventListener?.('change', () => prefs.colorMode === 'system' && apply());
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      prefs = load();
      apply();
    }
  });
  document.querySelectorAll<HTMLButtonElement>('[data-mode-set]').forEach((b) =>
    b.addEventListener('click', () => {
      prefs = { ...load(), colorMode: b.dataset.modeSet as ColorMode };
      try {
        localStorage.setItem(KEY, JSON.stringify(prefs));
      } catch {
        /* private mode */
      }
      apply();
    }),
  );
  document.querySelectorAll<HTMLButtonElement>('[data-look]').forEach((b) =>
    b.addEventListener('click', () => {
      preview = b.dataset.look as ThemeName;
      apply();
    }),
  );
  document.querySelectorAll<HTMLElement>('[data-theme-menu]').forEach(initThemeMenu);
}

/**
 * The header's colour-mode menu: a button showing the current choice (monitor / sun / moon) that opens
 * Auto, Light and Dark as menu radio items. Keyboard: Enter, Space or ↓/↑ open it on the chosen item;
 * ↑/↓, Home and End move; Escape closes and returns to the button; Tab closes it.
 */
function initThemeMenu(wrap: HTMLElement) {
  const btn = wrap.querySelector<HTMLButtonElement>('[data-theme-btn]')!;
  const menu = wrap.querySelector<HTMLElement>('[role=menu]')!;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')];
  const isOpen = () => !menu.hidden;

  function open(focus: 'checked' | 'first' | 'last' = 'checked') {
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    const i = focus === 'first' ? 0 : focus === 'last' ? items.length - 1 : Math.max(0, items.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
    items[i]?.focus();
    document.addEventListener('pointerdown', outside, true);
  }
  function close(refocus: boolean) {
    if (!isOpen()) return;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    if (refocus) btn.focus();
  }
  function outside(e: Event) {
    if (!wrap.contains(e.target as Node)) close(false);
  }

  btn.addEventListener('click', () => (isOpen() ? close(true) : open()));
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      open(e.key === 'ArrowDown' ? 'checked' : 'last');
    }
  });
  menu.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length].focus();
    };
    if (e.key === 'ArrowDown') to(i + 1);
    else if (e.key === 'ArrowUp') to(i - 1);
    else if (e.key === 'Home') to(0);
    else if (e.key === 'End') to(items.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') close(false);
  });
  // The items are [data-mode-set] buttons, so initAppearance already applies and saves the choice.
  items.forEach((b) => b.addEventListener('click', () => close(true)));
}
