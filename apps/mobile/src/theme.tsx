import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform, useColorScheme } from 'react-native';
import { DEFAULT_UI_PREFS, mergeUiPrefs, THEMES, type UiPrefs } from '@huddle/shared';
import { api } from './api';
import { kv } from './storage';
import { useStore } from './store';

/**
 * Design tokens (docs/design/README.md). One palette per light/dark mode, with the
 * selected theme (Indigo, Ocean, …) supplying the frame (headers) and accent colours.
 */
const LIGHT = {
  bg: '#FFFFFF',
  /** Grouped backgrounds, inputs, pressed rows. */
  surface: '#F8F8F8',
  /** Sheets, popovers, cards. */
  card: '#FFFFFF',
  border: '#E2E2E2',
  borderStrong: '#DDDDDD',
  inputBorder: '#BBBBBB',
  text: '#1D1C1D',
  /** Secondary text. */
  muted: '#616061',
  /** Tertiary text and placeholder glyphs. */
  faint: '#868686', // polish: 3.6:1 on white (placeholders, chevrons)
  chip: '#F2F2F2',
  link: '#1264A3',
  danger: '#D93036', // polish: 4.7:1 on white (was #E5484D, 3.9:1)
  /** Red badges, mention pills and the "New" line. */
  badge: '#D93036',
  success: '#1F7A5C', // polish: readable as text and under white text
  /** Fills that carry white text or icons (huddle pills, call bar). */
  successFill: '#1F7A5C',
  online: '#2BAC76',
  away: '#9A9A9A',
  mention: '#FCEFC7',
  mentionText: '#1264A3',
  ownReactionBorder: '#1D9BD1',
  ownReactionBg: '#E8F5FA',
  ownReactionText: '#1264A3',
  code: '#F7F7F9',
  codeText: '#C01343',
  warningBg: '#FFF6E0',
  backdrop: 'rgba(0,0,0,0.4)',
};
type Palette = typeof LIGHT;
const DARK: Palette = {
  bg: '#1A1D21',
  surface: '#222529',
  card: '#222529',
  border: '#35373B',
  borderStrong: '#424448',
  inputBorder: '#565856',
  text: '#D1D2D3',
  muted: '#ABABAD',
  faint: '#7C7C7E',
  chip: '#2C2F33',
  link: '#1D9BD1',
  danger: '#F2555A',
  badge: '#E5484D',
  success: '#2BAC76',
  successFill: '#1F7A5C',
  online: '#2BAC76',
  away: '#7C7C7E',
  mention: '#4A3E17',
  mentionText: '#F2C744',
  ownReactionBorder: '#1D9BD1',
  ownReactionBg: '#13303D',
  ownReactionText: '#5DBEEB',
  code: '#2C2F33',
  codeText: '#E8912D',
  warningBg: '#3A3018',
  backdrop: 'rgba(0,0,0,0.6)',
};

export const fonts = {
  regular: 'Lato_400Regular',
  bold: 'Lato_700Bold',
  black: 'Lato_900Black',
  italic: 'Lato_400Regular_Italic',
  boldItalic: 'Lato_700Bold_Italic',
  blackItalic: 'Lato_900Black_Italic',
  mono: Platform.select({ ios: 'Menlo', default: 'monospace' }) as string,
};

function hex(c: string) {
  const v = c.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
}
/** Blend `a` over `b` (both #RRGGBB) with weight `w` of `a`. */
export function mix(a: string, b: string, w: number) {
  const [r1, g1, b1] = hex(a);
  const [r2, g2, b2] = hex(b);
  const ch = (x: number, y: number) => Math.round(x * w + y * (1 - w)).toString(16).padStart(2, '0');
  return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
}

