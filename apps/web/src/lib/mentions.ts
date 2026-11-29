import type { Member } from '@huddle/shared';

/**
 * The composer shows "@Ada Lovelace" while typing; on send we convert those
 * display tokens into `<@uuid>` so the server can resolve mentions.
 */
export function encodeMentions(text: string, picked: Map<string, string>): string {
  let out = text;
  // Longest names first so "@Ada Lovelace" wins over "@Ada".
  const entries = [...picked.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [name, id] of entries) out = out.split(`@${name}`).join(`<@${id}>`);
  return out;
}

export function decodeMentions(body: string, members: Map<string, Member>): { text: string; picked: Map<string, string> } {
  const picked = new Map<string, string>();
  const text = body.replace(/<@([0-9a-f-]{36})>/g, (_, id: string) => {
    const name = members.get(id)?.displayName ?? 'unknown';
    picked.set(name, id);
    return `@${name}`;
  });
  return { text, picked };
}
