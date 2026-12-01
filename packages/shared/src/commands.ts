/**
 * Drafts, scheduled messages, reminders, slash commands, Do Not Disturb and away.
 *
 * Everything here is shared by the server (parsing `/remind`, computing next
 * occurrences) and both clients (presets, presence badges, DND checks), so the
 * three always agree on what "tomorrow at 9am" or "notifications paused" means.
 */

// ---------------------------------------------------------------- types

/** Notification schedule: notifications are allowed on `days` between `start` and `end` (in `tz`). */
export interface DndSchedule {
  /** 0 = Sunday … 6 = Saturday */
  days: number[];
  /** 'HH:MM', 24h */
  start: string;
  /** 'HH:MM', 24h (may be earlier than start for overnight windows) */
  end: string;
  /** IANA time zone the window is expressed in. */
  tz: string;
}

declare module './types' {
  // Availability fields added by the `commands` feature (all optional so older payloads still type-check).
  interface Member {
    /** Built-in bots (e.g. Brokenbot) — not real people. */
    isBot?: boolean;
    /** Manually set to away. */
    manualAway?: boolean;
    /** Notifications are snoozed until this time. */
    dndUntil?: string | null;
    /** Outside this window notifications are paused. */
    dndSchedule?: DndSchedule | null;
    /** When the custom status clears itself. */
    statusExpiresAt?: string | null;
  }
}

export interface Draft {
  id: string;
  workspaceId: string;
  channelId: string;
  parentId: string | null;
  body: string;
  updatedAt: string;
}

export type ScheduledStatus = 'pending' | 'sending' | 'sent' | 'failed';
export interface ScheduledMessage {
  id: string;
  workspaceId: string;
  channelId: string;
  parentId: string | null;
  body: string;
  attachmentIds: string[];
  sendAt: string;
  status: ScheduledStatus;
  error: string | null;
  messageId: string | null;
  createdAt: string;
}

export type Recurrence =
  | { kind: 'daily'; hour: number; minute: number; tz: string }
  | { kind: 'weekdays'; hour: number; minute: number; tz: string }
  | { kind: 'weekly'; weekday: number; hour: number; minute: number; tz: string };

