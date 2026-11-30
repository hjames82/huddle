/**
 * Design tokens shared by web and mobile (see docs/design/README.md, v2).
 * v2 identity: triage-first three-pane layout, light warm navigation, round avatars,
 * Manrope type, one signature accent per look. Deliberately not Slack's look.
 */

/** Looks a person can pick. Legacy v1 names are migrated by mergeUiPrefs. */
export type ThemeName = 'calm' | 'sand' | 'ocean' | 'mono';
export type LegacyThemeName = 'indigo' | 'forest' | 'graphite';
export type ColorMode = 'system' | 'light' | 'dark';
export type Density = 'comfortable' | 'compact';

/** Semantic colour tokens for one look in one mode. */
export interface Palette {
  /** App background behind panes. */
  bg: string;
  /** Pane / card surface. */
  surface: string;
  /** Navigation pane. */
  nav: string;
  navText: string;
  navLine: string;
  /** Inputs inside the navigation (Jump to…). */
  navField: string;
  /** Selected navigation row. */
  navActive: string;
  /** Hovered navigation row. */
  navSoft: string;
  text: string;
  /** Secondary text (≥ 4.5:1 on surface). */
  muted: string;
  /** Hairlines and borders. */
  line: string;
  /** Neutral chips, link cards, inactive pills. */
  chip: string;
  /** Composer and text fields. */
  field: string;
  /** Signature accent: primary buttons, send, own reactions, links. */
  accent: string;
  accentSoft: string;
  /** Accent used as text on accentSoft (≥ 4.5:1). */
  accentText: string;
  /** "Needs you": unread badges, action tags, due dates. */
  hot: string;
  hotSoft: string;
  hotText: string;
}

export interface ThemeTokens {
  label: string;
  light: Palette;
  dark: Palette;
  /** v1 compatibility (deprecated): kept so older screens keep compiling during the move to v2. */
  frame: string;
  sidebar: string;
  active: string;
  accent: string;
}

const darkBase = {
  bg: '#0F1216', surface: '#15191E', nav: '#0B0E11', navText: '#E8EAED', navLine: '#2A3038', navField: '#171B21',
  navActive: '#1E242B', navSoft: '#181D23', text: '#E8EAED', muted: '#9AA3AD', line: '#262C33', chip: '#1C2127', field: '#1A1F25',
};

function theme(label: string, light: Palette, dark: Palette): ThemeTokens {
  return { label, light, dark, frame: light.nav, sidebar: light.nav, active: light.navActive, accent: light.accent };
}

