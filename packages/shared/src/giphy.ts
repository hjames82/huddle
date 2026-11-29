/**
 * GIFs (GIPHY) and enhanced profiles: banners, About me, working hours, start date,
 * manager + reports, links, expertise and admin-defined profile fields.
 *
 * Shared by the server (validation, policy) and both clients (rendering, completeness,
 * directory filters) so all three agree on what is allowed and what "working now" means.
 */
import type { Member, Role, WorkspaceSettings } from './types';
import { CHANNEL_COLORS } from './design';
import { isValidTimeZone, zonedParts } from './commands';

// ================================================================ GIFs

export type GifRating = 'g' | 'pg' | 'pg-13' | 'r';
export const GIF_RATINGS: { id: GifRating; label: string; hint: string }[] = [
  { id: 'g', label: 'G', hint: 'Suitable for everyone' },
  { id: 'pg', label: 'PG', hint: 'Mild content (recommended)' },
  { id: 'pg-13', label: 'PG-13', hint: 'Some mature content' },
  { id: 'r', label: 'R', hint: 'Mature content' },
];

/** Workspace GIF policy (Admin → Messaging). */
export interface GifSettings {
  enabled: boolean;
  rating: GifRating;
}
export const DEFAULT_GIF_SETTINGS: GifSettings = { enabled: true, rating: 'pg' };

/** A GIF as stored on a message. Only GIPHY media URLs are ever accepted. */
export interface Gif {
  /** GIPHY id. */
  id: string;
  title: string;
  /** Animated fixed-height rendition. */
  url: string;
  /** First frame (for reduced motion and "click to play"). */
  stillUrl: string;
  width: number;
  height: number;
}

/** Ephemeral `/giphy` preview: only the sender sees it, with Send / Shuffle / Cancel. */
export interface GifPreview {
  query: string;
  gif: Gif;
}

/** Whether clients should show GIF UI. The key itself never leaves the server. */
export interface GifCapability {
  /** Configured and enabled: show the GIF button and /giphy. */
  available: boolean;
  /** The server has a GIPHY key. */
  configured: boolean;
  enabled: boolean;
  rating: GifRating;
}

export interface GifPage {
  gifs: Gif[];
  /** Offset for the next page, or null at the end. */
  next: number | null;
}

declare module './types' {
  interface WorkspaceSettings {
    /** GIF policy; missing = DEFAULT_GIF_SETTINGS. */
    gifs?: GifSettings;
  }
  interface Message {
    /** A GIF posted from GIPHY (body may be empty). */
    gif?: Gif | null;
  }
}
declare module './commands' {
  interface Ephemeral {
    /** Set on `/giphy` previews. */
    gif?: GifPreview;
  }
}
declare module './types' {
  interface User {
    /** Play GIFs automatically (default true). With reduced motion a still is always shown first. */
    autoplayGifs?: boolean;
  }
}

export function gifSettings(s: Pick<WorkspaceSettings, 'gifs'> | null | undefined): GifSettings {
  const g = s?.gifs;
  return {
    enabled: typeof g?.enabled === 'boolean' ? g.enabled : DEFAULT_GIF_SETTINGS.enabled,
    rating: GIF_RATINGS.some((r) => r.id === g?.rating) ? (g!.rating as GifRating) : DEFAULT_GIF_SETTINGS.rating,
  };
}

export function gifCapability(s: Pick<WorkspaceSettings, 'gifs'> | null | undefined, configured: boolean): GifCapability {
  const g = gifSettings(s);
  return { available: configured && g.enabled, configured, enabled: g.enabled, rating: g.rating };
}

/** GIPHY's own media hosts: media.giphy.com, media0-4.giphy.com, i.giphy.com. */
export const GIPHY_MEDIA_HOST_RE = /^(?:media\d?\.giphy\.com|i\.giphy\.com)$/;
export const GIF_ID_RE = /^[A-Za-z0-9]{1,64}$/;

