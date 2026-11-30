import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { mergeUiPrefs, paletteFor, type Palette, type UiPrefs } from '@huddle/shared';
import { api } from '../lib/api';
import { inkOn } from '../lib/contrast';
import { useAuth } from './auth';

const KEY = 'huddle.ui';

export function loadLocalPrefs(): UiPrefs {
  try {
    return mergeUiPrefs(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return mergeUiPrefs(null);
  }
}
function saveLocal(p: UiPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode */
  }
}

const darkQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null);

export const onAccent = (p: Palette) => inkOn(p.accent);

/**
 * Put the preferences on <html>: the look's palette (shared `paletteFor`, the single source of
 * truth) as `--p-<token>` CSS variables, `data-mode` light/dark and `data-density`. Called before
 * the first render (main.tsx) so there's no flash, and again whenever they change.
 */
export function applyAppearance(p: UiPrefs) {
  const root = document.documentElement;
  const dark = p.colorMode === 'dark' || (p.colorMode === 'system' && !!darkQuery()?.matches);
  const pal = paletteFor(p.theme, dark);
  for (const [k, v] of Object.entries(pal)) root.style.setProperty(`--p-${k}`, v);
  root.style.setProperty('--p-onAccent', onAccent(pal));
  root.style.setProperty('--p-onHot', inkOn(pal.hot));
  root.dataset.theme = p.theme;
  root.dataset.mode = dark ? 'dark' : 'light';
  root.dataset.density = p.density;
  // Native form controls, scrollbars and the browser chrome follow the resolved mode too.
  root.style.colorScheme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=color-scheme]')?.setAttribute('content', dark ? 'dark' : 'light');
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', pal.nav);
}

interface AppearanceState {
  prefs: UiPrefs;
  /** Applies at once, remembers locally, and syncs to the account (and so to mobile). */
  update: (patch: Partial<UiPrefs>) => Promise<void>;
  resolvedMode: 'light' | 'dark';
}

const Ctx = createContext<AppearanceState | null>(null);

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const { user, setUser } = useAuth();
  const [prefs, setPrefs] = useState<UiPrefs>(loadLocalPrefs);
  const [systemDark, setSystemDark] = useState(() => !!darkQuery()?.matches);

  // The account's saved preferences win over this browser's copy once we know them.
  const serverPrefs = user?.uiPrefs ? JSON.stringify(user.uiPrefs) : null;
  useEffect(() => {
    if (!serverPrefs) return;
    const p = mergeUiPrefs(JSON.parse(serverPrefs));
    setPrefs(p);
    saveLocal(p);
  }, [serverPrefs]);

  useEffect(() => {
    const mq = darkQuery();
    if (!mq) return;
    const f = () => setSystemDark(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);

  // Another tab changed the look (e.g. signed in, or Preferences there): follow it.
  useEffect(() => {
    const f = (e: StorageEvent) => e.key === KEY && setPrefs(loadLocalPrefs());
    window.addEventListener('storage', f);
    return () => window.removeEventListener('storage', f);
  }, []);

  useEffect(() => applyAppearance(prefs), [prefs, systemDark]);

  const update = useCallback(
    async (patch: Partial<UiPrefs>) => {
      const next = mergeUiPrefs({ ...prefs, ...patch });
      setPrefs(next);
      saveLocal(next);
      if (!user) return;
      const r = await api.updateMe({ uiPrefs: next });
      setUser(r.user);
    },
    [prefs, user, setUser],
  );

  const resolvedMode = prefs.colorMode === 'dark' || (prefs.colorMode === 'system' && systemDark) ? 'dark' : 'light';
  return <Ctx.Provider value={{ prefs, update, resolvedMode }}>{children}</Ctx.Provider>;
}

export function useAppearance() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAppearance outside AppearanceProvider');
  return c;
}
