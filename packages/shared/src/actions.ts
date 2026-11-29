/**
 * Actions: message intent tags (FYI / Needs reply / Action needed), action-item assignees,
 * read receipts for important messages, respectful delivery (don't ping people outside their
 * working hours) and quiet hours by default. Shared by server, web and mobile so the rules,
 * labels and time maths always agree.
 *
 * Only type imports from ./types here (types.ts imports DEFAULT_ACTIONS_SETTINGS from this file).
 *
 * Privacy: read receipts exist ONLY on messages that ask for them — the sender turned on
 * "Request read receipts", the message was posted in an announcement (admin-only) channel, or
 * an admin used @channel / @everyone. Ordinary messages never record or show who has seen them,
 * and recipients can see that a message requests receipts (it carries a visible marker), so
 * nobody is tracked without knowing it. Only the sender and workspace admins can see the counts
 * and the seen / not-seen list, and admins can switch receipts off for the whole workspace.
 */
import type { Channel, ChannelKind, Message, Role, WorkspaceSettings } from './types';
import type { DndSchedule } from './commands';
import { extractMentions } from './format';
import { formatWhen, isValidSchedule, isValidTimeZone, withinSchedule, zonedParts, zonedTime } from './commands';
import { timeZoneCity } from './people';

// ---------------------------------------------------------------- workspace settings

export interface ActionsSettings {
  /** Senders may request read receipts (and they're on automatically for announcements). Off = never recorded or shown. */
  allowReadReceipts: boolean;
  /** New members get a weekdays 9:00–18:00 notification schedule in their own time zone. */
  defaultQuietHours: boolean;
}

declare module './types' {
  interface WorkspaceSettings extends ActionsSettings {}
  interface Message {
    // ---- actions
    /** The sender's intent tag, with assignees / repliers and their progress. Same for every viewer. */
    intent?: MessageIntent | null;
    /** The sender asked for read receipts (or they're automatic here). Counts are only shown to the sender and admins. */
    receipts?: boolean;
  }
}

export const DEFAULT_ACTIONS_SETTINGS: ActionsSettings = {
  allowReadReceipts: true,
  defaultQuietHours: true,
};

function actionsSettings(s: Partial<ActionsSettings> | null | undefined): ActionsSettings {
  return { ...DEFAULT_ACTIONS_SETTINGS, ...(s ?? {}) };
}

// ---------------------------------------------------------------- intent tags

export type IntentKind = 'fyi' | 'reply' | 'action';
export const INTENT_KINDS: IntentKind[] = ['fyi', 'reply', 'action'];

export const INTENT_INFO: Record<IntentKind, { label: string; hint: string; tone: 'info' | 'warning' | 'danger' }> = {
  fyi: { label: 'FYI', hint: 'No response needed', tone: 'info' },
  reply: { label: 'Needs reply', hint: 'Tracks whether the people you mention reply', tone: 'warning' },
  action: { label: 'Action needed', hint: 'Assign people, with an optional due date', tone: 'danger' },
};

export interface IntentTarget {
  userId: string;
  /** Action needed: when they ticked "Done". Needs reply: when they replied. null = outstanding. */
  doneAt: string | null;
}

export interface MessageIntent {
  kind: IntentKind;
  /** Action needed only. */
  dueAt: string | null;
  /** Closed by the sender or an admin (no longer tracked). */
  closedAt: string | null;
  closedBy: string | null;
  /** Assignees (action) or the people expected to reply (reply). Empty for FYI. */
  targets: IntentTarget[];
}

/** What a client sends with a new message (POST /channels/:cid/messages and scheduled messages). */
export type MessageMetaInput = {
  intent?: IntentKind | null;
  /** Action needed: people to assign. Omitted = the people mentioned (or the other people in a DM). */
  assigneeIds?: string[];
  dueAt?: string | null;
  /** Ask for read receipts on this message. */
  requestReceipts?: boolean;
};

export const MAX_ASSIGNEES = 50;

export function intentProgress(intent: Pick<MessageIntent, 'targets'> | null | undefined) {
  const targets = intent?.targets ?? [];
  const done = targets.filter((t) => t.doneAt).length;
  return { done, total: targets.length, outstanding: targets.filter((t) => !t.doneAt).map((t) => t.userId), complete: targets.length > 0 && done === targets.length };
}

