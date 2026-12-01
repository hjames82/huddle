import * as Y from 'yjs';
import { CANVAS_FRAGMENT, CANVAS_MAX_STATE_BYTES, CANVAS_VERSION_INTERVAL_MS, canvasToText, type CanvasNode } from '@huddle/shared';
import { one, q, tx, type Queryable } from '../../db';
import { badRequest } from '../errors';

/**
 * Canvas persistence. Clients sync with Yjs over Socket.IO; the server never needs a live
 * document to relay: it appends each update to `canvas_updates` and serves merged state.
 * A debounced compaction folds the updates into `canvases.ydoc`, refreshes the JSON/plain-text
 * copies (mobile rendering, search, Markdown export) and takes a version snapshot every
 * CANVAS_VERSION_INTERVAL_MS while people keep editing. Works with several API instances:
 * all state is in Postgres.
 */

const COMPACT_DELAY_MS = Number(process.env.CANVAS_COMPACT_DELAY_MS ?? 2000);
const COMPACT_AFTER_UPDATES = 200;

const toU8 = (b: Buffer | Uint8Array | null | undefined) => (b ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null);

/** Full merged state of a canvas (compacted snapshot + pending updates). */
export async function loadState(canvasId: string, db?: Queryable): Promise<Uint8Array> {
  const [row, ups] = await Promise.all([
    one<{ ydoc: Buffer | null }>(`SELECT ydoc FROM canvases WHERE id=$1`, [canvasId], db),
    q<{ update: Buffer }>(`SELECT update FROM canvas_updates WHERE canvas_id=$1 ORDER BY id`, [canvasId], db),
  ]);
  const parts = [toU8(row?.ydoc), ...ups.map((u) => toU8(u.update))].filter((x): x is Uint8Array => !!x && x.byteLength > 0);
  if (parts.length === 0) return Y.encodeStateAsUpdate(new Y.Doc());
  return parts.length === 1 ? parts[0] : Y.mergeUpdates(parts);
}

/** Throws a 400 for bytes that aren't a Yjs update. */
export function checkUpdate(update: Uint8Array) {
  try {
    Y.decodeUpdate(update);
  } catch {
    throw badRequest('Invalid canvas update');
  }
}

/** What a client with `stateVector` is missing, and the server's own state vector. */
export async function syncStep(canvasId: string, stateVector?: Uint8Array | null) {
  const state = await loadState(canvasId);
  const update = stateVector && stateVector.byteLength ? Y.diffUpdate(state, stateVector) : state;
  return { update, stateVector: Y.encodeStateVectorFromUpdate(state) };
}

const timers = new Map<string, NodeJS.Timeout>();

/** Persist a client update and schedule compaction. */
export async function appendUpdate(canvasId: string, update: Uint8Array, userId: string | null) {
  checkUpdate(update);
  const size = await one<{ size: string; n: string }>(
    `SELECT COALESCE(octet_length(ydoc),0) + COALESCE((SELECT sum(octet_length(update)) FROM canvas_updates WHERE canvas_id=$1),0) AS size,
            (SELECT count(*) FROM canvas_updates WHERE canvas_id=$1) AS n
     FROM canvases WHERE id=$1`,
    [canvasId],
  );
  if (!size) throw badRequest('Canvas not found');
  if (Number(size.size) + update.byteLength > CANVAS_MAX_STATE_BYTES) throw badRequest('This canvas is too large');
  await q(`INSERT INTO canvas_updates (canvas_id, update, user_id) VALUES ($1,$2,$3)`, [canvasId, Buffer.from(update), userId]);
  await q(`UPDATE canvases SET updated_at=now(), updated_by=$2 WHERE id=$1`, [canvasId, userId]);
  scheduleCompact(canvasId, Number(size.n) + 1 >= COMPACT_AFTER_UPDATES ? 0 : COMPACT_DELAY_MS);
}

export function scheduleCompact(canvasId: string, delay = COMPACT_DELAY_MS) {
  const prev = timers.get(canvasId);
  if (prev) clearTimeout(prev);
  timers.set(
    canvasId,
    setTimeout(() => {
      timers.delete(canvasId);
      compactCanvas(canvasId).catch(() => {});
    }, delay),
  );
}

/** Compact now (tests, shutdown). */
export async function flushCanvases() {
  const ids = [...timers.keys()];
  for (const id of ids) {
    clearTimeout(timers.get(id)!);
    timers.delete(id);
  }
  for (const id of ids) await compactCanvas(id);
}

