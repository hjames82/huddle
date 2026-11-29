import type { Channel, Member, Message, Reaction } from './types';
import type { ChannelUnreadPayload, MessageRefsPayload, ThreadUpdatedPayload } from './threads';
import type { Draft, Ephemeral, Reminder, ScheduledMessage } from './commands';
import type { UserGroup } from './people';
import type { FocusPayload, NotificationPayload, NotificationPrefs } from './notify';
import type { ApprovalRequest } from './control';
import type { ReceiptSummary } from './actions';
import type { InboxUpdatedPayload } from './inbox';
import type { Huddle, HuddleRing } from './huddles';
import type { DataioJobPayload } from './dataio';

/** Real-time events pushed from server to clients over Socket.IO. */
export interface ServerToClientEvents {
  'message.created': (p: { message: Message }) => void;
  'message.updated': (p: { message: Message }) => void;
  'message.deleted': (p: { workspaceId: string; channelId: string; messageId: string; parentId: string | null }) => void;
  'reaction.updated': (p: { workspaceId: string; channelId: string; messageId: string; reactions: Reaction[] }) => void;
  'channel.upserted': (p: { channel: Channel }) => void;
  'channel.removed': (p: { workspaceId: string; channelId: string }) => void;
  'channel.read': (p: { workspaceId: string; channelId: string; lastReadAt: string }) => void;
  'member.updated': (p: { member: Member }) => void;
  'workspace.updated': (p: { workspaceId: string }) => void;
  /** Custom emoji were added or removed. */
  'emoji.updated': (p: { workspaceId: string }) => void;
  typing: (p: { workspaceId: string; channelId: string; userId: string; parentId: string | null }) => void;
  presence: (p: { workspaceId: string; userId: string; online: boolean }) => void;
  // ---- threads
  /** Per-viewer quotes/link previews for a message (sent to each viewer's own devices). */
  'message.refs': (p: MessageRefsPayload) => void;
  /** Your follow/read state for a thread changed, or it got new replies. */
  'thread.updated': (p: ThreadUpdatedPayload) => void;
  /** A channel was marked unread from a message (syncs your devices). */
  'channel.unread': (p: ChannelUnreadPayload) => void;
  // ---- commands (sent only to the user's own devices)
  'draft.updated': (p: { workspaceId: string; channelId: string; parentId: string | null; draft: Draft | null }) => void;
  'scheduled.updated': (p: { workspaceId: string; scheduled: ScheduledMessage }) => void;
  'scheduled.removed': (p: { workspaceId: string; id: string }) => void;
  'reminder.updated': (p: { workspaceId: string; reminder: Reminder }) => void;
  'reminder.removed': (p: { workspaceId: string; id: string }) => void;
  'command.ephemeral': (p: { ephemeral: Ephemeral }) => void;
  // ---- people
  'group.upserted': (p: { group: UserGroup }) => void;
  'group.removed': (p: { workspaceId: string; groupId: string }) => void;
  /** The user's sidebar sections/stars changed on another device. */
  'sidebar.updated': (p: { workspaceId: string }) => void;
  // ---- notify (sent only to the user's own devices)
  /** Something you should be notified about (already filtered by your preferences, DND and focus). */
  notification: (p: NotificationPayload) => void;
  /** Your notification preferences changed on another device. */
  'notify.prefs': (p: { workspaceId: string; prefs: NotificationPrefs }) => void;
  // ---- control
  /** A request was created or decided (sent to the workspace's admins and to the requester). */
  'request.updated': (p: { workspaceId: string; request: ApprovalRequest }) => void;
  // ---- actions
  /** New "Seen by N of M" counts for a message that requested read receipts (sender's and admins' devices only). */
  'receipts.updated': (p: { workspaceId: string; channelId: string; summary: ReceiptSummary }) => void;
  // ---- giphy (profiles)
  /** Someone's extended profile changed (clients refetch it: field visibility differs per viewer). */
  'profile.updated': (p: { workspaceId: string; userIds: string[] }) => void;
  /** Admin changed the workspace's custom profile fields. */
  'profileFields.updated': (p: { workspaceId: string }) => void;
  // ---- inbox (sent only to the user's own devices)
  /** Today items were marked done / snoozed / restored, or a snooze ran out. */
  'inbox.updated': (p: InboxUpdatedPayload) => void;
  // ---- platform
  /** A platform admin suspended this workspace (clients show the suspended screen). */
  'workspace.suspended': (p: { workspaceId: string }) => void;
  /** The platform-wide announcement banner changed (clients refetch it). */
  'platform.announcement': (p: Record<string, never>) => void;
  // ---- huddles
  /** A huddle started, someone joined or left, or it ended (to the channel's members). */
  'huddle.updated': (p: { workspaceId: string; channelId: string; huddle: Huddle }) => void;
  /** Someone is calling you / invited you to a huddle (your own devices; not sent during Do Not Disturb). */
  'huddle.ring': (p: HuddleRing) => void;
  /** Stop ringing: you answered or declined on another device, or the huddle ended. declinedBy is set when someone declined. */
  'huddle.ring.ended': (p: { workspaceId: string; huddleId: string; declinedBy?: string }) => void;
  // ---- harden
  /** Your access to this workspace changed (e.g. an admin signed you out of it): re-check access. */
  'workspace.access_changed': (p: { workspaceId: string }) => void;
  // ---- dataio
  /** An import/export job changed (its creator's devices, and the workspace admins for workspace jobs). */
  'dataio.job': (p: DataioJobPayload) => void;
}

export interface ClientToServerEvents {
  /** Subscribe to a workspace's events (server verifies membership). */
  'workspace.subscribe': (p: { workspaceId: string }, ack?: (r: { ok: boolean; online?: string[] }) => void) => void;
  typing: (p: { workspaceId: string; channelId: string; parentId?: string | null }) => void;
  // ---- notify
  /** Which conversation (if any) this client is showing, and whether it's in the foreground. */
  focus: (p: FocusPayload) => void;
}
