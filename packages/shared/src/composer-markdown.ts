/**
 * Slack-style message markup, parsed into blocks that contain inline segments.
 *
 * Blocks:  paragraphs, ``` fenced code ```, > quotes (and >>> for the rest of the message),
 *          bulleted (- • *) and numbered (1. / 1)) lists.
 * Inline:  *bold* / **bold**, _italic_, ~strike~, `code`, links (bare http(s) URLs and
 *          [label](url)), <@user> mentions, <@&group> user-group mentions, <#channel> links,
 *          @here/@channel/@everyone,
 *          :shortcode: emoji and line breaks. A backslash before _ * ~ stops it opening or closing
 *          emphasis, so ¯\_(ツ)_/¯ stays as typed.
 *
 * The parser never produces HTML; renderers map the tree to native elements, so user
 * content can't inject markup. It is linear-time and depth-limited so huge or hostile
 * bodies can't stall a client.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'bold' | 'italic' | 'strike'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; url: string; label?: string }
  | { type: 'mention'; userId: string }
  | { type: 'group'; groupId: string }
  | { type: 'broadcast'; text: string }
  | { type: 'channel'; channelId: string }
  | { type: 'emoji'; name: string }
  | { type: 'br' };

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: Inline[][] };

export const CHANNEL_LINK_RE = /<#([0-9a-f-]{36})>/g;

const MAX_INLINE_DEPTH = 5;
const MAX_QUOTE_DEPTH = 4;

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
/** Letters (any script with case), digits and underscore count as "word" characters. */
const isWord = (c: string | undefined) =>
  c !== undefined && (/[A-Za-z0-9_]/.test(c) || (c > '¿' && c.toLowerCase() !== c.toUpperCase()));

const RE = {
  mention: /<@([0-9a-f-]{36})>/y,
  group: /<@&([0-9a-f-]{36})>/y,
  channel: /<#([0-9a-f-]{36})>/y,
  labeled: /\[([^\]\n]{1,300})\]\((https?:\/\/[^\s()<>]+)\)/y,
  url: /https?:\/\/[^\s<>]+/iy,
  broadcast: /@(here|channel|everyone)(?![\w])/y,
  emoji: /:([a-z0-9_+-]{1,64}):/iy,
};

function sticky(re: RegExp, s: string, i: number): RegExpExecArray | null {
  re.lastIndex = i;
  return re.exec(s);
}

