import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Role, Workspace } from '@huddle/shared';
import { one, pool, q, tx } from '../../db';
import type { AppActor } from '../auth';
import { callAs, type InternalResult } from '../internal';
import { addBotToWorkspace, createBotUser, newClientSecret, newSigningSecret } from '../apps/model';
import { addChannelMembers, type Tenant } from '../tenant';
import { toWorkspace } from '../serialize';
import { joinChannelRoom } from '../../realtime';

/**
 * The workflow identity. Each workspace gets one hidden system app ("Workflows", apps.system_kind =
 * 'workflows') whose bot posts every workflow message, with the workflow's name and emoji shown on
 * the message (app_profile). It is not listed in Apps or Admin → Apps and can't be managed there;
 * its only way in is this module. It acts through the real routes (callAs with a bot actor), so
 * bot visibility rules apply on top of the publisher checks the engine makes first.
 */

export interface WorkflowBot {
  appId: string;
  botUserId: string;
  actor: AppActor;
}

const cache = new Map<string, WorkflowBot>();

export async function workflowBot(workspaceId: string): Promise<WorkflowBot> {
  const hit = cache.get(workspaceId);
  if (hit && (await one(`SELECT 1 FROM apps WHERE id=$1`, [hit.appId]))) return hit;
  let row = await one(`SELECT id, bot_user_id FROM apps WHERE workspace_id=$1 AND system_kind='workflows'`, [workspaceId]);
  if (!row) {
    row = await tx(async (c) => {
      // Serialise creation per workspace (two first runs at once).
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`workflows-bot:${workspaceId}`]);
      const again = await one(`SELECT id, bot_user_id FROM apps WHERE workspace_id=$1 AND system_kind='workflows'`, [workspaceId], c);
      if (again) return again;
      const botId = await createBotUser(c, 'Workflows');
      const id = randomUUID();
      const client = newClientSecret();
      const signing = newSigningSecret(id);
      const r = await one(
        `INSERT INTO apps (id, workspace_id, name, description, icon_emoji, icon_color, created_by, bot_user_id, client_id, client_secret_hash, client_secret_hint, signing_secret, signing_secret_hint, bot_scopes, system_kind)
         VALUES ($1,$2,'Workflows','Posts messages for this workspace’s workflows','⚡',NULL,NULL,$3,$4,$5,$6,$7,$8,'{}','workflows') RETURNING id, bot_user_id`,
        [id, workspaceId, botId, `wf.${randomBytes(9).toString('hex')}`, client.hash, client.hint, signing.sealed, signing.hint],
        c,
      );
      await addBotToWorkspace(c, workspaceId, botId);
      return r;
    });
  }
  // Re-activate if someone deactivated the bot's membership.
  await q(`UPDATE workspace_members SET deactivated_at=NULL WHERE workspace_id=$1 AND user_id=$2 AND deactivated_at IS NOT NULL`, [workspaceId, row.bot_user_id]);
  const bot: WorkflowBot = { appId: row.id, botUserId: row.bot_user_id, actor: { tokenId: 'workflow', appId: row.id, installationId: null, bot: true } };
  cache.set(workspaceId, bot);
  return bot;
}

/** Call a workspace route as the workflow bot. */
export function asBot<T = any>(app: FastifyInstance, bot: WorkflowBot, workspaceId: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<InternalResult<T>> {
  return callAs<T>(app, bot.botUserId, method, `/w/${workspaceId}${url}`, body, bot.actor);
}

/** Put the bot in a channel (it posts there as the workflow). */
export async function botJoin(bot: WorkflowBot, workspaceId: string, channelId: string) {
  const inCh = await one(`SELECT 1 FROM channel_members WHERE channel_id=$1 AND user_id=$2`, [channelId, bot.botUserId]);
  if (!inCh) await addChannelMembers(pool, workspaceId, channelId, [bot.botUserId]);
}

/** The DM between the workflow bot and a person (created on first use). */
export async function botDmWith(bot: WorkflowBot, workspaceId: string, userId: string): Promise<string> {
  const members = [userId, bot.botUserId].sort();
  const key = members.join(',');
  const ch = await one(
    `INSERT INTO channels (workspace_id, name, kind, dm_key, created_by) VALUES ($1,$2,'dm',$2,$3)
     ON CONFLICT (workspace_id, dm_key) WHERE dm_key IS NOT NULL DO UPDATE SET dm_key=EXCLUDED.dm_key RETURNING id`,
    [workspaceId, key, bot.botUserId],
  );
  for (const u of members)
    await q(
      `INSERT INTO channel_members (channel_id, user_id, workspace_id, last_read_at) VALUES ($1,$2,$3, now() - interval '1 second') ON CONFLICT DO NOTHING`,
      [ch.id, u, workspaceId],
    );
  joinChannelRoom(members, ch.id);
  return ch.id;
}

/** A Tenant for a person (the publisher): their role and the workspace settings, or null if they're no longer an active member. */
export async function tenantFor(workspaceId: string, userId: string | null): Promise<Tenant | null> {
  if (!userId) return null;
  const row = await one(
    `SELECT w.*, wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id=w.id
     JOIN users u ON u.id = wm.user_id
     WHERE w.id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND u.disabled_at IS NULL AND w.suspended_at IS NULL`,
    [workspaceId, userId],
  );
  if (!row) return null;
  const workspace: Workspace = toWorkspace(row);
  return { userId, workspace, settings: workspace.settings, role: row.role as Role, app: null };
}