/** https URL on a GIPHY media host that points at this GIF's files. */
export function isGiphyMediaUrl(url: unknown, id?: string): boolean {
  if (typeof url !== 'string' || url.length > 1000) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (!GIPHY_MEDIA_HOST_RE.test(u.hostname)) return false;
  if (id && !u.pathname.split('/').includes(id)) return false;
  return /\.(gif|webp)$/i.test(u.pathname);
}

/** null when the GIF is acceptable, otherwise why not. */
export function gifProblem(g: unknown): string | null {
  if (!g || typeof g !== 'object') return 'Invalid GIF';
  const x = g as Record<string, unknown>;
  if (typeof x.id !== 'string' || !GIF_ID_RE.test(x.id)) return 'Invalid GIF id';
  if (typeof x.title !== 'string' || x.title.length > 200) return 'Invalid GIF title';
  if (!isGiphyMediaUrl(x.url, x.id)) return 'GIFs must come from GIPHY';
  if (!isGiphyMediaUrl(x.stillUrl, x.id)) return 'GIFs must come from GIPHY';
  for (const k of ['width', 'height'] as const) {
    const n = x[k];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 2000) return 'Invalid GIF size';
  }
  return null;
}

/** Alt text for a GIF ("GIF: dancing cat"). */
export function gifAlt(g: Pick<Gif, 'title'>): string {
  const t = g.title.replace(/\s+GIF(\s+by\s+.+)?$/i, '').trim();
  return t ? `GIF: ${t}` : 'GIF';
}

/** Fit a GIF into a box, keeping its aspect ratio. */
export function gifFit(g: Pick<Gif, 'width' | 'height'>, maxW: number, maxH: number): { width: number; height: number } {
  const s = Math.min(1, maxW / g.width, maxH / g.height);
  return { width: Math.max(1, Math.round(g.width * s)), height: Math.max(1, Math.round(g.height * s)) };
}

// ================================================================ profiles

/** Per weekday (0 = Sunday … 6 = Saturday): a working window or null for a day off. */
export interface WorkingHours {
  tz: string | null;
  days: ({ start: string; end: string } | null)[];
}

export interface ProfileLink {
  label: string;
  url: string;
}

export type ProfileFieldType = 'text' | 'long_text' | 'date' | 'link' | 'select';
export const PROFILE_FIELD_TYPES: { id: ProfileFieldType; label: string }[] = [
  { id: 'text', label: 'Text' },
  { id: 'long_text', label: 'Long text' },
  { id: 'date', label: 'Date' },
  { id: 'link', label: 'Link' },
  { id: 'select', label: 'Select (options)' },
];

/** An admin-defined profile field (Admin → Profile fields). */
export interface ProfileField {
  id: string;
  workspaceId: string;
  name: string;
  type: ProfileFieldType;
  options: string[];
  visibility: 'everyone' | 'admins';
  required: boolean;
  position: number;
}

/** The extended, per-workspace profile of a member. */
export interface MemberProfile {
  userId: string;
  workspaceId: string;
  bannerColor: string | null;
  /** Uploaded cover image (needs ?token= in <img>). */
  bannerUrl: string | null;
  about: string;
  workingHours: WorkingHours | null;
  /** YYYY-MM-DD */
  startDate: string | null;
  managerId: string | null;
  /** Active members whose manager is this person. */
  reportIds: string[];
  links: ProfileLink[];
  expertise: string[];
  /** Field id → value; only fields the viewer may see. */
  fields: Record<string, string>;
  /** Channels both the viewer and this person are in (single profile only). */
  sharedChannelCount?: number;
  /** Only on your own profile. */
  completenessDismissed?: boolean;
}

export interface ProfileUpdate {
  bannerColor?: string | null;
  about?: string;
  workingHours?: WorkingHours | null;
  startDate?: string | null;
  managerId?: string | null;
  links?: ProfileLink[];
  expertise?: string[];
  fields?: Record<string, string>;
}