/** Drop trailing punctuation that's almost never part of a URL ("see https://x.com."). */
function trimUrl(url: string): string {
  let u = url;
  for (;;) {
    const last = u[u.length - 1];
    if ('.,;:!?\'"*_~'.includes(last)) u = u.slice(0, -1);
    else if (last === ')' && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
    else break;
  }
  return u;
}

const EMPHASIS: Record<string, 'bold' | 'italic' | 'strike'> = { '**': 'bold', '*': 'bold', _: 'italic', '~': 'strike' };

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  // Delimiters known to have no closer later on the current line (keeps parsing linear).
  let noCloser = new Set<string>();
  let i = 0;
  const n = src.length;

  /** Find a valid closing delimiter for `d` opened at `from`, on the same line. */
  const findCloser = (d: string, from: number): number => {
    for (let j = from; j < n; j++) {
      const c = src[j];
      if (c === '\n') return -1;
      if (c === '`') {
        const k = src.indexOf('`', j + 1);
        const nl = src.indexOf('\n', j + 1);
        if (k !== -1 && (nl === -1 || k < nl)) {
          j = k;
          continue;
        }
      }
      if (src.startsWith(d, j) && !isSpace(src[j - 1]) && src[j - 1] !== '\\' && !isWord(src[j + d.length]) && !(d === '*' && src[j + 1] === '*')) {
        return j;
      }
    }
    return -1;
  };

  while (i < n) {
    const c = src[i];
    const prev = src[i - 1];
    let m: RegExpExecArray | null;

    if (c === '\n') {
      flush();
      out.push({ type: 'br' });
      noCloser = new Set();
      i++;
      continue;
    }
    if (c === '`') {
      const k = src.indexOf('`', i + 1);
      const nl = src.indexOf('\n', i + 1);
      if (k > i + 1 && (nl === -1 || k < nl)) {
        flush();
        out.push({ type: 'code', text: src.slice(i + 1, k) });
        i = k + 1;
        continue;
      }
    }
    if (c === '<' && (m = sticky(RE.mention, src, i))) {
      flush();
      out.push({ type: 'mention', userId: m[1] });
      i += m[0].length;
      continue;
    }
    if (c === '<' && (m = sticky(RE.group, src, i))) {
      flush();
      out.push({ type: 'group', groupId: m[1] });
      i += m[0].length;
      continue;
    }
    if (c === '<' && (m = sticky(RE.channel, src, i))) {
      flush();
      out.push({ type: 'channel', channelId: m[1] });
      i += m[0].length;
      continue;
    }
    if (c === '[' && (m = sticky(RE.labeled, src, i))) {
      flush();
      out.push({ type: 'link', url: m[2], label: m[1] });
      i += m[0].length;
      continue;
    }
    if ((c === 'h' || c === 'H') && !isWord(prev) && (m = sticky(RE.url, src, i))) {
      const url = trimUrl(m[0]);
      if (/^https?:\/\/[^/?#\s]+/i.test(url)) {
        flush();
        out.push({ type: 'link', url });
        i += url.length;
        continue;
      }
    }
    if (c === '@' && !isWord(prev) && (m = sticky(RE.broadcast, src, i))) {
      flush();
      out.push({ type: 'broadcast', text: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === ':' && !/[A-Za-z0-9]/.test(prev ?? '') && (m = sticky(RE.emoji, src, i))) {
      flush();
      out.push({ type: 'emoji', name: m[1].toLowerCase() });
      i += m[0].length;
      continue;
    }
    if ((c === '*' || c === '_' || c === '~') && depth < MAX_INLINE_DEPTH && !isWord(prev) && prev !== c && prev !== '\\') {
      const d = c === '*' && src[i + 1] === '*' ? '**' : c;
      const next = src[i + d.length];
      if (!isSpace(next) && next !== c && !noCloser.has(d)) {
        const close = findCloser(d, i + d.length + 1);
        if (close === -1) noCloser.add(d);
        else {
          flush();
          out.push({ type: EMPHASIS[d], children: parseInline(src.slice(i + d.length, close), depth + 1) });
          i = close + d.length;
          continue;
        }
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Split out ``` fenced code. Unclosed fences stay literal text. */
function splitFences(body: string): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = [];
  let pos = 0;
  for (;;) {
    const open = body.indexOf('```', pos);
    if (open === -1) break;
    const close = body.indexOf('```', open + 3);
    if (close === -1) break;
    parts.push({ code: false, text: body.slice(pos, open) });
    parts.push({ code: true, text: body.slice(open + 3, close).replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '') });
    pos = close + 3;
  }
  parts.push({ code: false, text: body.slice(pos) });
  return parts;
}

const QUOTE = /^\s*(?:>|&gt;) ?/;
const QUOTE_REST = /^\s*(?:>>>|&gt;&gt;&gt;) ?/;
const BULLET = /^\s*[-•*]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;

function parseLines(lines: string[], depth: number): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    // Trim blank edges but keep line breaks inside the paragraph.
    while (para.length && !para[0].trim()) para.shift();
    if (para.length) blocks.push({ type: 'paragraph', children: parseInline(para.join('\n')) });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (depth < MAX_QUOTE_DEPTH && QUOTE_REST.test(line)) {
      flush();
      const inner = parseLines([line.replace(QUOTE_REST, ''), ...lines.slice(i + 1)], depth + 1);
      if (inner.length) blocks.push({ type: 'quote', children: inner });
      return blocks;
    }
    if (depth < MAX_QUOTE_DEPTH && QUOTE.test(line)) {
      flush();
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]) && !QUOTE_REST.test(lines[i])) inner.push(lines[i++].replace(QUOTE, ''));
      const children = parseLines(inner, depth + 1);
      blocks.push({ type: 'quote', children: children.length ? children : [{ type: 'paragraph', children: [] }] });
      continue;
    }
    let m = BULLET.exec(line);
    if (m) {
      flush();
      const items: Inline[][] = [];
      while (i < lines.length && (m = BULLET.exec(lines[i]))) {
        items.push(parseInline(m[1]));
        i++;
      }
      blocks.push({ type: 'list', ordered: false, start: 1, items });
      continue;
    }
    m = NUMBERED.exec(line);
    if (m) {
      flush();
      const start = Number(m[1]);
      const items: Inline[][] = [];
      while (i < lines.length && (m = NUMBERED.exec(lines[i]))) {
        items.push(parseInline(m[2]));
        i++;
      }
      blocks.push({ type: 'list', ordered: true, start, items });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
    i++;
  }
  flush();
  return blocks;
}

