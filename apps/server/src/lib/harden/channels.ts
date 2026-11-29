import { isAdmin, type Channel, type Role } from '@huddle/shared';
import { one, q, tx, type Queryable } from '../../db';
import { badRequest, HttpError } from '../errors';
import { audit } from '../audit';
import { emit, joinChannelRoom, leaveChannelRoom, rooms } from '../../realtime';
import { refreshRoleRooms } from './people';

/**
 * harden: channel access rules that several routes share.
 */

/**
 * Channels `userId` may attach to an invite (P0-1): public ones, private ones they belong to;
 * admins and owners may offer any. Archived channels never. Returns the ids that pass.
 */
export async function offerableChannels(workspaceId: string, userId: string, role: Role | null, ids: string[], db?: Queryable): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length || !role || role === 'guest') return [];
  const rows = await q<{ id: string }>(
    `SELECT c.id FROM channels c
     WHERE c.workspace_id=$1 AND c.id = ANY($2) AND NOT c.is_archived AND c.kind IN ('public','private')
       AND ($4::boolean OR c.kind='public' OR EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$3))`,
    [workspaceId, unique, userId, isAdmin(role)],
    db,
  );
  return rows.map((r) => r.id);
}

/** The inviter's current role (null when they're gone or deactivated). */
export async function activeRole(workspaceId: string, userId: string | null, db?: Queryable): Promise<Role | null> {
  if (!userId) return null;
  const r = await one(`SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND deactivated_at IS NULL`, [workspaceId, userId], db);
  return (r?.role as Role) ?? null;
}

/** Archived channels are read-only (P0-12): no edits, reactions, pins or channel changes. */
export function assertWritable(channel: Pick<Channel, 'isArchived'>) {
  if (channel.isArchived) throw new HttpError(403, 'channel_archived', 'This channel is archived. Unarchive it to make changes.');
}

/**
 * P0-2: change someone's role to guest. They leave every public and private channel except
 * `keepChannelIds` (and join those they weren't in yet); DMs stay. Returns the channel ids left.
 */
export async function demoteToGuest(workspaceId: string, actorId: string, userId: string, fromRole: Role, keepChannelIds: string[]) {
  const keep = await offerableChannels(workspaceId, actorId, 'admin', keepChannelIds);
  if (!keep.length || keep.length !== new Set(keepChannelIds).size) throw badRequest('Pick at least one channel the guest keeps (archived channels can’t be kept)');
  const { removed, added } = await tx(async (c) => {
    await q(`UPDATE workspace_members SET role='guest' WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, userId], c);
    const removed = await q<{ channel_id: string }>(
      `DELETE FROM channel_members cm USING channels ch
       WHERE cm.channel_id = ch.id AND cm.workspace_id=$1 AND cm.user_id=$2 AND ch.kind IN ('public','private') AND NOT (ch.id = ANY($3))
       RETURNING cm.channel_id`,
      [workspaceId, userId, keep],
      c,
    );
    const added = await q<{ channel_id: string }>(
      `INSERT INTO channel_members (channel_id, user_id, workspace_id) SELECT unnest($3::uuid[]), $2, $1
       ON CONFLICT DO NOTHING RETURNING channel_id`,
      [workspaceId, userId, keep],
      c,
    );
    await audit(
      workspaceId,
      actorId,
      'member.role_changed',
      { type: 'user', id: userId },
      { from: fromRole, to: 'guest', keptChannelIds: keep, removedFromChannels: removed.length },
      c,
    );
    return { removed: removed.map((r) => r.channel_id), added: added.map((r) => r.channel_id) };
  });
  // Live connections: out of the removed channels and the members-only rooms, into the kept channels.
  for (const cid of removed) {
    leaveChannelRoom([userId], cid);
    emit()?.to(rooms.user(userId)).emit('channel.removed', { workspaceId, channelId: cid });
  }
  for (const cid of added) joinChannelRoom([userId], cid);
  refreshRoleRooms(workspaceId, userId, 'guest');
  emit()?.to(rooms.member(workspaceId, userId)).emit('workspace.updated', { workspaceId });
  return removed;
}
