import type { JobStatus } from '@huddle/shared';
import { q } from '../db';

/**
 * Last run of each background job, for Platform console → Overview → Health. Stored in the
 * database so every server instance's runs count. Tracking never makes a job fail.
 */
export const JOB_LABELS: Record<string, string> = {
  scheduled: 'Scheduled messages',
  reminders: 'Reminders',
  availability: 'Status & DND expiry',
  email_digests: 'Notification emails',
  push_receipts: 'Push receipts',
  guest_expiry: 'Guest expiry',
  inbox_snoozes: 'Today snoozes',
  huddles: 'Huddle state check (LiveKit)',
  livekit_webhook: 'LiveKit webhooks (last received)',
  workflows: 'Workflows (schedules, delays, retries)',
  retention: 'Message retention (hourly)',
  notify_prune: 'Notification log cleanup (hourly)',
  storage_gc: 'Deleted file cleanup', // harden
  unattached_uploads: 'Unattached upload sweep (hourly)', // harden
  feeds: 'RSS feeds',
  dataio_expiry: 'Export downloads cleanup',
  billing_seats: 'Billing seat sync (hourly)', // billing
  stripe_webhook: 'Stripe webhooks (last received)', // billing
};

export async function tracked<T>(name: string, fn: () => Promise<T>): Promise<T> {
  await q(`INSERT INTO job_runs (name, last_started_at) VALUES ($1, now()) ON CONFLICT (name) DO UPDATE SET last_started_at=now()`, [name]).catch(() => {});
  try {
    const r = await fn();
    await q(`UPDATE job_runs SET last_finished_at=now(), last_ok=true, last_error=NULL WHERE name=$1`, [name]).catch(() => {});
    return r;
  } catch (e: any) {
    await q(`UPDATE job_runs SET last_finished_at=now(), last_ok=false, last_error=$2 WHERE name=$1`, [name, String(e?.message ?? e).slice(0, 300)]).catch(() => {});
    throw e;
  }
}

export async function jobStatuses(): Promise<JobStatus[]> {
  const rows = await q(`SELECT * FROM job_runs`);
  const by = new Map(rows.map((r) => [r.name as string, r]));
  return Object.entries(JOB_LABELS).map(([name, label]) => {
    const r = by.get(name);
    return {
      name,
      label,
      lastStartedAt: r?.last_started_at ?? null,
      lastFinishedAt: r?.last_finished_at ?? null,
      ok: r?.last_ok ?? null,
      error: r?.last_error ?? null,
    };
  });
}
