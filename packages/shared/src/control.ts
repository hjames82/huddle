/**
 * Admin control: policy presets, requests & approvals, guest expiry, per-channel retention,
 * the workspace health check and the "Your data" summary. Shared by server, web and mobile.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_CONTROL_SETTINGS from this file.
 */
import type { Role, WorkspaceSettings } from './types';

// ---------------------------------------------------------------- settings

export interface ControlSettings {
  /** Encourage (but don't require) two-factor authentication. Members without it show up in the health check. */
  recommend2fa: boolean;
  /** Default access period for new guest invites, in days. null = guests don't expire unless you pick a date. */
  guestExpiryDays: number | null;
}

export const DEFAULT_CONTROL_SETTINGS: ControlSettings = {
  recommend2fa: false,
  guestExpiryDays: null,
};

declare module './types' {
  interface WorkspaceSettings extends ControlSettings {}
  interface Channel {
    /**
     * This channel's own retention, overriding the workspace's: a number of days, 'forever',
     * or null/undefined to follow the workspace setting.
     */
    retentionDays?: ChannelRetention;
  }
  interface Member {
    /** Guests only: when their access ends (they're deactivated automatically). */
    guestExpiresAt?: string | null;
  }
  interface Invite {
    /** Guest invites only: when the guest's access will end. */
    guestExpiresAt?: string | null;
  }
}

// ---------------------------------------------------------------- labels

const AUDIENCE_LABELS: Record<string, string> = {
  everyone: 'Everyone',
  admins: 'Admins only',
  everyone_with_approval: 'Everyone, with admin approval',
};

/** Plain-language names for settings shown in preset previews and the audit log. */
export const SETTING_LABELS: Record<string, string> = {
  whoCanCreatePublicChannels: 'Who can create public channels',
  whoCanCreatePrivateChannels: 'Who can create private channels',
  whoCanInvite: 'Who can invite people',
  allowGuests: 'Allow guests',
  guestExpiryDays: 'Guest access period',
  allowDirectMessages: 'Allow direct messages',
  messageRetentionDays: 'Keep messages',
  recommend2fa: 'Recommend two-factor authentication',
  require2fa: 'Require two-factor authentication',
  requireVerifiedEmail: 'Require a confirmed email to join',
  whoCanManageUserGroups: 'Who can manage user groups',
  whoCanAddEmoji: 'Who can add custom emoji',
  whoCanDeleteMessages: 'Who can delete messages',
  readReceiptsOnAnnouncements: 'Read receipts on announcement channels',
};

export function settingLabel(key: string): string {
  if (SETTING_LABELS[key]) return SETTING_LABELS[key];
  const words = key.replace(/([A-Z0-9]+)/g, ' $1').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Human-readable value of a setting, e.g. "Admins only", "90 days", "Off". */
export function settingValueLabel(key: string, value: unknown): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (value === null || value === undefined) {
    if (key === 'messageRetentionDays') return 'Forever';
    if (key === 'guestExpiryDays') return 'No expiry';
    return 'None';
  }
  if (typeof value === 'string' && AUDIENCE_LABELS[value]) return AUDIENCE_LABELS[value];
  if (key === 'whoCanDeleteMessages') return value === 'admins_only' ? 'Admins only' : 'Authors and admins';
  if (typeof value === 'number' && /Days$/.test(key)) return value === 1 ? '1 day' : `${value} days`;
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'None';
  return String(value);
}

// ---------------------------------------------------------------- presets

export type PresetId = 'simple' | 'company' | 'client';

export interface PolicyPreset {
  id: PresetId;
  name: string;
  /** One line under the name. */
  summary: string;
  /**
   * Settings the preset sets. Keys a workspace doesn't have (a setting from a feature that isn't
   * installed) are ignored, so presets can mention settings that may exist later.
   */
  settings: Record<string, unknown>;
}

export const POLICY_PRESETS: PolicyPreset[] = [
  {
    id: 'simple',
    name: 'Simple team',
    summary: 'Everyone can create channels and invite people. No guests, nothing is deleted.',
    settings: {
      whoCanCreatePublicChannels: 'everyone',
      whoCanCreatePrivateChannels: 'everyone',
      whoCanInvite: 'everyone',
      allowGuests: false,
      guestExpiryDays: null,
      messageRetentionDays: null,
      recommend2fa: false,
    },
  },
  {
    id: 'company',
    name: 'Company',
    summary: 'Admins create public channels, members invite with approval, guests expire, 2FA recommended.',
    settings: {
      whoCanCreatePublicChannels: 'everyone_with_approval',
      whoCanCreatePrivateChannels: 'everyone',
      whoCanInvite: 'everyone_with_approval',
      allowGuests: true,
      guestExpiryDays: 90,
      recommend2fa: true,
    },
  },
  {
    id: 'client',
    name: 'Client-facing',
    summary: 'Guests on for 30 days, admins invite, messages kept for a year, confirmed emails only.',
    settings: {
      allowGuests: true,
      guestExpiryDays: 30,
      readReceiptsOnAnnouncements: true,
      messageRetentionDays: 365,
      whoCanInvite: 'admins',
      requireVerifiedEmail: true,
      recommend2fa: true,
    },
  },
];

