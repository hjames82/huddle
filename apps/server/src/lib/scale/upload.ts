import type { FastifyRequest } from 'fastify';
import { one, q, tx } from '../../db';
import { badRequest, HttpError } from '../errors';
import { hit } from '../ratelimit';
import { storage } from '../storage';
import type { Tenant } from '../tenant';
import { StorageLimitError } from './drivers';
import { formatMb, quotaExceeded, uploadBudget } from './quota';
import { effectiveMime } from './sniff';

/** Uploads per person per minute (P0-13 / loophole 9: a per-user upload rate limit). */
export const UPLOADS_PER_MINUTE = 60;

/**
 * scale (P0-13): stream one multipart file into storage and record it as an attachment.
 *  - nothing is buffered: bytes go straight to disk or the bucket;
 *  - the per-file limit and the workspace quota are enforced while the bytes arrive, and a file
 *    that goes over (or an upload the client aborts) leaves nothing behind;
 *  - the stored type comes from the first bytes (lib/scale/sniff.ts);
 *  - usage is counted by a trigger on insert, and re-checked in the same transaction so
 *    concurrent uploads can't push a workspace over its quota.
 */
export async function streamUpload(req: FastifyRequest, t: Tenant, maxMb: number) {
  await hit(`upload:${t.userId}`, { max: UPLOADS_PER_MINUTE, windowMs: 60_000 });
  const fileLimit = maxMb * 1024 * 1024;
  const budget = await uploadBudget(t.workspace.id, fileLimit);
  // busboy stops one byte past our limit, so the meter below is what reports it.
  const file = await req.file({ limits: { fileSize: budget.maxBytes + 1 } });
  if (!file) throw badRequest('No file');
  const filename = (file.filename || 'file').slice(0, 255);
  let head: Buffer = Buffer.alloc(0);
  let stored: { key: string; size: number };
  // A client that goes away mid-upload: fail the stream so the partial bytes are cleaned up.
  const onGone = () => {
    if (!req.raw.complete) file.file.destroy(new Error('upload aborted'));
  };
  req.raw.once('aborted', onGone);
  req.raw.socket?.once('close', onGone);
  try {
    stored = await storage.putStream(t.workspace.id, file.file, {
      maxBytes: budget.maxBytes,
      contentType: 'application/octet-stream',
      onHead: (h) => (head = h),
    });
  } catch (e) {
    file.file.resume(); // drain whatever is left of the request
    if (e instanceof StorageLimitError) {
      if (budget.quotaLimited && budget.quotaBytes) throw quotaExceeded(budget.quotaBytes);
      throw badRequest(`Files must be smaller than ${maxMb} MB`, 'file_too_large');
    }
    if (req.raw.destroyed || req.raw.aborted || !req.raw.complete) throw new HttpError(400, 'upload_aborted', 'The upload was interrupted');
    throw e;
  } finally {
    req.raw.off('aborted', onGone);
    req.raw.socket?.off('close', onGone);
  }
  const mime = effectiveMime(file.mimetype, filename, head);
  try {
    return await tx(async (c) => {
      const row = await one(
        `INSERT INTO attachments (workspace_id, uploader_id, filename, mime_type, size, storage_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [t.workspace.id, t.userId, filename, mime, stored.size, stored.key],
        c,
      );
      if (budget.quotaBytes) {
        const w = await one(`SELECT storage_bytes FROM workspaces WHERE id=$1 FOR UPDATE`, [t.workspace.id], c);
        if (Number(w.storage_bytes) > budget.quotaBytes) throw quotaExceeded(budget.quotaBytes);
      }
      return row;
    });
  } catch (e) {
    await storage.remove(stored.key).catch(() => {});
    throw e;
  }
}

/** Admin → Data / Files: a friendly line for the quota (used in errors and the UI). */
export const quotaLine = (used: number, quota: number | null) => (quota ? `${formatMb(used)} of ${formatMb(quota)} used` : `${formatMb(used)} used`);

/** Recount a workspace's usage from its rows (the triggers keep it current; this repairs drift). */
export async function recountStorage(workspaceId?: string) {
  await q(
    `UPDATE workspaces w SET storage_bytes =
       COALESCE((SELECT sum(size) FROM attachments a WHERE a.workspace_id = w.id), 0)
       + COALESCE((SELECT sum(size) FROM custom_emoji e WHERE e.workspace_id = w.id), 0)
     WHERE $1::uuid IS NULL OR w.id = $1`,
    [workspaceId ?? null],
  );
}