export const PROFILE_LIMITS = { about: 1000, links: 5, linkLabel: 40, linkUrl: 500, expertise: 15, expertiseTag: 30, fieldValue: 2000, fieldName: 60, options: 50, optionLen: 60, fields: 50 };
export const BANNER_COLORS = CHANNEL_COLORS;
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

export function emptyProfile(workspaceId: string, userId: string): MemberProfile {
  return { userId, workspaceId, bannerColor: null, bannerUrl: null, about: '', workingHours: null, startDate: null, managerId: null, reportIds: [], links: [], expertise: [], fields: {} };
}

/** Mon–Fri 09:00–17:00 in the given zone. */
export function defaultWorkingHours(tz: string | null): WorkingHours {
  return { tz, days: [0, 1, 2, 3, 4, 5, 6].map((d) => (d >= 1 && d <= 5 ? { start: '09:00', end: '17:00' } : null)) };
}

export function isValidWorkingHours(w: WorkingHours): boolean {
  if (!w || !Array.isArray(w.days) || w.days.length !== 7) return false;
  if (w.tz !== null && !isValidTimeZone(w.tz)) return false;
  return w.days.every((d) => d === null || (HHMM.test(d.start) && HHMM.test(d.end) && d.start !== d.end));
}

/** Is it within their working hours right now (in their zone)? Overnight windows belong to the start day. */
export function isWorkingNow(w: WorkingHours | null | undefined, fallbackTz: string | null | undefined, now: Date = new Date()): boolean {
  if (!w || !isValidWorkingHours(w)) return false;
  const tz = w.tz ?? fallbackTz;
  if (!tz || !isValidTimeZone(tz)) return false;
  const p = zonedParts(now, tz);
  const cur = p.hour * 60 + p.minute;
  const today = w.days[p.weekday];
  if (today) {
    const s = toMin(today.start);
    const e = toMin(today.end);
    if (s < e ? cur >= s && cur < e : cur >= s) return true;
  }
  const y = w.days[(p.weekday + 6) % 7];
  if (y && toMin(y.start) > toMin(y.end) && cur < toMin(y.end)) return true;
  return false;
}

/** "9:00" → "9", "17:30" → "5:30". */
function shortClock(s: string): string {
  const h = Number(s.slice(0, 2));
  const m = s.slice(3, 5);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === '00' ? String(h12) : `${h12}:${m}`;
}

/** Today's hours in their zone, e.g. "9–6", or null on a day off / unset. */
export function workingHoursToday(w: WorkingHours | null | undefined, fallbackTz: string | null | undefined, now: Date = new Date()): string | null {
  if (!w || !isValidWorkingHours(w)) return null;
  const tz = w.tz ?? fallbackTz;
  if (!tz || !isValidTimeZone(tz)) return null;
  const d = w.days[zonedParts(now, tz).weekday];
  return d ? `${shortClock(d.start)}–${shortClock(d.end)}` : null;
}

/** "Mon–Fri 9–5" style summary, grouping consecutive days with the same hours. */
export function workingHoursSummary(w: WorkingHours | null | undefined): string {
  if (!w || !isValidWorkingHours(w)) return '';
  const order = [1, 2, 3, 4, 5, 6, 0];
  const parts: string[] = [];
  let i = 0;
  while (i < order.length) {
    const d = w.days[order[i]];
    if (!d) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < order.length && w.days[order[j + 1]]?.start === d.start && w.days[order[j + 1]]?.end === d.end) j++;
    const days = i === j ? WEEKDAY_SHORT[order[i]] : `${WEEKDAY_SHORT[order[i]]}–${WEEKDAY_SHORT[order[j]]}`;
    parts.push(`${days} ${shortClock(d.start)}–${shortClock(d.end)}`);
    i = j + 1;
  }
  return parts.join(', ');
}