export function findPreset(id: string): PolicyPreset | undefined {
  return POLICY_PRESETS.find((p) => p.id === id);
}

export interface SettingChange {
  key: string;
  label: string;
  from: unknown;
  to: unknown;
  fromLabel: string;
  toLabel: string;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What applying a preset would change in these settings. Only keys the workspace actually has
 * are considered (defensive against presets that mention settings from other features).
 */
export function presetChanges(preset: PolicyPreset, current: WorkspaceSettings | Record<string, unknown>): SettingChange[] {
  const cur = current as Record<string, unknown>;
  const out: SettingChange[] = [];
  for (const [key, to] of Object.entries(preset.settings)) {
    if (!Object.prototype.hasOwnProperty.call(cur, key)) continue;
    if (same(cur[key], to)) continue;
    out.push({ key, label: settingLabel(key), from: cur[key], to, fromLabel: settingValueLabel(key, cur[key]), toLabel: settingValueLabel(key, to) });
  }
  return out;
}

/** The settings patch a preset applies to these settings (only what changes). */
export function presetPatch(preset: PolicyPreset, current: WorkspaceSettings | Record<string, unknown>): Partial<WorkspaceSettings> {
  return Object.fromEntries(presetChanges(preset, current).map((c) => [c.key, c.to])) as Partial<WorkspaceSettings>;
}

/** Which preset (if any) the settings currently match exactly. */
export function matchingPreset(current: WorkspaceSettings | Record<string, unknown>): PresetId | null {
  return POLICY_PRESETS.find((p) => presetChanges(p, current).length === 0)?.id ?? null;
}

/** "This will change 7 settings" */
export function describeChangeCount(n: number): string {
  if (n === 0) return 'Your settings already match this preset.';
  return `This will change ${n} setting${n === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------- requests & approvals

export type RequestKind = 'channel' | 'invite';
export type RequestStatus = 'pending' | 'approved' | 'denied' | 'cancelled';

export interface ChannelRequestDetails {
  name: string;
  purpose: string;
  kind: 'public' | 'private';
}

export interface InviteRequestDetails {
  email: string;
  role: 'member' | 'guest';
  /** Guests: channels they'd get access to. */
  channelIds: string[];
  /** Guests: when their access should end (null = no expiry). */
  guestExpiresAt?: string | null;
}

export interface ApprovalRequest {
  id: string;
  workspaceId: string;
  kind: RequestKind;
  status: RequestStatus;
  requesterId: string;
  requesterName: string | null;
  details: ChannelRequestDetails | InviteRequestDetails;
  /** Why the requester is asking. */
  reason: string;
  decidedBy: string | null;
  decidedByName: string | null;
  decisionNote: string;
  /** What approving produced. */
  result: { channelId?: string; inviteId?: string; inviteUrl?: string } | null;
  createdAt: string;
  decidedAt: string | null;
}

export type NewApprovalRequest =
  | { kind: 'channel'; details: ChannelRequestDetails; reason?: string }
  | { kind: 'invite'; details: InviteRequestDetails; reason?: string };

export function isChannelRequest(r: ApprovalRequest): r is ApprovalRequest & { details: ChannelRequestDetails } {
  return r.kind === 'channel';
}

/** One-line description, e.g. "Create public channel #design" / "Invite sam@x.com as a guest". */
export function describeRequest(r: Pick<ApprovalRequest, 'kind' | 'details'>): string {
  if (r.kind === 'channel') {
    const d = r.details as ChannelRequestDetails;
    return `Create ${d.kind} channel #${d.name}`;
  }
  const d = r.details as InviteRequestDetails;
  return `Invite ${d.email} as ${d.role === 'guest' ? 'a guest' : 'a member'}`;
}

export const MAX_PENDING_REQUESTS_PER_PERSON = 20;

// ---------------------------------------------------------------- guest expiry

export const GUEST_EXPIRY_PRESETS = [7, 30, 90] as const;
/** Inviters are reminded this many days before a guest's access ends. */
export const GUEST_EXPIRY_WARNING_DAYS = 3;

const DAY = 86_400_000;

export function daysFromNow(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() + days * DAY).toISOString();
}

/** Whole days until `iso` (negative once passed, 0 today). */
export function daysUntil(iso: string, now: Date = new Date()): number {
  return Math.ceil((new Date(iso).getTime() - now.getTime()) / DAY);
}

