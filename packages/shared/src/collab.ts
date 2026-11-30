/**
 * Collaboration surfaces: polls, canvases (collaborative rich documents), lists (simple
 * trackers) and channel bookmarks. Shared by server, web and mobile so validation, permission
 * rules, labels and export formats always agree.
 *
 * Permissions follow channel visibility everywhere:
 *  - a poll lives in a message, so whoever can see the message sees the poll; channel members vote;
 *  - a channel canvas belongs to its channel: members edit (guests view), and non-members who can
 *    preview a public channel can view it;
 *  - standalone canvases and lists are private to their creator until shared with specific
 *    people, the members of a channel, or the whole workspace (never guests), each with
 *    "can view" or "can edit";
 *  - bookmarks are edited by channel members (guests read-only) unless the channel restricts them
 *    to managers (workspace admins and the channel's creator).
 *
 * Only type imports from ./types here.
 */
import { DELETED_USER_ID, DELETED_USER_NAME } from './harden';
import type { Channel, Role } from './types';
import { isManagerOf } from './chan';

// ======================================================================== polls

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 10;
export const POLL_QUESTION_MAX = 300;
export const POLL_OPTION_MAX = 140;

export interface PollOption {
  id: string;
  text: string;
  count: number;
  /** Who chose this option (left out for anonymous polls). */
  voterIds?: string[];
}

export interface Poll {
  messageId: string;
  question: string;
  options: PollOption[];
  /** Several options may be chosen. */
  multiple: boolean;
  /** Nobody (not even the creator or admins) can see who voted for what. */
  anonymous: boolean;
  /** Voting stops automatically at this time. */
  closesAt: string | null;
  /** Closed early by the creator or an admin. */
  closedAt: string | null;
  closedBy: string | null;
  createdBy: string | null;
  /** Number of votes cast (a person choosing two options counts twice). */
  totalVotes: number;
  /** Number of people who voted. */
  voterCount: number;
  /** The viewer's own choices — only in per-viewer responses, never in channel broadcasts. */
  myVotes?: string[];
}

declare module './types' {
  interface Message {
    // ---- collab
    /** A poll posted with this message (same for every viewer; see `Poll.myVotes`). */
    poll?: Poll | null;
  }
}

export interface NewPollInput {
  question: string;
  options: string[];
  multiple?: boolean;
  anonymous?: boolean;
  closesAt?: string | null;
  parentId?: string;
}

/** Error text for a poll that can't be created, or null. */
export function validatePollInput(p: NewPollInput, now = Date.now()): string | null {
  const q = (p.question ?? '').trim();
  if (!q) return 'Add a question';
  if (q.length > POLL_QUESTION_MAX) return `Questions can be up to ${POLL_QUESTION_MAX} characters`;
  const opts = (p.options ?? []).map((o) => o.trim()).filter(Boolean);
  if (opts.length < POLL_MIN_OPTIONS) return `Add at least ${POLL_MIN_OPTIONS} options`;
  if (opts.length > POLL_MAX_OPTIONS) return `Polls can have up to ${POLL_MAX_OPTIONS} options`;
  if (opts.some((o) => o.length > POLL_OPTION_MAX)) return `Options can be up to ${POLL_OPTION_MAX} characters`;
  if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) return 'Each option must be different';
  if (p.closesAt) {
    const t = new Date(p.closesAt).getTime();
    if (!Number.isFinite(t)) return 'Pick a valid closing time';
    if (t <= now) return 'The closing time must be in the future';
    if (t > now + 366 * 86_400_000) return 'Polls can stay open for up to a year';
  }
  return null;
}

/**
 * `/poll "Question" "Option A" "Option B"` → question and options. Straight or curly quotes;
 * without quotes, `Question? A, B, C` also works.
 */
