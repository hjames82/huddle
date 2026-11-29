import { joinProblem, type WorkspaceSettings } from '@huddle/shared';
import { one, q, type Queryable } from '../db';
import { config } from '../config';
import { HttpError } from './errors';
import { audit } from './audit';
import { deliver } from './mailer';
import { inviteEmail, verifyEmail } from './emails';
import { randomToken, sha256 } from './totp';

/** Record a security event about a person in every workspace they're an active member of. */
export async function auditUser(userId: string, action: string, metadata: Record<string, unknown> = {}, db?: Queryable) {
  const ws = await q<{ workspace_id: string }>(
    `SELECT workspace_id FROM workspace_members WHERE user_id=$1 AND deactivated_at IS NULL`,
    [userId],
    db,
  );
  for (const w of ws) await audit(w.workspace_id, userId, action, { type: 'user', id: userId }, metadata, db);
}

/** Throws when the workspace requires a confirmed email and the user hasn't confirmed theirs. */
export async function assertCanJoin(userId: string, settings: WorkspaceSettings, db?: Queryable) {
  const u = await one(`SELECT email_verified_at FROM users WHERE id=$1`, [userId], db);
  const problem = joinProblem(settings, { emailVerified: !!u?.email_verified_at });
  if (problem) throw new HttpError(403, 'email_unverified', problem);
}

/** Email a confirmation link for `email` (the account's address, or a new one being changed to). */
export async function sendVerification(user: { id: string; display_name: string }, email: string, change = false) {
  const token = randomToken();
  await q(
    `INSERT INTO email_tokens (user_id, kind, token_hash, email, expires_at) VALUES ($1,'verify_email',$2,$3, now() + interval '24 hours')`,
    [user.id, sha256(token), email],
  );
  deliver(verifyEmail({ to: email, name: user.display_name, url: `${config.appUrl}/verify-email?token=${token}`, change }));
}

/** Email an invite link when the invite names an address. */
export async function sendInviteEmail(workspaceId: string, inviterId: string, invite: { email: string | null; role: string }, url: string) {
  if (!invite.email) return;
  const r = await one(
    `SELECT w.name AS ws_name, u.display_name AS inviter FROM workspaces w, users u WHERE w.id=$1 AND u.id=$2`,
    [workspaceId, inviterId],
  );
  if (!r) return;
  deliver(inviteEmail({ to: invite.email, workspaceName: r.ws_name, inviterName: r.inviter, url, role: invite.role }));
}
