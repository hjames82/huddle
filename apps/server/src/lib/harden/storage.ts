import { q } from '../../db';
import { storage } from '../storage';
import { removeWorkspaceDataioFiles } from '../dataio/core';

/**
 * harden (P0-8): file bytes follow their rows.
 *
 * AFTER DELETE triggers (migration 008) put the storage key of every deleted attachment,
 * custom emoji, avatar and profile banner into `storage_gc` — whatever deleted the row
 * (retention, message / channel / workspace / user deletion, attachment removal, the sweep below).
 * `runStorageGc` drains it in batches. A key is only removed when no row references it any more,
 * so a key that's still in use (or was re-used) is never deleted by mistake.
 */

const BATCH = 500;
/** Give up on a key after this many failed removals (it stays in the table for a human to look at). */
const MAX_ATTEMPTS = 5;

export async function runStorageGc(opts: { log?: (msg: string) => void } = {}): Promise<{ removed: number; kept: number; failed: number }> {
  const log = opts.log ?? ((m: string) => console.log(m));
  let removed = 0;
  let kept = 0;
  let failed = 0;
  for (;;) {
    // Removing a file twice is harmless, so instances draining at the same time don't need locks.
    const rows = await q<{ id: string; storage_key: string; referenced: boolean }>(
      `WITH batch AS (
         SELECT id, storage_key FROM storage_gc WHERE attempts < $2 ORDER BY id LIMIT $1
       )
       SELECT b.id, b.storage_key,
         (EXISTS (SELECT 1 FROM attachments a WHERE a.storage_key = b.storage_key)
          OR EXISTS (SELECT 1 FROM custom_emoji e WHERE e.storage_key = b.storage_key)
          OR EXISTS (SELECT 1 FROM users u WHERE u.avatar_key = b.storage_key)
          OR EXISTS (SELECT 1 FROM member_profiles p WHERE p.banner_key = b.storage_key)
          OR EXISTS (SELECT 1 FROM legal_hold_files l WHERE l.storage_key = b.storage_key)) AS referenced
       FROM batch b`,
      [BATCH, MAX_ATTEMPTS],
    );
    if (!rows.length) break;
    const done: string[] = [];
    const retry: string[] = [];
    for (const r of rows) {
      if (r.referenced) {
        kept++;
        done.push(r.id);
        continue;
      }
      try {
        await storage.remove(r.storage_key);
        removed++;
        done.push(r.id);
      } catch (e: any) {
        failed++;
        retry.push(r.id);
        log(`storage gc: could not remove ${r.storage_key}: ${e?.message ?? e}`);
      }
    }
    if (done.length) await q(`DELETE FROM storage_gc WHERE id = ANY($1::bigint[])`, [done]);
    if (retry.length) await q(`UPDATE storage_gc SET attempts = attempts + 1 WHERE id = ANY($1::bigint[])`, [retry]);
    if (rows.length < BATCH) break;
  }
  if (removed || failed) log(`storage gc: removed ${removed} file(s), kept ${kept} still in use, ${failed} failed`);
  return { removed, kept, failed };
}

/**
 * Queue stored bytes that no row will own (an import or inbound email that stored files but then failed
 * or skipped them). The drain only removes keys nothing references, so over-queueing is harmless.
 */
export async function queueStorageRemoval(keys: string[], reason: string) {
  const unique = [...new Set(keys.filter(Boolean))];
  if (!unique.length) return;
  await q(`INSERT INTO storage_gc (storage_key, reason) SELECT unnest($1::text[]), $2`, [unique, reason.slice(0, 40)]);
}

/** Uploads never attached to a message are deleted after this long. */
export const UNATTACHED_UPLOAD_HOURS = 24;

/** Delete uploads that were never attached to a message (or to a canvas: collab) (their bytes go through storage_gc). */
export async function sweepUnattachedUploads(): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await q(
      `DELETE FROM attachments WHERE id IN (
         SELECT a.id FROM attachments a WHERE a.message_id IS NULL AND a.created_at < now() - make_interval(hours => $1)
           AND NOT EXISTS (SELECT 1 FROM canvas_files f WHERE f.attachment_id = a.id) LIMIT $2)
       RETURNING id`,
      [UNATTACHED_UPLOAD_HOURS, BATCH],
    );
    total += rows.length;
    if (rows.length < BATCH) break;
  }
  if (total) console.log(`storage gc: swept ${total} unattached upload(s) older than ${UNATTACHED_UPLOAD_HOURS}h`);
  return total;
}

/** The job: sweep, then drain. */
export async function runFileCleanup() {
  const swept = await sweepUnattachedUploads();
  const gc = await runStorageGc();
  return { swept, ...gc };
}

/** Remove a deleted workspace's upload folder (local disk storage keeps files under <UPLOAD_DIR>/<workspace id>/). */
export async function removeWorkspaceFiles(workspaceId: string) {
  if (!/^[0-9a-f-]{36}$/.test(workspaceId)) return;
  await storage.removePrefix(`${workspaceId}/`).catch((e) => console.error(`storage: could not remove files of workspace ${workspaceId}`, e?.message ?? e)); // scale: disk or bucket
  await removeWorkspaceDataioFiles(workspaceId); // dataio: import uploads and export ZIPs live elsewhere (DATAIO_DIR)
}
