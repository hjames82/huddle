import type { FastifyInstance } from 'fastify';
import { q } from './db';
import { runReminders } from './lib/reminders';
import { runScheduledMessages } from './lib/scheduled';
import { expireAvailability } from './lib/availability';
import { checkPushReceipts, pruneNotifyEvents, runEmailDigests } from './lib/notify';
import { runGuestExpiry } from './lib/control';
import { runInboxSnoozes } from './lib/inbox';
import { tracked } from './lib/jobRuns';
import { reconcileHuddles } from './lib/huddles';
import { runStorageGc, sweepUnattachedUploads } from './lib/harden/storage';
import { runAppDeliveries } from './lib/apps/deliveries';
import { startDataio } from './lib/dataio/runner';
import { runWorkflowJobs } from './lib/workflows';
import { pruneEditHistory } from './lib/chan';
import { runTextExtraction } from './lib/scale/extract';
import { runBillingSeats } from './lib/billing';

/**
 * Enforce message retention. Runs hourly. A channel's own retention (control: channels.retention_days,
 * 0 = keep forever) overrides the workspace's messageRetentionDays.
 */
export async function runRetention(): Promise<number> {
  const rows = await q(
    `DELETE FROM messages m
     USING channels c JOIN workspaces w ON w.id = c.workspace_id,
       LATERAL (SELECT CASE WHEN c.retention_days IS NULL THEN (w.settings->>'messageRetentionDays')::int
                            WHEN c.retention_days = 0 THEN NULL
                            ELSE c.retention_days END AS days) r
     WHERE m.channel_id = c.id AND m.workspace_id = w.id
       AND r.days IS NOT NULL
       AND m.created_at < now() - make_interval(days => r.days)
       AND NOT huddle_held(m.workspace_id, m.channel_id, m.user_id, m.created_at) -- scale: legal holds keep content
     RETURNING m.id`,
  );
  return rows.length;
}

export { runReminders, runScheduledMessages, expireAvailability };

/** Scheduled messages, reminders and status/DND expiry. Every step is safe to run on several instances at once. */
export async function runFrequent(app: FastifyInstance) {
  await tracked('scheduled', () => runScheduledMessages(app)).catch((e) => console.error('scheduled messages job failed', e));
  await tracked('reminders', runReminders).catch((e) => console.error('reminders job failed', e));
  await tracked('availability', expireAvailability).catch((e) => console.error('status expiry job failed', e));
  await tracked('email_digests', runEmailDigests).catch((e) => console.error('notification email job failed', e));
  await tracked('push_receipts', checkPushReceipts).catch((e) => console.error('push receipts job failed', e));
  await tracked('guest_expiry', runGuestExpiry).catch((e) => console.error('guest expiry job failed', e));
  await tracked('inbox_snoozes', runInboxSnoozes).catch((e) => console.error('inbox snooze job failed', e));
  await tracked('huddles', reconcileHuddles).catch((e) => console.error('huddle reconcile job failed', e));
  // harden: delete file bytes whose rows are gone (cheap when there's nothing queued).
  await tracked('storage_gc', () => runStorageGc()).catch((e) => console.error('storage gc job failed', e));
  await tracked('app_deliveries', () => runAppDeliveries()).catch((e) => console.error('app deliveries job failed', e));
  await tracked('workflows', runWorkflowJobs).catch((e) => console.error('workflows job failed', e));
  await tracked('file_text', runTextExtraction).catch((e) => console.error('file text extraction failed', e)); // scale: search inside files
}

/** Starts background jobs; returns a function that stops them. Pass the app to enable the 15s tick. */
export function startJobs(app?: FastifyInstance) {
  const tick = () => {
    tracked('retention', runRetention).catch((e) => console.error('retention job failed', e));
    tracked('edit_history_retention', pruneEditHistory).catch((e) => console.error('edit history retention failed', e)); // chan
    tracked('billing_seats', runBillingSeats).catch((e) => console.error('billing seat sync failed', e)); // billing
    tracked('notify_prune', pruneNotifyEvents).catch((e) => console.error('notify prune failed', e));
    // harden: uploads never attached to a message, then their bytes (also drained every 15s with the app).
    tracked('unattached_uploads', async () => (await sweepUnattachedUploads()) + (await runStorageGc()).removed).catch((e) =>
      console.error('unattached upload sweep failed', e),
    );
  };
  tick();
  const timers = [setInterval(tick, 60 * 60 * 1000)];
  if (app) {
    timers.push(startDataio()); // dataio: import/export jobs, feed polling, download expiry
    let running = false;
    timers.push(
      setInterval(() => {
        if (running) return; // never overlap on one instance; other instances are kept apart by row locks
        running = true;
        runFrequent(app).finally(() => (running = false));
      }, 15 * 1000),
    );
  }
  return () => timers.forEach(clearInterval);
}
