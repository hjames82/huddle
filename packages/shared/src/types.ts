// Core domain types shared by server, web and mobile.
import type { MessageRef, QuotedMessage } from './threads';
import { DEFAULT_PEOPLE_SETTINGS, type PeopleSettings } from './people';
import { DEFAULT_AUTH_SETTINGS, type AuthSettings } from './auth';
import { DEFAULT_NOTIFY_SETTINGS } from './notify';
import { DEFAULT_CONTROL_SETTINGS } from './control';
import { DEFAULT_ACTIONS_SETTINGS } from './actions';
import { DEFAULT_GIF_SETTINGS } from './giphy';
import { DEFAULT_INBOX_SETTINGS } from './inbox';
import { DEFAULT_HARDEN_SETTINGS, type HardenSettings } from './harden';
import { DEFAULT_APPS_SETTINGS } from './apps';
import { DEFAULT_DATAIO_SETTINGS } from './dataio';
import { DEFAULT_WORKFLOWS_SETTINGS } from './workflows';
import { DEFAULT_CHAN_SETTINGS } from './chan';
import { DEFAULT_CLIENTS_SETTINGS } from './clients';

export type Role = 'owner' | 'admin' | 'member' | 'guest';
export const ROLES: Role[] = ['owner', 'admin', 'member', 'guest'];

export type ChannelKind = 'public' | 'private' | 'dm' | 'group_dm';
export type NotifyLevel = 'all' | 'mentions' | 'none';
export type Audience = 'everyone' | 'admins';
/** Like Audience, plus "members may ask, an admin approves" (control). */
export type ApprovalAudience = Audience | 'everyone_with_approval';

/**
 * Workspace-level policies. Every value is plain-language and has a safe default,
 * so admins only ever change what they care about.
 */
export interface WorkspaceSettings extends PeopleSettings, AuthSettings, HardenSettings {
  /** Who may create public channels. */
  whoCanCreatePublicChannels: ApprovalAudience;
  /** Who may create private channels. */
  whoCanCreatePrivateChannels: ApprovalAudience;
  /** Who may invite new people. */
  whoCanInvite: ApprovalAudience;
  /** If non-empty, invites and sign-ups are limited to these email domains. */
  allowedEmailDomains: string[];
  /** People with an allowed domain email can join without an invite. */
  autoJoinAllowedDomains: boolean;
  /** Allow single/multi-channel guests. */
  allowGuests: boolean;
  /** Allow members to start direct messages. Guests may only DM if this is on. */
  allowDirectMessages: boolean;
  /** Minutes after posting that authors may edit. null = forever, 0 = never. */
  messageEditWindowMinutes: number | null;
  /** Who may delete messages. */
  whoCanDeleteMessages: 'author_and_admins' | 'admins_only';
  /** Delete messages older than N days. null = keep forever. */
  messageRetentionDays: number | null;
  /** Feature switches — turn things off to keep the workspace simple. */
  features: {
    threads: boolean;
    reactions: boolean;
    fileUploads: boolean;
    pins: boolean;
  };
  /** Max upload size in megabytes. */
  maxFileSizeMb: number;
  /** Short text shown to new members on their first visit. */
  welcomeMessage: string;
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  whoCanCreatePublicChannels: 'everyone',
  whoCanCreatePrivateChannels: 'everyone',
  whoCanInvite: 'everyone',
  allowedEmailDomains: [],
  autoJoinAllowedDomains: false,
  allowGuests: true,
  allowDirectMessages: true,
  messageEditWindowMinutes: null,
  whoCanDeleteMessages: 'author_and_admins',
  messageRetentionDays: null,
  features: { threads: true, reactions: true, fileUploads: true, pins: true },
  maxFileSizeMb: 25,
  welcomeMessage: '',
  ...DEFAULT_PEOPLE_SETTINGS,
  ...DEFAULT_AUTH_SETTINGS,
  whoCanAddEmoji: 'everyone',
  ...DEFAULT_NOTIFY_SETTINGS,
  ...DEFAULT_CONTROL_SETTINGS,
  ...DEFAULT_ACTIONS_SETTINGS,
  gifs: DEFAULT_GIF_SETTINGS,
  ...DEFAULT_INBOX_SETTINGS,
  ...DEFAULT_HARDEN_SETTINGS,
  ...DEFAULT_APPS_SETTINGS, // apps
  ...DEFAULT_DATAIO_SETTINGS,
  ...DEFAULT_WORKFLOWS_SETTINGS, // workflows
  ...DEFAULT_CHAN_SETTINGS, // chan
  ...DEFAULT_CLIENTS_SETTINGS, // clients
};