/** "2 of 3 done", "1 of 2 replied". */
export function progressLabel(intent: MessageIntent): string {
  const p = intentProgress(intent);
  if (!p.total) return '';
  return `${p.done} of ${p.total} ${intent.kind === 'reply' ? 'replied' : 'done'}`;
}

export function isIntentOpen(intent: MessageIntent | null | undefined): boolean {
  return !!intent && intent.kind !== 'fyi' && !intent.closedAt;
}

/** Only an assignee ticks their own "Done", and only while the item is open. */
export function canMarkDone(userId: string, intent: MessageIntent | null | undefined): boolean {
  return !!intent && intent.kind === 'action' && !intent.closedAt && intent.targets.some((t) => t.userId === userId);
}

/** The sender or an admin can close (or reopen) a tracked message. */
export function canCloseIntent(role: Role, userId: string, msg: Pick<Message, 'userId' | 'intent'>): boolean {
  if (!msg.intent || msg.intent.kind === 'fyi') return false;
  return msg.userId === userId || role === 'owner' || role === 'admin';
}

/** The default people an intent targets: those mentioned, or the other people in a DM. */
export function defaultIntentTargets(authorId: string, mentions: string[], channel: { kind: ChannelKind; memberIds?: string[] }): string[] {
  const base = mentions.length ? mentions : channel.kind === 'dm' || channel.kind === 'group_dm' ? channel.memberIds ?? [] : [];
  return [...new Set(base)].filter((u) => u !== authorId);
}

/** `/fyi …`, `/action …`, `/needs-reply …` at the start of a message set its tag. (`/ask` is Ask Huddle AI — mcp.) */
const SHORTCUTS: Record<string, IntentKind> = { fyi: 'fyi', action: 'action', todo: 'action', reply: 'reply', 'needs-reply': 'reply', needsreply: 'reply' };
export const INTENT_SHORTCUTS = ['/fyi', '/action', '/needs-reply'];

export function parseIntentShortcut(text: string): { intent: IntentKind; rest: string } | null {
  const m = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const intent = SHORTCUTS[m[1].toLowerCase()];
  if (!intent) return null;
  return { intent, rest: (m[2] ?? '').trim() };
}

// ---------------------------------------------------------------- read receipts

/** Uses @channel / @everyone (not @here). */
const CHANNEL_BROADCAST = /(^|\s)@(channel|everyone)\b/;

/**
 * Are read receipts on for this new message? On when the sender asked, and automatically for
 * announcement (admin-only) channels and for @channel posts by admins. Never in 1:1 DMs unless asked.
 */
export function receiptsFor(
  role: Role,
  channel: Pick<Channel, 'kind' | 'postingPolicy'>,
  body: string,
  requested: boolean | undefined,
  s: Partial<ActionsSettings> | null | undefined,
): boolean {
  if (!actionsSettings(s).allowReadReceipts) return false;
  if (requested) return true;
  if (requested === false) return false;
  const admin = role === 'owner' || role === 'admin';
  if (channel.kind === 'public' || channel.kind === 'private') {
    if (channel.postingPolicy === 'admins') return true;
    if (admin && CHANNEL_BROADCAST.test(body)) return true;
  }
  return false;
}

/** Would receipts be switched on automatically (so the composer can show the toggle as on)? */
export function receiptsAutomatic(role: Role, channel: Pick<Channel, 'kind' | 'postingPolicy'>, body: string, s: Partial<ActionsSettings> | null | undefined): boolean {
  return receiptsFor(role, channel, body, undefined, s);
}

/** Only the sender and admins ever see who has seen a message. */
export function canSeeReceipts(role: Role, userId: string, msg: Pick<Message, 'userId' | 'receipts'>, s: Partial<ActionsSettings> | null | undefined): boolean {
  if (!msg.receipts || !actionsSettings(s).allowReadReceipts) return false;
  return msg.userId === userId || role === 'owner' || role === 'admin';
}

export interface ReceiptSummary {
  messageId: string;
  seen: number;
  /** Everyone in the conversation except the sender (and apps). */
  total: number;
}

export interface ReceiptDetail extends ReceiptSummary {
  seenBy: { userId: string; seenAt: string }[];
  notSeen: string[];
}

