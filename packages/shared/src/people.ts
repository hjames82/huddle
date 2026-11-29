/**
 * People features: user groups, sidebar sections & stars, richer profiles, Slack-style
 * search modifiers and the files browser. Shared by server, web and mobile.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_PEOPLE_SETTINGS from this file.
 */
import type { Attachment, Audience, Channel, Member, Role, WorkspaceSettings } from './types';
import { parseBody, type Segment } from './format';

// ---------------------------------------------------------------- settings

export interface PeopleSettings {
  /** Who may create, edit and delete user groups (like @design). Guests never can. */
  whoCanManageUserGroups: Audience;
}

export const DEFAULT_PEOPLE_SETTINGS: PeopleSettings = {
  whoCanManageUserGroups: 'admins',
};

export function canManageUserGroups(role: Role, s: Pick<WorkspaceSettings, 'whoCanManageUserGroups'>): boolean {
  if (role === 'guest') return false;
  if ((s.whoCanManageUserGroups ?? DEFAULT_PEOPLE_SETTINGS.whoCanManageUserGroups) === 'everyone') return true;
  return role === 'owner' || role === 'admin';
}

/** Files can be deleted by the person who uploaded them, or by an admin. */
export function canDeleteFile(role: Role, userId: string, file: { uploaderId: string | null }): boolean {
  return role === 'owner' || role === 'admin' || (!!file.uploaderId && file.uploaderId === userId);
}

// ---------------------------------------------------------------- user groups

export interface UserGroup {
  id: string;
  workspaceId: string;
  /** Lowercase handle, mentioned as @handle. */
  handle: string;
  name: string;
  description: string;
  memberIds: string[];
  /** Members are added to these channels when they join the group. */
  defaultChannelIds: string[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const GROUP_HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,29}$/;
/** Handles that clash with built-in mentions. */
export const RESERVED_GROUP_HANDLES = ['here', 'channel', 'everyone', 'me', 'you', 'all', 'admins', 'owners'];

export function normalizeGroupHandle(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 30);
}

/** null when fine, otherwise a human-readable problem. */
export function groupHandleProblem(handle: string): string | null {
  if (!handle) return 'Pick a handle, like "design"';
  if (!GROUP_HANDLE_RE.test(handle)) return 'Handles use lowercase letters, numbers, dots, dashes and underscores (max 30)';
  if (RESERVED_GROUP_HANDLES.includes(handle)) return `@${handle} is reserved`;
  return null;
}

/** Group mentions are stored as `<@&groupId>`. */
export const GROUP_MENTION_RE = /<@&([0-9a-f-]{36})>/g;

