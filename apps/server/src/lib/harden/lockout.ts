import { one } from '../../db';
import { config } from '../../config';
import { HttpError } from '../errors';
import { deliver } from '../mailer';
import { render } from '../emails/layout';
import { clear, hit, type Limit } from '../ratelimit';

/**
 * harden (P0-11): brute-force limits per account, independent of the caller's IP.
 *
 * The per-IP buckets stay; these add one bucket per account (email address or user id) so an
 * attacker spread over many addresses still runs out of guesses. Once a bucket is used up the
 * account is locked for that kind of attempt until the window ends, and the person gets one
 * security email per lockout.
 */
export type GuardKind = 'login' | 'two_factor' | 'email_code' | 'password_reset';

export const ACCOUNT_LIMITS: Record<GuardKind, Limit> = {
  login: { max: 10, windowMs: 15 * 60_000 },
  two_factor: { max: 10, windowMs: 15 * 60_000 },
  email_code: { max: 10, windowMs: 15 * 60_000 },
  password_reset: { max: 5, windowMs: 60 * 60_000 },
};

const WHAT: Record<GuardKind, string> = {
  login: 'sign in with a wrong password',
  two_factor: 'enter a wrong two-factor code',
  email_code: 'enter a wrong sign-in code',
  password_reset: 'reset your password',
};

/** Lockout emails already sent: key → until when (so each lockout emails once). */
const notified = new Map<string, number>();

const keyFor = (kind: GuardKind, account: string) => `acct:${kind}:${account.toLowerCase()}`;

/**
 * Count one attempt for this account. Throws 429 (`account_locked`) while it's locked; the first
 * refusal of a lockout emails the account's owner (when the account exists).
 */
export async function guardAccount(kind: GuardKind, account: { email?: string | null; userId?: string | null }) {
  const id = account.userId ?? account.email;
  if (!id) return;
  const key = keyFor(kind, id);
  const limit = ACCOUNT_LIMITS[kind];
  try {
    await hit(key, limit);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 429) throw e;
    const now = Date.now();
    if ((notified.get(key) ?? 0) <= now) {
      notified.set(key, now + limit.windowMs);
      if (notified.size > 10_000) for (const [k, v] of notified) if (v <= now) notified.delete(k);
      await sendLockoutEmail(kind, account).catch(() => {});
    }
    throw new HttpError(429, 'account_locked', `Too many attempts for this account. ${e.message.replace(/^Too many attempts\.\s*/, '')}`);
  }
}

/** Forget an account's failed attempts after a success. */
export function clearAccount(kind: GuardKind, account: { email?: string | null; userId?: string | null }) {
  const id = account.userId ?? account.email;
  if (id) clear(keyFor(kind, id));
}

async function sendLockoutEmail(kind: GuardKind, account: { email?: string | null; userId?: string | null }) {
  const u = account.userId
    ? await one(`SELECT email, display_name, is_bot FROM users WHERE id=$1`, [account.userId])
    : await one(`SELECT email, display_name, is_bot FROM users WHERE email=$1`, [account.email]);
  if (!u || u.is_bot) return; // unknown address: nothing to tell, and the answer stays the same
  const mins = Math.round(ACCOUNT_LIMITS[kind].windowMs / 60_000);
  deliver(
    render({
      to: u.email,
      subject: 'Too many attempts on your Broken account',
      heading: 'We paused attempts on your account',
      paragraphs: [
        `Hi ${u.display_name},`,
        `Someone tried to ${WHAT[kind]} on your Broken account too many times, so we’ve paused these attempts for ${mins} minutes. Your account and devices are otherwise unaffected.`,
        'If this was you, wait a little and try again. If it wasn’t, change your password and turn on two-factor authentication.',
      ],
      button: { label: 'Review your account security', url: `${config.appUrl}/` },
    }),
  );
}
