import type { Channel, Member, Message, Reaction } from './types';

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
}

export interface ClientToServerEvents {
  /** Subscribe to a workspace's events (server verifies membership). */
  'workspace.subscribe': (p: { workspaceId: string }, ack?: (r: { ok: boolean; online?: string[] }) => void) => void;
  typing: (p: { workspaceId: string; channelId: string; parentId?: string | null }) => void;
}