export const MAX_SEEN_BATCH = 100;

export function receiptLabel(r: Pick<ReceiptSummary, 'seen' | 'total'>): string {
  if (r.total === 0) return 'No one else here yet';
  if (r.seen >= r.total) return r.total === 1 ? 'Seen' : `Seen by all ${r.total}`;
  return `Seen by ${r.seen} of ${r.total}`;
}

// ---------------------------------------------------------------- lists ("Assigned to me" / "Waiting on others")

/**
 * One row of "Assigned to me", "Waiting on others", and of `listOpenActionItemsForUser`
 * on the server (the Today inbox). `message` is fully hydrated, including `intent`.
 */
export interface ActionListItem {
  message: Message;
  channelName: string;
  channelKind: ChannelKind;
  kind: IntentKind;
  dueAt: string | null;
  /** Due date has passed and it isn't done. */
  overdue: boolean;
}

// ---------------------------------------------------------------- respectful delivery

/** Who a message is going to, as far as working hours are concerned. */
export interface DeliveryRecipient {
  userId: string;
  displayName: string;
  timezone?: string | null;
  dndUntil?: string | null;
  dndSchedule?: DndSchedule | null;
  isBot?: boolean;
  deactivated?: boolean;
}

export const WORKDAYS = [1, 2, 3, 4, 5];
export const DEFAULT_WORKDAY_START = '09:00';
export const DEFAULT_WORKDAY_END = '18:00';

/** The quiet-hours schedule new members get (weekdays 9:00–18:00 in their zone). */
export function defaultQuietHoursSchedule(tz: string): DndSchedule {
  return { days: [...WORKDAYS], start: DEFAULT_WORKDAY_START, end: DEFAULT_WORKDAY_END, tz };
}

/**
 * Someone's working hours: their notification schedule if they set one, otherwise weekdays
 * 9:00–18:00 in their time zone. Unknown when they have neither (then we never prompt).
 */
export function workingHoursOf(r: Pick<DeliveryRecipient, 'timezone' | 'dndSchedule'>): DndSchedule | null {
  if (r.dndSchedule && isValidSchedule(r.dndSchedule)) return r.dndSchedule;
  if (isValidTimeZone(r.timezone)) return defaultQuietHoursSchedule(r.timezone);
  return null;
}

function hm(s: string): [number, number] {
  const [h, m] = s.split(':').map(Number);
  return [h || 0, m || 0];
}

/** The next moment the window opens strictly after `after` (null if it never does). DST-safe. */
export function nextScheduleStart(s: DndSchedule, after: Date): Date | null {
  if (!s.days.length || !isValidSchedule(s)) return null;
  // A window whose start equals its end is open all day on its days: it "opens" at midnight.
  const [h, m] = s.start === s.end ? [0, 0] : hm(s.start);
  const p = zonedParts(after, s.tz);
  for (let i = 0; i <= 8; i++) {
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day + i));
    if (!s.days.includes(d.getUTCDay())) continue;
    const at = zonedTime(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, m, s.tz);
    if (at.getTime() > after.getTime()) return at;
  }
  return null;
}

export interface RecipientAvailability {
  offline: boolean;
  reason: 'dnd' | 'hours' | null;
  /** When they're next available (null when they're available now, or it can't be worked out). */
  nextStart: Date | null;
  /** The zone their local time is shown in. */
  tz: string | null;
}

export function recipientAvailability(r: DeliveryRecipient, now: Date = new Date()): RecipientAvailability {
  const hours = workingHoursOf(r);
  const tz = isValidTimeZone(r.timezone) ? r.timezone : hours?.tz ?? null;
  const snoozedUntil = r.dndUntil && new Date(r.dndUntil) > now ? new Date(r.dndUntil) : null;
  if (snoozedUntil) {
    const next = hours && !withinSchedule(hours, snoozedUntil) ? nextScheduleStart(hours, snoozedUntil) : snoozedUntil;
    return { offline: true, reason: 'dnd', nextStart: next, tz };
  }
  if (hours && !withinSchedule(hours, now)) return { offline: true, reason: 'hours', nextStart: nextScheduleStart(hours, now), tz };
  return { offline: false, reason: null, nextStart: null, tz };
}

