/**
 * Message text conventions.
 * Mentions are stored as `<@userId>`; `@here` and `@channel` are literal.
 * Clients render bodies with these helpers so web and mobile look the same.
 */
import { inlineToPlain, parseInline } from './composer-markdown';
import { emojiByName } from './composer-emoji';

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

/**
 * Tokenise a message body into flat renderable segments (legacy API, kept for compatibility).
 * New renderers should use `parseMessage`, which also returns blocks (lists, quotes, code)
 * and nested inline formatting. Here strike-through, channel links, emoji and line breaks are
 * flattened into text, and nested formatting into plain text of the outer style.
 */
export function parseBody(body: string): Segment[] {
  const out: Segment[] = [];
  const text = (t: string) => {
    const last = out[out.length - 1];
    if (last?.type === 'text') last.text += t;
    else if (t) out.push({ type: 'text', text: t });
  };
  const plain = { emoji: emojiByName };
  for (const s of parseInline(body)) {
    switch (s.type) {
      case 'bold':
      case 'italic':
        out.push({ type: s.type, text: inlineToPlain(s.children, plain) });
        break;
      case 'link':
        out.push({ type: 'link', url: s.url });
        break;
      case 'text':
        text(s.text);
        break;
      case 'group':
        // Left as its token: `parseBodyWithGroups` (people.ts) turns it into a group segment.
        text(`<@&${s.groupId}>`);
        break;
      case 'code':
      case 'mention':
      case 'broadcast':
        out.push({ ...s });
        break;
      default:
        text(inlineToPlain([s], plain));
    }
  }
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
