import type { LegalHold, LegalHoldItem } from '@huddle/shared';
import { one, q, tx } from '../../db';
import { HttpError } from '../errors';

/**
 * scale (P1-10): legal holds.
 *
 * A hold names people and/or channels (optionally a date window). While it is active:
 *  - retention skips held messages (jobs.ts runRetention: `NOT huddle_held(...)`);
 *  - edits, deletions (by people, admins, retention of other rows, channel or user deletion) keep an
 *    immutable copy of the earlier content in `legal_hold_items`, with the files' bytes pinned in
 *    `legal_hold_files` (storage GC won't remove them). Triggers in migration 011 do this, so
 *    every code path is covered;
 *  - the workspace can't be deleted.
 * Releasing a hold drops the copies no other active hold covers (their files go back to storage GC).
 */
export const HOLD_SELECT = `
  SELECT h.*, u.display_name AS created_by_name,
    (SELECT count(*)::int FROM legal_hold_items i WHERE i.workspace_id = h.workspace_id
       AND ((i.user_id = ANY (h.user_ids)) OR (i.channel_id = ANY (h.channel_ids)))
       AND (h.starts_at IS NULL OR i.message_created_at >= h.starts_at) AND (h.ends_at IS NULL OR i.message_created_at <= h.ends_at)) AS preserved_count
  FROM legal_holds h LEFT JOIN users u ON u.id = h.created_by`;

export const toHold = (r: any): LegalHold => ({
  id: r.id,
  workspaceId: r.workspace_id,
  name: r.name,
  description: r.description,
  userIds: r.user_ids ?? [],
  channelIds: r.channel_ids ?? [],
  startsAt: r.starts_at,
  endsAt: r.ends_at,
  createdBy: r.created_by,
  createdByName: r.created_by_name ?? null,
  createdAt: r.created_at,
  releasedAt: r.released_at,
  releasedBy: r.released_by,
  preservedCount: Number(r.preserved_count ?? 0),
});

export const toHoldItem = (r: any): LegalHoldItem => ({
  id: String(r.id),
  messageId: r.message_id,
  channelId: r.channel_id,
  userId: r.user_id,
  parentId: r.parent_id,
  event: r.event,
  body: r.body,
  attachments: r.attachments ?? [],
  messageCreatedAt: r.message_created_at,
  capturedAt: r.captured_at,
});

export async function activeHoldCount(workspaceId: string): Promise<number> {
  const r = await one(`SELECT count(*)::int AS n FROM legal_holds WHERE workspace_id=$1 AND released_at IS NULL`, [workspaceId]);
  return r?.n ?? 0;
}

/** Workspace deletion is refused while a hold is active. */
export async function assertNoActiveHolds(workspaceId: string) {
  if (await activeHoldCount(workspaceId))
    throw new HttpError(409, 'legal_hold_active', 'This workspace has content under legal hold. Release every hold (Admin → Legal holds) before deleting it.');
}

/** SQL condition: a preserved copy `i` is covered by hold `h`. */
const COVERS = `i.workspace_id = h.workspace_id AND ((i.user_id = ANY (h.user_ids)) OR (i.channel_id = ANY (h.channel_ids)))
  AND (h.starts_at IS NULL OR i.message_created_at >= h.starts_at) AND (h.ends_at IS NULL OR i.message_created_at <= h.ends_at)`;

