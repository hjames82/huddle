/**
 * Platform administration: the people who run a Broken install (not workspace admins).
 *
 * Shared by the server (validation) and the web console. Secrets are write-only: the API only
 * ever returns a SecretStatus for them, never the value.
 *
 * Only type imports from ./types here (types.ts must stay free of cycles).
 */
import type { Role, WorkspaceSettings } from './types';
import type { GifRating } from './giphy';
import type { SignInMethod } from './auth';
import type { AppleIntegration, AppleIntegrationPatch } from './signin';

// ---------------------------------------------------------------- workspace settings (AI)

export interface PlatformWorkspaceSettings {
  /** AI summaries each person may request per hour in this workspace (cache hits are free). */
  aiSummariesPerHour: number;
}
export const DEFAULT_AI_PER_HOUR = 20;
export const MAX_AI_PER_HOUR = 500;

declare module './types' {
  interface WorkspaceSettings {
    /** Missing = DEFAULT_AI_PER_HOUR. */
    aiSummariesPerHour?: number;
  }
  interface User {
    /** Only ever true on your own profile (GET /me). */
    isPlatformAdmin?: boolean;
  }
  interface Workspace {
    /** A platform admin suspended this workspace: nobody can use it until it's lifted. */
    suspended?: boolean;
  }
}

export function aiPerHour(s: Partial<Pick<WorkspaceSettings, 'aiSummariesPerHour'>> | null | undefined): number {
  const n = Number(s?.aiSummariesPerHour);
  return Number.isInteger(n) && n >= 1 && n <= MAX_AI_PER_HOUR ? n : DEFAULT_AI_PER_HOUR;
}

// ---------------------------------------------------------------- secrets

/** What the API says about a secret. The value itself is never returned. */
export interface SecretStatus {
  set: boolean;
  /** Last four characters, for recognising which key is in use ("•••• a1b2"). */
  last4: string | null;
  updatedAt: string | null;
  /** Display name of whoever saved it. */
  updatedBy: string | null;
}
export const NO_SECRET: SecretStatus = { set: false, last4: null, updatedAt: null, updatedBy: null };

/** Where a runtime value currently comes from. */
export type ValueSource = 'db' | 'env' | 'none';
export const VALUE_SOURCE_LABELS: Record<ValueSource, string> = { db: 'Set here', env: 'From .env', none: 'Not set' };

/** "•••• a1b2" (or "Not set"). */
export function maskedSecret(s: Pick<SecretStatus, 'set' | 'last4'>): string {
  if (!s.set) return 'Not set';
  return s.last4 ? `•••• ${s.last4}` : '••••';
}

// ---------------------------------------------------------------- integrations

export type EmailProvider = 'brevo' | 'smtp' | 'off';
export const EMAIL_PROVIDERS: { id: EmailProvider; label: string; hint: string }[] = [
  { id: 'brevo', label: 'Brevo API', hint: 'Brevo’s transactional email API over HTTPS (works where SMTP ports are blocked).' },
  { id: 'smtp', label: 'SMTP', hint: 'Any SMTP provider, or Mailpit for testing.' },
  { id: 'off', label: 'Off (log only)', hint: 'Emails are printed to the server log instead of being sent.' },
];

/** `Name <email@example.com>` or a bare address. null when valid, else a message. */
export function mailFromProblem(v: string): string | null {
  const s = v.trim();
  if (!s) return 'Enter a sender, like Broken <no-reply@example.com>';
  if (s.length > 200) return 'Too long';
  const m = /^(?:"?([^"<>\r\n]*?)"?\s*<([^<>\s]+)>|([^<>\s]+))$/.exec(s);
  const email = m ? (m[2] ?? m[3]) : null;
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return 'Use the form Name <email@example.com>';
  return null;
}

export interface EmailIntegration {
  /** What is actually used right now. */
  active: 'brevo' | 'smtp' | 'console';
  /** Choice saved in the console; null = automatic (Brevo key, else SMTP, else log). */
  provider: EmailProvider | null;
  providerSource: ValueSource;
  from: string;
  fromSource: ValueSource;
  brevoApiKey: SecretStatus & { source: ValueSource };
  smtpUrl: SecretStatus & { source: ValueSource };
  /** Real delivery is configured (not log-only). */
  configured: boolean;
}

export interface GiphyIntegration {
  apiKey: SecretStatus & { source: ValueSource };
  /** GIFs on for the whole install (workspaces can still turn them off). */
  enabled: boolean;
  /** Rating new workspaces start with. */
  defaultRating: GifRating;
  configured: boolean;
}