/** Parse a stored message body into renderable blocks. */
export function parseMessage(body: string): Block[] {
  const blocks: Block[] = [];
  for (const part of splitFences(body.replace(/\r\n?/g, '\n'))) {
    if (part.code) blocks.push({ type: 'code', text: part.text });
    else blocks.push(...parseLines(part.text.split('\n'), 0));
  }
  return blocks;
}

/** Visit every inline segment of a parsed message (code blocks are skipped). */
export function walkInline(blocks: Block[], fn: (s: Inline) => void) {
  const visit = (list: Inline[]) => {
    for (const s of list) {
      fn(s);
      if (s.type === 'bold' || s.type === 'italic' || s.type === 'strike') visit(s.children);
    }
  };
  for (const b of blocks) {
    if (b.type === 'paragraph') visit(b.children);
    else if (b.type === 'list') b.items.forEach(visit);
    else if (b.type === 'quote') walkInline(b.children, fn);
  }
}

/** http(s) URLs in a body, in order, de-duplicated, ignoring code. */
export function extractUrls(body: string, max = Infinity): string[] {
  const out: string[] = [];
  walkInline(parseMessage(body), (s) => {
    if (s.type === 'link' && !out.includes(s.url) && out.length < max) out.push(s.url);
  });
  return out;
}

/** Channel ids referenced with `<#id>`. */
export function extractChannelLinks(body: string): string[] {
  const ids = new Set<string>();
  for (const m of body.matchAll(CHANNEL_LINK_RE)) ids.add(m[1]);
  return [...ids];
}

export interface PlainTextOptions {
  userName?: (id: string) => string | undefined;
  groupName?: (id: string) => string | undefined;
  channelName?: (id: string) => string | undefined;
  emoji?: (name: string) => string | undefined;
}

/** Plain text for one inline list (used for previews, notifications and `parseBody`). */
export function inlineToPlain(list: Inline[], o: PlainTextOptions = {}): string {
  return list
    .map((s) => {
      switch (s.type) {
        case 'text':
        case 'code':
        case 'broadcast':
          return s.text;
        case 'bold':
        case 'italic':
        case 'strike':
          return inlineToPlain(s.children, o);
        case 'link':
          return s.label ?? s.url;
        case 'mention':
          return `@${o.userName?.(s.userId) ?? 'unknown'}`;
        case 'group':
          return `@${o.groupName?.(s.groupId) ?? 'unknown-group'}`;
        case 'channel':
          return `#${o.channelName?.(s.channelId) ?? 'private-channel'}`;
        case 'emoji':
          return o.emoji?.(s.name) ?? `:${s.name}:`;
        case 'br':
          return '\n';
      }
    })
    .join('');
}

/** Whole message as plain text (formatting markers removed). */
export function messageToPlain(body: string, o: PlainTextOptions = {}): string {
  const out: string[] = [];
  const block = (b: Block): string => {
    switch (b.type) {
      case 'paragraph':
        return inlineToPlain(b.children, o);
      case 'code':
        return b.text;
      case 'quote':
        return b.children.map(block).join('\n');
      case 'list':
        return b.items.map((it, i) => `${b.ordered ? `${b.start + i}.` : '•'} ${inlineToPlain(it, o)}`).join('\n');
    }
  };
  for (const b of parseMessage(body)) out.push(block(b));
  return out.join('\n');
}
