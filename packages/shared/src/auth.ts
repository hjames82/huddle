/**
 * Accounts & security: sessions, password reset, email verification, Google sign-in,
 * two-factor authentication and the workspace security policies that use them.
 * Shared by server, web and mobile so all three agree on who may enter a workspace.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_AUTH_SETTINGS from this file.
 */
import type { User, WorkspaceSettings } from './types';

// ---------------------------------------------------------------- settings

/**
 * How someone signed in. 'email_link' = passwordless (emailed magic link or 6-digit code).
 * See signin.ts for the platform-level switch and linking helpers.
 */
export type SignInMethod = 'password' | 'email_link' | 'google' | 'apple' | 'sso'; // sso: a workspace's SAML/OIDC identity provider (sso.ts)
export const SIGN_IN_METHODS: SignInMethod[] = ['password', 'email_link', 'google', 'apple', 'sso'];
export const SIGN_IN_METHOD_LABELS: Record<SignInMethod, string> = {
  password: 'Email & password',
  email_link: 'Email link or code',
  google: 'Google',
  apple: 'Apple',
  sso: 'Single sign-on (SSO)',
};

export interface AuthSettings {
  /** How people must have signed in to use this workspace. At least one. */
  allowedSignInMethods: SignInMethod[];
  /** Members must turn on two-factor authentication before they can use the workspace. */
  require2fa: boolean;
  /** People must confirm their email address before they can join. */
  requireVerifiedEmail: boolean;
}

/**
 * Every method is allowed unless an admin narrows the list. (Migration 007 widened workspaces
 * that still had the old full default ['password','google'] to all four; workspaces that were
 * explicitly narrowed keep exactly their choice.)
 */
export const DEFAULT_AUTH_SETTINGS: AuthSettings = {
  allowedSignInMethods: ['password', 'email_link', 'google', 'apple', 'sso'],
  require2fa: false,
  requireVerifiedEmail: false,
};

/** Settings keys that count as security policy (audited separately). */
export const SECURITY_SETTING_KEYS = [
  'allowedSignInMethods',
  'require2fa',
  'requireVerifiedEmail',
  'allowedEmailDomains',
  'autoJoinAllowedDomains',
] as const;

export const PASSWORD_MIN_LENGTH = 8;

// ---------------------------------------------------------------- policy checks

export type AccessProblemCode = 'sign_in_method_required' | 'two_factor_setup_required' | 'workspace_suspended' | 'session_ended';
export interface AccessProblem {
  code: AccessProblemCode;
  message: string;
  /** For sign_in_method_required: the methods the workspace accepts. */
  methods?: SignInMethod[];
}

/** How the current session was established. 'internal' = server-side calls on a user's behalf. */
export type SessionMethod = SignInMethod | 'internal';

/**
 * Can someone signed in with `method` (with or without 2FA) use a workspace with these settings?
 * null when they can.
 */
export function workspaceAccessProblem(
  s: Pick<WorkspaceSettings, 'allowedSignInMethods' | 'require2fa'>,
  who: { method: SessionMethod; twoFactorEnabled: boolean },
): AccessProblem | null {
  if (who.method === 'internal') return null;
  const methods = s.allowedSignInMethods?.length ? s.allowedSignInMethods : DEFAULT_AUTH_SETTINGS.allowedSignInMethods;
  if (!methods.includes(who.method)) {
    const names = methods.map((m) => SIGN_IN_METHOD_LABELS[m]).join(' or ');
    return { code: 'sign_in_method_required', message: `This workspace requires signing in with ${names}`, methods };
  }
  if (s.require2fa && !who.twoFactorEnabled)
    return { code: 'two_factor_setup_required', message: 'This workspace requires two-factor authentication. Set it up to continue.' };
  return null;
}

/** Can a person with this email status join? null when they can. */
export function joinProblem(s: Pick<WorkspaceSettings, 'requireVerifiedEmail'>, who: { emailVerified: boolean }): string | null {
  if (s.requireVerifiedEmail && !who.emailVerified) return 'Confirm your email address before joining this workspace';
  return null;
}

// ---------------------------------------------------------------- API shapes

/** Which sign-in options to show (enabled on this server by platform policy, and configured). */
export interface AuthProviders {
  password: boolean;
  google: boolean;
  /** Sign in with Apple through the web flow (Services ID + key configured). */
  apple?: boolean;
  /** Native Sign in with Apple on iOS (at least one bundle ID allowed). */
  appleNative?: boolean;
  /** "Email me a sign-in link". */
  emailLink?: boolean;
  /** sso: workspaces may connect their own identity provider (platform policy). */
  sso?: boolean;
}

