/**
 * Today: one prioritised list of everything waiting for you in a workspace (unread DMs,
 * @mentions, new replies in threads you follow, reminders that went off, and whatever other
 * kinds the server registers), triaged like email with Done and Snooze.
 *
 * Plus AI catch-up ("Summarize" / "Catch me up"), which is optional: the server reports
 * whether it is available, and workspace admins can switch it off.
 *
 * Only type imports from ./types here (types.ts must stay free of cycles).
 */
import type { WorkspaceSettings } from './types';
import { nextMondayAt9, tomorrowAt9 } from './commands';

// ---------------------------------------------------------------- workspace settings

export interface InboxSettings {
  /**
   * AI summaries ("Summarize", "Catch me up") with Claude. Only offered when the server has an
   * API key; on by default then.
   */
  aiSummaries: boolean;
}

export const DEFAULT_INBOX_SETTINGS: InboxSettings = { aiSummaries: true };

declare module './types' {
  interface WorkspaceSettings extends InboxSettings {}
}

/** Is the admin switch for AI summaries on? (Unset counts as on.) */
export function aiSummariesAllowed(s: Partial<Pick<WorkspaceSettings, 'aiSummaries'>> | null | undefined): boolean {
  return s?.aiSummaries !== false;
}

// ---------------------------------------------------------------- items

/** Built-in kinds. Other kinds (e.g. 'action_item') can be registered on the server. */
export type BuiltinInboxKind = 'dm' | 'mention' | 'thread' | 'reminder';
export type InboxKind = BuiltinInboxKind | (string & {});

/** Where opening an item goes. */
export type InboxTarget =
  | { type: 'channel'; channelId: string; messageId?: string | null }
  | { type: 'thread'; channelId: string; threadId: string; messageId?: string | null }
  | { type: 'reminders' }
  /** A path inside the workspace, e.g. "/later" (clients prefix /w/:wid). */
  | { type: 'path'; path: string };

/** Priority bands (higher first). Providers may use any number 0–100. */
export const INBOX_PRIORITY = {
  reminder: 90,
  direct: 80,
  threadMention: 70,
  groupDm: 60,
  group: 50,
  thread: 40,
  broadcast: 30,
  low: 10,
} as const;

export interface InboxItem {
  /** Stable key: `${kind}:${refId}`. */
  key: string;
  kind: InboxKind;
  refId: string;
  /** 0–100, higher shows first. */
  priority: number;
  /** Newest activity; a Done item comes back when this moves past the time it was done. */
  activityAt: string;
  /** e.g. "Grace Hopper", "#design", "Reminder". */
  title: string;
  /** Short context line, e.g. "Mentioned you in #design" or "3 new replies". */
  subtitle: string;
  /** Message markup (render with the shared formatter) or plain text. */
  preview: string;
  /** Person the item is from (avatar), if any. */
  actorId: string | null;
  channelId: string | null;
  /** Unread messages this item stands for (1 for a single mention). */
  count: number;
  /** Fine-grained reason, e.g. 'direct' | 'group' | 'here' | 'channel' | 'dm' | 'group_dm'. */
  reason: string | null;
  target: InboxTarget;
  /** Set on items in the snoozed list. */
  snoozedUntil?: string | null;
  /** The item just came back from a snooze. */
  returnedFromSnooze?: boolean;
}

export interface InboxResponse {
  items: InboxItem[];
  /** Snoozed items (hidden from `items`), soonest first. */
  snoozed: InboxItem[];
  /** AI catch-up is available to this person here. */
  ai: AiCapability;
}

export const inboxKey = (kind: InboxKind, refId: string) => `${kind}:${refId}`;
export function parseInboxKey(key: string): { kind: string; refId: string } | null {
  const i = key.indexOf(':');
  if (i <= 0 || i === key.length - 1) return null;
  return { kind: key.slice(0, i), refId: key.slice(i + 1) };
}