/** Deep-merge partial settings onto defaults (used for storage and for PATCH). */
export function mergeSettings(
  base: WorkspaceSettings,
  patch: Partial<WorkspaceSettings> | undefined | null,
): WorkspaceSettings {
  if (!patch) return { ...base, features: { ...base.features } };
  return {
    ...base,
    ...patch,
    features: { ...base.features, ...(patch.features ?? {}) },
  };
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string;
  pronouns?: string;
  phone?: string;
  /** IANA time zone, e.g. "Europe/London". */
  timezone?: string | null;
  /** Appearance (theme, light/dark, density); see design.ts. */
  uiPrefs?: import('./design').UiPrefs;
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  iconUrl: string | null;
  settings: WorkspaceSettings;
  createdAt: string;
}

export interface WorkspaceSummary extends Workspace {
  role: Role;
}

export interface Member {
  userId: string;
  workspaceId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  role: Role;
  title: string;
  statusText: string;
  statusEmoji: string;
  deactivated: boolean;
  joinedAt: string;
  online?: boolean;
  pronouns?: string;
  phone?: string;
  timezone?: string | null;
}

export interface Channel {
  id: string;
  workspaceId: string;
  name: string;
  topic: string;
  description: string;
  kind: ChannelKind;
  isArchived: boolean;
  isDefault: boolean;
  postingPolicy: Audience;
  createdBy: string | null;
  createdAt: string;
  /** Optional channel icon: an emoji and a colour from CHANNEL_COLORS. */
  iconEmoji?: string | null;
  iconColor?: string | null;
  /** For dm / group_dm: the other participants' user ids. */
  memberIds?: string[];
  memberCount?: number;
  // Per-user state (present when the caller is a member)
  isMember?: boolean;
  lastReadAt?: string | null;
  unreadCount?: number;
  mentionCount?: number;
  /** 'default' follows the person's workspace notification preference. */
  notify?: NotifyLevel | 'default';
  muted?: boolean;
}

export interface Reaction {
  emoji: string;
  userIds: string[];
}

export interface Attachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface Message {
  id: string;
  workspaceId: string;
  channelId: string;
  userId: string;
  parentId: string | null;
  body: string;
  mentions: string[];
  editedAt: string | null;
  createdAt: string;
  replyCount: number;
  lastReplyAt: string | null;
  /** Up to five people who replied in the thread, most recent first (thread summaries). */
  replyUserIds?: string[];
  reactions: Reaction[];
  attachments: Attachment[];
  pinned: boolean;
  saved?: boolean;
  // ---- threads (sharing, permalinks, "also send to channel")
  /** Id of the message this one shares (forwards), if any. */
  sharedMessageId?: string | null;
  /** Per-viewer resolution of `sharedMessageId` (REST and `message.refs` only, never in channel broadcasts). */
  shared?: QuotedMessage | null;
  /** Per-viewer previews of message links in the body that the viewer can see. */
  unfurls?: MessageRef[];
  /** A thread reply that was also sent to the channel timeline. */
  alsoInChannel?: boolean;
  // ---- harden
  /** Deleted, kept as a placeholder because it has thread replies (body is empty). */
  deleted?: boolean;
  /** The author's account was deleted (userId is DELETED_USER_ID). */
  authorDeleted?: boolean;
}

export interface Invite {
  id: string;
  workspaceId: string;
  email: string | null;
  token: string;
  role: Role;
  channelIds: string[];
  invitedBy: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  workspaceId: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ActivityItem {
  kind: 'mention' | 'thread_reply';
  message: Message;
  channelName: string;
}

export interface SearchResult {
  message: Message;
  channelName: string;
}

export interface WorkspaceStats {
  members: number;
  activeMembers7d: number;
  channels: number;
  messages7d: number;
  messagesByDay: { day: string; count: number }[];
}
