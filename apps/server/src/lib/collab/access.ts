import { isAdmin, isChannelManager, levelRank, MAX_SHARES, type CollabKind, type CollabLevel, type CollabShare, type Role } from '@huddle/shared';
import { clientSees } from '../clients/scope';
import { one, q, type Queryable } from '../../db';
import { badRequest, notFound } from '../errors';
import { sharedPeople } from '../harden/people';

/** The bits of a tenant the access rules need (REST tenants and socket tenants both fit). */
export interface Who {
  userId: string;
  role: Role;
  workspace: { id: string };
}

export interface Access {
  level: CollabLevel;
  canManage: boolean;
}

/**
 * SQL test: can the viewer ($uid, $role) open this canvas (`cv`) / list (`l`)?
 * Channel canvases follow channel visibility (members, or non-guests for public channels);
 * standalone objects need the creator, or a share with them, a channel they're in, or the
 * whole workspace (never guests).
 */
export function visibleSql(kind: CollabKind, alias: string, uid: string, role: string): string {
  const shared = `(${alias}.created_by = ${uid} OR EXISTS (
      SELECT 1 FROM collab_access a WHERE a.object_type='${kind}' AND a.object_id=${alias}.id AND (
        (a.principal_type='user' AND a.principal_id=${uid})
        OR (a.principal_type='workspace' AND ${role}::text <> 'guest')
        OR (a.principal_type='channel' AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=a.principal_id AND cm.user_id=${uid})
            AND huddle_client_sees(a.workspace_id, ${uid}::uuid, ${alias}.created_by)))))`; // clients: not through a channel when made by someone hidden
  if (kind === 'list') return shared;
  return `(CASE WHEN ${alias}.channel_id IS NOT NULL THEN
      EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=${alias}.channel_id AND cm.user_id=${uid})
      OR EXISTS (SELECT 1 FROM channels ch WHERE ch.id=${alias}.channel_id AND ch.kind='public' AND ${role}::text <> 'guest')
    ELSE ${shared} END)`;
}

/** Level the viewer has on a standalone canvas/list (creator = edit + manage). */
async function sharedAccess(w: Who, kind: CollabKind, row: { id: string; created_by: string | null }, db?: Queryable): Promise<Access | null> {
  if (row.created_by === w.userId) return { level: 'edit', canManage: true };
  const rows = await q<{ principal_type: string; principal_id: string; level: CollabLevel; member: boolean }>(
    `SELECT a.principal_type, a.principal_id, a.level,
       (a.principal_type='channel' AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=a.principal_id AND cm.user_id=$3)) AS member
     FROM collab_access a WHERE a.object_type=$1 AND a.object_id=$2 AND a.workspace_id=$4`,
    [kind, row.id, w.userId, w.workspace.id],
    db,
  );
  let best: CollabLevel | null = null;
  for (const r of rows) {
    let l: CollabLevel | null = null;
    if (r.principal_type === 'user' && r.principal_id === w.userId) l = r.level;
    else if (r.principal_type === 'workspace' && w.role !== 'guest') l = r.level;
    // Guests reach shared things through a channel they're in, read-only.
    else if (r.principal_type === 'channel' && r.member) l = w.role === 'guest' ? ((await clientSees(w.workspace.id, w.userId, row.created_by, db)) ? 'view' : null) : r.level; // clients
    if (levelRank(l) > levelRank(best)) best = l;
  }
  if (!best) return null;
  return { level: best, canManage: isAdmin(w.role) };
}

/** Level on a channel's own canvas: members edit (guests view), public channels are viewable by non-guests. */
export async function channelCanvasAccess(w: Who, channelId: string, db?: Queryable): Promise<Access | null> {
  const ch = await one(
    `SELECT c.kind, c.is_archived, c.created_by, cm.user_id IS NOT NULL AS is_member
     FROM channels c LEFT JOIN channel_members cm ON cm.channel_id=c.id AND cm.user_id=$2
     WHERE c.id=$1 AND c.workspace_id=$3`,
    [channelId, w.userId, w.workspace.id],
    db,
  );
  if (!ch) return null;
  if (!ch.is_member) return ch.kind === 'public' && w.role !== 'guest' ? { level: 'view', canManage: false } : null;
  if (w.role === 'guest' || ch.is_archived) return { level: 'view', canManage: false };
  const dm = ch.kind === 'dm' || ch.kind === 'group_dm';
  return { level: 'edit', canManage: dm || isChannelManager(w.role, w.userId, { createdBy: ch.created_by }) };
}