/** Fold pending updates into the snapshot; refresh JSON/text; snapshot a version when due. */
export async function compactCanvas(canvasId: string, opts: { forceVersion?: 'manual' | 'restore'; userId?: string | null } = {}) {
  return tx(async (c) => {
    const row = await one(`SELECT id, workspace_id, title, ydoc, last_version_at, updated_by FROM canvases WHERE id=$1 FOR UPDATE`, [canvasId], c);
    if (!row) return null;
    const ups = await q<{ id: string; update: Buffer }>(`SELECT id, update FROM canvas_updates WHERE canvas_id=$1 ORDER BY id`, [canvasId], c);
    const parts = [toU8(row.ydoc), ...ups.map((u) => toU8(u.update))].filter((x): x is Uint8Array => !!x && x.byteLength > 0);
    const state = parts.length ? Y.mergeUpdates(parts) : Y.encodeStateAsUpdate(new Y.Doc());
    const doc = stateToJson(state);
    if (ups.length) await q(`DELETE FROM canvas_updates WHERE canvas_id=$1 AND id <= $2`, [canvasId, ups[ups.length - 1].id], c);
    const due = !row.last_version_at || Date.now() - new Date(row.last_version_at).getTime() >= CANVAS_VERSION_INTERVAL_MS;
    const version = opts.forceVersion ?? (ups.length && due ? 'auto' : null);
    await q(
      `UPDATE canvases SET ydoc=$2, doc_json=$3, text_content=$4 ${version ? ', last_version_at=now()' : ''} WHERE id=$1`,
      [canvasId, Buffer.from(state), JSON.stringify(doc), canvasToText(doc).slice(0, 200_000)],
      c,
    );
    if (version) {
      await q(
        `INSERT INTO canvas_versions (canvas_id, workspace_id, state, title, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
        [canvasId, row.workspace_id, Buffer.from(state), row.title, version, opts.userId ?? row.updated_by ?? null],
        c,
      );
    }
    return { state, doc };
  });
}

// ---------------------------------------------------------------- Yjs → JSON

function attrsOf(el: Y.XmlElement): Record<string, unknown> | undefined {
  const a = el.getAttributes() as Record<string, unknown>;
  return Object.keys(a).length ? a : undefined;
}

function textNodes(t: Y.XmlText): CanvasNode[] {
  const out: CanvasNode[] = [];
  for (const op of t.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    if (typeof op.insert === 'string') {
      const marks = Object.entries(op.attributes ?? {}).map(([k, v]) => {
        // y-prosemirror keys overlapping marks as "name--hash".
        const type = k.replace(/--[A-Za-z0-9+/=]+$/, '');
        return v && typeof v === 'object' && Object.keys(v as object).length ? { type, attrs: v as Record<string, unknown> } : { type };
      });
      out.push(marks.length ? { type: 'text', text: op.insert, marks } : { type: 'text', text: op.insert });
    } else if (op.insert instanceof Y.XmlElement) out.push(elementJson(op.insert));
  }
  return out;
}

function elementJson(el: Y.XmlElement): CanvasNode {
  const content: CanvasNode[] = [];
  for (const ch of el.toArray()) {
    if (ch instanceof Y.XmlText) content.push(...textNodes(ch));
    else if (ch instanceof Y.XmlElement) content.push(elementJson(ch));
  }
  const n: CanvasNode = { type: el.nodeName };
  const a = attrsOf(el);
  if (a) n.attrs = a;
  if (content.length) n.content = content;
  return n;
}

export function docToJson(doc: Y.Doc): CanvasNode {
  const frag = doc.getXmlFragment(CANVAS_FRAGMENT);
  const content: CanvasNode[] = [];
  for (const ch of frag.toArray()) {
    if (ch instanceof Y.XmlElement) content.push(elementJson(ch));
    else if (ch instanceof Y.XmlText) content.push({ type: 'paragraph', content: textNodes(ch) });
  }
  return { type: 'doc', content };
}

export function stateToJson(state: Uint8Array): CanvasNode {
  const d = new Y.Doc();
  Y.applyUpdate(d, state);
  return docToJson(d);
}

/** Current document JSON, including updates not compacted yet. */
export async function currentDoc(canvasId: string): Promise<CanvasNode> {
  return stateToJson(await loadState(canvasId));
}

// ---------------------------------------------------------------- server-side edits

/** Apply `fn` to the live document and persist the resulting update. Returns that update. */
export async function editCanvas(canvasId: string, userId: string, fn: (frag: Y.XmlFragment, doc: Y.Doc) => void): Promise<Uint8Array | null> {
  const d = new Y.Doc();
  Y.applyUpdate(d, await loadState(canvasId));
  const before = Y.encodeStateVector(d);
  d.transact(() => fn(d.getXmlFragment(CANVAS_FRAGMENT), d));
  const update = Y.encodeStateAsUpdate(d, before);
  // An empty update is two zero bytes (no structs, no deletes).
  if (update.byteLength <= 2) return null;
  await appendUpdate(canvasId, update, userId);
  return update;
}

/** Tick / untick the n-th checklist item (document order). */
export function toggleTask(frag: Y.XmlFragment, index: number, checked: boolean): boolean {
  let i = 0;
  let done = false;
  const walk = (el: Y.XmlElement | Y.XmlFragment) => {
    for (const ch of el.toArray()) {
      if (done || !(ch instanceof Y.XmlElement)) continue;
      if (ch.nodeName === 'taskItem') {
        if (i === index) {
          ch.setAttribute('checked', checked as unknown as string);
          done = true;
          return;
        }
        i++;
      }
      walk(ch);
    }
  };
  walk(frag);
  return done;
}

/** Replace the document's content with an older version's (a normal edit, so every client converges). */
export function restoreInto(frag: Y.XmlFragment, versionState: Uint8Array) {
  const old = new Y.Doc();
  Y.applyUpdate(old, versionState);
  const src = old.getXmlFragment(CANVAS_FRAGMENT);
  frag.delete(0, frag.length);
  frag.insert(
    0,
    src.toArray().map((n) => (n as Y.XmlElement | Y.XmlText).clone()),
  );
}

// ---------------------------------------------------------------- Markdown → document (API / MCP writes)

/** Inline Markdown → Yjs text with marks: **bold**, _italic_ / *italic*, ~~strike~~, `code`, [text](https://link). */
function inlineText(src: string): Y.XmlText {
  const t = new Y.XmlText();
  const re = /(\*\*([^*]+)\*\*|~~([^~]+)~~|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)|(?<![\w*])\*([^*\s][^*]*?)\*(?!\*)|(?<!\w)_([^_\s][^_]*?)_(?!\w))/g;
  let at = 0;
  let pos = 0;
  const push = (text: string, attrs?: Record<string, unknown>) => {
    if (!text) return;
    t.insert(pos, text, attrs ?? {});
    pos += text.length;
  };
  for (const m of src.matchAll(re)) {
    push(src.slice(at, m.index));
    if (m[2] !== undefined) push(m[2], { bold: {} });
    else if (m[3] !== undefined) push(m[3], { strike: {} });
    else if (m[4] !== undefined) push(m[4], { code: {} });
    else if (m[5] !== undefined) push(m[5], { link: { href: m[6] } });
    else push(m[7] ?? m[8] ?? '', { italic: {} });
    at = m.index! + m[0].length;
  }
  push(src.slice(at));
  return t;
}

function el(name: string, children: (Y.XmlElement | Y.XmlText)[] = [], attrs: Record<string, unknown> = {}): Y.XmlElement {
  const e = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v as string);
  if (children.length) e.insert(0, children);
  return e;
}

const para = (text: string) => el('paragraph', text ? [inlineText(text)] : []);

/**
 * Block Markdown → canvas nodes (what the TipTap editor uses): headings, paragraphs, bullet /
 * numbered / task lists, quotes, code blocks and rules. Anything else is kept as plain text.
 */
export function markdownToBlocks(md: string): Y.XmlElement[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: Y.XmlElement[] = [];
  const task = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
  const bullet = /^\s*[-*+]\s+(.*)$/;
  const ordered = /^\s*(\d+)[.)]\s+(.*)$/;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++; // closing fence
      const text = new Y.XmlText();
      if (body.length) text.insert(0, body.join('\n'));
      out.push(el('codeBlock', [text], fence[1] ? { language: fence[1] } : {}));
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      out.push(el('heading', [inlineText(h[2].trim())], { level: h[1].length }));
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push(el('horizontalRule'));
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      out.push(el('blockquote', body.filter((l) => l.trim()).map(para)));
      continue;
    }
    if (task.test(line)) {
      const items: Y.XmlElement[] = [];
      for (let m; i < lines.length && (m = task.exec(lines[i])); i++) items.push(el('taskItem', [para(m[2])], { checked: m[1] !== ' ' }));
      out.push(el('taskList', items));
      continue;
    }
    if (bullet.test(line)) {
      const items: Y.XmlElement[] = [];
      for (let m; i < lines.length && !task.test(lines[i]) && (m = bullet.exec(lines[i])); i++) items.push(el('listItem', [para(m[1])]));
      out.push(el('bulletList', items));
      continue;
    }
    if (ordered.test(line)) {
      const start = Number(ordered.exec(line)![1]);
      const items: Y.XmlElement[] = [];
      for (let m; i < lines.length && (m = ordered.exec(lines[i])); i++) items.push(el('listItem', [para(m[2])]));
      out.push(el('orderedList', items, { start }));
      continue;
    }
    // A paragraph: consecutive plain lines.
    const body: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,3}\s|>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i])) body.push(lines[i++].trim());
    if (!body.length) body.push(lines[i++].trim()); // a line that only looked like a block start
    out.push(para(body.join(' ')));
  }
  return out;
}

/** Append Markdown to the end of the document, or replace the whole document with it. */
export function writeMarkdown(frag: Y.XmlFragment, md: string, mode: 'append' | 'replace') {
  const blocks = markdownToBlocks(md);
  if (mode === 'replace') frag.delete(0, frag.length);
  if (blocks.length) frag.insert(frag.length, blocks);
}
