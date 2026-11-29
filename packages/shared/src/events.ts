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
import type { Bookmark, BookmarksPolicy, List, ListComment, ListItem, Poll } from './collab';
import type { AskRun } from './mcp';
import type { WorkflowRunInfo } from './workflows';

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
  // ---- collab
  /** A poll's counts changed or it was closed. `poll.myVotes` is only set on the voter's own devices. */
  'poll.updated': (p: { workspaceId: string; channelId: string; messageId: string; poll: Poll }) => void;
  /** Yjs document update for an open canvas (sent to everyone who joined it, except the sender). */
  'canvas.update': (p: { canvasId: string; update: Uint8Array }) => void;
  /** Yjs awareness (live cursors, names, colours) for an open canvas. */
  'canvas.awareness': (p: { canvasId: string; update: Uint8Array }) => void;
  /** A canvas was renamed, re-shared or deleted (clients refetch or close it). */
  'canvas.meta': (p: { workspaceId: string; canvasId: string; title?: string; deleted?: boolean }) => void;
  /** A list's title or columns changed, or it was deleted (sent to people who opened it). */
  'list.updated': (p: { workspaceId: string; listId: string; list?: Omit<List, 'level' | 'canManage' | 'shares'>; deleted?: boolean }) => void;
  'list.item': (p: { workspaceId: string; listId: string; item: ListItem }) => void;
  'list.itemRemoved': (p: { workspaceId: string; listId: string; itemId: string }) => void;
  'list.comment': (p: { workspaceId: string; listId: string; itemId: string; comment: ListComment }) => void;
  /** A channel's bookmarks bar changed. */
  'bookmarks.updated': (p: { workspaceId: string; channelId: string; bookmarks: Bookmark[]; policy: BookmarksPolicy }) => void;
  // ---- mcp (sent only to the asker's own devices)
  /** An "Ask Huddle AI" answer started, grew or finished. */
  'ask.updated': (p: { workspaceId: string; run: AskRun }) => void;
  // ---- workflows (sent to the workflow's owner, collaborators and whoever started the run)
  'workflow.run': (p: { workspaceId: string; workflowId: string; run: WorkflowRunInfo }) => void;
}

export interface ClientToServerEvents {
  /** Subscribe to a workspace's events (server verifies membership). */
  'workspace.subscribe': (p: { workspaceId: string }, ack?: (r: { ok: boolean; online?: string[] }) => void) => void;
  typing: (p: { workspaceId: string; channelId: string; parentId?: string | null }) => void;
  // ---- notify
  /** Which conversation (if any) this client is showing, and whether it's in the foreground. */
  focus: (p: FocusPayload) => void;
  // ---- collab
  /** Open a canvas: the server checks access and answers with what the client is missing. */
  'canvas.join': (
    p: { workspaceId: string; canvasId: string; stateVector?: Uint8Array },
    ack?: (r: { ok: boolean; error?: string; update?: Uint8Array; stateVector?: Uint8Array; canEdit?: boolean }) => void,
  ) => void;
  'canvas.leave': (p: { canvasId: string }) => void;
  /** A local Yjs update (editors only). */
  'canvas.update': (p: { canvasId: string; update: Uint8Array }, ack?: (r: { ok: boolean; error?: string }) => void) => void;
  'canvas.awareness': (p: { canvasId: string; update: Uint8Array }) => void;
  /** Watch a list for live row/column/comment changes. */
  'list.join': (p: { workspaceId: string; listId: string }, ack?: (r: { ok: boolean }) => void) => void;
  'list.leave': (p: { listId: string }) => void;
}
