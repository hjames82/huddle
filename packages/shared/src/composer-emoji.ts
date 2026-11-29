import { EMOJI_DATA } from './composer-emoji-data';

/**
 * Standard emoji: categories, `:shortcode:` lookup and search. The dataset ships with the app
 * (no network), and is parsed lazily on first use.
 */

export type EmojiCategoryId = 'smileys' | 'people' | 'nature' | 'food' | 'travel' | 'activities' | 'objects' | 'symbols' | 'flags';

export const EMOJI_CATEGORIES: { id: EmojiCategoryId; label: string; icon: string }[] = [
  { id: 'smileys', label: 'Smileys & emotion', icon: '😀' },
  { id: 'people', label: 'People & body', icon: '👋' },
  { id: 'nature', label: 'Animals & nature', icon: '🐻' },
  { id: 'food', label: 'Food & drink', icon: '🍔' },
  { id: 'travel', label: 'Travel & places', icon: '✈️' },
  { id: 'activities', label: 'Activities', icon: '⚽' },
  { id: 'objects', label: 'Objects', icon: '💡' },
  { id: 'symbols', label: 'Symbols', icon: '❤️' },
  { id: 'flags', label: 'Flags', icon: '🏁' },
];

export interface EmojiInfo {
  emoji: string;
  /** Shortcodes without colons; the first is the canonical one. */
  names: string[];
  keywords: string[];
  category: EmojiCategoryId;
}

let all: EmojiInfo[] | null = null;
let byName: Map<string, EmojiInfo> | null = null;
let byChar: Map<string, EmojiInfo> | null = null;

function load() {
  if (all) return;
  all = [];
  byName = new Map();
  byChar = new Map();
  for (const c of EMOJI_CATEGORIES) {
    for (const row of EMOJI_DATA[c.id] ?? []) {
      const [emoji, names, kw] = row.split('|');
      const info: EmojiInfo = { emoji, names: names.split(' '), keywords: kw ? kw.split(' ') : [], category: c.id };
      all.push(info);
      for (const n of info.names) if (!byName.has(n)) byName.set(n, info);
      byChar.set(stripVariation(emoji), info);
    }
  }
}

const stripVariation = (s: string) => s.replace(/️/g, '');

/** Every standard emoji, in display order. */
export function allEmoji(): EmojiInfo[] {
  load();
  return all!;
}

export function emojiInCategory(id: EmojiCategoryId): EmojiInfo[] {
  return allEmoji().filter((e) => e.category === id);
}

/** `smile` → `😄`. Undefined for unknown (or custom) names. */
export function emojiByName(name: string): string | undefined {
  load();
  return byName!.get(name.toLowerCase())?.emoji;
}

/** `😄` → `smile` (the canonical shortcode). */
export function emojiName(emoji: string): string | undefined {
  load();
  return byChar!.get(stripVariation(emoji))?.names[0];
}

/** Custom emoji (and shortcode reactions) are stored as `:name:`. */
export const EMOJI_TOKEN_RE = /^:([a-z0-9_+-]{1,64}):$/;
export function emojiTokenName(s: string): string | null {
  const m = EMOJI_TOKEN_RE.exec(s);
  return m ? m[1] : null;
}

/** Custom emoji names: lowercase letters, digits, `_` and `-`; 1–30 characters. */
export const CUSTOM_EMOJI_NAME_RE = /^[a-z0-9_-]{1,30}$/;

export function isStandardEmojiName(name: string): boolean {
  return emojiByName(name) !== undefined;
}

/**
 * Rank emoji for a query (shortcode autocomplete and picker search):
 * exact name, then name prefix, then a word in the name, then keywords.
 */
export function searchEmoji(query: string, limit = 50): EmojiInfo[] {
  const q = query.trim().toLowerCase().replace(/^:|:$/g, '');
  if (!q) return [];
  const scored: { e: EmojiInfo; s: number; i: number }[] = [];
  allEmoji().forEach((e, i) => {
    let s = 0;
    for (const n of e.names) {
      if (n === q) s = Math.max(s, 100);
      else if (n.startsWith(q)) s = Math.max(s, 80 - Math.min(20, n.length - q.length));
      else if (n.split(/[_-]/).some((w) => w.startsWith(q))) s = Math.max(s, 50);
      else if (q.length >= 3 && n.includes(q)) s = Math.max(s, 30);
    }
    if (!s && e.keywords.some((k) => k.startsWith(q))) s = 20;
    if (s) scored.push({ e, s, i });
  });
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  return scored.slice(0, limit).map((x) => x.e);
}

/** Keep a most-recent-first list of emoji (standard chars or `:custom:` tokens). */
export function pushRecentEmoji(list: string[], emoji: string, max = 24): string[] {
  return [emoji, ...list.filter((e) => e !== emoji)].slice(0, max);
}
