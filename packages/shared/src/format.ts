/**
 * Message text conventions.
 * Mentions are stored as `<@userId>`; `@here` and `@channel` are literal.
 * Clients render bodies with these helpers so web and mobile look the same.
 */

export const MENTION_RE = /<@([0-9a-f-]{36})>/g;

export function extractMentions(body: string): string[] {
  const ids = new Set<string>();
  for (const m of body.matchAll(MENTION_RE)) ids.add(m[1]);
  return [...ids];
}

export function hasBroadcast(body: string): boolean {
  return /(^|\s)@(here|channel|everyone)\b/.test(body);
}

export type Segment =
  | { type: 'text'; text: string }
  | { type: 'mention'; userId: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; url: string }
  | { type: 'broadcast'; text: string };

/** Tokenise a message body into renderable segments (a small, safe markdown subset). */
export function parseBody(body: string): Segment[] {
  const re =
    /<@([0-9a-f-]{36})>|`([^`]+)`|\*\*([^*]+)\*\*|(?<!\\)_([^_]+)_|(https?:\/\/[^\s<]+)|(@(?:here|channel|everyone))\b/g;
  const out: Segment[] = [];
  let last = 0;
  for (const m of body.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ type: 'text', text: body.slice(last, i) });
    if (m[1]) out.push({ type: 'mention', userId: m[1] });
    else if (m[2]) out.push({ type: 'code', text: m[2] });
    else if (m[3]) out.push({ type: 'bold', text: m[3] });
    else if (m[4]) out.push({ type: 'italic', text: m[4] });
    else if (m[5]) out.push({ type: 'link', url: m[5] });
    else if (m[6]) out.push({ type: 'broadcast', text: m[6] });
    last = i + m[0].length;
  }
  if (last < body.length) out.push({ type: 'text', text: body.slice(last) });
  return out;
}

/** Channel names: lowercase, digits, dashes, underscores; max 80. */
export function normalizeChannelName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 80);
}

export function slugify(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '✅'];
