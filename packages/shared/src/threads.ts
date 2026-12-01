import type { Channel, ChannelKind, Message, Role } from './types';
import { canPostInChannel } from './permissions';

/** Compact, viewer-checked copy of a message, used for shared quotes and link previews. */
export interface MessageRef {
  id: string;
  channelId: string;
  /** Channel name for public/private channels; '' for DMs (clients label those themselves). */
  channelName: string;
  channelKind: ChannelKind;
  userId: string;
  parentId: string | null;
  body: string;
  attachmentCount: number;
  /** The quoted message is itself a share. */
  isShare: boolean;
  createdAt: string;
  editedAt: string | null;
}

/** A shared message as the viewer sees it: the original, or "unavailable" (deleted or not visible). */
export type QuotedMessage = { available: true; message: MessageRef } | { available: false; id: string };

/** Per-user thread state. */
export interface ThreadState {
  threadId: string;
  following: boolean;
  lastReadAt: string | null;
  unreadCount: number;
}

/** A followed thread for the Threads view. */
export interface ThreadSummary extends ThreadState {
  root: Message;
  /** The latest few replies (oldest first). */
  replies: Message[];
  channelId: string;
  channelName: string;
  channelKind: ChannelKind;
}

/** Payload of the per-viewer `message.refs` socket event. */
export interface MessageRefsPayload {
  workspaceId: string;
  channelId: string;
  messageId: string;
  parentId: string | null;
  shared: QuotedMessage | null;
  unfurls: MessageRef[];
}

/** Payload of the `thread.updated` socket event (sent to one user's devices). */
export interface ThreadUpdatedPayload extends ThreadState {
  workspaceId: string;
  channelId: string;
  /** Total followed threads with unread replies for this user in the workspace. */
  unreadThreads: number;
}

/** Payload of `channel.unread` (a channel was marked unread from a message, on any device). */
export interface ChannelUnreadPayload {
  workspaceId: string;
  channelId: string;
  lastReadAt: string;
  unreadCount: number;
  mentionCount: number;
}

// ---- permalinks

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Matches Broken message links on any host, or the huddle:// app scheme. */
export const PERMALINK_RE = new RegExp(`(?:https?://[^\\s/<>]+|huddle:/)/w/(${UUID})/c/(${UUID})/m/(${UUID})`, 'gi');

export interface Permalink {
  workspaceId: string;
  channelId: string;
  messageId: string;
}

/** Path part of a message's link: `/w/:wid/c/:cid/m/:mid`. */
export function permalinkPath(workspaceId: string, channelId: string, messageId: string): string {
  return `/w/${workspaceId}/c/${channelId}/m/${messageId}`;
}

/** Full link to a message, e.g. `https://chat.example.com/w/…/c/…/m/…`. */
export function permalinkUrl(origin: string, m: Pick<Message, 'workspaceId' | 'channelId' | 'id'>): string {
  return `${origin.replace(/\/$/, '')}${permalinkPath(m.workspaceId, m.channelId, m.id)}`;
}

/** Parse a single message link; returns null for anything else. */
export function parsePermalink(url: string): Permalink | null {
  const re = new RegExp(`^${PERMALINK_RE.source}(?:[?#][^\\s]*)?$`, 'i');
  const m = re.exec(url.trim());
  return m ? { workspaceId: m[1].toLowerCase(), channelId: m[2].toLowerCase(), messageId: m[3].toLowerCase() } : null;
}

/** All message links in a body (deduplicated, in order). */
export function extractPermalinks(body: string): Permalink[] {
  const seen = new Set<string>();
  const out: Permalink[] = [];
  for (const m of body.matchAll(PERMALINK_RE)) {
    const id = m[3].toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ workspaceId: m[1].toLowerCase(), channelId: m[2].toLowerCase(), messageId: id });
  }
  return out;
}

/** Max previews rendered for links in one message. */
export const MAX_UNFURLS = 3;

// ---- permissions

/** "Also send to #channel" from a thread follows the channel's posting policy. */
export function canAlsoSendToChannel(role: Role, channel: Pick<Channel, 'postingPolicy' | 'isArchived'>): boolean {
  return canPostInChannel(role, channel);
}

/** Can the viewer share (forward) messages into this channel? */
export function canShareInto(role: Role, channel: Pick<Channel, 'postingPolicy' | 'isArchived' | 'isMember'>): boolean {
  return !!channel.isMember && canPostInChannel(role, channel);
}

// ---- helpers for clients

/** Is a message part of the channel timeline (top-level, or a reply also sent to the channel)? */
export function inChannelTimeline(m: Pick<Message, 'parentId' | 'alsoInChannel'>): boolean {
  return !m.parentId || !!m.alsoInChannel;
}

/** Merge a fresh broadcast copy onto a local one, keeping per-viewer fields the broadcast omits. */
export function mergeMessage(prev: Message | undefined, next: Message): Message {
  if (!prev) return next;
  return {
    ...next,
    saved: next.saved === undefined ? prev.saved : next.saved,
    shared: next.shared === undefined ? prev.shared : next.shared,
    unfurls: next.unfurls === undefined ? prev.unfurls : next.unfurls,
  };
}

/** Where to put the "New messages" line: id of the first message after `lastReadAt` not sent by me. */
export function firstUnreadId(messages: Pick<Message, 'id' | 'createdAt' | 'userId'>[], lastReadAt: string | null | undefined, meId: string): string | null {
  if (!lastReadAt) return null;
  const t = new Date(lastReadAt).getTime();
  const m = messages.find((x) => new Date(x.createdAt).getTime() > t && x.userId !== meId);
  return m?.id ?? null;
}