export function extractGroupMentions(body: string): string[] {
  const ids = new Set<string>();
  for (const m of body.matchAll(GROUP_MENTION_RE)) ids.add(m[1]);
  return [...ids];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `@design` → `<@&id>` for every known group handle typed in the text. */
export function encodeGroupMentions(text: string, groups: Pick<UserGroup, 'id' | 'handle'>[]): string {
  let out = text;
  const sorted = [...groups].sort((a, b) => b.handle.length - a.handle.length);
  for (const g of sorted) {
    out = out.replace(new RegExp(`(^|[\\s(,;:])@${escapeRe(g.handle)}(?![\\w-]|\\.[\\w])`, 'gi'), `$1<@&${g.id}>`);
  }
  return out;
}

/** `<@&id>` → `@handle` (for editing a stored message). */
export function decodeGroupMentions(body: string, groups: Map<string, Pick<UserGroup, 'handle'>> | Record<string, Pick<UserGroup, 'handle'>>): string {
  const get = (id: string) => (groups instanceof Map ? groups.get(id) : groups[id]);
  return body.replace(GROUP_MENTION_RE, (_, id: string) => `@${get(id)?.handle ?? 'unknown-group'}`);
}

export type BodySegment = Segment | { type: 'group'; groupId: string };

/** parseBody plus `<@&groupId>` group mentions (only found in plain-text runs, never inside code). */
export function parseBodyWithGroups(body: string): BodySegment[] {
  const out: BodySegment[] = [];
  for (const seg of parseBody(body)) {
    if (seg.type !== 'text' || !seg.text.includes('<@&')) {
      out.push(seg);
      continue;
    }
    let last = 0;
    for (const m of seg.text.matchAll(GROUP_MENTION_RE)) {
      const i = m.index ?? 0;
      if (i > last) out.push({ type: 'text', text: seg.text.slice(last, i) });
      out.push({ type: 'group', groupId: m[1] });
      last = i + m[0].length;
    }
    if (last < seg.text.length) out.push({ type: 'text', text: seg.text.slice(last) });
  }
  return out;
}

/** Plain-text rendering of group mentions for notifications/snippets. */
export function plainGroupMentions(body: string, groups: Map<string, Pick<UserGroup, 'handle'>> | Record<string, Pick<UserGroup, 'handle'>>): string {
  return decodeGroupMentions(body, groups);
}

// ---------------------------------------------------------------- sidebar

export type SidebarSort = 'alpha' | 'recent';

export interface SidebarSection {
  id: string;
  name: string;
  position: number;
  collapsed: boolean;
}

export interface SidebarItemPref {
  channelId: string;
  sectionId: string | null;
  starred: boolean;
}

export interface SidebarPrefs {
  sort: SidebarSort;
  unreadsOnly: boolean;
  /** Collapsed state of the built-in sections: starred, channels, dms. */
  collapsed: string[];
}

export interface SidebarState extends SidebarPrefs {
  sections: SidebarSection[];
  items: SidebarItemPref[];
  /** channelId → time of the latest top-level message. */
  lastActivity: Record<string, string>;
}

export const DEFAULT_SIDEBAR: SidebarState = { sections: [], items: [], sort: 'alpha', unreadsOnly: false, collapsed: [], lastActivity: {} };

export type BuiltinSection = 'starred' | 'channels' | 'dms';

export interface SidebarGroup {
  /** 'starred' | 'channels' | 'dms' | the custom section id */
  key: string;
  kind: 'builtin' | 'custom';
  title: string;
  collapsed: boolean;
  channels: Channel[];
  /** Number of hidden channels with unread messages when the section is collapsed. */
  unread: number;
}

const isDmKind = (c: Pick<Channel, 'kind'>) => c.kind === 'dm' || c.kind === 'group_dm';

/**
 * Turn the flat channel list into sidebar sections: Starred, custom sections (in order),
 * Channels and Direct messages. Each channel appears exactly once.
 */
export function buildSidebar(
  channels: Channel[],
  st: SidebarState,
  opts: { label: (c: Channel) => string; keepId?: string | null },
): SidebarGroup[] {
  const pref = new Map(st.items.map((i) => [i.channelId, i]));
  const sectionIds = new Set(st.sections.map((s) => s.id));
  const hasUnread = (c: Channel) => !c.muted && ((c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0);
  const sorter = (a: Channel, b: Channel) => {
    if (st.sort === 'recent') {
      const ta = st.lastActivity[a.id] ?? a.createdAt;
      const tb = st.lastActivity[b.id] ?? b.createdAt;
      if (ta !== tb) return ta < tb ? 1 : -1;
    }
    return opts.label(a).localeCompare(opts.label(b));
  };
  const visible = (c: Channel) => !st.unreadsOnly || hasUnread(c) || c.id === opts.keepId;

  const buckets = new Map<string, Channel[]>([['starred', []], ['channels', []], ['dms', []]]);
  for (const s of st.sections) buckets.set(s.id, []);
  for (const c of channels) {
    const p = pref.get(c.id);
    const key = p?.starred ? 'starred' : p?.sectionId && sectionIds.has(p.sectionId) ? p.sectionId : isDmKind(c) ? 'dms' : 'channels';
    buckets.get(key)!.push(c);
  }
  const make = (key: string, kind: SidebarGroup['kind'], title: string, collapsed: boolean): SidebarGroup => {
    const all = buckets.get(key)!.sort(sorter);
    return { key, kind, title, collapsed, channels: all.filter(visible), unread: all.filter(hasUnread).length };
  };
  const groups: SidebarGroup[] = [];
  if (buckets.get('starred')!.length) groups.push(make('starred', 'builtin', 'Starred', st.collapsed.includes('starred')));
  for (const s of [...st.sections].sort((a, b) => a.position - b.position)) groups.push(make(s.id, 'custom', s.name, s.collapsed));
  groups.push(make('channels', 'builtin', 'Channels', st.collapsed.includes('channels')));
  groups.push(make('dms', 'builtin', 'Direct messages', st.collapsed.includes('dms')));
  return groups;
}

// ---------------------------------------------------------------- profiles

export const PRONOUN_PRESETS = ['she/her', 'he/him', 'they/them'];

export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The device's IANA time zone, e.g. "Europe/London". */
export function detectTimeZone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && isValidTimeZone(tz) ? tz : null;
  } catch {
    return null;
  }
}