/** Sort order used everywhere: priority, then newest. */
export function compareInbox(a: InboxItem, b: InboxItem): number {
  return b.priority - a.priority || (a.activityAt < b.activityAt ? 1 : a.activityAt > b.activityAt ? -1 : 0) || a.key.localeCompare(b.key);
}

/** Filter chips shown on web and mobile. */
export type InboxFilter = 'all' | 'actions' | 'mentions' | 'dms' | 'threads' | 'reminders' | 'other' | 'snoozed';
export const INBOX_FILTERS: { value: InboxFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'actions', label: 'Actions' },
  { value: 'mentions', label: 'Mentions' },
  { value: 'dms', label: 'DMs' },
  { value: 'threads', label: 'Threads' },
  { value: 'reminders', label: 'Reminders' },
  { value: 'other', label: 'Other' },
  { value: 'snoozed', label: 'Snoozed' },
];
const FILTER_KIND: Record<string, InboxFilter> = {
  action_item: 'actions',
  mention: 'mentions',
  dm: 'dms',
  thread: 'threads',
  reminder: 'reminders',
};
export function inboxFilterOf(item: Pick<InboxItem, 'kind'>): InboxFilter {
  return FILTER_KIND[item.kind] ?? 'other';
}
export function matchesInboxFilter(item: Pick<InboxItem, 'kind'>, f: InboxFilter): boolean {
  return f === 'all' || f === 'snoozed' || inboxFilterOf(item) === f;
}

// ---------------------------------------------------------------- triage

export type SnoozePreset = '1h' | '3h' | 'tomorrow' | 'next_week';
export const INBOX_SNOOZE_PRESETS: { value: SnoozePreset; label: string; at: (now: Date, tz: string) => Date }[] = [
  { value: '1h', label: '1 hour', at: (n) => new Date(n.getTime() + 60 * 60_000) },
  { value: '3h', label: '3 hours', at: (n) => new Date(n.getTime() + 3 * 60 * 60_000) },
  { value: 'tomorrow', label: 'Tomorrow, 9:00 AM', at: tomorrowAt9 },
  { value: 'next_week', label: 'Next week, Monday 9:00 AM', at: nextMondayAt9 },
];
export function snoozePresetTime(p: SnoozePreset, now: Date, tz: string): Date {
  return (INBOX_SNOOZE_PRESETS.find((x) => x.value === p) ?? INBOX_SNOOZE_PRESETS[0]).at(now, tz);
}
/** Longest allowed snooze. */
export const MAX_SNOOZE_DAYS = 90;

/** Sent to the user's own devices when triage changes, so every device stays in step. */
export interface InboxUpdatedPayload {
  workspaceId: string;
  /** done/snoozed: hide these keys; restored/returned/changed: refetch. */
  change: 'done' | 'snoozed' | 'restored' | 'returned' | 'changed';
  keys: string[];
  snoozedUntil?: string | null;
}

// ---------------------------------------------------------------- AI catch-up

export interface AiCapability {
  /** Show the Summarize / Catch me up buttons. */
  enabled: boolean;
  /** The server has an API key (admins see the switch only then). */
  configured: boolean;
}

export type SummaryScope = { scope: 'channel'; channelId: string } | { scope: 'thread'; threadId: string } | { scope: 'today' };

export interface SummaryResult {
  /** Message markup: render with the shared formatter. */
  summary: string;
  /** How many messages were summarised. */
  messageCount: number;
  /** Only the most recent messages were included (input cap). */
  truncated: boolean;
  /** "unread" (since you last read) or "recent" (last 24 hours). */
  window: 'unread' | 'recent' | 'thread';
  /** Claude declined; `summary` is a friendly explanation instead. */
  refused?: boolean;
  /** The summary hit the length limit and was cut short. */
  incomplete?: boolean;
  /** Served from the short-lived cache. */
  cached?: boolean;
  generatedAt: string;
}
