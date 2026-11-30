import path from 'node:path';
import { mkdir, rm, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { DataioJob, DataioJobKind } from '@huddle/shared';
import { canSeeDataioJob, type Role } from '@huddle/shared';
import { one, q, type Queryable } from '../../db';
import { config } from '../../config';
import { emit, rooms } from '../../realtime';
import { adminIds } from '../control';
import { DEFAULT_ZIP_LIMITS, type ZipLimits } from './zip';
import { LocalDriver, type StorageDriver } from '../scale/drivers';
import { activeDriver, s3DriverFor } from '../storage';
import { storageRuntime } from '../scale/storageConfig';

/** dataio settings from the environment (read on use so tests can change them). */
export const dataioConfig = {
  get dir() {
    return path.resolve(process.env.DATAIO_DIR || path.join(config.uploadDir, 'dataio'));
  },
  get maxUploadMb() {
    return Number(process.env.DATAIO_MAX_UPLOAD_MB || 2048);
  },
  get zipLimits(): ZipLimits {
    return {
      ...DEFAULT_ZIP_LIMITS,
      maxTotalBytes: Number(process.env.DATAIO_MAX_UNCOMPRESSED_MB || 20480) * 1024 * 1024,
      maxEntries: Number(process.env.DATAIO_MAX_ZIP_ENTRIES || DEFAULT_ZIP_LIMITS.maxEntries),
    };
  },
  get exportTtlDays() {
    return Number(process.env.DATAIO_EXPORT_TTL_DAYS || 7);
  },
  /** Inbound email: addresses are <name>.<token>@<domain>; the webhook URL carries the secret. */
  get inboundDomain() {
    return (process.env.INBOUND_EMAIL_DOMAIN || '').trim().toLowerCase();
  },
  get inboundSecret() {
    return process.env.INBOUND_EMAIL_SECRET || '';
  },
};

export const emailInAvailable = () => !!dataioConfig.inboundDomain && dataioConfig.inboundSecret.length >= 16;

/** Absolute path for a job file key; keys are always "<kind>/<workspaceId>/<jobId>.zip". */
export function jobPath(key: string) {
  const p = path.resolve(dataioConfig.dir, key);
  if (!p.startsWith(dataioConfig.dir + path.sep)) throw new Error('bad dataio key');
  return p;
}

export async function newJobFile(kind: 'imports' | 'exports', workspaceId: string, jobId: string) {
  const key = `${kind}/${workspaceId}/${jobId}.zip`;
  await mkdir(path.dirname(jobPath(key)), { recursive: true });
  return key;
}

/**
 * scale: where finished job files live. Local disk: DATAIO_DIR. With an S3 bucket: "<prefix>dataio/<key>",
 * so any instance can serve a download or run an import. Jobs still work on a local copy (ZIPs need
 * random access); persistJobFile() moves a finished file to the bucket and localJobFile() fetches it back.
 */
export function dataioStore(): StorageDriver {
  return activeDriver().name === 's3' ? s3DriverFor(storageRuntime().s3, 'dataio/') : new LocalDriver(dataioConfig.dir);
}
const remoteStore = () => (activeDriver().name === 's3' ? dataioStore() : null);

/** Move a job file written locally to the bucket (no-op on local disk). */
export async function persistJobFile(key: string) {
  const remote = remoteStore();
  if (!remote) return;
  await remote.put(key, createReadStream(jobPath(key)), { contentType: 'application/zip' });
  await rm(jobPath(key), { force: true }).catch(() => {});
}

/** A local path for the job file, downloading it from the bucket when it isn't on this instance. */
export async function localJobFile(key: string): Promise<string> {
  const p = jobPath(key);
  if (await stat(p).catch(() => null)) return p;
  const remote = remoteStore();
  if (!remote) return p;
  await mkdir(path.dirname(p), { recursive: true });
  await pipeline(await remote.get(key), createWriteStream(p));
  return p;
}

/** Stream a job file (download route). */
export async function openJobFile(key: string) {
  const p = jobPath(key);
  if (await stat(p).catch(() => null)) return createReadStream(p);
  return dataioStore().get(key);
}

export async function removeJobFile(key: string | null) {
  if (!key) return;
  await rm(jobPath(key), { force: true }).catch(() => {});
  await remoteStore()?.remove(key).catch(() => {});
}

/** A deleted workspace's import uploads and export ZIPs (<DATAIO_DIR>/{imports,exports}/<workspace id>/). */
export async function removeWorkspaceDataioFiles(workspaceId: string) {
  if (!/^[0-9a-f-]{36}$/.test(workspaceId)) return;
  for (const kind of ['imports', 'exports']) {
    await rm(path.join(dataioConfig.dir, kind, workspaceId), { recursive: true, force: true }).catch(() => {});
    await remoteStore()?.removePrefix(`${kind}/${workspaceId}/`).catch(() => {});
  }
}

export async function fileSize(key: string) {
  const st = await stat(jobPath(key)).catch(() => null);
  if (st) return st.size;
  const h = await remoteStore()?.head(key);
  if (!h) throw new Error(`job file ${key} not found`);
  return h.size;
}

export const JOB_SELECT = `SELECT j.*, u.display_name AS created_by_name FROM dataio_jobs j LEFT JOIN users u ON u.id = j.created_by`;

export function toJob(r: any): DataioJob {
  const isImport = r.kind === 'slack_import';
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    kind: r.kind,
    status: r.status,
    createdBy: r.created_by,
    createdByName: r.created_by_name ?? null,
    filename: r.filename,
    progress: r.progress ?? null,
    preview: r.preview ?? null,
    importOptions: isImport && r.options && 'downloadFiles' in r.options ? r.options : null,
    exportOptions: !isImport && r.options && 'includeCsv' in r.options ? r.options : null,
    report: r.report ?? null,
    error: r.error,
    size: r.kind !== 'slack_import' && r.status === 'done' && r.file_size != null ? Number(r.file_size) : null,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    expiresAt: r.expires_at,
  };
}

