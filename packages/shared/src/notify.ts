/**
 * Notifications: per-person preferences, workspace notification policies, keyword matching
 * and the payloads the server sends to devices. Shared by server, web and mobile so the
 * preference screens, highlighting and the server's decisions always agree.
 *
 * Only type imports from ./types here (types.ts must stay free of cycles).
 */
import type { Audience, NotifyLevel, Role, WorkspaceSettings } from './types';

// ---------------------------------------------------------------- workspace settings

export interface NotifySettings {
  /** Notification level given to people when they join the workspace. */
  defaultNotifyLevel: NotifyLevel;
  /** Channels with more members than this count as "large" for @channel / @here. */
  largeChannelSize: number;
  /** Who may use @channel, @here and @everyone in large channels. */
  whoCanBroadcastInLargeChannels: Audience;
}

declare module './types' {
  interface WorkspaceSettings extends NotifySettings {}
}

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = {
  defaultNotifyLevel: 'mentions',
  largeChannelSize: 25,
  whoCanBroadcastInLargeChannels: 'everyone',
};

function notifySettings(s: Partial<NotifySettings> | null | undefined): NotifySettings {
  return { ...DEFAULT_NOTIFY_SETTINGS, ...(s ?? {}) };
}

/**
 * Can this person use @channel / @here in a channel this size, and should they be asked first?
 * Admins can always broadcast; everyone is asked to confirm in large channels (Slack-style).
 */
export function broadcastCheck(
  role: Role,
  memberCount: number,
  s: Partial<Pick<WorkspaceSettings, keyof NotifySettings>> | null | undefined,
): { allowed: boolean; confirm: boolean; large: boolean } {
  const ns = notifySettings(s);
  const large = memberCount > ns.largeChannelSize;
  const admin = role === 'owner' || role === 'admin';
  const allowed = !large || admin || ns.whoCanBroadcastInLargeChannels === 'everyone';
  return { allowed, confirm: allowed && large, large };
}

/** Does the text use @here, @channel or @everyone, and which? (`here` only reaches people who are active.) */
export function broadcastKind(body: string): 'here' | 'channel' | null {
  if (/(^|\s)@(channel|everyone)\b/.test(body)) return 'channel';
  if (/(^|\s)@here\b/.test(body)) return 'here';
  return null;
}

/** Text for the "are you sure?" prompt before posting @channel to many people. */
export function broadcastConfirmText(memberCount: number, kind: 'here' | 'channel'): string {
  const who = kind === 'here' ? 'everyone who is active in this channel' : `all ${memberCount} people in this channel`;
  return `This message will notify ${who}. Send it anyway?`;
}

// ---------------------------------------------------------------- preferences

export type EmailFrequency = 'off' | '15m' | '1h' | 'daily';
export const EMAIL_FREQUENCIES: { value: EmailFrequency; label: string }[] = [
  { value: '15m', label: 'After 15 minutes away' },
  { value: '1h', label: 'After an hour away' },
  { value: 'daily', label: 'Once a day' },
  { value: 'off', label: 'Never' },
];

export const NOTIFY_LEVELS: { value: NotifyLevel; label: string; hint: string }[] = [
  { value: 'all', label: 'All new messages', hint: 'Every message in your channels, plus DMs and mentions' },
  { value: 'mentions', label: 'Direct messages, mentions & keywords', hint: 'Recommended' },
  { value: 'none', label: 'Nothing', hint: 'Check in when you want' },
];

/** A person's notification preferences in one workspace. */
export interface NotificationPrefs {
  level: NotifyLevel;
  /** Notify about replies in threads you follow. */
  threadReplies: boolean;
  /** Words that notify you like a mention (whole words, any case). */
  keywords: string[];
  /** Play a sound with notifications. */
  sounds: boolean;
  /** Push notifications to your phone when the app isn't open. */
  mobilePush: boolean;
  /** Browser push notifications when Broken isn't open in a tab. */
  webPush: boolean;
  /** Email about unread DMs and mentions you missed. */
  email: EmailFrequency;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  level: 'mentions',
  threadReplies: true,
  keywords: [],
  sounds: true,
  mobilePush: true,
  webPush: true,
  email: '15m',
};