/** "3:42 PM" in the given zone. */
export function localTimeLabel(tz: string, now: Date = new Date(), locale?: string): string {
  try {
    return now.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone: tz });
  } catch {
    return '';
  }
}

/** Minutes the zone is ahead of UTC at `date`. */
export function timeZoneOffsetMinutes(tz: string, date: Date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(date);
    const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'));
    return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
  } catch {
    return 0;
  }
}

/** "3 hours ahead of you", "same time as you", "1.5 hours behind you". */
export function timeZoneDiffLabel(theirTz: string, myTz: string, now: Date = new Date()): string {
  const d = timeZoneOffsetMinutes(theirTz, now) - timeZoneOffsetMinutes(myTz, now);
  if (d === 0) return 'same time as you';
  const h = Math.abs(d) / 60;
  const n = Number.isInteger(h) ? String(h) : h.toFixed(1);
  return `${n} ${h === 1 ? 'hour' : 'hours'} ${d > 0 ? 'ahead of' : 'behind'} you`;
}

/** A readable zone name: "America/New_York" → "New York". */
export function timeZoneCity(tz: string): string {
  return (tz.split('/').pop() ?? tz).replace(/_/g, ' ');
}

// ---------------------------------------------------------------- search

export type HasFilter = 'link' | 'file' | 'image' | 'reaction' | 'pin';
export type IsFilter = 'thread' | 'saved';
const HAS: HasFilter[] = ['link', 'file', 'image', 'reaction', 'pin'];
const IS: IsFilter[] = ['thread', 'saved'];
export const SEARCH_MODIFIERS = ['from', 'in', 'to', 'with', 'has', 'is', 'before', 'after', 'on', 'during'] as const;
export type SearchModifier = (typeof SEARCH_MODIFIERS)[number];

export interface SearchToken {
  raw: string;
  key?: SearchModifier;
  value?: string;
}

export interface ParsedSearch {
  /** Free text (modifiers removed), passed to full-text search. */
  text: string;
  /** Words/phrases to highlight in results. */
  terms: string[];
  from: string[];
  in: string[];
  with: string[];
  toMe: boolean;
  has: HasFilter[];
  is: IsFilter[];
  /** Inclusive start date (YYYY-MM-DD), in the searcher's time zone. */
  dateFrom?: string;
  /** Exclusive end date (YYYY-MM-DD). */
  dateTo?: string;
  /** Modifiers that couldn't be understood, e.g. "before:soon". */
  invalid: string[];
}

