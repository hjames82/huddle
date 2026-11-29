import { one, q } from '../../db';
import { audit } from '../audit';
import { tracked } from '../jobRuns';
import { emitJob, JobCanceled, removeJobFile } from './core';
import { analyzeImport, runImport } from './slackImport';
import { runPersonalExport, runWorkspaceExport } from './export';
import { pollDueFeeds } from './feeds';

/**
 * Background runner for dataio jobs. Jobs live in dataio_jobs, so any server instance can pick them
 * up (FOR UPDATE SKIP LOCKED), and a job whose heartbeat stops (crash, deploy) is picked up again and
 * resumes where it left off. Each instance runs one job at a time.
 */

const STALE = `interval '3 minutes'`;
let loop: Promise<void> | null = null;
let again = false;

async function claim() {
  return one(
    `UPDATE dataio_jobs j SET
       status = CASE WHEN j.status IN ('pending_analysis','analyzing') THEN 'analyzing' ELSE 'running' END,
       heartbeat_at = now(), started_at = COALESCE(j.started_at, now())
     WHERE j.id = (
       SELECT id FROM dataio_jobs
       WHERE status IN ('pending_analysis','queued')
          OR (status IN ('analyzing','running') AND (heartbeat_at IS NULL OR heartbeat_at < now() - ${STALE}))
       ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING j.*`,
  );
}

async function runOne(job: any) {
  // Heartbeat while working, so other instances don't take the job over.
  const beat = setInterval(() => q(`UPDATE dataio_jobs SET heartbeat_at=now() WHERE id=$1`, [job.id]).catch(() => {}), 30_000);
  await emitJob(job.id);
  try {
    if (job.status === 'analyzing') {
      const preview = await analyzeImport(job);
      await q(`UPDATE dataio_jobs SET status='ready', preview=$2, progress=NULL WHERE id=$1 AND status='analyzing'`, [job.id, preview]);
    } else {
      const report =
        job.kind === 'slack_import' ? await runImport(job) : job.kind === 'workspace_export' ? await runWorkspaceExport(job) : await runPersonalExport(job);
      await q(`UPDATE dataio_jobs SET status='done', report=$2, finished_at=now() WHERE id=$1`, [job.id, report]);
      // The uploaded Slack archive isn't needed once it's imported.
      if (job.kind === 'slack_import') {
        await removeJobFile(job.file_key);
        await q(`UPDATE dataio_jobs SET file_key=NULL WHERE id=$1`, [job.id]);
      }
    }
  } catch (e: any) {
    const canceled = e instanceof JobCanceled;
    const message = canceled ? null : String(e?.message ?? e).slice(0, 500);
    if (!canceled) console.error(`[dataio] job ${job.id} failed:`, e);
    await q(`UPDATE dataio_jobs SET status=$2, error=$3, finished_at=now() WHERE id=$1`, [job.id, canceled ? 'canceled' : 'failed', message]);
    if (job.kind !== 'slack_import' || canceled) {
      const r = await one(`SELECT file_key FROM dataio_jobs WHERE id=$1`, [job.id]);
      if (job.kind !== 'slack_import') await removeJobFile(r?.file_key ?? null);
    }
    if (!canceled) await audit(job.workspace_id, job.created_by, `dataio.${job.kind === 'slack_import' ? 'import' : 'export'}.failed`, { type: 'job', id: job.id }, { error: message }).catch(() => {});
  } finally {
    clearInterval(beat);
    await emitJob(job.id).catch(() => {});
  }
}

async function drain() {
  for (;;) {
    again = false;
    const job = await claim();
    if (!job) {
      if (again) continue;
      return;
    }
    await runOne(job);
  }
}

/** Start working on queued jobs now (in the background). */
export function kickDataio() {
  if (process.env.DATAIO_RUNNER === 'off') return;
  if (loop) {
    again = true;
    return;
  }
  loop = drain()
    .catch((e) => console.error('[dataio] runner failed', e))
    .finally(() => {
      loop = null;
    });
}

/** Resolves when this instance has no job running and nothing is waiting (tests). */
export async function dataioIdle() {
  for (;;) {
    if (loop) await loop;
    const waiting = await one(`SELECT 1 FROM dataio_jobs WHERE status IN ('pending_analysis','queued')`);
    if (!waiting && !loop) return;
    if (!loop) kickDataio();
  }
}

/**
 * The dataio tick (every minute): pick up jobs left behind, expire downloads (and drop uploads that
 * were never imported after a day), poll feeds.
 */
export async function dataioTick() {
  kickDataio();
  await tracked('dataio_expiry', async () => {
    const old = await q(
      `SELECT id, file_key FROM dataio_jobs WHERE file_key IS NOT NULL AND (
         (status='done' AND expires_at IS NOT NULL AND expires_at < now())
         OR (status IN ('failed','canceled','ready') AND created_at < now() - interval '1 day'))`,
    );
    for (const r of old) {
      await removeJobFile(r.file_key);
      await q(`UPDATE dataio_jobs SET file_key=NULL, status = CASE WHEN status IN ('done','ready') THEN 'expired' ELSE status END WHERE id=$1`, [r.id]);
    }
  }).catch((e) => console.error('[dataio] expiry failed', e));
  await tracked('feeds', () => pollDueFeeds()).catch((e) => console.error('[dataio] feeds failed', e));
}

/** Started from jobs.ts. Returns the interval to clear on shutdown. */
export function startDataio() {
  setTimeout(() => dataioTick().catch(() => {}), 5_000);
  return setInterval(() => dataioTick().catch(() => {}), 60_000);
}