/** "Expires in 5 days", "Expires tomorrow", "Expired". */
export function guestExpiryLabel(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return 'No expiry';
  const d = daysUntil(iso, now);
  if (new Date(iso).getTime() <= now.getTime()) return 'Expired';
  if (d <= 1) return 'Expires within a day';
  if (d < 60) return `Expires in ${d} days`;
  return `Expires ${new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** Expiry soon enough to call out (warning colour). */
export function guestExpirySoon(iso: string | null | undefined, now: Date = new Date()): boolean {
  return !!iso && daysUntil(iso, now) <= GUEST_EXPIRY_WARNING_DAYS;
}

/** Extend from the later of now and the current expiry. */
export function extendGuestExpiry(current: string | null | undefined, days: number, now: Date = new Date()): string {
  const base = current && new Date(current).getTime() > now.getTime() ? new Date(current) : now;
  return daysFromNow(days, base);
}

// ---------------------------------------------------------------- retention

/** Per-channel retention: days, keep forever, or null to follow the workspace. */
export type ChannelRetention = number | 'forever' | null;

export const RETENTION_PRESETS = [30, 90, 365, 730] as const;

/** Effective number of days messages are kept in a channel (null = forever). */
export function effectiveRetentionDays(channel: ChannelRetention | undefined, workspaceDays: number | null): number | null {
  if (channel === 'forever') return null;
  if (typeof channel === 'number') return channel;
  return workspaceDays;
}

export function retentionLabel(days: number | null): string {
  if (days === null) return 'Forever';
  if (days % 365 === 0) return days === 365 ? '1 year' : `${days / 365} years`;
  return days === 1 ? '1 day' : `${days} days`;
}

/** "Workspace default (90 days)" / "Keep forever" / "30 days". */
export function channelRetentionLabel(channel: ChannelRetention | undefined, workspaceDays: number | null): string {
  if (channel === null || channel === undefined) return `Workspace default (${retentionLabel(workspaceDays).toLowerCase()})`;
  if (channel === 'forever') return 'Keep forever';
  return retentionLabel(channel);
}

/** Database encoding: NULL = follow the workspace, 0 = keep forever, N = days. */
export function retentionToDb(v: ChannelRetention): number | null {
  return v === 'forever' ? 0 : v;
}
export function retentionFromDb(v: number | null | undefined): ChannelRetention {
  if (v === null || v === undefined) return null;
  return v === 0 ? 'forever' : v;
}

// ---------------------------------------------------------------- health check

export const HEALTH_THRESHOLDS = {
  /** Guests who haven't been seen in this many days. */
  inactiveGuestDays: 60,
  /** Channels with no new messages in this many days. */
  staleChannelDays: 90,
  /** Invites still unused after this many days. */
  staleInviteDays: 14,
} as const;

export type HealthCheckId =
  | 'inactive_guests'
  | 'guests_without_expiry'
  | 'empty_channels'
  | 'stale_channels'
  | 'private_channels_without_admin'
  | 'members_without_2fa'
  | 'email_not_configured'
  | 'stale_invites'
  | 'single_owner';

/** One-click fixes the server can apply. */
export type HealthFixAction = 'deactivate_inactive_guests' | 'set_guest_expiry' | 'archive_empty_channels' | 'archive_stale_channels' | 'revoke_stale_invites';

/** Admin console tabs a finding can link to. */
export type AdminTab = 'overview' | 'members' | 'channels' | 'policies' | 'security' | 'requests' | 'data';

export interface HealthFinding {
  id: HealthCheckId;
  severity: 'warning' | 'info';
  title: string;
  detail: string;
  count: number;
  /** Up to 20 of the people/channels/invites involved. */
  items: { id: string; label: string }[];
  fix?: { action: HealthFixAction; label: string; confirm: string };
  link?: { tab: AdminTab; label: string };
}

export interface HealthReport {
  checkedAt: string;
  findings: HealthFinding[];
  /** How many checks passed (for "7 of 9 checks look good"). */
  passed: number;
  total: number;
}

export const HEALTH_CHECK_COUNT = 9;

// ---------------------------------------------------------------- your data

export interface DataSummary {
  selfHosted: true;
  database: { engine: 'PostgreSQL'; host: string; name: string };
  files: { storage: string; location: string; count: number; bytes: number };
  counts: { members: number; channels: number; messages: number };
  oldestMessageAt: string | null;
  retention: {
    workspaceDays: number | null;
    overrides: { channelId: string; name: string; kind: 'public' | 'private'; retentionDays: ChannelRetention }[];
  };
  exportIncludesDms: boolean;
  canDeleteWorkspace: boolean;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** Roles that can be requested in an invite request. */
export const REQUESTABLE_INVITE_ROLES: Role[] = ['member', 'guest'];
