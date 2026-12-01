/**
 * chan: channel managers, converting channels, single- and multi-channel guests, message edit
 * history, the "All unreads" view and the keyboard-shortcut registry. Shared by server, web and mobile.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_CHAN_SETTINGS from this file.
 */
import type { Channel, ChannelKind, Message, Role, WorkspaceSettings } from './types';

// ---------------------------------------------------------------- settings

export type EditHistoryAudience = 'everyone' | 'author_and_admins' | 'admins';
export type GuestAdders = 'admins' | 'admins_and_managers';
export type GuestKind = 'multi' | 'single';

export interface ChanSettings {
  /** Who can open a message's edit history from its "(edited)" label. */
  whoCanViewEditHistory: EditHistoryAudience;
  /** Who can add guests to channels: workspace admins only, or channel managers too. */
  whoCanAddGuestsToChannels: GuestAdders;
}

export const DEFAULT_CHAN_SETTINGS: ChanSettings = {
  whoCanViewEditHistory: 'author_and_admins',
  whoCanAddGuestsToChannels: 'admins',
};

declare module './types' {
  interface WorkspaceSettings extends ChanSettings {}
  interface Channel {
    // ---- chan
    /** People who manage this channel (public/private channels; same for every viewer). */
    managerIds?: string[];
  }
  interface Member {
    /** Guests only: single-channel or multi-channel guest. */
    guestKind?: GuestKind;
  }
  interface Invite {
    /** Guest invites only. */
    guestKind?: GuestKind;
  }
}
declare module './inbox' {
  interface InboxItem {
    /** chan: the message the preview text comes from, when it isn't `target.messageId`. */
    previewMessageId?: string | null;
  }
}

const admin = (role: Role) => role === 'owner' || role === 'admin';
const isConversation = (kind: ChannelKind) => kind === 'public' || kind === 'private';

// ---------------------------------------------------------------- channel managers

/**
 * Is `userId` one of the channel's managers? Uses `managerIds` when the server sent them
 * (always, for channels you're in); older payloads fall back to "the creator".
 */
export function isManagerOf(userId: string, channel: Pick<Channel, 'createdBy'> & { managerIds?: string[] }): boolean {
  return channel.managerIds ? channel.managerIds.includes(userId) : channel.createdBy === userId;
}

/** Can make someone a channel manager, or stop them being one: admins and the channel's managers. */
export function canAssignManagers(role: Role, userId: string, channel: Pick<Channel, 'kind' | 'createdBy' | 'isArchived'> & { managerIds?: string[] }): boolean {
  if (!isConversation(channel.kind) || channel.isArchived || role === 'guest') return false;
  return admin(role) || isManagerOf(userId, channel);
}

/** Who can be a manager: active non-guest members of the channel. */
export function canBeManager(targetRole: Role | undefined): boolean {
  return !!targetRole && targetRole !== 'guest';
}

// ---------------------------------------------------------------- converting channels

export type ConvertTarget = 'public' | 'private';

/**
 * Slack's rules: public → private for workspace admins and the channel's managers; private →
 * public for admins only; a group DM → private channel for anyone in it (not guests) who may
 * create private channels. Default channels stay public. Archived channels can't be converted.
 */
export function canConvertChannel(
  role: Role,
  userId: string,
  channel: Pick<Channel, 'kind' | 'createdBy' | 'isArchived' | 'isDefault' | 'isMember'> & { managerIds?: string[] },
  to: ConvertTarget,
  s: Pick<WorkspaceSettings, 'whoCanCreatePrivateChannels'>,
): boolean {
  if (role === 'guest' || channel.isArchived) return false;
  if (channel.kind === 'group_dm') return to === 'private' && !!channel.isMember && (admin(role) || s.whoCanCreatePrivateChannels === 'everyone');
  if (channel.kind === to || !isConversation(channel.kind)) return false;
  if (to === 'public') return admin(role);
  if (channel.isDefault) return false;
  return admin(role) || isManagerOf(userId, channel);
}

// ---------------------------------------------------------------- guests

/** Can add a guest to this channel (P1-7): admins; channel managers when the workspace allows it. */
export function canAddGuestsToChannel(
  role: Role,
  userId: string,
  channel: Pick<Channel, 'createdBy'> & { managerIds?: string[] },
  s: Pick<WorkspaceSettings, 'whoCanAddGuestsToChannels'>,
): boolean {
  if (admin(role)) return true;
  if (role === 'guest') return false;
  return s.whoCanAddGuestsToChannels === 'admins_and_managers' && isManagerOf(userId, channel);
}

