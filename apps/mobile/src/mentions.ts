import type { Member } from '@huddle/shared';

/** `<@uuid>` → `@Display Name`, for editing a stored message body. */
export function toEditable(body: string, members: Record<string, Member>): string {
  return body.replace(/<@([0-9a-f-]{36})>/g, (_, id) => `@${members[id]?.displayName ?? 'unknown'}`);
}

/**
 * `@Display Name` → `<@uuid>` for members of the workspace. Longest names first so
 * "@Ada Lovelace" wins over "@Ada".
 */
export function fromEditable(text: string, members: Record<string, Member>): string {
  const list = Object.values(members)
    .filter((m) => !m.deactivated)
    .sort((a, b) => b.displayName.length - a.displayName.length);
  let out = text;
  for (const m of list) {
    const esc = m.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`@${esc}(?![\\w])`, 'g'), `<@${m.userId}>`);
  }
  return out;
}

/** The `@query` the cursor is currently in, if any. */
export function activeMentionQuery(text: string, cursor: number): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const m = /(^|\s)@([\w.-]{0,30})$/.exec(before);
  if (!m) return null;
  return { start: before.length - m[2].length - 1, query: m[2].toLowerCase() };
}