function luminance(c: string) {
  const v = hex(c).map((x) => {
    const n = x / 255;
    return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}
/** polish: darken a fill until white text on it reaches WCAG AA (4.5:1), e.g. dark-mode Ocean/Forest buttons. */
function withWhiteText(c: string) {
  let out = c;
  for (let i = 0; i < 12 && 1.05 / (luminance(out) + 0.05) < 4.5; i++) out = mix(out, '#000000', 0.94);
  return out;
}

function buildTokens(prefs: UiPrefs, dark: boolean) {
  const theme = THEMES[prefs.theme];
  const p = dark ? DARK : LIGHT;
  const compact = prefs.density === 'compact';
  return {
    ...p,
    dark,
    themeName: prefs.theme,
    density: prefs.density,
    /** Header / top bar colour (the theme's frame). */
    frame: theme.frame,
    sidebar: theme.sidebar,
    active: theme.active,
    /** Primary buttons, Send, the FAB, selected controls. */
    accent: withWhiteText(dark ? mix(theme.accent, '#FFFFFF', 0.86) : theme.accent),
    accentText: '#FFFFFF',
    accentSoft: dark ? mix(theme.accent, p.bg, 0.28) : mix(theme.accent, '#FFFFFF', 0.1),
    /** Accent used as text on the page background (stays readable in dark mode). */
    accentInk: dark ? mix(theme.accent, '#FFFFFF', 0.45) : theme.accent,
    onFrame: '#FFFFFF',
    onFrameMuted: 'rgba(255,255,255,0.75)',
    frameField: 'rgba(255,255,255,0.16)',
    /** Spacing that follows the density preference. */
    rowHeight: compact ? 38 : 44,
    msgPad: compact ? 4 : 8,
    avatarSize: compact ? 28 : 36,
    fonts,
  };
}

export type Theme = ReturnType<typeof buildTokens>;

interface ThemeCtx {
  t: Theme;
  prefs: UiPrefs;
  setPrefs: (p: Partial<UiPrefs>) => Promise<void>;
}

const PREFS_KEY = 'huddle.uiPrefs';
const fallback: ThemeCtx = { t: buildTokens(DEFAULT_UI_PREFS, false), prefs: DEFAULT_UI_PREFS, setPrefs: async () => {} };
const Ctx = createContext<ThemeCtx>(fallback);

/**
 * Appearance preferences live on the user (PATCH /me {uiPrefs}) so they sync with the web app.
 * A local copy is kept so the sign-in screen and cold starts use the last theme straight away.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { state, actions } = useStore();
  const scheme = useColorScheme();
  const [cached, setCached] = useState<UiPrefs | null>(null);
  const [override, setOverride] = useState<UiPrefs | null>(null);

  useEffect(() => {
    kv.get(PREFS_KEY)
      .then((v) => v && setCached(mergeUiPrefs(JSON.parse(v))))
      .catch(() => {});
  }, []);

  const server = state.user?.uiPrefs ? mergeUiPrefs(state.user.uiPrefs) : null;
  const prefs = override ?? server ?? cached ?? DEFAULT_UI_PREFS;

  // Keep the local copy in step with what the server says (e.g. changed on the web).
  const serverKey = server ? JSON.stringify(server) : null;
  useEffect(() => {
    if (!serverKey) return;
    setOverride(null);
    kv.set(PREFS_KEY, serverKey).catch(() => {});
  }, [serverKey]);

  const setPrefs = useCallback(
    async (p: Partial<UiPrefs>) => {
      const next = mergeUiPrefs({ ...prefs, ...p });
      setOverride(next);
      kv.set(PREFS_KEY, JSON.stringify(next)).catch(() => {});
      if (!state.user) return;
      try {
        const { user } = await api.updateMe({ uiPrefs: p });
        actions.dispatch({ type: 'user', user });
      } catch {
        // Keep the local choice; it syncs the next time a change succeeds.
      }
    },
    [prefs, state.user, actions],
  );

  const dark = prefs.colorMode === 'system' ? scheme === 'dark' : prefs.colorMode === 'dark';
  const value = useMemo(() => ({ t: buildTokens(prefs, dark), prefs, setPrefs }), [prefs, dark, setPrefs]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTheme(): Theme {
  return useContext(Ctx).t;
}

export function useUiPrefs() {
  const { prefs, setPrefs } = useContext(Ctx);
  return { prefs, setPrefs };
}
