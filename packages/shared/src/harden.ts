/**
 * harden: security & correctness policies shared by server, web and mobile.
 *
 *  - who may see members' email addresses and phone numbers (showEmailTo);
 *  - guest isolation (guests only reach people who share a channel with them);
 *  - owner-only workspace settings (security, retention, export, AI key, deletion);
 *  - reserved bot identities;
 *  - deleted messages / deleted users placeholders.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_HARDEN_SETTINGS from this file.
 */
import type { Member, Role, WorkspaceSettings } from './types';

// ---------------------------------------------------------------- settings

export type EmailVisibility = 'everyone' | 'members' | 'admins';
export const EMAIL_VISIBILITY_LABELS: Record<EmailVisibility, string> = {
  everyone: 'Everyone, including guests',
  members: 'Members and admins (not guests)',
  admins: 'Admins and owners only',
};

export interface HardenSettings {
  /** Who can see members' email addresses and phone numbers. People always see their own. */
  showEmailTo: EmailVisibility;
  /** Guests may DM (and be DMed by) anyone, not only people who share a channel with them. */
  guestsCanMessageAnyone: boolean;
}

export const DEFAULT_HARDEN_SETTINGS: HardenSettings = {
  showEmailTo: 'members',
  guestsCanMessageAnyone: false,
};

/**
 * Settings only workspace owners may change. Admins see them read-only.
 * (Workspace export, the AI key, channel retention and deleting the workspace are owner-only too.)
 */
export const OWNER_ONLY_SETTING_KEYS = [
  'allowedSignInMethods',
  'require2fa',
  'requireVerifiedEmail',
  'allowedEmailDomains',
  'autoJoinAllowedDomains',
  'showEmailTo',
  'guestsCanMessageAnyone',
  'messageRetentionDays',
] as const satisfies readonly (keyof WorkspaceSettings)[];
export type OwnerOnlySettingKey = (typeof OWNER_ONLY_SETTING_KEYS)[number];

export const OWNER_ONLY_NOTE = 'Only workspace owners can change this.';

export function isOwnerOnlySetting(key: string): key is OwnerOnlySettingKey {
  return (OWNER_ONLY_SETTING_KEYS as readonly string[]).includes(key);
}

/** Owner-only keys a patch would actually change (unchanged values sent along are fine). */
export function ownerOnlyChanges(current: WorkspaceSettings, patch: Partial<WorkspaceSettings> | undefined | null): OwnerOnlySettingKey[] {
  if (!patch) return [];
  return OWNER_ONLY_SETTING_KEYS.filter((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(current[k]));
}

/** Can `role` change this owner-only setting (or use an owner-only action)? */
export function canChangeOwnerSettings(role: Role): boolean {
  return role === 'owner';
}

// ---------------------------------------------------------------- people & contact details

/** Can a viewer with `role` see other members' email addresses and phone numbers? */
export function canSeeContactDetails(role: Role, s: Pick<WorkspaceSettings, 'showEmailTo'>): boolean {
  const v = s.showEmailTo ?? DEFAULT_HARDEN_SETTINGS.showEmailTo;
  if (v === 'everyone') return true;
  if (v === 'members') return role !== 'guest';
  return role === 'owner' || role === 'admin';
}

/** A member as `viewer` may see them: email and phone are blanked unless the policy allows (or it's you). */
export function redactMember<M extends Pick<Member, 'userId' | 'email' | 'phone'>>(
  m: M,
  viewer: { userId: string; role: Role; settings: Pick<WorkspaceSettings, 'showEmailTo'> },
): M {
  // Built-in/app bot addresses (reserved domain) aren't anyone's contact details; clients use them to
  // recognise Brokenbot, so they're never blanked.
  if (m.userId === viewer.userId || canSeeContactDetails(viewer.role, viewer.settings) || (m.email && isReservedEmail(m.email))) return m;
  return { ...m, email: '', phone: '' };
}

/**
 * Guest isolation: may these people talk in a DM? `sharesChannel` says whether each guest
 * among them shares a channel with every other person.
 */
export function canDirectMessageWith(
  s: Pick<WorkspaceSettings, 'allowDirectMessages' | 'guestsCanMessageAnyone'>,
  o: { involvesGuest: boolean; sharesChannel: boolean },
): boolean {
  if (!s.allowDirectMessages) return false;
  if (!o.involvesGuest) return true;
  return !!s.guestsCanMessageAnyone || o.sharesChannel;
}

/** Can `actor` act on `target` (sign out everywhere, change role, deactivate)? Only owners act on admins and owners. */
export function canActOnMember(actor: Role, target: Role): boolean {
  if (actor !== 'owner' && actor !== 'admin') return false;
  if ((target === 'owner' || target === 'admin') && actor !== 'owner') return false;
  return true;
}

// ---------------------------------------------------------------- reserved identities

/** Built-in bots live under this domain; nobody can register or switch to an address there. */
export const RESERVED_EMAIL_DOMAIN = 'huddle.invalid';

export function isReservedEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  return domain === RESERVED_EMAIL_DOMAIN || domain.endsWith(`.${RESERVED_EMAIL_DOMAIN}`);
}

// ---------------------------------------------------------------- deleted messages & people

export const DELETED_MESSAGE_TEXT = 'This message was deleted.';
export const DELETED_USER_NAME = 'Deleted user';
/** Message.userId for messages whose author's account was deleted (also flagged authorDeleted). */
export const DELETED_USER_ID = '00000000-0000-0000-0000-000000000000';

/** Guests can be offered channels; this is the role-change payload when demoting to guest. */
export interface DemoteToGuest {
  role: 'guest';
  /** Public/private channels the person keeps (others are left). At least one. */
  channelIds: string[];
}
