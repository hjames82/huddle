/**
 * Pure text-editing helpers for the message composer (formatting toolbar, shortcuts,
 * `#channel` and `:emoji:` autocomplete). Web and mobile share them so both behave alike.
 */

export type FormatKind = 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'bullet' | 'numbered' | 'quote' | 'codeblock';

export interface EditState {
  value: string;
  start: number;
  end: number;
}

const MARKS: Partial<Record<FormatKind, string>> = { bold: '*', italic: '_', strike: '~', code: '`' };

function wrapInline(s: EditState, mark: string): EditState {
  const { value, start, end } = s;
  const m = mark.length;
  // Toggle off: the selection is already surrounded by (or includes) the marks.
  if (value.slice(start - m, start) === mark && value.slice(end, end + m) === mark) {
    return { value: value.slice(0, start - m) + value.slice(start, end) + value.slice(end + m), start: start - m, end: end - m };
  }
  const sel = value.slice(start, end);
  if (sel.length > 2 * m && sel.startsWith(mark) && sel.endsWith(mark)) {
    const inner = sel.slice(m, -m);
    return { value: value.slice(0, start) + inner + value.slice(end), start, end: start + inner.length };
  }
  if (!sel) {
    return { value: value.slice(0, start) + mark + mark + value.slice(end), start: start + m, end: start + m };
  }
  // Emphasis can't start or end with a space, nor span lines: wrap each line's text.
  const wrapped = sel
    .split('\n')
    .map((line) => {
      const lead = /^\s*/.exec(line)![0];
      const trail = /\s*$/.exec(line.slice(lead.length))![0];
      const core = line.slice(lead.length, line.length - trail.length);
      return core ? `${lead}${mark}${core}${mark}${trail}` : line;
    })
    .join('\n');
  const singleLine = !sel.includes('\n') && sel.trim() === sel;
  return {
    value: value.slice(0, start) + wrapped + value.slice(end),
    start: singleLine ? start + m : start,
    end: singleLine ? start + m + sel.length : start + wrapped.length,
  };
}

function prefixLines(s: EditState, kind: 'bullet' | 'numbered' | 'quote'): EditState {
  const { value, start, end } = s;
  const ls = value.lastIndexOf('\n', start - 1) + 1;
  let le = value.indexOf('\n', end);
  if (le === -1) le = value.length;
  const lines = value.slice(ls, le).split('\n');
  const re = kind === 'bullet' ? /^\s*[-•*]\s+/ : kind === 'numbered' ? /^\s*\d{1,9}[.)]\s+/ : /^\s*> ?/;
  const content = lines.filter((l) => l.trim());
  const remove = content.length > 0 && content.every((l) => re.test(l));
  let n = 0;
  const next = lines
    .map((l) => {
      if (remove) return l.replace(re, '');
      if (!l.trim() && lines.length > 1) return l;
      n++;
      return (kind === 'bullet' ? '- ' : kind === 'numbered' ? `${n}. ` : '> ') + l.replace(re, '');
    })
    .join('\n');
  const v = value.slice(0, ls) + next + value.slice(le);
  if (start === end) {
    const caret = Math.max(ls, Math.min(ls + next.length, start + (next.length - (le - ls))));
    return { value: v, start: caret, end: caret };
  }
  return { value: v, start: ls, end: ls + next.length };
}

function codeBlock(s: EditState): EditState {
  const { value, start, end } = s;
  const sel = value.slice(start, end);
  const m = /^```\n?([\s\S]*?)\n?```$/.exec(sel);
  if (m) return { value: value.slice(0, start) + m[1] + value.slice(end), start, end: start + m[1].length };
  const before = start > 0 && value[start - 1] !== '\n' ? '\n' : '';
  const after = end < value.length && value[end] !== '\n' ? '\n' : '';
  const open = `${before}\`\`\`\n`;
  const block = `${open}${sel}\n\`\`\`${after}`;
  return { value: value.slice(0, start) + block + value.slice(end), start: start + open.length, end: start + open.length + sel.length };
}

/** Insert a link. With selected text it becomes `[text](url)`; otherwise the bare URL. */
export function insertLink(s: EditState, url: string): EditState {
  const { value, start, end } = s;
  const u = url.trim();
  if (!u) return s;
  const href = /^https?:\/\//i.test(u) ? u : `https://${u}`;
  const sel = value.slice(start, end).trim();
  const text = sel && sel !== href ? `[${sel.replace(/[[\]]/g, '')}](${href})` : href;
  const caret = start + text.length;
  return { value: value.slice(0, start) + text + value.slice(end), start: caret, end: caret };
}