export const MAX_KEYWORDS = 50;
export const MAX_KEYWORD_LENGTH = 40;

/** Trim, lowercase, de-duplicate and cap a keyword list (accepts a comma-separated string too). */
export function normalizeKeywords(input: string | string[]): string[] {
  const list = Array.isArray(input) ? input : input.split(/[,\n]/);
  const out: string[] = [];
  for (const raw of list) {
    const k = raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_KEYWORD_LENGTH);
    if (k && !out.includes(k)) out.push(k);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function keywordRe(keywords: string[]): RegExp | null {
  const ks = normalizeKeywords(keywords);
  if (!ks.length) return null;
  // Whole words only: "deploy" matches "Deploy!" but not "redeployed". Unicode-aware boundaries.
  const alts = ks.map(escapeRe).sort((a, b) => b.length - a.length).join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}_])(${alts})(?![\\p{L}\\p{N}_])`, 'giu');
}

/** Split text into runs, marking highlight-keyword matches (for rendering message bodies). */
export function keywordRuns(text: string, keywords: string[]): { text: string; hit: boolean }[] {
  const re = keywordRe(keywords);
  if (!re || !text) return [{ text, hit: false }];
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: text.slice(last, i), hit: false });
    out.push({ text: m[0], hit: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out.length ? out : [{ text, hit: false }];
}

/** The first highlight keyword found in the text (case-insensitive, whole words), or null. */
export function matchKeyword(text: string, keywords: string[]): string | null {
  const re = keywordRe(keywords);
  if (!re) return null;
  const m = re.exec(text);
  return m ? m[1].toLowerCase() : null;
}

// ---------------------------------------------------------------- deliveries

/** Why someone was notified. */
export type NotifyReason = 'dm' | 'mention' | 'group' | 'broadcast' | 'keyword' | 'thread' | 'all' | 'test';

/** Sent to a person's own devices over the socket (`notification`) and inside push payloads. */
export interface NotificationPayload {
  /** Unique per notification (the message id, or `test-…`); used as the OS notification tag. */
  id: string;
  workspaceId: string;
  workspaceName: string;
  channelId: string;
  messageId: string | null;
  parentId: string | null;
  reason: NotifyReason;
  title: string;
  body: string;
  /** Web app path to open, e.g. /w/:wid/c/:cid/m/:mid */
  path: string;
  /** Play a sound (the person's preference). */
  sound: boolean;
}

/** What a client reports about itself, so the server doesn't push to a conversation you're looking at. */
export interface FocusPayload {
  client: 'web' | 'mobile';
  /** The tab is visible / the app is in the foreground. */
  active: boolean;
  /** The conversation on screen (null when none, or when the client isn't active). */
  channelId: string | null;
}

/** Path in the web app (and the mobile app's `huddle://` scheme) for a notification. */
export function notificationPath(workspaceId: string, channelId: string, messageId: string | null): string {
  return messageId ? `/w/${workspaceId}/c/${channelId}/m/${messageId}` : `/w/${workspaceId}/c/${channelId}`;
}

/** Status of this device/browser's push registration, as reported by the server. */
export interface PushStatus {
  /** Mobile push can be delivered (an Expo token is registered for this account). */
  mobileDevices: number;
  /** Browsers subscribed to web push for this account. */
  webSubscriptions: number;
  /** The server's VAPID public key for web push. */
  vapidPublicKey: string | null;
  /** Emails can actually be sent (SMTP configured) — otherwise they are only logged. */
  emailConfigured: boolean;
}

/** Result of "Send test notification". */
export interface TestNotificationResult {
  inApp: boolean;
  mobile: number;
  web: number;
  paused: boolean;
}
