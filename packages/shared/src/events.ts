import type { Channel, Member, Message, Reaction } from './types';
import type { UserGroup } from './people';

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
  typing: (p: { workspaceId: string; channelId: string; userId: string; parentId: string | null }) => void;
  presence: (p: { workspaceId: string; userId: string; online: boolean }) => void;
  // people
  'group.upserted': (p: { group: UserGroup }) => void;
  'group.removed': (p: { workspaceId: string; groupId: string }) => void;
  /** The user's sidebar sections/stars changed on another device. */
  'sidebar.updated': (p: { workspaceId: string }) => void;
}

export interface ClientToServerEvents {
  /** Subscribe to a workspace's events (server verifies membership). */
  'workspace.subscribe': (p: { workspaceId: string }, ack?: (r: { ok: boolean; online?: string[] }) => void) => void;
  typing: (p: { workspaceId: string; channelId: string; parentId?: string | null }) => void;
}