export const THEMES: Record<ThemeName, ThemeTokens> = {
  calm: theme(
    'Calm',
    { bg: '#FBFAF7', surface: '#FFFFFF', nav: '#F3F1EC', navText: '#1F2328', navLine: '#E2DED6', navField: '#FFFFFF', navActive: '#E6E2DA', navSoft: '#ECE9E2', text: '#1F2328', muted: '#5E6369', line: '#ECE9E3', chip: '#F3F1EC', field: '#FFFFFF', accent: '#0E7C6B', accentSoft: '#E1F2EE', accentText: '#0B5E52', hot: '#D9480F', hotSoft: '#FDEBE1', hotText: '#A63A0C' },
    { ...darkBase, accent: '#3DB39E', accentSoft: '#16302B', accentText: '#7FE0CB', hot: '#FF7A45', hotSoft: '#3A2219', hotText: '#FFB08F' },
  ),
  sand: theme(
    'Sand',
    { bg: '#F7F3EC', surface: '#FFFDF9', nav: '#1E2A33', navText: '#F1EDE6', navLine: '#36444F', navField: '#26343E', navActive: '#2F3F4A', navSoft: '#29363F', text: '#22272B', muted: '#5F6468', line: '#EAE3D8', chip: '#F3ECE1', field: '#FFFFFF', accent: '#C2410C', accentSoft: '#FCE8DC', accentText: '#9A3412', hot: '#0E7C6B', hotSoft: '#E1F2EE', hotText: '#0B5E52' },
    { ...darkBase, nav: '#121A20', accent: '#F08A5D', accentSoft: '#3A241A', accentText: '#FFB896', hot: '#3DB39E', hotSoft: '#16302B', hotText: '#7FE0CB' },
  ),
  ocean: theme(
    'Ocean',
    { bg: '#F6F8FA', surface: '#FFFFFF', nav: '#EEF2F6', navText: '#1B2430', navLine: '#DCE3EA', navField: '#FFFFFF', navActive: '#DFE7EF', navSoft: '#E6ECF2', text: '#1B2430', muted: '#59636E', line: '#E4E9EE', chip: '#EEF2F6', field: '#FFFFFF', accent: '#1F6FEB', accentSoft: '#E3EEFD', accentText: '#1550B0', hot: '#D9480F', hotSoft: '#FDEBE1', hotText: '#A63A0C' },
    { ...darkBase, accent: '#58A6FF', accentSoft: '#152A45', accentText: '#A5CDFF', hot: '#FF7A45', hotSoft: '#3A2219', hotText: '#FFB08F' },
  ),
  mono: theme(
    'Mono',
    { bg: '#FAFAFA', surface: '#FFFFFF', nav: '#F2F2F2', navText: '#1A1A1A', navLine: '#E0E0E0', navField: '#FFFFFF', navActive: '#E4E4E4', navSoft: '#EBEBEB', text: '#1A1A1A', muted: '#5C5C5C', line: '#E8E8E8', chip: '#F2F2F2', field: '#FFFFFF', accent: '#1A1A1A', accentSoft: '#EDEDED', accentText: '#1A1A1A', hot: '#D9480F', hotSoft: '#FDEBE1', hotText: '#A63A0C' },
    { ...darkBase, accent: '#F2F2F2', accentSoft: '#2A2F35', accentText: '#F2F2F2', hot: '#FF7A45', hotSoft: '#3A2219', hotText: '#FFB08F' },
  ),
};

/** v1 look names map onto v2 looks. */
const LEGACY_THEME: Record<LegacyThemeName, ThemeName> = { indigo: 'calm', forest: 'calm', graphite: 'mono' };

/** The palette for a look in light or dark mode. */
export function paletteFor(theme: ThemeName, dark: boolean): Palette {
  const t = THEMES[theme] ?? THEMES.calm;
  return dark ? t.dark : t.light;
}

/** Typeface used everywhere (web: @fontsource/manrope; mobile: @expo-google-fonts/manrope). */
export const FONT_FAMILY = 'Manrope';

/** Colours a channel icon may use (each passes 4.5:1 with white text). */
export const CHANNEL_COLORS = [
  '#4F46E5', '#1D4ED8', '#0E7C86', '#1F7A5C', '#4D7C0F', '#B45309', '#C2410C', '#BE123C', '#A21CAF', '#6D28D9', '#475569',
] as const;

export interface UiPrefs {
  theme: ThemeName;
  colorMode: ColorMode;
  density: Density;
}

export const DEFAULT_UI_PREFS: UiPrefs = { theme: 'calm', colorMode: 'system', density: 'comfortable' };

export function mergeUiPrefs(p: Partial<UiPrefs> | null | undefined): UiPrefs {
  const out = { ...DEFAULT_UI_PREFS, ...(p ?? {}) } as UiPrefs;
  const legacy = LEGACY_THEME[out.theme as unknown as LegacyThemeName];
  if (legacy) out.theme = legacy;
  if (!(out.theme in THEMES)) out.theme = DEFAULT_UI_PREFS.theme;
  if (!['system', 'light', 'dark'].includes(out.colorMode)) out.colorMode = 'system';
  if (!['comfortable', 'compact'].includes(out.density)) out.density = 'comfortable';
  return out;
}

/** Stable fallback colour for channels without an icon colour. */
export function channelColor(c: { id: string; iconColor?: string | null }): string {
  if (c.iconColor) return c.iconColor;
  let h = 0;
  for (const ch of c.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CHANNEL_COLORS[h % CHANNEL_COLORS.length];
}