/** A signed-in result, or "now enter your 2FA code". */
export type LoginResult =
  | { token: string; user: User; twoFactorRequired?: false; /** Just created: ask for a display name. */ newAccount?: boolean }
  | { twoFactorRequired: true; pendingToken: string; token?: undefined; user?: undefined };

export interface AccountSecurity {
  email: string;
  emailVerified: boolean;
  /** Address waiting for confirmation after a change, if any. */
  pendingEmail: string | null;
  hasPassword: boolean;
  googleLinked: boolean;
  appleLinked?: boolean;
  /** The address Apple shared, and whether it is a private relay address. */
  appleEmail?: string | null;
  applePrivateEmail?: boolean;
  /** Methods this server offers right now (platform policy + configuration). */
  availableMethods?: SignInMethod[];
  twoFactorEnabled: boolean;
  recoveryCodesLeft: number;
}

export interface SessionInfo {
  id: string;
  label: string;
  method: SignInMethod;
  ip: string;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

export interface TwoFactorSetup {
  secret: string;
  /** otpauth:// URL to render as a QR code. */
  otpauthUrl: string;
}

export interface WorkspaceSecurityOverview {
  members: number;
  twoFactorEnabled: number;
  emailVerified: number;
  /** Active members who haven't turned on 2FA yet. */
  withoutTwoFactor: string[];
}

// ---------------------------------------------------------------- helpers

/** "Chrome on macOS" from a user-agent string (best effort, never throws). */
export function describeUserAgent(ua: string | null | undefined): string {
  const s = ua ?? '';
  if (!s) return 'Unknown device';
  const browser = /Edg\//.test(s)
    ? 'Edge'
    : /OPR\/|Opera/.test(s)
      ? 'Opera'
      : /Firefox\//.test(s)
        ? 'Firefox'
        : /Chrome\//.test(s)
          ? 'Chrome'
          : /Safari\//.test(s)
            ? 'Safari'
            : /okhttp|Expo|CFNetwork|Dalvik/i.test(s)
              ? 'Broken app'
              : null;
  const os = /iPhone|iPad|iOS/.test(s)
    ? 'iOS'
    : /Android/.test(s)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(s)
        ? 'macOS'
        : /Windows/.test(s)
          ? 'Windows'
          : /Linux/.test(s)
            ? 'Linux'
            : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? s.slice(0, 60);
}

/** Normalize what a person typed as a 2FA code: digits for TOTP, or a recovery code. */
export function normalizeOtpInput(s: string): string {
  return s.replace(/[\s-]/g, '').toLowerCase();
}

// ---------------------------------------------------------------- account deletion

/** What the person types to confirm deleting their account. */
export const DELETE_ACCOUNT_CONFIRM = 'DELETE';

/** Public page explaining how to delete an account (App Store / Google Play ask for it). */
export const DELETE_ACCOUNT_HELP_PATH = '/delete-account';

/** A workspace the person is the only owner of: it has to get another owner, or be deleted with the account. */
export interface DeletableWorkspace {
  id: string;
  name: string;
  /** Active people other than the owner (bots not counted). */
  otherMembers: number;
  /** A paid plan is running; it is cancelled if the workspace is deleted. */
  paidPlan: boolean;
  /** Content is under legal hold: the workspace can't be deleted. */
  legalHold: boolean;
}

export interface AccountDeletionPreview {
  email: string;
  /** What the person must enter to confirm. emailCode: a code sent with requestAccountDeletionCode(). */
  requires: { password: boolean; twoFactor: boolean; emailCode: boolean };
  soleOwnerWorkspaces: DeletableWorkspace[];
  /** Content they wrote is under a legal hold: the account is anonymised and the held content kept. */
  legalHold: boolean;
  /** Set when the account can't be deleted at all right now (e.g. the only platform admin). */
  blocked: string | null;
}

export interface AccountDeletionRequest {
  confirm: typeof DELETE_ACCOUNT_CONFIRM;
  password?: string;
  /** Two-factor code or recovery code. */
  code?: string;
  emailCode?: string;
  /** Workspaces the person solely owns, deleted with the account. Must list all of them. */
  deleteWorkspaceIds?: string[];
}

export interface AccountDeletionResult {
  mode: 'deleted' | 'anonymised';
  /** Names of the workspaces deleted with the account. */
  deletedWorkspaces: string[];
}