export function parsePollCommand(args: string): { question: string; options: string[] } | { error: string } {
  const text = args.trim();
  const quoted = [...text.matchAll(/["“”]([^"“”]*)["“”]/g)].map((m) => m[1].trim()).filter(Boolean);
  let question = '';
  let options: string[] = [];
  if (quoted.length) {
    [question, ...options] = quoted;
  } else {
    const m = /^(.+?\?)\s*(.*)$/.exec(text);
    if (m) {
      question = m[1].trim();
      options = m[2].split(/[,;|]/).map((s) => s.trim()).filter(Boolean);
    }
  }
  const err = validatePollInput({ question, options });
  if (err) return { error: err };
  return { question, options };
}

export function isPollClosed(p: Pick<Poll, 'closedAt' | 'closesAt'>, now = Date.now()): boolean {
  return !!p.closedAt || (!!p.closesAt && new Date(p.closesAt).getTime() <= now);
}

/** The creator or a workspace admin can close (or reopen) a poll. */
export function canClosePoll(role: Role, userId: string, p: Pick<Poll, 'createdBy'>): boolean {
  return p.createdBy === userId || role === 'owner' || role === 'admin';
}

/** Why the viewer can't vote, or null when they can. */
export function voteBlocker(p: Pick<Poll, 'closedAt' | 'closesAt'>, channel: Pick<Channel, 'isMember' | 'isArchived'>, now = Date.now()): string | null {
  if (isPollClosed(p, now)) return 'This poll is closed';
  if (channel.isArchived) return 'This channel is archived';
  if (!channel.isMember) return 'Join the conversation to vote';
  return null;
}

/** The viewer's own choices: from a per-viewer response, else (named polls) from the voter lists. */
export function pollMyVotes(p: Poll, userId: string): string[] {
  if (p.myVotes) return p.myVotes;
  if (p.anonymous) return [];
  return p.options.filter((o) => o.voterIds?.includes(userId)).map((o) => o.id);
}

/** Share of the votes for an option, 0–100 (rounded). */
export function pollPercent(p: Pick<Poll, 'totalVotes'>, o: Pick<PollOption, 'count'>): number {
  return p.totalVotes ? Math.round((o.count / p.totalVotes) * 100) : 0;
}

/** Plain-text fallback body of a poll message (search, notifications, older clients). */
export function pollFallbackBody(question: string): string {
  return `📊 Poll: ${question.trim()}`;
}

// ======================================================================== sharing (canvases & lists)

export type CollabKind = 'canvas' | 'list';
export type CollabLevel = 'view' | 'edit';
export type CollabPrincipal = 'user' | 'channel' | 'workspace';

export interface CollabShare {
  principalType: CollabPrincipal;
  /** User id, channel id, or the workspace id. */
  principalId: string;
  level: CollabLevel;
}

export const COLLAB_TITLE_MAX = 200;
export const MAX_SHARES = 100;

/** "Only you", "3 people", "#design", "Everyone in the workspace" — for the share button. */
export function accessLabel(shares: CollabShare[], channelName?: (id: string) => string | undefined): string {
  if (shares.some((s) => s.principalType === 'workspace')) return 'Everyone in the workspace';
  const chans = shares.filter((s) => s.principalType === 'channel');
  const people = shares.filter((s) => s.principalType === 'user');
  const parts: string[] = [];
  if (chans.length === 1) parts.push(`#${channelName?.(chans[0].principalId) ?? 'channel'}`);
  else if (chans.length > 1) parts.push(`${chans.length} channels`);
  if (people.length) parts.push(`${people.length} ${people.length === 1 ? 'person' : 'people'}`);
  return parts.length ? parts.join(' and ') : 'Only you';
}

export const levelRank = (l: CollabLevel | null | undefined) => (l === 'edit' ? 2 : l === 'view' ? 1 : 0);
export const maxLevel = (a: CollabLevel | null, b: CollabLevel | null): CollabLevel | null => (levelRank(a) >= levelRank(b) ? a : b);

// ======================================================================== canvases

/** ProseMirror-style JSON of a canvas (what TipTap produces); mobile renders it natively. */
export interface CanvasNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: CanvasNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

export interface CanvasSummary {
  id: string;
  workspaceId: string;
  title: string;
  /** Set for a channel's own canvas (its "Canvas" tab). */
  channelId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  /** What the viewer can do. */
  level: CollabLevel;
  /** Rename, share, delete, restore versions. */
  canManage: boolean;
  /** First words of the text (lists of canvases, cards). */
  snippet?: string;
}

export interface Canvas extends CanvasSummary {
  doc: CanvasNode;
  /** Who it's shared with (standalone canvases; empty for channel canvases). */
  shares: CollabShare[];
}

export interface CanvasVersion {
  id: string;
  createdAt: string;
  createdBy: string | null;
  reason: 'auto' | 'manual' | 'restore';
  title: string;
}

/** Version history: an automatic snapshot at most this often while people edit. */
export const CANVAS_VERSION_INTERVAL_MS = 10 * 60 * 1000;
/** Largest Yjs update a client may send at once. */
export const CANVAS_MAX_UPDATE_BYTES = 1024 * 1024;
/** Largest stored canvas state. */
export const CANVAS_MAX_STATE_BYTES = 8 * 1024 * 1024;
/** The Y.XmlFragment the editor binds to (TipTap's default). */
export const CANVAS_FRAGMENT = 'default';

/** `@` for people, `#` for channel links (one mention node type with a trigger char, as TipTap stores it). */
export const mentionChar = (n: CanvasNode) => (n.attrs?.mentionSuggestionChar === '#' ? '#' : '@');

const textOf = (n: CanvasNode): string => (n.type === 'text' ? (n.text ?? '') : (n.content ?? []).map(textOf).join(n.type === 'hardBreak' ? '\n' : ''));

/** Plain text of a canvas (search index, snippets). */
export function canvasToText(doc: CanvasNode): string {
  const out: string[] = [];
  const walk = (n: CanvasNode) => {
    if (n.type === 'mention') {
      out.push(`${mentionChar(n)}${String(n.attrs?.label ?? '')}`);
      return;
    }
    if (n.type === 'text') {
      out.push(n.text ?? '');
      return;
    }
    if (n.type === 'hardBreak') out.push('\n');
    for (const c of n.content ?? []) walk(c);
    if (BLOCKS.has(n.type)) out.push('\n');
  };
  walk(doc);
  return out.join('').replace(/\n{3,}/g, '\n\n').trim();
}
const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'taskItem', 'blockquote', 'codeBlock', 'horizontalRule', 'tableRow', 'image']);

