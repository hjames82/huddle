import type { FastifyRequest } from 'fastify';
import { isAdmin, type Role, type Workspace, type WorkspaceSettings } from '@huddle/shared';
import { one, q, type Queryable } from '../db';
import { requireUser } from './auth';
import { forbidden, HttpError, notFound } from './errors';
import { toChannel, toWorkspace } from './serialize';
import { joinChannelRoom } from '../realtime';
import { workspaceSuspended } from './platform';
import { SESSION_ENDED_MESSAGE, sessionEnded } from './harden/sessions';
import { autoClaim } from './dataio/claim';
import { workspaceAccessFor } from './sso/access';
import { assertGuestChannelSlots, MANAGER_IDS_SQL } from './chan';
import { assertClientChannels, messageVisible } from './clients/rules';

export interface Tenant {
  userId: string;
  workspace: Workspace;
  settings: WorkspaceSettings;
  role: Role;
  /** clients: this guest is a client (and their company). */
  isClient?: boolean;
  clientCompany?: string;
  /** apps: the API token behind this call (bot or personal), when there is one. */
  app?: import('./auth').AppActor | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenant: Tenant;
  }
}

/**
 * Resolves the workspace from the URL and verifies the caller is an active member.
 * Non-members get 404 (not 403) so workspace ids can't be probed.
 */
export async function resolveTenant(req: FastifyRequest): Promise<void> {
  const userId = requireUser(req);
  const { wid } = req.params as { wid: string };
  if (!/^[0-9a-f-]{36}$/.test(wid)) throw notFound('Workspace not found');
  const row = await one(
    `SELECT w.*, wm.role, wm.sessions_valid_after, wm.is_client, wm.client_company FROM workspaces w
     JOIN workspace_members wm ON wm.workspace_id = w.id
     WHERE w.id = $1 AND wm.user_id = $2 AND wm.deactivated_at IS NULL`,
    [wid, userId],
  );
  if (!row) throw notFound('Workspace not found');
  // platform: a suspended workspace can't be used at all (platform admins manage it from the console).
  if (row.suspended_at) throw workspaceSuspended();
  const workspace = toWorkspace(row);
  // auth: workspace sign-in method and 2FA policies (sso: and its SSO enforcement).
  const problem = await workspaceAccessFor(workspace.id, workspace.name, row.role, workspace.settings, req.auth!);
  if (problem) throw new HttpError(403, problem.code, problem.message);
  // harden: an admin signed this person out of this workspace (their other workspaces are unaffected).
  if (sessionEnded(row.sessions_valid_after, req.auth)) throw new HttpError(403, 'session_ended', SESSION_ENDED_MESSAGE);
  req.tenant = { userId, workspace, settings: workspace.settings, role: row.role, app: req.auth!.app ?? null, ...(row.role === 'guest' && row.is_client ? { isClient: true, clientCompany: row.client_company ?? '' } : {}) };
}

export function requireAdmin(t: Tenant) {
  if (!isAdmin(t.role)) throw forbidden('Only workspace admins can do that');
}

export function requireFeature(t: Tenant, f: keyof WorkspaceSettings['features']) {
  if (!t.settings.features[f]) throw forbidden(`${f} are turned off in this workspace`);
}

/** Channel row + membership for the caller, scoped to the tenant. */
export async function loadChannel(t: Tenant, channelId: string, opts: { requireMember?: boolean } = {}) {
  if (!/^[0-9a-f-]{36}$/.test(channelId)) throw notFound('Channel not found');
  const row = await one(
    `SELECT c.*, cm.user_id IS NOT NULL AS is_member, cm.last_read_at, cm.notify, cm.muted, ${MANAGER_IDS_SQL}
     FROM channels c
     LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $3
     WHERE c.id = $1 AND c.workspace_id = $2`,
    [channelId, t.workspace.id, t.userId],
  );
  if (!row) throw notFound('Channel not found');
  // Only public channels are visible to non-members, and never to guests (or apps' bots: apps).
  if (!row.is_member && (row.kind !== 'public' || t.role === 'guest' || t.app?.bot)) throw notFound('Channel not found');
  if (opts.requireMember && !row.is_member) throw forbidden('Join the channel first');
  return { row, channel: toChannel(row) };
}

/** Load a message the caller can see (via channel visibility). */
export async function loadMessage(t: Tenant, messageId: string) {
  if (!/^[0-9a-f-]{36}$/.test(messageId)) throw notFound('Message not found');
  const msg = await one(`SELECT * FROM messages WHERE id=$1 AND workspace_id=$2`, [messageId, t.workspace.id]);
  if (!msg) throw notFound('Message not found');
  const { row: ch, channel } = await loadChannel(t, msg.channel_id);
  // clients: content by people the caller may not see (or in their threads) doesn't exist for them.
  if (t.role === 'guest' && !(await messageVisible(t.workspace.id, t.userId, msg))) throw notFound('Message not found');
  return { msg, ch, channel };
}

/** Add a user to a workspace (and its default channels, or a guest's assigned channels). */
export async function addWorkspaceMember(
  db: Queryable,
  workspaceId: string,
  userId: string,
  role: Role,
  guestChannelIds: string[] = [],
) {
  await q(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,$3)
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET deactivated_at = NULL`,
    [workspaceId, userId, role],
    db,
  );
  const channels =
    role === 'guest'
      ? await q(`SELECT id FROM channels WHERE workspace_id=$1 AND id = ANY($2)`, [workspaceId, guestChannelIds], db)
      : await q(`SELECT id FROM channels WHERE workspace_id=$1 AND is_default AND NOT is_archived`, [workspaceId], db);
  for (const c of channels) {
    await q(
      `INSERT INTO channel_members (channel_id, user_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [c.id, userId, workspaceId],
      db,
    );
  }
  await autoClaim(db, workspaceId, userId); // dataio: imported Slack history with this (confirmed) email
  return channels.map((c) => c.id as string);
}

export async function addChannelMembers(db: Queryable, workspaceId: string, channelId: string, userIds: string[]) {
  if (userIds.length === 0) return [];
  // Only active members of this workspace can be added.
  const valid = await q<{ user_id: string }>(
    `SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND deactivated_at IS NULL`,
    [workspaceId, userIds],
    db,
  );
  const ids = valid.map((v) => v.user_id);
  await assertGuestChannelSlots(db, workspaceId, channelId, ids); // chan (P1-8): single-channel guests
  await assertClientChannels(db, workspaceId, channelId, ids); // clients: clients only join client channels
  for (const u of ids) {
    await q(
      `INSERT INTO channel_members (channel_id, user_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [channelId, u, workspaceId],
      db,
    );
  }
  joinChannelRoom(ids, channelId);
  return ids;
}