export const GUEST_KIND_LABELS: Record<GuestKind, string> = {
  multi: 'Multi-channel guest',
  single: 'Single-channel guest',
};

/** "Guest", "Single-channel guest", "Multi-channel guest" for member lists. */
export function guestLabel(m: { role: Role; guestKind?: GuestKind }): string | null {
  if (m.role !== 'guest') return null;
  return GUEST_KIND_LABELS[m.guestKind ?? 'multi'];
}

// ---------------------------------------------------------------- edit history

export interface MessageVersion {
  /** The text this message had. */
  body: string;
  /** When this version was written. */
  versionAt: string;
  /** When it was replaced by the next edit (null for the current text). */
  replacedAt: string | null;
}

export interface EditHistory {
  messageId: string;
  authorId: string;
  /** Oldest first; the last entry is the current text. */
  versions: MessageVersion[];
}

/** Who can open a message's edit history (author + admins by default; the workspace decides). */
export function canViewEditHistory(
  role: Role,
  userId: string,
  msg: Pick<Message, 'userId' | 'editedAt'>,
  s: Partial<Pick<WorkspaceSettings, 'whoCanViewEditHistory'>> | null | undefined,
): boolean {
  if (!msg.editedAt) return false;
  const who = s?.whoCanViewEditHistory ?? DEFAULT_CHAN_SETTINGS.whoCanViewEditHistory;
  if (admin(role)) return true;
  if (who === 'admins') return false;
  if (who === 'everyone') return true;
  return msg.userId === userId;
}

/** Mentions in `next` that weren't in `prev`: the only people an edit notifies. */
export function newlyMentioned(prev: readonly string[], next: readonly string[]): string[] {
  const before = new Set(prev);
  return [...new Set(next)].filter((id) => !before.has(id));
}

// ---------------------------------------------------------------- all unreads

export interface UnreadGroup {
  channel: Channel;
  /** Unread messages in the timeline, oldest first (at most `UNREADS_PER_CHANNEL`). */
  messages: Message[];
  /** All unread timeline messages, even beyond those returned. */
  unreadCount: number;
}

export const UNREADS_PER_CHANNEL = 30;

// ---------------------------------------------------------------- keyboard shortcuts (web)

export interface ShortcutDef {
  id: string;
  label: string;
  /** Keys as shown, with "Mod" for ⌘ on Apple devices and Ctrl elsewhere. */
  keys: string[];
  group: 'Navigation' | 'Messages' | 'Formatting' | 'Help';
}

/** One registry for every shortcut: the web app binds these and the shortcuts dialog lists them. */
export const SHORTCUTS: ShortcutDef[] = [
  { id: 'switcher', label: 'Jump to a conversation', keys: ['Mod', 'K'], group: 'Navigation' },
  { id: 'unreads', label: 'All unreads', keys: ['Mod', 'Shift', 'A'], group: 'Navigation' },
  { id: 'threads', label: 'Threads', keys: ['Mod', 'Shift', 'T'], group: 'Navigation' },
  { id: 'dms', label: 'Direct messages', keys: ['Mod', 'Shift', 'K'], group: 'Navigation' },
  { id: 'activity', label: 'Activity (mentions & reactions)', keys: ['Mod', 'Shift', 'M'], group: 'Navigation' },
  { id: 'search', label: 'Search the workspace', keys: ['Mod', 'Shift', 'F'], group: 'Navigation' },
  { id: 'prevChannel', label: 'Previous conversation', keys: ['Alt', '↑'], group: 'Navigation' },
  { id: 'nextChannel', label: 'Next conversation', keys: ['Alt', '↓'], group: 'Navigation' },
  { id: 'prevUnread', label: 'Previous unread conversation', keys: ['Alt', 'Shift', '↑'], group: 'Navigation' },
  { id: 'nextUnread', label: 'Next unread conversation', keys: ['Alt', 'Shift', '↓'], group: 'Navigation' },
  { id: 'focusRegion', label: 'Move focus between sidebar, messages and composer', keys: ['F6'], group: 'Navigation' },
  { id: 'back', label: 'Back in history', keys: ['Mod', '['], group: 'Navigation' },
  { id: 'forward', label: 'Forward in history', keys: ['Mod', ']'], group: 'Navigation' },
  { id: 'browse', label: 'Browse channels', keys: ['Mod', 'Shift', 'L'], group: 'Navigation' },
  { id: 'markRead', label: 'Mark the conversation read', keys: ['Esc'], group: 'Messages' },
  { id: 'markAllRead', label: 'Mark everything read', keys: ['Shift', 'Esc'], group: 'Messages' },
  { id: 'editLast', label: 'Edit your last message', keys: ['↑'], group: 'Messages' },
  { id: 'reactLast', label: 'React to the last message', keys: ['Mod', 'Shift', '\\'], group: 'Messages' },
  { id: 'newline', label: 'New line in a message', keys: ['Shift', 'Enter'], group: 'Formatting' },
  { id: 'format', label: 'Bold / italic / strikethrough', keys: ['Mod', 'B / I / Shift X'], group: 'Formatting' },
  { id: 'link', label: 'Insert a link', keys: ['Mod', 'Shift', 'U'], group: 'Formatting' },
  { id: 'help', label: 'Show these shortcuts', keys: ['Mod', '/'], group: 'Help' },
];