function inlineMd(nodes: CanvasNode[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return '  \n';
      if (n.type === 'mention') return `${mentionChar(n)}${String(n.attrs?.label ?? '')}`;
      if (n.type === 'image') return `![${String(n.attrs?.alt ?? 'image')}]()`;
      if (n.type !== 'text') return inlineMd(n.content);
      const raw = n.text ?? '';
      // Emphasis can't start or end with a space in Markdown: keep spaces outside the markers.
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw)!;
      if (!core) return raw;
      let t = core;
      const marks = new Set((n.marks ?? []).map((m) => m.type));
      if (marks.has('code')) t = '`' + t + '`';
      else {
        t = t.replace(/([\\*_~`[\]])/g, '\\$1');
        if (marks.has('bold')) t = `**${t}**`;
        if (marks.has('italic')) t = `_${t}_`;
        if (marks.has('strike')) t = `~~${t}~~`;
      }
      const link = n.marks?.find((m) => m.type === 'link');
      if (link && typeof link.attrs?.href === 'string') t = `[${t}](${link.attrs.href})`;
      return lead + t + trail;
    })
    .join('');
}

/** Markdown export ("Download as Markdown"). */
export function canvasToMarkdown(doc: CanvasNode, title?: string): string {
  const lines: string[] = [];
  if (title) lines.push(`# ${title}`, '');
  const block = (n: CanvasNode, indent = '') => {
    switch (n.type) {
      case 'heading': {
        const lvl = Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1)));
        lines.push(`${'#'.repeat(lvl)} ${inlineMd(n.content)}`, '');
        return;
      }
      case 'paragraph':
        lines.push(indent + inlineMd(n.content), ...(indent ? [] : ['']));
        return;
      case 'blockquote': {
        const inner: string[] = [];
        for (const c of n.content ?? []) inner.push(c.type === 'paragraph' ? inlineMd(c.content) : textOf(c));
        for (const l of inner) lines.push(`> ${l}`);
        lines.push('');
        return;
      }
      case 'codeBlock':
        lines.push('```' + String(n.attrs?.language ?? ''), textOf(n), '```', '');
        return;
      case 'horizontalRule':
        lines.push('---', '');
        return;
      case 'image':
        lines.push(`![${String(n.attrs?.alt ?? 'image')}]()`, '');
        return;
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        let i = Number(n.attrs?.start ?? 1);
        for (const item of n.content ?? []) {
          const mark = n.type === 'orderedList' ? `${i++}.` : n.type === 'taskList' ? `- [${item.attrs?.checked ? 'x' : ' '}]` : '-';
          const [first, ...rest] = item.content ?? [];
          lines.push(`${indent}${mark} ${first ? inlineMd(first.content) : ''}`);
          for (const r of rest) block(r, indent + '  ');
        }
        if (!indent) lines.push('');
        return;
      }
      case 'table': {
        const rows = (n.content ?? []).map((r) => (r.content ?? []).map((c) => (c.content ?? []).map((p) => inlineMd(p.content)).join(' ').replace(/\|/g, '\\|')));
        if (!rows.length) return;
        const w = Math.max(...rows.map((r) => r.length));
        const pad = (r: string[]) => [...r, ...Array(w - r.length).fill('')];
        lines.push(`| ${pad(rows[0]).join(' | ')} |`, `| ${Array(w).fill('---').join(' | ')} |`);
        for (const r of rows.slice(1)) lines.push(`| ${pad(r).join(' | ')} |`);
        lines.push('');
        return;
      }
      default:
        for (const c of n.content ?? []) block(c, indent);
    }
  };
  for (const c of doc.content ?? []) block(c);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** Checklist items in document order (mobile toggles them by index). */
export function canvasTaskItems(doc: CanvasNode): CanvasNode[] {
  const out: CanvasNode[] = [];
  const walk = (n: CanvasNode) => {
    if (n.type === 'taskItem') out.push(n);
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return out;
}

/** A readable, stable colour for someone's live cursor. */
export function cursorColor(userId: string): string {
  const palette = ['#e5484d', '#d6409f', '#8e4ec6', '#5b5bd6', '#0090ff', '#12a594', '#30a46c', '#f76b15', '#ad7f58', '#3e63dd'];
  let h = 0;
  for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}

// ======================================================================== lists

export type ListColumnType = 'text' | 'person' | 'date' | 'select' | 'checkbox' | 'number';
export const LIST_COLUMN_TYPES: { type: ListColumnType; label: string }[] = [
  { type: 'text', label: 'Text' },
  { type: 'person', label: 'Person' },
  { type: 'date', label: 'Date' },
  { type: 'select', label: 'Select' },
  { type: 'checkbox', label: 'Checkbox' },
  { type: 'number', label: 'Number' },
];

export interface ListSelectOption {
  id: string;
  label: string;
  color: string;
}

export interface ListColumn {
  id: string;
  name: string;
  type: ListColumnType;
  /** Choices of a select column. */
  options?: ListSelectOption[];
}

export interface List {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  columns: ListColumn[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  level: CollabLevel;
  canManage: boolean;
  shares: CollabShare[];
  itemCount?: number;
}

export type ListValue = string | number | boolean | null;

export interface ListItem {
  id: string;
  listId: string;
  /** Column id → value (text, person id, YYYY-MM-DD, option id, boolean, number). */
  values: Record<string, ListValue>;
  position: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  commentCount: number;
}

export interface ListComment {
  id: string;
  itemId: string;
  userId: string;
  body: string;
  createdAt: string;
}

export const LIST_MAX_COLUMNS = 30;
export const LIST_MAX_OPTIONS = 50;
export const LIST_TEXT_MAX = 4000;
export const LIST_MAX_ITEMS = 5000;
export const SELECT_COLORS = ['gray', 'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'pink'] as const;

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Error text for an invalid set of columns, or null. The first column is the item's title (text). */
export function validateColumns(cols: ListColumn[]): string | null {
  if (!Array.isArray(cols) || cols.length === 0) return 'A list needs at least one column';
  if (cols.length > LIST_MAX_COLUMNS) return `Lists can have up to ${LIST_MAX_COLUMNS} columns`;
  if (cols[0].type !== 'text') return 'The first column is the item name and must be text';
  const ids = new Set<string>();
  for (const c of cols) {
    if (!c || typeof c !== 'object') return 'Invalid column';
    if (!ID_RE.test(c.id ?? '')) return 'Invalid column id';
    if (ids.has(c.id)) return 'Column ids must be unique';
    ids.add(c.id);
    const name = (c.name ?? '').trim();
    if (!name || name.length > 80) return 'Column names must be 1–80 characters';
    if (!LIST_COLUMN_TYPES.some((t) => t.type === c.type)) return `Unknown column type “${String(c.type)}”`;
    if (c.type === 'select') {
      const opts = c.options ?? [];
      if (opts.length > LIST_MAX_OPTIONS) return `Select columns can have up to ${LIST_MAX_OPTIONS} options`;
      const oids = new Set<string>();
      for (const o of opts) {
        if (!ID_RE.test(o.id ?? '') || oids.has(o.id)) return 'Select options need unique ids';
        oids.add(o.id);
        if (!(o.label ?? '').trim() || o.label.length > 80) return 'Option names must be 1–80 characters';
        if (!(SELECT_COLORS as readonly string[]).includes(o.color)) return 'Unknown option colour';
      }
    } else if (c.options !== undefined && c.options.length) return 'Only select columns have options';
  }
  return null;
}

/** Check (and normalise) one cell value against its column. null clears the cell. */
export function validateListValue(col: ListColumn, v: unknown): { ok: true; value: ListValue } | { ok: false; error: string } {
  if (v === null || v === undefined || v === '') return { ok: true, value: null };
  switch (col.type) {
    case 'text':
      if (typeof v !== 'string') return { ok: false, error: `${col.name} must be text` };
      if (v.length > LIST_TEXT_MAX) return { ok: false, error: `${col.name} is too long` };
      return { ok: true, value: v };
    case 'number': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, error: `${col.name} must be a number` };
      return { ok: true, value: n };
    }
    case 'checkbox':
      if (typeof v !== 'boolean') return { ok: false, error: `${col.name} must be checked or unchecked` };
      return { ok: true, value: v };
    case 'date': {
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { ok: false, error: `${col.name} must be a date (YYYY-MM-DD)` };
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return { ok: false, error: `${col.name} must be a real date` };
      return { ok: true, value: v };
    }
    case 'select':
      if (typeof v !== 'string' || !(col.options ?? []).some((o) => o.id === v)) return { ok: false, error: `Pick one of the options for ${col.name}` };
      return { ok: true, value: v };
    case 'person':
      if (typeof v !== 'string' || !UUID_RE.test(v)) return { ok: false, error: `${col.name} must be a person` };
      return { ok: true, value: v.toLowerCase() };
  }
  return { ok: false, error: 'Unknown column' };
}

/** Validate a set of cell changes. Unknown columns are rejected. */
export function validateListValues(columns: ListColumn[], values: Record<string, unknown>): { ok: true; values: Record<string, ListValue> } | { ok: false; error: string } {
  const out: Record<string, ListValue> = {};
  for (const [k, v] of Object.entries(values ?? {})) {
    const col = columns.find((c) => c.id === k);
    if (!col) return { ok: false, error: 'Unknown column' };
    const r = validateListValue(col, v);
    if (!r.ok) return r;
    out[k] = r.value;
  }
  return { ok: true, values: out };
}

/** Human text for a cell (table, cards, CSV). */
export function listCellText(col: ListColumn, v: ListValue | undefined, nameOf: (userId: string) => string | undefined = () => undefined): string {
  if (v === null || v === undefined) return '';
  switch (col.type) {
    case 'checkbox':
      return v ? 'Yes' : 'No';
    case 'select':
      return col.options?.find((o) => o.id === v)?.label ?? '';
    case 'person':
      return personName(String(v), nameOf);
    default:
      return String(v);
  }
}

/** Sort comparator for one column (empty cells last). */
export function compareListValues(col: ListColumn, a: ListValue | undefined, b: ListValue | undefined, nameOf?: (id: string) => string | undefined): number {
  const ea = a === null || a === undefined || a === '';
  const eb = b === null || b === undefined || b === '';
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
  if (col.type === 'number') return (a as number) - (b as number);
  if (col.type === 'checkbox') return a === b ? 0 : a ? -1 : 1;
  if (col.type === 'select') {
    const idx = (x: unknown) => (col.options ?? []).findIndex((o) => o.id === x);
    return idx(a) - idx(b);
  }
  return listCellText(col, a ?? null, nameOf).localeCompare(listCellText(col, b ?? null, nameOf));
}

export interface ListFilter {
  columnId: string;
  /** contains (text) · is (select/person/checkbox) · empty / not empty */
  op: 'contains' | 'is' | 'empty' | 'notEmpty';
  value?: ListValue;
}

export function itemMatches(columns: ListColumn[], item: Pick<ListItem, 'values'>, filters: ListFilter[], query = '', nameOf?: (id: string) => string | undefined): boolean {
  for (const f of filters) {
    const col = columns.find((c) => c.id === f.columnId);
    if (!col) continue;
    const v = item.values[col.id];
    const empty = v === null || v === undefined || v === '';
    if (f.op === 'empty' && !empty) return false;
    if (f.op === 'notEmpty' && empty) return false;
    if (f.op === 'is' && (col.type === 'checkbox' ? !!v !== !!f.value : v !== f.value)) return false;
    if (f.op === 'contains' && !listCellText(col, v ?? null, nameOf).toLowerCase().includes(String(f.value ?? '').toLowerCase())) return false;
  }
  const q = query.trim().toLowerCase();
  if (q && !columns.some((c) => listCellText(c, item.values[c.id] ?? null, nameOf).toLowerCase().includes(q))) return false;
  return true;
}

const csvCell = (s: string) => {
  // Neutralise spreadsheet formulas, then quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV export ("Export CSV"). */
export function listToCsv(columns: ListColumn[], items: Pick<ListItem, 'values'>[], nameOf?: (id: string) => string | undefined): string {
  const rows = [columns.map((c) => csvCell(c.name)).join(',')];
  for (const it of items) rows.push(columns.map((c) => csvCell(listCellText(c, it.values[c.id] ?? null, nameOf))).join(','));
  return rows.join('\r\n') + '\r\n';
}

/** A ready-to-use starter list. */
export function defaultListColumns(): ListColumn[] {
  return [
    { id: 'name', name: 'Item', type: 'text' },
    {
      id: 'status',
      name: 'Status',
      type: 'select',
      options: [
        { id: 'todo', label: 'Not started', color: 'gray' },
        { id: 'doing', label: 'In progress', color: 'blue' },
        { id: 'done', label: 'Done', color: 'green' },
      ],
    },
    { id: 'owner', name: 'Assignee', type: 'person' },
    { id: 'due', name: 'Due', type: 'date' },
  ];
}

/** A short random id for new columns/options (client side). */
export function shortId(): string {
  return Math.random().toString(36).slice(2, 10);
}

// ======================================================================== bookmarks

export type BookmarkKind = 'link' | 'canvas' | 'list' | 'folder';
/** Who may add, edit and reorder a channel's bookmarks. */
export type BookmarksPolicy = 'members' | 'managers';

export interface Bookmark {
  id: string;
  channelId: string;
  kind: BookmarkKind;
  title: string;
  url: string | null;
  emoji: string | null;
  /** Canvas or list id for those kinds. */
  refId: string | null;
  /** Folder it sits in. */
  parentId: string | null;
  position: number;
  createdBy: string | null;
  createdAt: string;
}

export interface BookmarksState {
  bookmarks: Bookmark[];
  policy: BookmarksPolicy;
  canEdit: boolean;
  canSetPolicy: boolean;
}

export const BOOKMARK_TITLE_MAX = 120;
export const MAX_BOOKMARKS = 100;

/** Managers of a channel: workspace admins and its channel managers (chan). */
export function isChannelManager(role: Role, userId: string, channel: Pick<Channel, 'createdBy'> & { managerIds?: string[] }): boolean {
  return role === 'owner' || role === 'admin' || (role !== 'guest' && isManagerOf(userId, channel)); // chan: channel managers
}

export function canEditBookmarks(role: Role, userId: string, channel: Pick<Channel, 'isMember' | 'isArchived' | 'createdBy' | 'managerIds'>, policy: BookmarksPolicy): boolean {
  if (channel.isArchived || !channel.isMember || role === 'guest') return false;
  return policy === 'members' || isChannelManager(role, userId, channel);
}

/** Only http(s) and mailto links — never javascript:, data: and friends. */
export function isSafeBookmarkUrl(url: string): boolean {
  if (url.length > 2000) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/** Title to show for a link bookmark with no title: the host name. */
export function bookmarkFallbackTitle(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

// ======================================================================== links & search

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Canvas and list links on any host, or the huddle:// app scheme. */
export const COLLAB_LINK_RE = new RegExp(`(?:https?://[^\\s/<>]+|huddle:/)/w/(${UUID})/(canvas|list)/(${UUID})`, 'gi');

export interface CollabLink {
  workspaceId: string;
  kind: CollabKind;
  id: string;
}

export function collabPath(workspaceId: string, kind: CollabKind, id: string): string {
  return `/w/${workspaceId}/${kind}/${id}`;
}

export function parseCollabLink(url: string): CollabLink | null {
  const re = new RegExp(`^${COLLAB_LINK_RE.source}(?:[?#][^\\s]*)?$`, 'i');
  const m = re.exec(url.trim());
  return m ? { workspaceId: m[1].toLowerCase(), kind: m[2].toLowerCase() as CollabKind, id: m[3].toLowerCase() } : null;
}

/** Canvas/list links in a message body (deduplicated, at most `max`). */
export function extractCollabLinks(body: string, max = 3): CollabLink[] {
  const seen = new Set<string>();
  const out: CollabLink[] = [];
  for (const m of body.matchAll(COLLAB_LINK_RE)) {
    const id = m[3].toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ workspaceId: m[1].toLowerCase(), kind: m[2].toLowerCase() as CollabKind, id });
    if (out.length >= max) break;
  }
  return out;
}

/** A card for a canvas/list link (only returned to people who can open it). */
export interface CollabCard {
  kind: CollabKind;
  id: string;
  title: string;
  snippet: string;
  updatedAt: string;
  level: CollabLevel;
  /** Lists: number of items. */
  itemCount?: number;
}

export interface CollabSearchHit {
  kind: 'canvas' | 'list' | 'list_item';
  id: string;
  title: string;
  snippet: string;
  /** For list items: the list they belong to. */
  listId?: string;
  listTitle?: string;
  /** Channel canvases: their channel. */
  channelId?: string | null;
  updatedAt: string;
}

/** Everything the viewer can open: canvases (standalone + channel) and lists. */
export interface CollabLibrary {
  canvases: CanvasSummary[];
  lists: (Omit<List, 'shares' | 'columns'> & { itemCount: number })[];
}

/** A person's name in collab UI: "Deleted user" for deleted accounts (harden P0-9), else the lookup, else `fallback`. */
export function personName(id: string | null | undefined, nameOf: (userId: string) => string | undefined, fallback = 'Former member'): string {
  if (!id || id === DELETED_USER_ID) return DELETED_USER_NAME;
  return nameOf(id) ?? fallback;
}