/** Split a query into words, quoted phrases and `key:value` modifiers. */
export function tokenizeSearch(q: string): SearchToken[] {
  const out: SearchToken[] = [];
  const re = /([a-zA-Z]+):("[^"]*"?|\S+)|-?"[^"]*"?|\S+/g;
  for (const m of q.matchAll(re)) {
    const key = m[1]?.toLowerCase() as SearchModifier | undefined;
    if (key && (SEARCH_MODIFIERS as readonly string[]).includes(key)) {
      const value = m[2].replace(/^"|"$/g, '').trim();
      out.push({ raw: m[0], key, value });
    } else out.push({ raw: m[0] });
  }
  return out;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return ymd(new Date(Date.UTC(y, m - 1, d + n)));
}
function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
/** Calendar date (YYYY-MM-DD) of `now` in `tz`, or in the runtime's local zone. */
export function calendarDate(now: Date, tz?: string): string {
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
      const n = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
      return `${n('year')}-${n('month')}-${n('day')}`;
    } catch {
      /* fall through */
    }
  }
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A single day: YYYY-MM-DD, today, yesterday. */
function parseDay(v: string, now: Date, tz?: string): string | null {
  if (v === 'today') return calendarDate(now, tz);
  if (v === 'yesterday') return addDays(calendarDate(now, tz), -1);
  return validDate(v) ? v : null;
}

/** A range [start, end): a day, YYYY-MM, YYYY, a month name, "today", "yesterday". */
export function parseDateRange(v: string, now: Date = new Date(), tz?: string): { start: string; end: string } | null {
  const value = v.toLowerCase();
  const day = parseDay(value, now, tz);
  if (day) return { start: day, end: addDays(day, 1) };
  let m = /^(\d{4})$/.exec(value);
  if (m) return { start: `${m[1]}-01-01`, end: `${Number(m[1]) + 1}-01-01` };
  m = /^(\d{4})-(\d{2})$/.exec(value);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    return { start: `${y}-${pad(mo)}-01`, end: mo === 12 ? `${y + 1}-01-01` : `${y}-${pad(mo + 1)}-01` };
  }
  const idx = MONTHS.findIndex((name) => value.length >= 3 && name.startsWith(value));
  if (idx !== -1) {
    // The most recent such month (this year, or last year if it hasn't happened yet).
    const [cy, cm] = calendarDate(now, tz).split('-').map(Number);
    const y = idx > cm - 1 ? cy - 1 : cy;
    return { start: `${y}-${pad(idx + 1)}-01`, end: idx === 11 ? `${y + 1}-01-01` : `${y}-${pad(idx + 2)}-01` };
  }
  return null;
}

