import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform, useColorScheme } from 'react-native';
import { DEFAULT_UI_PREFS, mergeUiPrefs, paletteFor, type UiPrefs } from '@huddle/shared';
import { api } from './api';
import { kv } from './storage';
import { useStore } from './store';

/**
 * Design tokens, v2 (packages/shared/src/design.ts, docs/design/v2): light warm surfaces,
 * round avatars, Manrope, and one signature accent per look (Calm, Sand, Ocean, Mono).
 * Each look has a light and a dark palette from `paletteFor`; the names below are the
 * semantic tokens every screen uses (older names are kept so all screens keep working).
 */
export const fonts = {
  regular: 'Manrope_400Regular',
  medium: 'Manrope_500Medium',
  semibold: 'Manrope_600SemiBold',
  bold: 'Manrope_700Bold',
  black: 'Manrope_800ExtraBold',
  // Manrope has no italic faces: italic text keeps the upright face plus fontStyle (web/iOS slant it).
  italic: 'Manrope_400Regular',
  boldItalic: 'Manrope_700Bold',
  blackItalic: 'Manrope_800ExtraBold',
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
/** Contrast ratio of two colours. */
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** Text colour for a fill: white when it reads (≥ 4.5:1), otherwise near-black. */
export function onColor(fill: string) {
  return contrast('#FFFFFF', fill) >= 4.5 ? '#FFFFFF' : '#0F1216';
}
/** Darken a fill until white text on it reaches 4.5:1 (badges keep white numbers). */
function withWhiteText(c: string) {
  let out = c;
  for (let i = 0; i < 14 && contrast('#FFFFFF', out) < 4.5; i++) out = mix(out, '#000000', 0.93);
  return out;
}

function buildTokens(prefs: UiPrefs, dark: boolean) {
  const P = paletteFor(prefs.theme, dark);
  const compact = prefs.density === 'compact';
  return {
    dark,
    themeName: prefs.theme,
    density: prefs.density,
    // ---- v2 palette (see Palette in shared/design.ts)
    palette: P,
    /** Screens and lists. */
    bg: P.surface,
    /** Behind cards and grouped settings; pressed rows. */
    canvas: P.bg,
    /** Pressed rows, grouped backgrounds, subtle fills. */
    surface: mix(P.chip, P.surface, 0.6),
    /** Sheets, popovers, cards. */
    card: P.surface,
    line: P.line,
    border: P.line,
    borderStrong: mix(P.text, P.line, dark ? 0.12 : 0.1),
    inputBorder: mix(P.text, P.line, 0.3),
    text: P.text,
    muted: P.muted,
    faint: mix(P.muted, P.surface, 0.72),
    chip: P.chip,
    field: P.field,
    nav: P.nav,
    navActive: P.navActive,
    /** Signature accent (primary buttons, Send, own reactions, selected controls). */
    accent: P.accent,
    /** Text / icons on an accent fill. */
    onAccent: onColor(P.accent),
    accentSoft: P.accentSoft,
    /** Accent as text on accentSoft. */
    accentText: P.accentText,
    /** Accent used as text on the page (links, ghost buttons). */
    accentInk: dark ? P.accentText : P.accent,
    /** "Needs you": unread badges, action tags, due dates. */
    hot: P.hot,
    hotSoft: P.hotSoft,
    hotText: P.hotText,
    link: dark ? P.accentText : P.accentText,
    danger: dark ? '#F2555A' : '#C8302F',
    /** Count badges (white numbers). */
    badge: withWhiteText(P.hot),
    success: dark ? '#3DBE8B' : '#1F7A5C',
    successFill: '#1F7A5C',
    online: '#22A06B',
    away: dark ? '#7C838C' : '#9A9FA5',
    mention: P.hotSoft,
    mentionText: P.hotText,
    ownReactionBorder: P.accent,
    ownReactionBg: P.accentSoft,
    ownReactionText: P.accentText,
    code: P.chip,
    codeText: P.hotText,
    warningBg: dark ? '#3A3018' : '#FFF4D6',
    backdrop: dark ? 'rgba(0,0,0,0.6)' : 'rgba(20,22,26,0.36)',
    shadow: dark ? '#000000' : '#0F1419',
    // ---- v1 names: headers are light surfaces now (no coloured frame).
    frame: P.surface,
    sidebar: P.nav,
    active: P.navActive,
    onFrame: P.text,
    onFrameMuted: P.muted,
    frameField: P.chip,
    /** Spacing that follows the density preference. */
    rowHeight: compact ? 40 : 46,
    msgPad: compact ? 4 : 8,
    avatarSize: compact ? 30 : 36,
    radius: { card: 16, row: 14, field: 12, pill: 999 },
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
