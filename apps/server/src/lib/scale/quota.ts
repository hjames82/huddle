import path from 'node:path';
import type { StorageUsage } from '@huddle/shared';
import { config } from '../../config';
import { one, type Queryable } from '../../db';
import { HttpError } from '../errors';
import { activeDriver } from '../storage';
import { storageRuntime } from './storageConfig';

/**
 * scale (P0-13): per-workspace storage quota. Usage (`workspaces.storage_bytes`: attachments and
 * custom emoji) is kept by triggers (migration 011) as rows come and go. The quota is the
 * workspace's own (platform console) or the platform default; 0 means unlimited.
 */
export async function storageUsage(workspaceId: string, db?: Queryable): Promise<StorageUsage> {
  const w = await one<{ storage_bytes: string; storage_quota_mb: number | null }>(`SELECT storage_bytes, storage_quota_mb FROM workspaces WHERE id=$1`, [workspaceId], db);
  const def = storageRuntime().defaultQuotaMb.value;
  const quotaMb = w?.storage_quota_mb ?? def;
  const usedBytes = Number(w?.storage_bytes ?? 0);
  const quotaBytes = quotaMb > 0 ? quotaMb * 1024 * 1024 : null;
  return {
    usedBytes,
    quotaBytes,
    quotaSource: w?.storage_quota_mb != null ? 'workspace' : def > 0 ? 'platform' : 'none',
    percent: quotaBytes ? Math.min(100, Math.round((usedBytes / quotaBytes) * 1000) / 10) : null,
  };
}

export const quotaExceeded = (quotaBytes: number) =>
  new HttpError(
    413,
    'storage_quota_exceeded',
    `This workspace has used its ${formatMb(quotaBytes)} of file storage. Delete some files, or ask an admin to raise the limit.`,
  );

export const formatMb = (bytes: number) => (bytes >= 1024 ** 3 ? `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB` : `${Math.round(bytes / 1024 / 1024)} MB`);

/**
 * How many bytes the next upload may use: the per-file limit, or less when the quota is nearly
 * used up. Throws `storage_quota_exceeded` when there's no room at all.
 */
export async function uploadBudget(workspaceId: string, fileLimit: number): Promise<{ maxBytes: number; quotaLimited: boolean; quotaBytes: number | null }> {
  const u = await storageUsage(workspaceId);
  if (u.quotaBytes === null) return { maxBytes: fileLimit, quotaLimited: false, quotaBytes: null };
  const room = u.quotaBytes - u.usedBytes;
  if (room <= 0) throw quotaExceeded(u.quotaBytes);
  return room < fileLimit ? { maxBytes: room, quotaLimited: true, quotaBytes: u.quotaBytes } : { maxBytes: fileLimit, quotaLimited: false, quotaBytes: u.quotaBytes };
}

/** Admin → Data: where files are kept. */
export function storageLocation(count: number, bytes: number) {
  const d = activeDriver();
  if (d.name === 's3') {
    const s = storageRuntime().s3;
    return { storage: 'S3-compatible object storage', location: `${s.endpoint || 'AWS S3'} · bucket ${s.bucket}${s.prefix ? ` · ${s.prefix}` : ''}`, count, bytes };
  }
  return { storage: 'Local disk on the server', location: path.resolve(config.uploadDir), count, bytes };
}
