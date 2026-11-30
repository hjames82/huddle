import type { ApprovalAudience, Channel, Role, WorkspaceSettings } from './types';
import { isManagerOf } from './chan';

/**
 * Single source of truth for "who can do what". The server enforces these;
 * clients use the same functions to hide controls a person can't use.
 */

export function isAdmin(role: Role): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Can `role` act directly under this audience? 'everyone_with_approval' means only admins act
 * directly; members go through a request (see canRequestChannel / canRequestInvite).
 * Unknown values fail closed (admins only).
 */
function allowed(role: Role, audience: ApprovalAudience | undefined): boolean {
  if (role === 'guest') return false;
  return audience === 'everyone' || isAdmin(role);
}

/** Members may ask an admin to do it for them. */
function mayRequest(role: Role, audience: ApprovalAudience | undefined): boolean {
  return role === 'member' && audience === 'everyone_with_approval';
}

type ChannelPolicy = Pick<WorkspaceSettings, 'whoCanCreatePublicChannels' | 'whoCanCreatePrivateChannels'>;
type InvitePolicy = Pick<WorkspaceSettings, 'whoCanInvite' | 'allowGuests'>;

export function canCreateChannel(role: Role, kind: 'public' | 'private', s: ChannelPolicy): boolean {
  return allowed(role, kind === 'public' ? s.whoCanCreatePublicChannels : s.whoCanCreatePrivateChannels);
}

/** Can't create this kind of channel directly, but may submit a request for an admin to approve. */
export function canRequestChannel(role: Role, kind: 'public' | 'private', s: ChannelPolicy): boolean {
  if (canCreateChannel(role, kind, s)) return false;
  return mayRequest(role, kind === 'public' ? s.whoCanCreatePublicChannels : s.whoCanCreatePrivateChannels);
}

/** Show a "new channel" entry point at all (create directly, or request). */
export function canCreateOrRequestChannel(role: Role, s: ChannelPolicy): boolean {
  return (['public', 'private'] as const).some((k) => canCreateChannel(role, k, s) || canRequestChannel(role, k, s));
}

export function canInvite(role: Role, s: InvitePolicy, inviteRole: Role = 'member'): boolean {
  if (inviteRole === 'owner') return role === 'owner';
  if (inviteRole === 'admin') return isAdmin(role);
  if (inviteRole === 'guest' && !s.allowGuests) return false;
  return allowed(role, s.whoCanInvite);
}

/** Can't invite directly, but may ask an admin to invite a member or guest. Never for admins/owners. */
export function canRequestInvite(role: Role, s: InvitePolicy, inviteRole: Role = 'member'): boolean {
  if (inviteRole !== 'member' && inviteRole !== 'guest') return false;
  if (inviteRole === 'guest' && !s.allowGuests) return false;
  if (canInvite(role, s, inviteRole)) return false;
  return mayRequest(role, s.whoCanInvite);
}

/** Show an "invite people" entry point at all (invite directly, or request). */
export function canInviteOrRequest(role: Role, s: InvitePolicy): boolean {
  return canInvite(role, s) || canRequestInvite(role, s) || canInvite(role, s, 'guest') || canRequestInvite(role, s, 'guest');
}

export function canStartDirectMessage(role: Role, s: WorkspaceSettings): boolean {
  return s.allowDirectMessages;
}

export function canManageWorkspace(role: Role): boolean {
  return isAdmin(role);
}

/** Can `actor` change `target`'s role to `newRole` (or deactivate them)? */
export function canChangeRole(actor: Role, target: Role, newRole?: Role): boolean {
  if (!isAdmin(actor)) return false;
  // harden: only owners act on admins and owners.
  if ((target === 'owner' || target === 'admin') && actor !== 'owner') return false;
  if (newRole === 'owner' && actor !== 'owner') return false;
  return true;
}

export function canPostInChannel(role: Role, channel: Pick<Channel, 'postingPolicy' | 'isArchived'>): boolean {
  if (channel.isArchived) return false;
  return channel.postingPolicy === 'everyone' || isAdmin(role);
}

/** chan: workspace admins and the channel's managers (see `managerIds`; never guests). */
export function canManageChannel(
  role: Role,
  userId: string,
  channel: Pick<Channel, 'createdBy' | 'kind'> & { managerIds?: string[] },
): boolean {
  if (channel.kind === 'dm' || channel.kind === 'group_dm') return false;
  if (role === 'guest') return false;
  return isAdmin(role) || isManagerOf(userId, channel);
}

export function canEditMessage(
  userId: string,
  msg: { userId: string; createdAt: string },
  s: WorkspaceSettings,
  now: Date = new Date(),
): boolean {
  if (msg.userId !== userId) return false;
  const win = s.messageEditWindowMinutes;
  if (win === null) return true;
  if (win === 0) return false;
  return now.getTime() - new Date(msg.createdAt).getTime() <= win * 60_000;
}

export function canDeleteMessage(
  role: Role,
  userId: string,
  msg: { userId: string },
  s: WorkspaceSettings,
): boolean {
  if (isAdmin(role)) return true;
  return s.whoCanDeleteMessages === 'author_and_admins' && msg.userId === userId;
}

export function emailDomainAllowed(email: string, s: WorkspaceSettings): boolean {
  if (s.allowedEmailDomains.length === 0) return true;
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  return s.allowedEmailDomains.some((d) => d.toLowerCase() === domain);
}