const clean = (v: string) => v.replace(/^[@#]+/, '').trim().toLowerCase();

/**
 * Parse a Slack-style query: `launch from:@ada in:#design has:file after:2026-01-01`.
 * Unknown `key:value` words stay in the text (so URLs still work).
 */
export function parseSearchQuery(q: string, now: Date = new Date(), tz?: string): ParsedSearch {
  const r: ParsedSearch = { text: '', terms: [], from: [], in: [], with: [], toMe: false, has: [], is: [], invalid: [] };
  const text: string[] = [];
  const narrow = (start?: string, end?: string) => {
    if (start && (!r.dateFrom || start > r.dateFrom)) r.dateFrom = start;
    if (end && (!r.dateTo || end < r.dateTo)) r.dateTo = end;
  };
  for (const tok of tokenizeSearch(q)) {
    if (!tok.key) {
      text.push(tok.raw);
      continue;
    }
    const raw = tok.value ?? '';
    const v = clean(raw);
    if (!v) {
      r.invalid.push(tok.raw);
      continue;
    }
    switch (tok.key) {
      case 'from':
        r.from.push(v);
        break;
      case 'in':
        // in:@ada means the DM with Ada; keep the @ so the server can tell.
        r.in.push(raw.trim().startsWith('@') ? `@${v}` : v);
        break;
      case 'to':
        if (v === 'me') r.toMe = true;
        else r.with.push(v);
        break;
      case 'with':
        r.with.push(v);
        break;
      case 'has': {
        const h = (v === 'files' ? 'file' : v === 'links' ? 'link' : v === 'images' ? 'image' : v === 'reactions' ? 'reaction' : v === 'pinned' ? 'pin' : v) as HasFilter;
        if (HAS.includes(h)) !r.has.includes(h) && r.has.push(h);
        else r.invalid.push(tok.raw);
        break;
      }
      case 'is': {
        const i = (v === 'threads' ? 'thread' : v) as IsFilter;
        if (IS.includes(i)) !r.is.includes(i) && r.is.push(i);
        else r.invalid.push(tok.raw);
        break;
      }
      case 'before': {
        const d = parseDay(v, now, tz);
        if (d) narrow(undefined, d);
        else r.invalid.push(tok.raw);
        break;
      }
      case 'after': {
        const d = parseDay(v, now, tz);
        if (d) narrow(addDays(d, 1));
        else r.invalid.push(tok.raw);
        break;
      }
      case 'on':
      case 'during': {
        const range = tok.key === 'on' ? (parseDay(v, now, tz) ? parseDateRange(v, now, tz) : null) : parseDateRange(v, now, tz);
        if (range) narrow(range.start, range.end);
        else r.invalid.push(tok.raw);
        break;
      }
    }
  }
  r.text = text.join(' ').trim();
  r.terms = searchTerms(r.text);
  return r;
}

/** Words and "quoted phrases" to highlight; excluded (-word) and OR are skipped. */
export function searchTerms(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(-?)"([^"]+)"|(\S+)/g)) {
    if (m[1] === '-') continue;
    const t = (m[2] ?? m[3] ?? '').trim();
    if (!t || t.startsWith('-') || t.toLowerCase() === 'or') continue;
    const word = t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (word.length >= 2 && !out.includes(word.toLowerCase())) out.push(word.toLowerCase());
  }
  return out;
}

export function hasSearchCriteria(p: ParsedSearch): boolean {
  return !!(p.text || p.from.length || p.in.length || p.with.length || p.toMe || p.has.length || p.is.length || p.dateFrom || p.dateTo);
}

/** Remove one modifier token (by its raw text) from a query string. */
export function removeSearchToken(q: string, raw: string): string {
  return tokenizeSearch(q)
    .filter((t) => t.raw !== raw)
    .map((t) => t.raw)
    .join(' ');
}

/** Split text into plain/highlighted runs for the given terms (case-insensitive). */
export function highlightRuns(text: string, terms: string[]): { text: string; hit: boolean }[] {
  const ts = terms.filter(Boolean);
  if (!ts.length || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${ts.map(escapeRe).sort((a, b) => b.length - a.length).join('|')})`, 'gi');
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: text.slice(last, i), hit: false });
    out.push({ text: m[0], hit: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

export type SearchTab = 'messages' | 'files' | 'channels' | 'people';

// ---------------------------------------------------------------- files

export type FileKind = 'image' | 'pdf' | 'doc' | 'other';
export type FileTypeFilter = 'all' | 'images' | 'pdfs' | 'docs';

export function fileKind(mimeType: string, filename = ''): FileKind {
  if (/^image\//.test(mimeType)) return 'image';
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(filename)) return 'pdf';
  if (
    /^text\//.test(mimeType) ||
    /(msword|wordprocessing|spreadsheet|ms-excel|presentation|ms-powerpoint|opendocument|rtf|csv|markdown)/.test(mimeType) ||
    /\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf|txt|md|csv)$/i.test(filename)
  )
    return 'doc';
  return 'other';
}

export function isPreviewableImage(mimeType: string): boolean {
  return /^image\/(png|jpe?g|gif|webp)$/.test(mimeType);
}

export interface FileItem {
  attachment: Attachment;
  uploaderId: string | null;
  messageId: string;
  parentId: string | null;
  channelId: string;
  channelName: string;
  channelKind: Channel['kind'];
  createdAt: string;
}

export interface ProfileFields {
  pronouns: string;
  phone: string;
  timezone: string | null;
}

export type MemberWithProfile = Member & Partial<ProfileFields>;