export type ReminderStatus = 'pending' | 'fired' | 'completed';
export interface Reminder {
  id: string;
  workspaceId: string;
  text: string;
  remindAt: string;
  status: ReminderStatus;
  recurrence: Recurrence | null;
  /** Message this reminder is about ("Remind me about this"). */
  messageId: string | null;
  channelId: string | null;
  /** Brokenbot's DM message for the latest firing — clients show actions under it. */
  botMessageId: string | null;
  firedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

/** A reply only the person who ran a command can see. Never stored. */
export interface Ephemeral {
  id: string;
  workspaceId: string;
  channelId: string;
  parentId: string | null;
  text: string;
  createdAt: string;
}

export interface CommandInfo {
  name: string;
  usage: string;
  description: string;
  /** 'builtin' now; integrations can register their own later. */
  source: string;
}

export interface CommandResponse {
  /** False when the command wasn't understood — clients keep the text so it can be fixed. */
  ok: boolean;
  ephemeral?: Ephemeral;
  /** Set when the command posted a message in the current conversation. */
  messageId?: string;
  /** e.g. after /leave the client should leave the channel view. */
  left?: boolean;
}

/** Built-in slash commands, in the order the menu shows them. */
export const BUILTIN_COMMANDS: CommandInfo[] = [
  { name: 'remind', usage: '/remind me [what] [when]', description: 'Set a reminder, e.g. /remind me to stretch in 20 minutes', source: 'builtin' },
  { name: 'status', usage: '/status [emoji] [text] | clear', description: 'Set or clear your status', source: 'builtin' },
  { name: 'away', usage: '/away', description: 'Toggle between away and active', source: 'builtin' },
  { name: 'dnd', usage: '/dnd [30m | 1h | until tomorrow | off]', description: 'Pause notifications', source: 'builtin' },
  { name: 'invite', usage: '/invite @person', description: 'Add someone to this channel', source: 'builtin' },
  { name: 'topic', usage: '/topic [text]', description: 'Set the channel topic', source: 'builtin' },
  { name: 'mute', usage: '/mute', description: 'Mute or unmute this conversation', source: 'builtin' },
  { name: 'leave', usage: '/leave', description: 'Leave this channel', source: 'builtin' },
  { name: 'dm', usage: '/dm @person [message]', description: 'Send someone a direct message', source: 'builtin' },
  { name: 'msg', usage: '/msg #channel [message]', description: 'Post a message to another channel', source: 'builtin' },
  { name: 'me', usage: '/me [action]', description: 'Post an action, e.g. /me waves', source: 'builtin' },
  { name: 'shrug', usage: '/shrug [text]', description: 'Append ¯\\_(ツ)_/¯ to your message', source: 'builtin' },
  { name: 'feed', usage: '/feed subscribe <url> | list | unsubscribe <url>', description: 'Post new items from an RSS or Atom feed here', source: 'builtin' },
  { name: 'help', usage: '/help', description: 'List available commands', source: 'builtin' },
];

/** `/name rest` → { name, args }, or null if the text isn't a command (`//` escapes). */
export function splitCommand(text: string): { name: string; args: string } | null {
  const m = /^\/([a-z][\w-]{0,31})(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  return { name: m[1].toLowerCase(), args: (m[2] ?? '').trim() };
}

/** Commands matching what's typed so far (`/re` → remind). */
export function matchCommands(list: CommandInfo[], typed: string): CommandInfo[] {
  const m = /^\/([\w-]*)$/.exec(typed);
  if (!m) return [];
  const q = m[1].toLowerCase();
  return list.filter((c) => c.name.startsWith(q));
}

// ---------------------------------------------------------------- time zones

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function safeTz(tz: string | null | undefined): string {
  return isValidTimeZone(tz) ? tz : 'UTC';
}

/** The browser's / device's time zone. */
export function localTimeZone(): string {
  try {
    return safeTz(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return 'UTC';
  }
}

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
export function zonedParts(date: Date, tz: string): ZonedParts {
  const zone = safeTz(tz);
  let f = fmtCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    fmtCache.set(zone, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(date)) p[x.type] = x.value;
  const year = +p.year;
  const month = +p.month;
  const day = +p.day;
  return { year, month, day, hour: +p.hour % 24, minute: +p.minute, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** Wall-clock time in `tz` → the instant it happens. Handles DST by iterating on the offset. */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), tz);
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const diff = target - seen;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

/** Calendar date `days` after the local date of `now` in `tz`. */
function addDays(p: { year: number; month: number; day: number }, days: number) {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

function at(now: Date, tz: string, dayOffset: number, hour: number, minute: number): Date {
  const d = addDays(zonedParts(now, tz), dayOffset);
  return zonedTime(d.year, d.month, d.day, hour, minute, tz);
}

/** Next `weekday` (strictly after today unless `allowToday` and the time is still ahead). */
function nextWeekday(now: Date, tz: string, weekday: number, hour: number, minute: number, allowToday = false): Date {
  const today = zonedParts(now, tz).weekday;
  let delta = (weekday - today + 7) % 7;
  if (delta === 0 && !(allowToday && at(now, tz, 0, hour, minute) > now)) delta = 7;
  return at(now, tz, delta, hour, minute);
}

// ---------------------------------------------------------------- presets

export const tomorrowAt9 = (now: Date, tz: string) => at(now, tz, 1, 9, 0);
export const nextMondayAt9 = (now: Date, tz: string) => nextWeekday(now, tz, 1, 9, 0);

export type ClearAfter = 'never' | '30m' | '1h' | '4h' | 'today' | 'week';
export const CLEAR_AFTER_OPTIONS: { value: ClearAfter; label: string }[] = [
  { value: 'never', label: "Don't clear" },
  { value: '30m', label: '30 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '4h', label: '4 hours' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
];
export function clearAfterToDate(v: ClearAfter, now: Date, tz: string): Date | null {
  switch (v) {
    case 'never':
      return null;
    case '30m':
      return new Date(now.getTime() + 30 * 60_000);
    case '1h':
      return new Date(now.getTime() + 60 * 60_000);
    case '4h':
      return new Date(now.getTime() + 4 * 60 * 60_000);
    case 'today':
      return at(now, tz, 1, 0, 0);
    case 'week': {
      // End of Sunday (i.e. start of next Monday).
      return nextWeekday(now, tz, 1, 0, 0);
    }
  }
}

export const DND_PRESETS: { label: string; until: (now: Date, tz: string) => Date }[] = [
  { label: '30 minutes', until: (n) => new Date(n.getTime() + 30 * 60_000) },
  { label: '1 hour', until: (n) => new Date(n.getTime() + 60 * 60_000) },
  { label: '2 hours', until: (n) => new Date(n.getTime() + 2 * 60 * 60_000) },
  { label: 'Until tomorrow', until: tomorrowAt9 },
];

export const REMINDER_PRESETS: { label: string; at: (now: Date, tz: string) => Date }[] = [
  { label: 'In 20 minutes', at: (n) => new Date(n.getTime() + 20 * 60_000) },
  { label: 'In 1 hour', at: (n) => new Date(n.getTime() + 60 * 60_000) },
  { label: 'In 3 hours', at: (n) => new Date(n.getTime() + 3 * 60 * 60_000) },
  { label: 'Tomorrow', at: tomorrowAt9 },
  { label: 'Next week', at: nextMondayAt9 },
];

export const SNOOZE_PRESETS: { label: string; at: (now: Date, tz: string) => Date }[] = [
  { label: '20 minutes', at: (n) => new Date(n.getTime() + 20 * 60_000) },
  { label: '1 hour', at: (n) => new Date(n.getTime() + 60 * 60_000) },
  { label: 'Tomorrow', at: tomorrowAt9 },
];

export const SCHEDULE_PRESETS: { label: string; at: (now: Date, tz: string) => Date }[] = [
  { label: 'Tomorrow at 9:00 AM', at: tomorrowAt9 },
  { label: 'Monday at 9:00 AM', at: nextMondayAt9 },
];

// ---------------------------------------------------------------- natural language times

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function weekdayIndex(s: string): number {
  const w = s.toLowerCase();
  return WEEKDAYS.findIndex((d) => d === w || d.slice(0, 3) === w || (w.length >= 3 && d.startsWith(w)));
}

/** "3pm", "3:30 pm", "15:30", "noon", "midnight" → [h, m] */
export function parseClock(s: string): [number, number] | null {
  const t = s.trim().toLowerCase().replace(/\./g, '');
  if (t === 'noon') return [12, 0];
  if (t === 'midnight') return [0, 0];
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(t);
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    const pm = m[3].startsWith('p');
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  } else {
    if (!m[2] && h <= 12 && h !== 0) {
      // Bare "at 3" → the next 3 o'clock that makes sense: treat 1–7 as afternoon.
      if (h < 8) h += 12;
    }
    if (h > 23) return null;
  }
  return [h, min];
}

const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
function unitMs(u: string): number | null {
  const x = u.toLowerCase();
  if (/^(m|min|mins|minute|minutes)$/.test(x)) return UNIT_MS.m;
  if (/^(h|hr|hrs|hour|hours)$/.test(x)) return UNIT_MS.h;
  if (/^(d|day|days)$/.test(x)) return UNIT_MS.d;
  if (/^(w|wk|wks|week|weeks)$/.test(x)) return UNIT_MS.w;
  return null;
}

/** "30m", "1 hour", "2h", "an hour", "90 minutes" → milliseconds */
export function parseDuration(s: string): number | null {
  const t = s.trim().toLowerCase();
  if (t === 'half an hour') return 30 * 60_000;
  const m = /^(\d+(?:\.\d+)?|an?|one)\s*([a-z]+)$/.exec(t);
  if (!m) return null;
  const n = /^(an?|one)$/.test(m[1]) ? 1 : parseFloat(m[1]);
  const u = unitMs(m[2]);
  if (!u || !(n > 0)) return null;
  return Math.round(n * u);
}

export interface ParsedWhen {
  at: Date;
  recurrence: Recurrence | null;
}

/**
 * Parse a time phrase relative to `now` in `tz`. The whole phrase must be a time.
 * Supports: in 10 minutes · in an hour · at 3pm · today at 5 · tonight · tomorrow · tomorrow at 9am ·
 * on Friday · next Tuesday at 2:30pm · next week · 2026-12-24 at 10:00 ·
 * every day / every weekday / every Monday at 9am.
 */
export function parseWhen(phrase: string, now: Date, tzIn: string): ParsedWhen | null {
  const tz = safeTz(tzIn);
  const s = phrase.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.,!]+$/, '');
  if (!s) return null;
  let m: RegExpExecArray | null;

  if ((m = /^in (.+)$/.exec(s))) {
    const ms = parseDuration(m[1]);
    return ms ? { at: new Date(now.getTime() + ms), recurrence: null } : null;
  }

  const clockOf = (x: string | undefined, dh: number, dm = 0): [number, number] | null => (x ? parseClock(x) : [dh, dm]);

  if ((m = /^every (day|weekday|(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?: at (.+))?$/.exec(s))) {
    const c = clockOf(m[2], 9);
    if (!c) return null;
    const [hour, minute] = c;
    let recurrence: Recurrence;
    if (m[1] === 'day') recurrence = { kind: 'daily', hour, minute, tz };
    else if (m[1] === 'weekday') recurrence = { kind: 'weekdays', hour, minute, tz };
    else recurrence = { kind: 'weekly', weekday: weekdayIndex(m[1]), hour, minute, tz };
    return { at: nextOccurrence(recurrence, now), recurrence };
  }

  if ((m = /^(?:at )?(\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?|noon|midnight)$/.exec(s)) && (s.startsWith('at ') || /[ap]m?$|:|noon|midnight/.test(s))) {
    const c = parseClock(m[1]);
    if (!c) return null;
    let d = at(now, tz, 0, c[0], c[1]);
    if (d <= now) d = at(now, tz, 1, c[0], c[1]);
    return { at: d, recurrence: null };
  }

  if (s === 'tonight') {
    const d = at(now, tz, 0, 20, 0);
    return { at: d > now ? d : at(now, tz, 1, 20, 0), recurrence: null };
  }

  if ((m = /^(today|tomorrow|tonight)(?: (?:at )?(.+))?$/.exec(s))) {
    const c = clockOf(m[2], m[1] === 'tonight' ? 20 : 9);
    if (!c) return null;
    const d = at(now, tz, m[1] === 'tomorrow' ? 1 : 0, c[0], c[1]);
    if (d <= now) return null;
    return { at: d, recurrence: null };
  }

  if ((m = /^next week(?: (?:at )?(.+))?$/.exec(s))) {
    const c = clockOf(m[1], 9);
    if (!c) return null;
    return { at: nextWeekday(now, tz, 1, c[0], c[1]), recurrence: null };
  }

  if ((m = /^(?:on |next |this )?([a-z]+)(?: (?:at )?(.+))?$/.exec(s))) {
    const w = weekdayIndex(m[1]);
    if (w >= 0 && m[1].length >= 3) {
      const c = clockOf(m[2], 9);
      if (!c) return null;
      return { at: nextWeekday(now, tz, w, c[0], c[1], !s.startsWith('next ')), recurrence: null };
    }
  }

  if ((m = /^(?:on )?(\d{4})-(\d{2})-(\d{2})(?: (?:at )?(.+))?$/.exec(s))) {
    const c = clockOf(m[4], 9);
    if (!c) return null;
    const d = zonedTime(+m[1], +m[2], +m[3], c[0], c[1], tz);
    return d > now ? { at: d, recurrence: null } : null;
  }

  return null;
}

/** The next time a recurring reminder should fire, strictly after `after`. */
export function nextOccurrence(r: Recurrence, after: Date): Date {
  const tz = safeTz(r.tz);
  for (let i = 0; i <= 8; i++) {
    const d = at(after, tz, i, r.hour, r.minute);
    if (d <= after) continue;
    const wd = zonedParts(d, tz).weekday;
    if (r.kind === 'weekdays' && (wd === 0 || wd === 6)) continue;
    if (r.kind === 'weekly' && wd !== r.weekday) continue;
    return d;
  }
  return new Date(after.getTime() + UNIT_MS.d);
}

export function describeRecurrence(r: Recurrence): string {
  const time = formatClock(r.hour, r.minute);
  if (r.kind === 'daily') return `every day at ${time}`;
  if (r.kind === 'weekdays') return `every weekday at ${time}`;
  const day = WEEKDAYS[r.weekday];
  return `every ${day[0].toUpperCase()}${day.slice(1)} at ${time}`;
}

function formatClock(h: number, m: number) {
  const ap = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${ap}`;
}

/**
 * `/remind` arguments → what and when. Accepts "me to call Bob at 3pm",
 * "me in 10 minutes to stretch", "me standup every weekday at 9:30am".
 */
export function parseRemind(
  args: string,
  now: Date,
  tz: string,
): { text: string; at: Date; recurrence: Recurrence | null } | { error: string } {
  let rest = args.trim();
  const who = /^(\S+)\s*/.exec(rest);
  if (!who || who[1].toLowerCase() !== 'me') {
    return { error: 'For now reminders are just for you — try `/remind me to stretch in 20 minutes`.' };
  }
  rest = rest.slice(who[0].length);
  const words = rest.split(/\s+/).filter(Boolean);
  const clean = (x: string) =>
    x
      .trim()
      .replace(/^(to|that|about)\s+/i, '')
      .replace(/^["“'](.*)["”']$/, '$1')
      .trim();
  // Longest time phrase at the end…
  for (let i = 0; i < words.length; i++) {
    const when = parseWhen(words.slice(i).join(' '), now, tz);
    if (when) {
      const text = clean(words.slice(0, i).join(' '));
      if (text) return { text, ...when };
      break;
    }
  }
  // …or at the start ("me in 5 minutes to check the oven").
  for (let i = words.length - 1; i > 0; i--) {
    const when = parseWhen(words.slice(0, i).join(' '), now, tz);
    if (when) {
      const text = clean(words.slice(i).join(' '));
      if (text) return { text, ...when };
    }
  }
  if (!words.length) return { error: 'What should I remind you about? Try `/remind me to stretch in 20 minutes`.' };
  return { error: "Sorry, I couldn't tell when. Try “in 10 minutes”, “at 3pm”, “tomorrow at 9am” or “on Friday”." };
}

// ---------------------------------------------------------------- availability

function hm(s: string): number {
  const [h, m] = s.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function isValidSchedule(s: DndSchedule): boolean {
  return (
    Array.isArray(s.days) &&
    s.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(s.start) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(s.end) &&
    isValidTimeZone(s.tz)
  );
}

/** Is `now` inside the notification window? */
export function withinSchedule(s: DndSchedule, now: Date): boolean {
  const p = zonedParts(now, s.tz);
  const cur = p.hour * 60 + p.minute;
  const start = hm(s.start);
  const end = hm(s.end);
  if (start === end) return s.days.includes(p.weekday);
  if (start < end) return s.days.includes(p.weekday) && cur >= start && cur < end;
  // Overnight window (e.g. 22:00–06:00): the part after midnight belongs to the previous day.
  if (cur >= start) return s.days.includes(p.weekday);
  if (cur < end) return s.days.includes((p.weekday + 6) % 7);
  return false;
}

type AvailabilityFields = { dndUntil?: string | null; dndSchedule?: DndSchedule | null; manualAway?: boolean };

/** Are this person's notifications paused right now (snoozed, or outside their schedule)? */
export function isDndActive(m: AvailabilityFields | null | undefined, now: Date = new Date()): boolean {
  if (!m) return false;
  if (m.dndUntil && new Date(m.dndUntil) > now) return true;
  if (m.dndSchedule && isValidSchedule(m.dndSchedule) && !withinSchedule(m.dndSchedule, now)) return true;
  return false;
}

/** What others should see: an active (green) or away (hollow) dot, plus a "Z" when notifications are paused. */
export function presenceOf(m: AvailabilityFields | null | undefined, online: boolean, now: Date = new Date()) {
  const active = online && !m?.manualAway;
  const dnd = isDndActive(m, now);
  const label = `${active ? 'Active' : 'Away'}${dnd ? ', notifications paused' : ''}`;
  return { active, dnd, label };
}

// ---------------------------------------------------------------- formatting

/** "Mon, Nov 30" */
export function shortDate(d: Date, tz?: string): string {
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz ? safeTz(tz) : undefined });
}

/** "Today at 3:00 PM", "Tomorrow at 9:00 AM", "Fri, Dec 4 at 9:00 AM" in the viewer's (or given) zone. */
export function formatWhen(iso: string | Date, now: Date = new Date(), tz?: string): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  const zone = tz ? safeTz(tz) : undefined;
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
  const z = zone ?? localTimeZone();
  const dp = zonedParts(d, z);
  const np = zonedParts(now, z);
  const dayDiff = Math.round((Date.UTC(dp.year, dp.month - 1, dp.day) - Date.UTC(np.year, np.month - 1, np.day)) / 86_400_000);
  if (dayDiff === 0) return `today at ${time}`;
  if (dayDiff === 1) return `tomorrow at ${time}`;
  if (dayDiff === -1) return `yesterday at ${time}`;
  const date = d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: dp.year === np.year ? undefined : 'numeric',
    timeZone: zone,
  });
  return `${date} at ${time}`;
}