export interface GoogleIntegration {
  clientId: string;
  clientIdSource: ValueSource;
  clientSecret: SecretStatus & { source: ValueSource };
  /** Paste into Google Cloud → Credentials → Authorized redirect URIs. */
  redirectUri: string;
  configured: boolean;
}

export interface AiIntegration {
  /** Workspaces without their own key may use the server's ANTHROPIC_API_KEY (legacy). */
  allowServerKey: boolean;
  /** ANTHROPIC_API_KEY is present in the server environment. */
  serverKeyPresent: boolean;
}

/**
 * ios: push straight to Apple (APNs, token-based auth with a .p8 key) for iOS apps built without
 * Expo's services. Phones registered with an Expo push token keep using Expo's push service.
 */
export interface ApnsIntegration {
  teamId: string;
  teamIdSource: ValueSource;
  keyId: string;
  keyIdSource: ValueSource;
  /** The app's bundle identifier (the APNs topic). */
  bundleId: string;
  bundleIdSource: ValueSource;
  /** The AuthKey_….p8 with the Apple Push Notifications service enabled. Write-only. */
  privateKey: SecretStatus & { source: ValueSource };
  configured: boolean;
  /** iPhones/iPads registered for direct APNs delivery (all accounts). */
  devices: number;
}

export interface ApnsIntegrationPatch {
  teamId?: string | null;
  keyId?: string | null;
  bundleId?: string | null;
  privateKey?: string | null;
}

export interface Integrations {
  email: EmailIntegration;
  giphy: GiphyIntegration;
  google: GoogleIntegration;
  apple: AppleIntegration;
  apns: ApnsIntegration;
  ai: AiIntegration;
}

/** null clears a secret; a missing field leaves it as it is. */
export interface IntegrationsPatch {
  email?: { provider?: EmailProvider | null; from?: string | null; brevoApiKey?: string | null; smtpUrl?: string | null };
  giphy?: { apiKey?: string | null; enabled?: boolean; defaultRating?: GifRating };
  google?: { clientId?: string | null; clientSecret?: string | null };
  apple?: AppleIntegrationPatch;
  apns?: ApnsIntegrationPatch;
  ai?: { allowServerKey?: boolean };
}

// ---------------------------------------------------------------- policies

export type AnnouncementLevel = 'info' | 'warning' | 'critical';
export const ANNOUNCEMENT_LEVELS: { id: AnnouncementLevel; label: string }[] = [
  { id: 'info', label: 'Info' },
  { id: 'warning', label: 'Warning' },
  { id: 'critical', label: 'Critical' },
];
export const ANNOUNCEMENT_MAX = 500;

export interface Announcement {
  /** Changes whenever the text or level changes (dismissals are per id). */
  id: string;
  text: string;
  level: AnnouncementLevel;
  updatedAt: string;
}

export interface PlatformPolicies {
  /** Who may create new workspaces. */
  workspaceCreation: 'anyone' | 'platform_admins';
  /** Anyone can register. Off: only people with an invite (to their email, or an invite link) can. */
  openSignup: boolean;
  announcement: Announcement | null;
  /** Upload size cap in MB that no workspace can exceed. null = 1024 (the hard limit). */
  maxUploadMb: number | null;
  /** Platform admins must have 2FA on to use the console. */
  require2faForAdmins: boolean;
  /** Sign-in methods available on this server. A method left out is hidden everywhere. */
  signInMethods: SignInMethod[];
}

export const DEFAULT_PLATFORM_POLICIES: PlatformPolicies = {
  workspaceCreation: 'anyone',
  openSignup: true,
  announcement: null,
  maxUploadMb: null,
  require2faForAdmins: false,
  signInMethods: ['password', 'email_link', 'google', 'apple', 'sso'],
};

export const HARD_MAX_UPLOAD_MB = 1024;
export const effectiveUploadCap = (p: Pick<PlatformPolicies, 'maxUploadMb'>) => p.maxUploadMb ?? HARD_MAX_UPLOAD_MB;

export interface PlatformPoliciesPatch {
  workspaceCreation?: PlatformPolicies['workspaceCreation'];
  openSignup?: boolean;
  /** null removes the banner. */
  announcement?: { text: string; level: AnnouncementLevel } | null;
  maxUploadMb?: number | null;
  require2faForAdmins?: boolean;
  signInMethods?: SignInMethod[];
}

