import type { FastifyRequest } from 'fastify';
import { DEFAULT_GIF_SETTINGS, DEFAULT_WORKSPACE_SETTINGS, effectiveUploadCap, mergeSettings, SUSPENDED_MESSAGE, type WorkspaceSettings } from '@huddle/shared';
import { one, q, type Queryable } from '../db';
import { HttpError } from './errors';
import { giphyRuntime, platformPolicies } from './runtimeConfig';

/**
 * Platform administration helpers (the people who run this install, not workspace admins).
 * Routes live in routes/platform.ts.
 */

/** PLATFORM_ADMIN_EMAILS, lower-cased. */
export function envAdminEmails(): string[] {
  return (process.env.PLATFORM_ADMIN_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.includes('@'));
}

/** Record a platform admin action. Every mutating /api/platform call writes one. */
export async function platformAudit(
  req: FastifyRequest | null,
  action: string,
  target?: { type: string; id: string; label?: string | null } | null,
  metadata: Record<string, unknown> = {},
  db?: Queryable,
) {
  const actorId = req?.auth?.userId ?? null;
  await q(
    `INSERT INTO platform_audit_log (actor_id, actor_email, action, target_type, target_id, target_label, metadata, ip)
     VALUES ($1, (SELECT email FROM users WHERE id=$1), $2, $3, $4, $5, $6, $7)`,
    [actorId, action, target?.type ?? null, target?.id ?? null, target?.label ?? null, metadata, req?.ip ?? null],
    db,
  );
}

/**
 * Grant platform admin to accounts listed in PLATFORM_ADMIN_EMAILS whose email is confirmed
 * (seeded accounts count as confirmed). Never revokes: removing an email from the env leaves
 * the person an admin until someone revokes it in the console. Pass a user id to check only them.
 */
export async function grantPlatformAdminsFromEnv(userId?: string, db?: Queryable): Promise<number> {
  const emails = envAdminEmails();
  if (!emails.length) return 0;
  const rows = await q<{ id: string; email: string }>(
    `UPDATE users SET is_platform_admin = true
     WHERE email = ANY($1) AND email_verified_at IS NOT NULL AND NOT is_platform_admin AND NOT is_bot AND disabled_at IS NULL
       AND ($2::uuid IS NULL OR id = $2)
     RETURNING id, email`,
    [emails, userId ?? null],
    db,
  );
  for (const r of rows) {
    await q(
      `INSERT INTO platform_audit_log (actor_id, actor_email, action, target_type, target_id, target_label, metadata)
       VALUES (NULL, NULL, 'platform_admin.granted_by_env', 'user', $1, $2, '{}')`,
      [r.id, r.email],
      db,
    );
  }
  return rows.length;
}

export async function isPlatformAdmin(userId: string): Promise<boolean> {
  const r = await one(`SELECT is_platform_admin FROM users WHERE id=$1 AND disabled_at IS NULL`, [userId]);
  return !!r?.is_platform_admin;
}

/** "Who can create workspaces" policy. */
export async function assertCanCreateWorkspace(userId: string) {
  if (platformPolicies().workspaceCreation === 'anyone') return;
  if (await isPlatformAdmin(userId)) return;
  throw new HttpError(403, 'workspace_creation_restricted', 'Only platform admins can create workspaces on this server. Ask one to create it for you.');
}

/**
 * "Open sign-up" policy. When it's off, a new account needs a live invite: one sent to this
 * email, or an invite link (token) the person is signing up from. PLATFORM_ADMIN_EMAILS can
 * always register so an install can't lock its own operators out.
 */
export async function assertCanRegister(email: string, inviteToken?: string | null, db?: Queryable) {
  if (platformPolicies().openSignup) return;
  const e = email.trim().toLowerCase();
  if (envAdminEmails().includes(e)) return;
  const live = `i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() AND w.suspended_at IS NULL`;
  const byEmail = await one(`SELECT 1 FROM invites i JOIN workspaces w ON w.id=i.workspace_id WHERE i.email=$1 AND ${live} LIMIT 1`, [e], db);
  if (byEmail) return;
  if (inviteToken) {
    const byToken = await one(
      `SELECT i.email FROM invites i JOIN workspaces w ON w.id=i.workspace_id WHERE i.token=$1 AND ${live}`,
      [inviteToken],
      db,
    );
    if (byToken && (!byToken.email || byToken.email === e)) return;
  }
  throw new HttpError(403, 'signup_closed', 'Sign-up on this server is by invitation only. Ask a workspace admin to invite you.');
}

export const accountDisabled = () => new HttpError(403, 'account_disabled', 'This account has been disabled. Contact the people who run this server.');
export const workspaceSuspended = () => new HttpError(403, 'workspace_suspended', SUSPENDED_MESSAGE);

/** Settings a new workspace starts with: the defaults plus platform choices (GIF rating, upload cap). */
export function newWorkspaceSettings(): WorkspaceSettings {
  const s = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, null);
  s.gifs = { ...(s.gifs ?? DEFAULT_GIF_SETTINGS), rating: giphyRuntime().defaultRating };
  s.maxFileSizeMb = Math.min(s.maxFileSizeMb, effectiveUploadCap(platformPolicies()));
  return s;
}

/** The install-wide upload cap in MB (Platform policies). */
export const uploadCapMb = () => effectiveUploadCap(platformPolicies());

export function checkUploadCap(mb: number | undefined) {
  if (mb === undefined) return;
  const cap = uploadCapMb();
  if (mb > cap) throw new HttpError(400, 'validation', `This server allows files up to ${cap} MB, so the workspace limit can’t be higher`);
}