export async function canvasAccess(w: Who, row: { id: string; channel_id: string | null; created_by: string | null }, db?: Queryable): Promise<Access | null> {
  if (row.channel_id) {
    const a = await channelCanvasAccess(w, row.channel_id, db);
    // The person who started a channel canvas can also manage it.
    if (a && a.level === 'edit' && row.created_by === w.userId) return { level: 'edit', canManage: true };
    return a;
  }
  return sharedAccess(w, 'canvas', row, db);
}

export const listAccess = (w: Who, row: { id: string; created_by: string | null }, db?: Queryable) => sharedAccess(w, 'list', row, db);

/** Load a canvas the viewer can open, or 404 (never 403, so ids can't be probed). */
export async function loadCanvas(w: Who, id: string, db?: Queryable) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound('Canvas not found');
  const row = await one(`SELECT * FROM canvases WHERE id=$1 AND workspace_id=$2`, [id, w.workspace.id], db);
  if (!row) throw notFound('Canvas not found');
  const access = await canvasAccess(w, row, db);
  if (!access) throw notFound('Canvas not found');
  return { row, access };
}

export async function loadList(w: Who, id: string, db?: Queryable) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound('List not found');
  const row = await one(`SELECT * FROM lists WHERE id=$1 AND workspace_id=$2`, [id, w.workspace.id], db);
  if (!row) throw notFound('List not found');
  const access = await listAccess(w, row, db);
  if (!access) throw notFound('List not found');
  return { row, access };
}

export async function sharesOf(workspaceId: string, kind: CollabKind, id: string, db?: Queryable): Promise<CollabShare[]> {
  const rows = await q(
    `SELECT principal_type, principal_id, level FROM collab_access WHERE workspace_id=$1 AND object_type=$2 AND object_id=$3 ORDER BY created_at`,
    [workspaceId, kind, id],
    db,
  );
  return rows.map((r) => ({ principalType: r.principal_type, principalId: r.principal_id, level: r.level }));
}

/**
 * Replace who a standalone canvas/list is shared with. People must be active members; channels
 * must be ones the sharer can see; the whole workspace isn't available to guests.
 */
export async function replaceShares(w: Who, kind: CollabKind, id: string, shares: CollabShare[], db: Queryable) {
  if (shares.length > MAX_SHARES) throw badRequest(`Share with up to ${MAX_SHARES} people and channels`);
  const users = shares.filter((s) => s.principalType === 'user').map((s) => s.principalId);
  const chans = shares.filter((s) => s.principalType === 'channel').map((s) => s.principalId);
  if (shares.some((s) => s.principalType === 'workspace' && (s.principalId !== w.workspace.id || w.role === 'guest'))) throw badRequest('Invalid share');
  if (users.length) {
    const ok = await q(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND deactivated_at IS NULL`, [w.workspace.id, users], db);
    if (ok.length !== new Set(users).size) throw badRequest('Some people are not in this workspace');
    // harden: guests can only share with people they may see (no probing who's in the workspace).
    if (w.role === 'guest') {
      const vis = await sharedPeople(w.workspace.id, w.userId, db);
      if (users.some((u) => !vis.has(u))) throw badRequest('Some people are not in this workspace');
    }
  }
  if (chans.length) {
    const ok = await q(
      `SELECT c.id FROM channels c WHERE c.workspace_id=$1 AND c.id = ANY($2) AND (
         EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$3) OR (c.kind='public' AND $4::text <> 'guest'))`,
      [w.workspace.id, chans, w.userId, w.role],
      db,
    );
    if (ok.length !== new Set(chans).size) throw badRequest('Some channels are not available');
  }
  await q(`DELETE FROM collab_access WHERE workspace_id=$1 AND object_type=$2 AND object_id=$3`, [w.workspace.id, kind, id], db);
  const seen = new Set<string>();
  for (const s of shares) {
    const key = `${s.principalType}:${s.principalId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await q(
      `INSERT INTO collab_access (workspace_id, object_type, object_id, principal_type, principal_id, level, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [w.workspace.id, kind, id, s.principalType, s.principalId, s.level, w.userId],
      db,
    );
  }
}

/** Add (or raise) one channel's access, e.g. when a canvas is shared into a channel. */
export async function grantChannel(w: Who, kind: CollabKind, id: string, channelId: string, level: CollabLevel, db?: Queryable) {
  await q(
    `INSERT INTO collab_access (workspace_id, object_type, object_id, principal_type, principal_id, level, created_by)
     VALUES ($1,$2,$3,'channel',$4,$5,$6)
     ON CONFLICT (object_type, object_id, principal_type, principal_id) DO UPDATE SET level =
       CASE WHEN collab_access.level='edit' OR EXCLUDED.level='edit' THEN 'edit' ELSE 'view' END`,
    [w.workspace.id, kind, id, channelId, level, w.userId],
    db,
  );
}
