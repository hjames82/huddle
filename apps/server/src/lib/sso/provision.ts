import { emailDomainAllowed, emailDomainOf, isReservedEmail, mergeSettings, DEFAULT_WORKSPACE_SETTINGS, ssoDisplayName, type SsoProfile } from '@huddle/shared';
import { one, q, tx, type Queryable } from '../../db';
import { HttpError } from '../errors';
import { revokeSessions } from '../auth';
import { accountDisabled, workspaceSuspended } from '../platform';
import { addWorkspaceMember } from '../tenant';
import { audit } from '../audit';
import { claimImportedForUser } from '../dataio/claim';
import { emitMember } from '../control';

/**
 * sso: who an identity provider's assertion is, in Broken. Only addresses on a domain the
 * workspace verified (and bound to this connection) are accepted. Existing accounts are found by
 * the provider's subject, else by email; new people get an account and a membership on their
 * first sign-in when the workspace turned on just-in-time provisioning.
 */

export interface SsoConnectionRef {
  id: string;
  workspace_id: string;
}

export const noAccess = (message: string, code = 'sso_denied') => new HttpError(403, code, message);

/** Is this address on a verified domain of the workspace (bound to `connectionId`, when given)? */
export async function verifiedDomain(workspaceId: string, email: string, connectionId?: string, db?: Queryable) {
  const domain = emailDomainOf(email);
  if (!domain) return null;
  return one<{ id: string; domain: string; connection_id: string | null }>(
    `SELECT id, domain, connection_id FROM sso_domains WHERE workspace_id=$1 AND domain=$2 AND verified_at IS NOT NULL
       AND ($3::uuid IS NULL OR connection_id=$3)`,
    [workspaceId, domain, connectionId ?? null],
    db,
  );
}

/** A password-less account with a confirmed email (the workspace proved it owns the domain). */
export async function createProvisionedUser(c: Queryable, email: string, displayName: string) {
  return one(`INSERT INTO users (email, password_hash, display_name, email_verified_at) VALUES ($1,NULL,$2,now()) RETURNING *`, [email, displayName.slice(0, 80)], c);
}

/**
 * Accounts whose email was never confirmed lose their password and sessions when SSO (or SCIM)
 * proves the domain's owner vouches for the address — as with Google and Apple sign-in.
 */
export async function confirmEmailFor(c: Queryable, user: any) {
  if (user.email_verified_at) return user;
  await q(`UPDATE users SET password_hash=NULL WHERE id=$1`, [user.id], c);
  await revokeSessions(user.id, {}, c);
  return one(`UPDATE users SET email_verified_at=now() WHERE id=$1 RETURNING *`, [user.id], c);
}

export interface SsoUserResult {
  user: any | null;
  created: boolean;
  joined: boolean;
  /** Plain-language summary (shown in test results). */
  outcome: string;
}

/**
 * Resolve (and, unless dryRun, create / join / link) the Broken account for an SSO profile.
 * Throws HttpError 403 with a clear message when this person can't sign in.
 */
export async function ssoUserFor(conn: SsoConnectionRef, p: SsoProfile, o: { dryRun?: boolean } = {}): Promise<SsoUserResult> {
  const ws = await one(`SELECT w.id, w.name, w.settings, w.suspended_at, s.jit_enabled FROM workspaces w LEFT JOIN sso_settings s ON s.workspace_id=w.id WHERE w.id=$1`, [conn.workspace_id]);
  if (!ws) throw noAccess('This workspace no longer exists');
  if (ws.suspended_at) throw workspaceSuspended();
  if (!p.email) throw noAccess('The identity provider didn’t send an email address. Map the email attribute in the SSO settings.', 'sso_email_missing');
  if (isReservedEmail(p.email)) throw noAccess('This account cannot sign in', 'cannot_sign_in');
  const domain = await verifiedDomain(ws.id, p.email, conn.id);
  if (!domain) throw noAccess(`${emailDomainOf(p.email)} isn’t a verified domain for ${ws.name}’s single sign-on.`, 'sso_domain_not_verified');

  const ident = await one(`SELECT user_id FROM sso_identities WHERE connection_id=$1 AND subject=$2`, [conn.id, p.subject]);
  let user = ident ? await one(`SELECT * FROM users WHERE id=$1`, [ident.user_id]) : null;
  user ??= await one(`SELECT * FROM users WHERE email=$1`, [p.email]);
  if (user && (user.is_bot || isReservedEmail(user.email))) throw noAccess('This account cannot sign in', 'cannot_sign_in');
  if (user?.disabled_at) throw accountDisabled();

  const settings = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, ws.settings);
  const membership = user ? await one(`SELECT role, deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [ws.id, user.id]) : null;
  if (membership?.deactivated_at) throw noAccess(`Your account in ${ws.name} has been deactivated. Contact an admin.`, 'sso_member_deactivated');
  const jit = !!ws.jit_enabled;
  const join = !membership && jit && emailDomainAllowed(p.email, settings);
  if (!user && !jit) throw noAccess(`You don’t have a Broken account yet. Ask an admin of ${ws.name} for an invite.`, 'sso_no_account');
  if (!user && !join) throw noAccess(`Your email domain isn’t allowed in ${ws.name}.`, 'sso_domain_not_allowed');

  const outcome = !user
    ? `A new account would be created for ${p.email} and added to ${ws.name} as a member.`
    : membership
      ? `${p.email} would sign in to their existing account (already a member).`
      : join
        ? `${p.email} would sign in to their existing account and join ${ws.name} as a member.`
        : `${p.email} would sign in to their existing account. They aren’t a member of ${ws.name} (just-in-time provisioning is off).`;
  if (o.dryRun) return { user, created: false, joined: join, outcome };

  const r = await tx(async (c) => {
    let u = user ? await one(`SELECT * FROM users WHERE id=$1 FOR UPDATE`, [user.id], c) : null;
    let created = false;
    if (!u) {
      if (await one(`SELECT 1 FROM users WHERE email=$1`, [p.email], c)) throw new HttpError(409, 'conflict', 'Please try again');
      u = await createProvisionedUser(c, p.email!, ssoDisplayName(p));
      created = true;
      await audit(ws.id, null, 'sso.user_provisioned', { type: 'user', id: u.id }, { email: p.email, connectionId: conn.id });
    } else {
      u = await confirmEmailFor(c, u);
    }
    await q(
      `INSERT INTO sso_identities (connection_id, subject, user_id, workspace_id, email) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (connection_id, subject) DO UPDATE SET user_id=EXCLUDED.user_id, email=EXCLUDED.email, last_login_at=now()`,
      [conn.id, p.subject, u.id, ws.id, p.email],
      c,
    );
    if (join) {
      await addWorkspaceMember(c, ws.id, u.id, 'member');
      await audit(ws.id, u.id, 'member.joined', { type: 'user', id: u.id }, { via: 'sso', role: 'member' }, c);
    }
    await q(`UPDATE sso_connections SET last_login_at=now() WHERE id=$1`, [conn.id], c);
    return { user: u, created };
  });
  if (r.created) await claimImportedForUser(r.user.id).catch(() => {}); // dataio: imported history for this email
  if (join) await emitMember(ws.id, r.user.id).catch(() => {});
  return { user: r.user, created: r.created, joined: join, outcome };
}
