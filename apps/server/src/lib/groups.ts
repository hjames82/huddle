import { extractGroupMentions, extractMentions, type UserGroup } from '@huddle/shared';
import { q, type Queryable } from '../db';

/**
 * Resolve the people a message mentions: direct `<@user>` mentions of workspace members,
 * plus every active member of each mentioned `<@&group>`. Group members are expanded into
 * `mentions` so mention badges, Activity and notifications treat them like direct mentions.
 */
export async function resolveMentions(workspaceId: string, body: string, db?: Queryable) {
  const raw = extractMentions(body);
  const rawGroups = extractGroupMentions(body);
  const direct = raw.length
    ? (await q<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2)`, [workspaceId, raw], db)).map(
        (r) => r.user_id,
      )
    : [];
  if (!rawGroups.length) return { mentions: direct, groupMentions: [] as string[] };
  const groups = await q<{ id: string }>(`SELECT id FROM user_groups WHERE workspace_id=$1 AND id = ANY($2)`, [workspaceId, rawGroups], db);
  const groupMentions = groups.map((g) => g.id);
  const viaGroups = groupMentions.length
    ? (
        await q<{ user_id: string }>(
          `SELECT DISTINCT gm.user_id FROM user_group_members gm
           JOIN workspace_members wm ON wm.workspace_id = gm.workspace_id AND wm.user_id = gm.user_id AND wm.deactivated_at IS NULL
           WHERE gm.workspace_id=$1 AND gm.group_id = ANY($2)`,
          [workspaceId, groupMentions],
          db,
        )
      ).map((r) => r.user_id)
    : [];
  return { mentions: [...new Set([...direct, ...viaGroups])], groupMentions };
}

export const GROUP_SELECT = `
  SELECT g.*, COALESCE((SELECT array_agg(gm.user_id ORDER BY gm.added_at) FROM user_group_members gm WHERE gm.group_id = g.id), '{}') AS member_ids
  FROM user_groups g`;

export const toGroup = (r: any): UserGroup => ({
  id: r.id,
  workspaceId: r.workspace_id,
  handle: r.handle,
  name: r.name,
  description: r.description,
  memberIds: r.member_ids ?? [],
  defaultChannelIds: r.default_channel_ids ?? [],
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
