import type { Audience, Channel, Role, WorkspaceSettings } from './types';

/**
 * Single source of truth for "who can do what". The server enforces these;
 * clients use the same functions to hide controls a person can't use.
 */

export function isAdmin(role: Role): boolean {
  return role === 'owner' || role === 'admin';
}

function allowed(role: Role, audience: Audience): boolean {
  if (role === 'guest') return false;
  return audience === 'everyone' || isAdmin(role);
}

export function canCreateChannel(
  role: Role,
  kind: 'public' | 'private',
  s: WorkspaceSettings,
): boolean {
  return allowed(role, kind === 'public' ? s.whoCanCreatePublicChannels : s.whoCanCreatePrivateChannels);
}

export function canInvite(role: Role, s: WorkspaceSettings, inviteRole: Role = 'member'): boolean {
  if (inviteRole === 'owner') return role === 'owner';
  if (inviteRole === 'admin') return isAdmin(role);
  if (inviteRole === 'guest' && !s.allowGuests) return false;
  return allowed(role, s.whoCanInvite);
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
  if (target === 'owner' && actor !== 'owner') return false;
  if (newRole === 'owner' && actor !== 'owner') return false;
  return true;
}

export function canPostInChannel(role: Role, channel: Pick<Channel, 'postingPolicy' | 'isArchived'>): boolean {
  if (channel.isArchived) return false;
  return channel.postingPolicy === 'everyone' || isAdmin(role);
}

export function canManageChannel(
  role: Role,
  userId: string,
  channel: Pick<Channel, 'createdBy' | 'kind'>,
): boolean {
  if (channel.kind === 'dm' || channel.kind === 'group_dm') return false;
  return isAdmin(role) || channel.createdBy === userId;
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
