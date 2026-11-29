/**
 * Design tokens shared by web and mobile (see docs/design/README.md).
 * Huddle's own palette: Slack-like structure, different identity.
 */

export type ThemeName = 'indigo' | 'ocean' | 'forest' | 'graphite';
export type ColorMode = 'system' | 'light' | 'dark';
export type Density = 'comfortable' | 'compact';

export interface ThemeTokens {
  label: string;
  /** Top bar + workspace rail. */
  frame: string;
  /** Sidebar background. */
  sidebar: string;
  /** Selected sidebar row. */
  active: string;
  /** Primary buttons, Send, tab underline. */
  accent: string;
}

export const THEMES: Record<ThemeName, ThemeTokens> = {
  indigo: { label: 'Indigo', frame: '#221D52', sidebar: '#2F2A6B', active: '#5B5BD6', accent: '#4F46E5' },
  ocean: { label: 'Ocean', frame: '#0B2A45', sidebar: '#103A5E', active: '#1D7FC4', accent: '#0F6CBD' },
  forest: { label: 'Forest', frame: '#13312A', sidebar: '#1B4238', active: '#2E8B6E', accent: '#1F7A5C' },
  graphite: { label: 'Graphite', frame: '#1C1D21', sidebar: '#27282D', active: '#4A5CD1', accent: '#3B4CC0' },
};

/** Colours a channel icon may use (each passes 4.5:1 with white text). */
export const CHANNEL_COLORS = [
  '#4F46E5', '#1D4ED8', '#0E7C86', '#1F7A5C', '#4D7C0F', '#B45309', '#C2410C', '#BE123C', '#A21CAF', '#6D28D9', '#475569',
] as const;

export interface UiPrefs {
  theme: ThemeName;
  colorMode: ColorMode;
  density: Density;
}

export const DEFAULT_UI_PREFS: UiPrefs = { theme: 'indigo', colorMode: 'system', density: 'comfortable' };

export function mergeUiPrefs(p: Partial<UiPrefs> | null | undefined): UiPrefs {
  const out = { ...DEFAULT_UI_PREFS, ...(p ?? {}) };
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