export async function loadJob(id: string, db?: Queryable) {
  return one(`${JOB_SELECT} WHERE j.id=$1`, [id], db);
}

/** Who sees a job: personal exports their creator; imports admins; workspace exports owners (P0-15). */
export function canSeeJob(job: { kind: DataioJobKind; created_by: string | null }, userId: string, role: string) {
  return canSeeDataioJob({ kind: job.kind, createdBy: job.created_by }, { userId, role: role as Role });
}

/** Ids of the people who see a workspace job live (admins for imports, owners for exports). */
async function jobAudience(workspaceId: string, kind: DataioJobKind): Promise<string[]> {
  if (kind === 'slack_import') return adminIds(workspaceId);
  const rows = await q<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND role='owner' AND deactivated_at IS NULL`, [workspaceId]);
  return rows.map((r) => r.user_id);
}

/** Push a job's state to everyone who can see it. */
export async function emitJob(jobId: string) {
  const row = await loadJob(jobId);
  if (!row) return;
  const io = emit();
  if (!io) return;
  const job = toJob(row);
  const to = new Set<string>(row.kind === 'personal_export' && row.created_by ? [row.created_by] : []);
  if (row.kind !== 'personal_export') for (const id of await jobAudience(row.workspace_id, row.kind)) to.add(id);
  for (const uid of to) io.to(rooms.member(row.workspace_id, uid)).emit('dataio.job', { workspaceId: row.workspace_id, job });
}

/** Throttled progress writes (at most every 400 ms per job) + realtime push. */
export function progressReporter(jobId: string) {
  let last = 0;
  let pending: any = null;
  const flush = async () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    last = Date.now();
    await q(`UPDATE dataio_jobs SET progress=$2, heartbeat_at=now() WHERE id=$1`, [jobId, p]);
    await emitJob(jobId);
  };
  return {
    async set(phase: string, done: number, total: number, force = false) {
      pending = { phase, done, total };
      if (force || Date.now() - last > 400) await flush();
    },
    flush,
  };
}

export class JobCanceled extends Error {}

export async function checkCancel(jobId: string) {
  const r = await one(`SELECT cancel_requested FROM dataio_jobs WHERE id=$1`, [jobId]);
  if (!r || r.cancel_requested) throw new JobCanceled('canceled');
}

export async function adminIdsOf(workspaceId: string) {
  return adminIds(workspaceId);
}