/** Apply a toolbar / shortcut format to the current selection. */
export function applyFormat(s: EditState, kind: FormatKind, url?: string): EditState {
  const start = Math.min(s.start, s.end);
  const end = Math.max(s.start, s.end);
  const st = { value: s.value, start, end };
  switch (kind) {
    case 'bold':
    case 'italic':
    case 'strike':
      return wrapInline(st, MARKS[kind]!);
    case 'code':
      return st.value.slice(start, end).includes('\n') ? codeBlock(st) : wrapInline(st, '`');
    case 'link':
      return insertLink(st, url ?? '');
    case 'bullet':
    case 'numbered':
    case 'quote':
      return prefixLines(st, kind);
    case 'codeblock':
      return codeBlock(st);
  }
}

/** Keyboard shortcut → format (Cmd/Ctrl + B, I, Shift+X, Shift+C, Shift+7/8/9, Alt+Shift+C, Shift+U). */
export function shortcutFormat(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): FormatKind | null {
  if (!(e.metaKey || e.ctrlKey)) return null;
  const k = e.key.toLowerCase();
  const code = e.code ?? '';
  if (!e.shiftKey && !e.altKey) {
    if (k === 'b') return 'bold';
    if (k === 'i') return 'italic';
    return null;
  }
  if (e.shiftKey && e.altKey && (k === 'c' || code === 'KeyC')) return 'codeblock';
  if (e.shiftKey && !e.altKey) {
    if (k === 'x' || code === 'KeyX') return 'strike';
    if (k === 'c' || code === 'KeyC') return 'code';
    if (k === 'u' || code === 'KeyU') return 'link';
    if (code === 'Digit7' || k === '&') return 'numbered';
    if (code === 'Digit8' || k === '*') return 'bullet';
    if (code === 'Digit9' || k === '(') return 'quote';
  }
  return null;
}

export interface Trigger {
  /** Index of the trigger character (`#` or `:`). */
  start: number;
  query: string;
}

/** The `#chan` word the caret is in, if any. */
export function activeChannelQuery(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(])#([a-z0-9_-]{0,80})$/i.exec(before);
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

/** The `:smi` word the caret is in (two or more characters, like Slack). */
export function activeEmojiQuery(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(]):([a-z0-9_+-]{2,30})$/i.exec(before);
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

/** Replace `text[t.start..caret]` with `insert` (plus a space) and return the new state. */
export function replaceTrigger(text: string, caret: number, t: Trigger, insert: string): EditState {
  const after = text.slice(caret);
  const sep = after.startsWith(' ') ? '' : ' ';
  const value = text.slice(0, t.start) + insert + sep + after;
  const pos = t.start + insert.length + 1;
  return { value, start: pos, end: pos };
}

/** Apply `fn` only to the parts of `text` outside code (``` fences and `inline` spans). */
export function mapOutsideCode(text: string, fn: (s: string) => string): string {
  const re = /```[\s\S]*?```|`[^`\n]+`/g;
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += fn(text.slice(last, m.index)) + m[0];
    last = (m.index ?? 0) + m[0].length;
  }
  return out + fn(text.slice(last));
}

/**
 * The composer shows `#general`; on send, names of channels the author can see become
 * `<#id>` so renames keep working. Code and unknown names are left alone.
 */
export function encodeChannelLinks(text: string, channels: { id: string; name: string }[]): string {
  if (!channels.length) return text;
  const byName = new Map(channels.map((c) => [c.name.toLowerCase(), c.id]));
  return mapOutsideCode(text, (part) =>
    part.replace(/(^|[\s(])#([a-z0-9_-]{1,80})(?![a-z0-9_-])/gi, (all, pre: string, name: string) => {
      const id = byName.get(name.toLowerCase());
      return id ? `${pre}<#${id}>` : all;
    }),
  );
}

/** `<#id>` → `#name` for editing. Unknown ids are kept as-is so they survive a round trip. */
export function decodeChannelLinks(body: string, nameOf: (id: string) => string | undefined): string {
  return body.replace(/<#([0-9a-f-]{36})>/g, (all, id: string) => {
    const n = nameOf(id);
    return n ? `#${n}` : all;
  });
}
