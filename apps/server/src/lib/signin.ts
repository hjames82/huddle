import { SIGN_IN_METHOD_LABELS, type SignInMethod } from '@huddle/shared';
import { isReservedEmail } from '@huddle/shared';
import { one, q, tx } from '../db';
import { HttpError } from './errors';
import { revokeSessions } from './auth';
import { assertCanRegister } from './platform';
import { signInMethodEnabled } from './runtimeConfig';
import { auditUser } from './security';

/**
 * signin: helpers shared by password, Google, Apple and email sign-in (routes/auth.ts and
 * routes/signin.ts): the platform "sign-in methods available on this server" policy, and
 * finding/creating/linking the account for an external identity.
 */

export function methodDisabled(m: SignInMethod) {
  return new HttpError(403, 'sign_in_method_disabled', `Signing in with ${SIGN_IN_METHOD_LABELS[m]} is turned off on this server.`);
}

/** Refuse sign-ins with a method the platform policy turned off. */
export function assertMethodEnabled(m: SignInMethod) {
  if (!signInMethodEnabled(m)) throw methodDisabled(m);
}

export type OAuthProvider = 'google' | 'apple';
const SUB_COLUMN: Record<OAuthProvider, string> = { google: 'google_sub', apple: 'apple_sub' };
export const PROVIDER_LABEL: Record<OAuthProvider, string> = { google: 'Google', apple: 'Apple' };

export interface ExternalIdentity {
  provider: OAuthProvider;
  sub: string;
  email: string | null;
  emailVerified: boolean;
  /** Used only when creating an account. */
  name?: string | null;
  inviteToken?: string | null;
  /** Apple: whether the address is a private relay address. */
  privateEmail?: boolean;
}

/** Column updates that record the provider's own details (Apple's shared address). */
function providerExtras(id: ExternalIdentity): { sql: string; params: unknown[] } {
  if (id.provider !== 'apple') return { sql: '', params: [] };
  return { sql: ', apple_email=COALESCE($3, apple_email), apple_private_email=$4', params: [id.email, !!id.privateEmail] };
}

/**
 * Find the person for an external identity: by provider id, else by (verified) email — linking
 * the accounts — else create a new account (sign-up policy and invites apply). When linking to an
 * account whose email was never confirmed, its password and sessions are dropped: whoever
 * registered it can't be proven to own the address; the provider just proved the caller does.
 */
export async function upsertExternalUser(id: ExternalIdentity): Promise<{ user: any; created: boolean }> {
  const col = SUB_COLUMN[id.provider];
  const email = id.email?.trim().toLowerCase() || null;
  return tx(async (c) => {
    const bySub = await one(`SELECT * FROM users WHERE ${col}=$1`, [id.sub], c);
    if (bySub) {
      if (bySub.is_bot) throw new HttpError(403, 'cannot_sign_in', 'This account cannot sign in');
      if (id.provider === 'apple' && email) {
        const x = providerExtras(id);
        return { user: await one(`UPDATE users SET ${col}=$2${x.sql} WHERE id=$1 RETURNING *`, [bySub.id, id.sub, ...x.params], c), created: false };
      }
      return { user: bySub, created: false };
    }
    if (email && isReservedEmail(email)) throw new HttpError(403, 'cannot_sign_in', 'This account cannot sign in'); // harden
    if (!email) throw new HttpError(400, 'email_missing', `${PROVIDER_LABEL[id.provider]} didn’t share an email address, so we can’t find or create your account.`);
    if (!id.emailVerified) throw new HttpError(400, 'email_unverified', `Your ${PROVIDER_LABEL[id.provider]} account’s email address isn’t verified.`);
    const x = providerExtras(id);
    const byEmail = await one(`SELECT * FROM users WHERE email=$1 FOR UPDATE`, [email], c);
    if (byEmail) {
      if (byEmail.is_bot) throw new HttpError(403, 'cannot_sign_in', 'This account cannot sign in');
      if (byEmail[col] && byEmail[col] !== id.sub)
        throw new HttpError(409, 'provider_conflict', `This email’s Huddle account is linked to a different ${PROVIDER_LABEL[id.provider]} account.`);
      if (!byEmail.email_verified_at) {
        await q(`UPDATE users SET password_hash=NULL WHERE id=$1`, [byEmail.id], c);
        await revokeSessions(byEmail.id, {}, c);
      }
      const user = await one(
        `UPDATE users SET ${col}=$2, email_verified_at=COALESCE(email_verified_at, now())${x.sql} WHERE id=$1 RETURNING *`,
        [byEmail.id, id.sub, ...x.params],
        c,
      );
      return { user, created: false };
    }
    await assertCanRegister(email, id.inviteToken ?? null, c); // platform: open sign-up policy / invites
    const name = (id.name || email.split('@')[0]).slice(0, 80);
    const user = await one(
      `INSERT INTO users (email, password_hash, display_name, ${col}, email_verified_at${id.provider === 'apple' ? ', apple_email, apple_private_email' : ''})
       VALUES ($1,NULL,$2,$3,now()${id.provider === 'apple' ? ',$4,$5' : ''}) RETURNING *`,
      id.provider === 'apple' ? [email, name, id.sub, email, !!id.privateEmail] : [email, name, id.sub],
      c,
    );
    return { user, created: true };
  });
}

/** Attach an external identity to a signed-in account. */
export async function linkExternalIdentity(userId: string, id: ExternalIdentity) {
  const col = SUB_COLUMN[id.provider];
  await tx(async (c) => {
    const other = await one(`SELECT id FROM users WHERE ${col}=$1`, [id.sub], c);
    if (other && other.id !== userId)
      throw new HttpError(409, 'provider_in_use', `That ${PROVIDER_LABEL[id.provider]} account is already linked to another Huddle account.`);
    const me = await one(`SELECT * FROM users WHERE id=$1 FOR UPDATE`, [userId], c);
    if (!me || me.disabled_at) throw new HttpError(401, 'unauthorized', 'Please sign in again');
    if (me[col] && me[col] !== id.sub)
      throw new HttpError(409, 'already_linked', `A different ${PROVIDER_LABEL[id.provider]} account is linked. Unlink it first.`);
    const x = providerExtras(id);
    await q(`UPDATE users SET ${col}=$2${x.sql} WHERE id=$1`, [userId, id.sub, ...x.params], c);
  });
  await auditUser(userId, `security.${id.provider}_linked`);
}
