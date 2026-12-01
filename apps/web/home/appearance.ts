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
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', pal.nav);
  document.querySelectorAll<HTMLButtonElement>('[data-mode-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.modeSet === prefs.colorMode)));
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
}
