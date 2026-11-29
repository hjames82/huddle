import type { AccessProblem } from '@huddle/shared';
import { one, q } from '../../db';
import type { AuthContext } from '../auth';
import { emit, kickFromWorkspace, rooms } from '../../realtime';

/**
 * harden (P0-6): a workspace admin's "sign out everywhere" only ends access to *their* workspace.
 * It stamps workspace_members.sessions_valid_after; sessions created at or before it can't use the
 * workspace (resolveTenant, /workspaces/:wid/access, socket subscribe) until the person signs in
 * again. Their other workspaces, and the account itself, are untouched. Platform admins keep the
 * account-wide version (revokeSessions).
 */

export const SESSION_ENDED_MESSAGE = 'You were signed out of this workspace. Sign in again to continue.';

/** True when this device session started before the workspace's cut-off. Internal calls never end. */
export function sessionEnded(validAfter: string | Date | null | undefined, auth: Pick<AuthContext, 'sessionId' | 'sessionCreatedAt'> | null | undefined): boolean {
  if (!validAfter || !auth?.sessionId || !auth.sessionCreatedAt) return false;
  return new Date(auth.sessionCreatedAt).getTime() <= new Date(validAfter).getTime();
}

export function sessionEndedProblem(): AccessProblem {
  return { code: 'session_ended', message: SESSION_ENDED_MESSAGE };
}

/** End `userId`'s current sessions for one workspace; returns how many live sessions that affected. */
export async function revokeWorkspaceSessions(workspaceId: string, userId: string): Promise<number> {
  const r = await one<{ at: string }>(
    `UPDATE workspace_members SET sessions_valid_after = clock_timestamp() WHERE workspace_id=$1 AND user_id=$2 RETURNING sessions_valid_after AS at`,
    [workspaceId, userId],
  );
  if (!r) return 0;
  const live = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND created_at <= $2 AND last_used_at > now() - interval '60 days'`,
    [userId, r.at],
  );
  const chans = await q<{ channel_id: string }>(`SELECT channel_id FROM channel_members WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, userId]);
  // Tell their open apps to re-check (they show "sign in again"), then drop them out of the workspace's rooms.
  emit()?.to(rooms.member(workspaceId, userId)).emit('workspace.access_changed', { workspaceId });
  kickFromWorkspace(userId, workspaceId, chans.map((c) => c.channel_id));
  return live?.n ?? 0;
}