/** "Working hours: 9–6 · 3:42 PM local time · Online" pieces (clients join them). */
export function workingHoursLine(
  w: WorkingHours | null | undefined,
  tz: string | null | undefined,
  online: boolean,
  now: Date = new Date(),
): { hours: string | null; localTime: string | null; working: boolean; presence: string } {
  const zone = w?.tz ?? tz ?? null;
  let localTime: string | null = null;
  if (zone && isValidTimeZone(zone)) {
    try {
      localTime = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
    } catch {
      localTime = null;
    }
  }
  return { hours: workingHoursToday(w, tz, now), localTime, working: isWorkingNow(w, tz, now), presence: online ? 'Online' : 'Away' };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 1900 && y <= 2200;
}

/** "Joined Mar 2025 · 1 year 8 months" (or "Starts Apr 2027" for a future date). */
export function tenureLabel(startDate: string | null | undefined, now: Date = new Date()): string {
  if (!startDate || !isValidDate(startDate)) return '';
  const [y, m, d] = startDate.split('-').map(Number);
  const joined = `${MONTHS[m - 1]} ${y}`;
  let months = (now.getUTCFullYear() - y) * 12 + (now.getUTCMonth() - (m - 1));
  if (now.getUTCDate() < d) months--;
  if (Date.UTC(y, m - 1, d) > now.getTime()) return `Starts ${joined}`;
  const yrs = Math.floor(months / 12);
  const mos = months % 12;
  const span = [yrs ? `${yrs} year${yrs === 1 ? '' : 's'}` : '', mos ? `${mos} month${mos === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ');
  return `Joined ${joined} · ${span || 'new this month'}`;
}

/** "Mar 4, 2025" for a YYYY-MM-DD value. */
export function formatDateValue(s: string): string {
  if (!isValidDate(s)) return s;
  const [y, m, d] = s.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** Only absolute http(s) links (no javascript:, data:, credentials). */
export function isSafeLink(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > PROFILE_LIMITS.linkUrl) return false;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

/** "github.com/ada" for display. */
export function linkHost(url: string): string {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, '')).slice(0, 60);
  } catch {
    return url;
  }
}

/** Trim, collapse spaces, drop duplicates (case-insensitive), cap length and count. */
export function normalizeExpertise(tags: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const t = raw.replace(/\s+/g, ' ').replace(/^#/, '').trim().slice(0, PROFILE_LIMITS.expertiseTag);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= PROFILE_LIMITS.expertise) break;
  }
  return out;
}

/** Would making `managerId` the manager of `userId` create a loop? `managerOf` maps user → their manager. */
export function createsManagerCycle(userId: string, managerId: string | null, managerOf: Map<string, string | null>): boolean {
  if (!managerId) return false;
  if (managerId === userId) return true;
  const seen = new Set<string>();
  let cur: string | null | undefined = managerId;
  while (cur) {
    if (cur === userId) return true;
    if (seen.has(cur)) return false; // an existing loop elsewhere; not ours to report
    seen.add(cur);
    cur = managerOf.get(cur) ?? null;
  }
  return false;
}

/** Problem with a custom field value, or null. Empty values are always allowed here (see required checks). */
export function fieldValueProblem(f: Pick<ProfileField, 'type' | 'options' | 'name'>, v: string): string | null {
  if (!v) return null;
  if (v.length > PROFILE_LIMITS.fieldValue) return `${f.name} is too long`;
  if (f.type === 'text' && (v.length > 200 || /\n/.test(v))) return `${f.name} must be one line (200 characters max)`;
  if (f.type === 'date' && !isValidDate(v)) return `${f.name} must be a date`;
  if (f.type === 'link' && !isSafeLink(v)) return `${f.name} must be an http or https link`;
  if (f.type === 'select' && !f.options.includes(v)) return `${f.name}: pick one of the options`;
  return null;
}

/** Fields this role may see. */
export function visibleFields(fields: ProfileField[], role: Role): ProfileField[] {
  const admin = role === 'owner' || role === 'admin';
  return fields.filter((f) => f.visibility === 'everyone' || admin).sort((a, b) => a.position - b.position);
}

export interface CompletenessItem {
  key: string;
  label: string;
  done: boolean;
}

/** The gentle "Complete your profile (3 of 6)" checklist. Required custom fields are added at the end. */
export function profileCompleteness(member: Pick<Member, 'avatarUrl' | 'title' | 'timezone'>, p: MemberProfile | null, fields: ProfileField[] = []): { items: CompletenessItem[]; done: number; total: number } {
  const items: CompletenessItem[] = [
    { key: 'photo', label: 'Add a profile photo', done: !!member.avatarUrl },
    { key: 'title', label: 'Add your title', done: !!member.title?.trim() },
    { key: 'about', label: 'Write a short “About me”', done: !!p?.about.trim() },
    { key: 'hours', label: 'Set your working hours', done: !!p?.workingHours },
    { key: 'manager', label: 'Add your manager', done: !!p?.managerId },
    { key: 'expertise', label: 'Add your expertise', done: !!p?.expertise.length },
  ];
  for (const f of fields.filter((x) => x.required)) items.push({ key: `field:${f.id}`, label: `Fill in “${f.name}”`, done: !!p?.fields[f.id]?.trim() });
  const done = items.filter((i) => i.done).length;
  return { items, done, total: items.length };
}

// ---------------------------------------------------------------- people directory

export type PeopleSort = 'name' | 'working' | 'newest' | 'tenure';
export interface PeopleFilter {
  q?: string;
  expertise?: string | null;
  managerId?: string | null;
  /** Field id → required value (select / exact, or substring for text). */
  fields?: Record<string, string>;
  workingNow?: boolean;
  sort?: PeopleSort;
}

/** Filter + sort members for the directory, using their extended profiles. */
export function filterPeople(
  members: Member[],
  profiles: Map<string, MemberProfile>,
  f: PeopleFilter,
  opts: { online?: Set<string>; now?: Date } = {},
): Member[] {
  const now = opts.now ?? new Date();
  const q = (f.q ?? '').trim().toLowerCase();
  const working = (m: Member) => isWorkingNow(profiles.get(m.userId)?.workingHours, m.timezone, now);
  const out = members.filter((m) => {
    if (m.deactivated || m.isBot) return false;
    const p = profiles.get(m.userId);
    if (q) {
      const hay = [m.displayName, m.email, m.title, m.pronouns ?? '', ...(p?.expertise ?? []), ...Object.values(p?.fields ?? {})].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (f.expertise && !(p?.expertise ?? []).some((e) => e.toLowerCase() === f.expertise!.toLowerCase())) return false;
    if (f.managerId && p?.managerId !== f.managerId) return false;
    for (const [fid, want] of Object.entries(f.fields ?? {})) {
      if (!want) continue;
      const v = (p?.fields[fid] ?? '').toLowerCase();
      if (!v.includes(want.toLowerCase())) return false;
    }
    if (f.workingNow && !working(m)) return false;
    return true;
  });
  const byName = (a: Member, b: Member) => a.displayName.localeCompare(b.displayName);
  const start = (m: Member) => profiles.get(m.userId)?.startDate ?? '';
  switch (f.sort ?? 'name') {
    case 'working':
      return out.sort((a, b) => Number(working(b)) - Number(working(a)) || Number(!!opts.online?.has(b.userId)) - Number(!!opts.online?.has(a.userId)) || byName(a, b));
    case 'newest':
      return out.sort((a, b) => (start(b) || b.joinedAt).localeCompare(start(a) || a.joinedAt) || byName(a, b));
    case 'tenure':
      return out.sort((a, b) => (start(a) || a.joinedAt).localeCompare(start(b) || b.joinedAt) || byName(a, b));
    default:
      return out.sort(byName);
  }
}

/** Every expertise tag in use, most common first. */
export function expertiseCounts(profiles: Iterable<MemberProfile>): { tag: string; count: number }[] {
  const m = new Map<string, { tag: string; count: number }>();
  for (const p of profiles)
    for (const t of p.expertise) {
      const k = t.toLowerCase();
      const e = m.get(k) ?? { tag: t, count: 0 };
      e.count++;
      m.set(k, e);
    }
  return [...m.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
