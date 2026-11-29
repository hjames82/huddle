/**
 * signin: Sign in with Apple, passwordless email sign-in (magic link + 6-digit code) and
 * linking/unlinking sign-in methods on an account. Shared by server, web and mobile.
 *
 * Only type imports from ./auth and ./platform (they import from here too).
 */
import type { AccountSecurity, SignInMethod } from './auth';
import type { SecretStatus, ValueSource } from './platform';

// ---------------------------------------------------------------- email sign-in

/** Emailed sign-in links and codes work for this long, once. */
export const EMAIL_SIGNIN_TTL_MINUTES = 15;
export const EMAIL_SIGNIN_CODE_LENGTH = 6;
/** Wrong code guesses allowed per emailed code before it stops working. */
export const EMAIL_SIGNIN_MAX_ATTEMPTS = 5;

export interface EmailSignInRequest {
  email: string;
  /** Where the request came from: mobile adds an "open in the app" link to the email. */
  platform?: 'web' | 'mobile';
  /** Same-site path to continue to after signing in (web). */
  next?: string;
  /** Signing in from an invite link: lets invite-only servers create the account. */
  inviteToken?: string;
}

/** Either the token from the emailed link, or the address plus the 6-digit code. */
export type EmailSignInVerify = { token: string; device?: string } | { email: string; code: string; device?: string };

/** "123 456" → "123456"; anything that isn't 6 digits stays as typed (the server says no). */
export function normalizeEmailCode(s: string): string {
  const d = s.replace(/[\s-]/g, '');
  return d;
}

/** The magic link deep-link for the mobile app. */
export const appEmailSignInUrl = (token: string, scheme = 'huddle') => `${scheme}://auth/email?token=${encodeURIComponent(token)}`;

// ---------------------------------------------------------------- linked methods

export type LinkableProvider = 'google' | 'apple';
export const LINKABLE_PROVIDERS: LinkableProvider[] = ['google', 'apple'];

export interface LinkedMethod {
  method: SignInMethod;
  /** On this account (a password is set / the provider is linked / email sign-in works). */
  linked: boolean;
  /** Offered by this server right now. */
  available: boolean;
  /** Extra detail, e.g. the Apple address or "private relay". */
  detail?: string | null;
}

/**
 * The ways this account can sign in, in display order. Email sign-in is always "linked" (every
 * account has an email); it only counts when the server offers it.
 */
export function linkedMethods(s: AccountSecurity): LinkedMethod[] {
  const avail = new Set(s.availableMethods ?? ['password', 'google']);
  return [
    { method: 'password', linked: s.hasPassword, available: avail.has('password') },
    { method: 'email_link', linked: true, available: avail.has('email_link'), detail: s.email },
    { method: 'google', linked: s.googleLinked, available: avail.has('google') },
    {
      method: 'apple',
      linked: !!s.appleLinked,
      available: avail.has('apple'),
      detail: s.appleLinked ? (s.applePrivateEmail ? 'Private relay address' : (s.appleEmail ?? null)) : null,
    },
  ];
}

/**
 * Ways to sign in that would remain after unlinking `provider` (password, the other provider,
 * or email sign-in when the server offers it). Unlinking is refused when this is 0.
 */
export function remainingSignInWays(
  a: { hasPassword: boolean; googleLinked: boolean; appleLinked: boolean; emailLinkAvailable: boolean },
  without: LinkableProvider,
): number {
  return [
    a.hasPassword,
    a.emailLinkAvailable,
    without !== 'google' && a.googleLinked,
    without !== 'apple' && a.appleLinked,
  ].filter(Boolean).length;
}

// ---------------------------------------------------------------- platform console

export interface AppleIntegration {
  /** Services ID (the web client_id), e.g. com.example.huddle.web. */
  servicesId: string;
  servicesIdSource: ValueSource;
  teamId: string;
  teamIdSource: ValueSource;
  keyId: string;
  keyIdSource: ValueSource;
  /** The .p8 key (write-only). */
  privateKey: SecretStatus & { source: ValueSource };
  /** iOS bundle IDs allowed as the audience of native identity tokens. */
  bundleIds: string[];
  bundleIdsSource: ValueSource;
  /** Register as the Return URL of the Services ID at developer.apple.com. */
  returnUrl: string;
  /** Domain to register with the Services ID. */
  domain: string;
  /** The web flow can run (all four web values set). */
  configured: boolean;
  /** Native iOS sign-in can run (at least one bundle ID). */
  nativeConfigured: boolean;
}

/** null clears a value (falling back to .env); a missing field leaves it as it is. */
export interface AppleIntegrationPatch {
  servicesId?: string | null;
  teamId?: string | null;
  keyId?: string | null;
  privateKey?: string | null;
  bundleIds?: string[] | null;
}

/** Apple's rules for these identifiers (Team ID and Key ID are 10 characters). */
export const APPLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/;
export const APPLE_TEN_CHAR_PATTERN = /^[A-Z0-9]{10}$/;