export interface OfflineRecipient {
  userId: string;
  displayName: string;
  reason: 'dnd' | 'hours';
  tz: string | null;
  nextStart: Date | null;
}

export interface DeliveryPlan {
  /** Recipients outside their working hours or with notifications paused. */
  offline: OfflineRecipient[];
  /** When to deliver so everyone offline is back: the latest of their next start times. */
  deliverAt: Date | null;
  /** Whose start time `deliverAt` is. */
  latest: OfflineRecipient | null;
}

export function deliveryPlan(recipients: DeliveryRecipient[], now: Date = new Date()): DeliveryPlan {
  const offline: OfflineRecipient[] = [];
  for (const r of recipients) {
    if (r.isBot || r.deactivated) continue;
    const a = recipientAvailability(r, now);
    if (a.offline && a.reason) offline.push({ userId: r.userId, displayName: r.displayName, reason: a.reason, tz: a.tz, nextStart: a.nextStart });
  }
  let latest: OfflineRecipient | null = null;
  for (const o of offline) if (o.nextStart && (!latest || o.nextStart > latest.nextStart!)) latest = o;
  return { offline, deliverAt: latest?.nextStart ?? null, latest };
}

/** The people a draft would reach directly: the other people in a DM, plus everyone @mentioned. */
export function deliveryRecipientIds(meId: string, channel: Pick<Channel, 'kind' | 'memberIds'> | undefined, body: string): string[] {
  const ids = new Set(extractMentions(body));
  if (channel && (channel.kind === 'dm' || channel.kind === 'group_dm')) for (const u of channel.memberIds ?? []) ids.add(u);
  ids.delete(meId);
  return [...ids];
}

const firstName = (n: string) => n.split(/\s+/)[0] || n;

function timeIn(d: Date, tz: string | null): string {
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz ?? undefined });
}

/** "at 9:00 AM" (later today), "tomorrow at 9:00 AM", "Mon, Nov 30 at 9:00 AM", in `tz`. */
function whenIn(at: Date, now: Date, tz: string | null): string {
  const w = formatWhen(at, now, tz ?? undefined);
  return w.startsWith('today ') ? w.slice('today '.length) : w;
}

function names(list: OfflineRecipient[]): string {
  const n = list.map((o) => firstName(o.displayName));
  if (n.length <= 2) return n.join(' and ');
  return `${n.slice(0, 2).join(', ')} and ${n.length - 2} ${n.length - 2 === 1 ? 'other' : 'others'}`;
}

/**
 * The gentle prompt the composer shows, e.g.
 * "Linus is offline (11:40 PM in Berlin). Deliver at 9:00 AM their time?"
 * Returns null when nobody is offline.
 */
export function deliveryPrompt(plan: DeliveryPlan, now: Date = new Date(), viewerTz?: string): { text: string; detail: string | null } | null {
  if (!plan.offline.length) return null;
  const tail = (o: OfflineRecipient, possessive: string) =>
    plan.deliverAt ? ` Deliver ${whenIn(plan.deliverAt, now, o.tz)} ${possessive} time?` : '';
  let text: string;
  if (plan.offline.length === 1) {
    const o = plan.offline[0];
    const where = o.tz ? ` (${timeIn(now, o.tz)} in ${timeZoneCity(o.tz)})` : '';
    const state = o.reason === 'dnd' ? 'has notifications paused' : 'is offline';
    text = `${firstName(o.displayName)} ${state}${where}.${tail(o, 'their')}`;
  } else {
    const l = plan.latest;
    text = `${names(plan.offline)} are offline or have notifications paused.`;
    if (l && plan.deliverAt) text += ` Deliver ${whenIn(plan.deliverAt, now, l.tz)} ${firstName(l.displayName)}'s time, the latest of their start times?`;
  }
  let detail: string | null = null;
  if (plan.deliverAt && viewerTz && plan.latest?.tz && plan.latest.tz !== viewerTz) detail = `That's ${whenIn(plan.deliverAt, now, viewerTz)} your time.`;
  return { text, detail };
}

/** Narrow helper for clients: `WorkspaceSettings` flags with defaults applied. */
export function actionsPolicy(s: Partial<WorkspaceSettings> | null | undefined): ActionsSettings {
  return actionsSettings(s as Partial<ActionsSettings>);
}