/** What a signed-in client needs to know about platform policy (no admin rights needed). */
export interface PlatformPublicInfo {
  canCreateWorkspaces: boolean;
  maxUploadMb: number;
}

// ---------------------------------------------------------------- console

/** GET /platform/session: always reachable by platform admins, even before 2FA is set up. */
export interface PlatformSession {
  twoFactorEnabled: boolean;
  require2fa: boolean;
  /** The console is blocked until the admin sets up 2FA. */
  blocked: boolean;
}

export interface JobStatus {
  name: string;
  label: string;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  ok: boolean | null;
  error: string | null;
}

export interface PlatformOverview {
  totals: { workspaces: number; suspendedWorkspaces: number; users: number; disabledUsers: number; activeUsers7d: number; messages24h: number; messages7d: number };
  storageBytes: number;
  version: { version: string; commit: string | null };
  health: {
    db: { ok: boolean; latencyMs: number | null };
    migrations: { name: string; appliedAt: string }[];
    jobs: JobStatus[];
    email: { active: 'brevo' | 'smtp' | 'console'; configured: boolean };
    giphy: { configured: boolean; enabled: boolean };
    google: { configured: boolean };
    realtime: { connections: number };
  };
}

export type WorkspaceStatusFilter = 'all' | 'active' | 'suspended';

export interface PlatformWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  members: number;
  owners: { id: string; name: string; email: string }[];
  createdAt: string;
  lastActivityAt: string | null;
  suspended: boolean;
}

export interface PlatformWorkspaceDetail extends PlatformWorkspaceRow {
  suspendedAt: string | null;
  suspendedReason: string | null;
  channels: number;
  messages7d: number;
  /** A read-only summary of the workspace's own settings. */
  settingsSummary: { label: string; value: string }[];
  people: { id: string; name: string; email: string; role: Role; deactivated: boolean }[];
}

export interface PlatformUserRow {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  workspaces: number;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  disabled: boolean;
  isPlatformAdmin: boolean;
  lastSeenAt: string | null;
}

export interface PlatformUserDetail extends PlatformUserRow {
  disabledAt: string | null;
  disabledReason: string | null;
  activeSessions: number;
  hasPassword: boolean;
  googleLinked: boolean;
  appleLinked?: boolean;
  memberships: { workspaceId: string; workspaceName: string; role: Role; deactivated: boolean; soleOwner: boolean }[];
  /** Workspaces where this person is the only owner (deleting the account is blocked). */
  soleOwnerOf: { id: string; name: string }[];
}

export interface PageOf<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PlatformAuditEntry {
  id: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  createdAt: string;
}

export const PLATFORM_ACTION_LABELS: Record<string, string> = {
  'platform_admin.granted': 'made someone a platform admin',
  'platform_admin.revoked': 'removed a platform admin',
  'platform_admin.granted_by_env': 'became a platform admin (PLATFORM_ADMIN_EMAILS)',
  'platform_admin.granted_by_cli': 'became a platform admin (command line)',
  'workspace.suspended': 'suspended a workspace',
  'workspace.unsuspended': 'lifted a workspace suspension',
  'workspace.ownership_transferred': 'transferred workspace ownership',
  'workspace.deleted': 'deleted a workspace',
  'user.disabled': 'disabled an account',
  'user.enabled': 're-enabled an account',
  'user.signed_out': 'signed someone out everywhere',
  'user.2fa_reset': 'reset two-factor authentication',
  'user.email_verified': 'marked an email verified',
  'user.verification_sent': 'resent an email confirmation',
  'user.deleted': 'deleted an account',
  'integrations.updated': 'changed integrations',
  'integrations.email_test': 'sent a test email',
  'integrations.giphy_test': 'tested GIF search',
  'integrations.livekit_test': 'tested the LiveKit connection',
  'policies.updated': 'changed platform policies',
  'site.coming_soon_changed': 'switched the website between online and Coming Soon',
};

// ---------------------------------------------------------------- workspace AI (workspace admins)

export interface WorkspaceAiSettings {
  key: SecretStatus;
  /** Where summaries get their key: this workspace's own, the server's (legacy), or none. */
  keySource: 'workspace' | 'server' | 'none';
  aiSummaries: boolean;
  perHour: number;
  configured: boolean;
}

export interface AiKeyCheck {
  ok: boolean;
  message: string;
}

// ---------------------------------------------------------------- access problems

export const SUSPENDED_MESSAGE = 'This workspace is suspended';