/** Release: drop copies that no remaining active hold covers. Returns how many copies went. */
export async function releaseHold(workspaceId: string, holdId: string, by: string): Promise<{ hold: any; removed: number } | null> {
  return tx(async (c) => {
    const hold = await one(
      `UPDATE legal_holds SET released_at=now(), released_by=$3 WHERE id=$1 AND workspace_id=$2 AND released_at IS NULL RETURNING *`,
      [holdId, workspaceId, by],
      c,
    );
    if (!hold) return null;
    await q(`SELECT set_config('huddle.hold_release', 'on', true)`, [], c);
    const gone = await q(
      `DELETE FROM legal_hold_items i WHERE i.workspace_id=$1
         AND NOT EXISTS (SELECT 1 FROM legal_holds h WHERE h.workspace_id=$1 AND h.released_at IS NULL AND ${COVERS})
       RETURNING i.id`,
      [workspaceId],
      c,
    );
    // Pinned file bytes whose copies are gone (or that belong to no copy any more).
    await q(
      `DELETE FROM legal_hold_files f WHERE f.workspace_id=$1 AND (f.item_id IS NULL OR NOT EXISTS (SELECT 1 FROM legal_hold_items i WHERE i.id = f.item_id))`,
      [workspaceId],
      c,
    );
    await q(`SELECT set_config('huddle.hold_release', '', true)`, [], c);
    return { hold, removed: gone.length };
  });
}

/** Preserved copies a hold covers, newest first (cursor: captured id). */
export async function holdItems(hold: any, limit: number, afterId: string | null) {
  const rows = await q(
    `SELECT i.* FROM legal_hold_items i, legal_holds h WHERE h.id=$1 AND ${COVERS} AND ($2::bigint IS NULL OR i.id < $2::bigint)
     ORDER BY i.id DESC LIMIT $3`,
    [hold.id, afterId, limit + 1],
  );
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

/** Everything a hold covers: the current messages and every preserved copy (owners' JSON export). */
export async function* holdExport(hold: any): AsyncGenerator<string> {
  yield `{"hold":${JSON.stringify(toHold(hold))},"exportedAt":${JSON.stringify(new Date().toISOString())},"messages":[`;
  let after: [string, string] | null = null;
  let first = true;
  for (;;) {
    const rows: any[] = await q(
      `SELECT m.id, m.channel_id, c.name AS channel_name, m.user_id, u.display_name AS user_name, m.parent_id, m.body, m.created_at, m.edited_at, m.deleted_at,
         to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur_at,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'filename', a.filename, 'mimeType', a.mime_type, 'size', a.size)), '[]') FROM attachments a WHERE a.message_id = m.id) AS files,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('body', e.body, 'versionAt', e.version_at, 'replacedAt', e.replaced_at, 'editedBy', e.edited_by) ORDER BY e.replaced_at), '[]')
            FROM message_edits e WHERE e.message_id = m.id) AS edit_history -- chan: previous versions too
       FROM messages m JOIN channels c ON c.id = m.channel_id LEFT JOIN users u ON u.id = m.user_id, legal_holds h
       WHERE h.id=$1 AND m.workspace_id = h.workspace_id
         AND ((m.user_id = ANY (h.user_ids)) OR (m.channel_id = ANY (h.channel_ids)))
         AND (h.starts_at IS NULL OR m.created_at >= h.starts_at) AND (h.ends_at IS NULL OR m.created_at <= h.ends_at)
         AND ($2::timestamptz IS NULL OR (m.created_at, m.id) > ($2::timestamptz, $3::uuid))
       ORDER BY m.created_at, m.id LIMIT 1000`,
      [hold.id, after?.[0] ?? null, after?.[1] ?? null],
    );
    for (const r of rows) {
      const { cur_at, ...m } = r;
      yield (first ? '' : ',') + JSON.stringify(m);
      first = false;
    }
    if (rows.length < 1000) break;
    after = [rows[rows.length - 1].cur_at, rows[rows.length - 1].id];
  }
  yield `],"preserved":[`;
  let afterId: string | null = null;
  first = true;
  for (;;) {
    const { rows, more } = await holdItems(hold, 1000, afterId);
    for (const r of rows) {
      yield (first ? '' : ',') + JSON.stringify(toHoldItem(r));
      first = false;
    }
    if (!more) break;
    afterId = String(rows[rows.length - 1].id);
  }
  yield ']}';
}