export type ShortcutAction =
  | 'switcher'
  | 'unreads'
  | 'threads'
  | 'dms'
  | 'activity'
  | 'prevChannel'
  | 'nextChannel'
  | 'prevUnread'
  | 'nextUnread'
  | 'focusRegion'
  | 'reactLast'
  | 'back'
  | 'forward'
  | 'browse'
  | 'help';

export interface KeyLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Map a key press to a global shortcut. `mac` picks ⌘ (else Ctrl) as the modifier; `inText` is
 * true while typing in a field, where only modifier chords and F6 apply (plain keys type text).
 * Chosen to stay clear of browser/OS shortcuts: e.g. Mod+Shift+T/A/M/K are only taken while the
 * page has focus, and we never bind Mod+T/W/N/L/R.
 */
export function matchShortcut(e: KeyLike, mac: boolean, inText = false): ShortcutAction | null {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === 'F6' && !e.metaKey && !e.ctrlKey && !e.altKey) return 'focusRegion';
  if (mod && !e.altKey) {
    if (!e.shiftKey && key === 'k') return 'switcher';
    if (!e.shiftKey && key === '/') return 'help';
    // History, like a browser: by key or by physical key (layouts where [ ] need Alt/AltGr report the code).
    if (!e.shiftKey && (key === '[' || e.code === 'BracketLeft')) return 'back';
    if (!e.shiftKey && (key === ']' || e.code === 'BracketRight')) return 'forward';
    if (e.shiftKey) {
      if (key === 'a') return 'unreads';
      if (key === 't') return 'threads';
      if (key === 'k') return 'dms';
      if (key === 'm') return 'activity';
      if (key === 'l') return 'browse';
      if (key === '\\' || key === '|' || e.code === 'Backslash') return 'reactLast';
    }
    return null;
  }
  // Alt+arrows also move the caret by word on macOS in text fields, so they only switch
  // conversations when the field is empty or not focused (callers pass inText for non-empty fields).
  if (e.altKey && !e.metaKey && !e.ctrlKey && !inText) {
    if (key === 'ArrowUp') return e.shiftKey ? 'prevUnread' : 'prevChannel';
    if (key === 'ArrowDown') return e.shiftKey ? 'nextUnread' : 'nextChannel';
  }
  return null;
}

/** Next/previous conversation in sidebar order, optionally only unread ones (wraps around). */
export function stepConversation(
  order: Pick<Channel, 'id' | 'unreadCount' | 'mentionCount' | 'muted'>[],
  currentId: string | null,
  dir: 1 | -1,
  unreadOnly = false,
): string | null {
  if (!order.length) return null;
  const isUnread = (c: (typeof order)[number]) => !c.muted && ((c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0);
  const n = order.length;
  const start = currentId ? order.findIndex((c) => c.id === currentId) : -1;
  for (let i = 0; i < n; i++) {
    const idx = start < 0 ? (dir === 1 ? i : n - 1 - i) : (((start + dir * (i + 1)) % n) + n) % n;
    const c = order[idx];
    if (c.id === currentId) continue;
    if (!unreadOnly || isUnread(c)) return c.id;
  }
  return null;
}

/** Sidebar badges: muted conversations never show mention badges or count toward totals. */
export function visibleMentionCount(c: Pick<Channel, 'muted' | 'mentionCount'>): number {
  return c.muted ? 0 : c.mentionCount ?? 0;
}
