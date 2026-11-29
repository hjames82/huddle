import type { FastifyInstance } from 'fastify';
import { q } from './db';
import { runReminders } from './lib/reminders';
import { runScheduledMessages } from './lib/scheduled';
import { expireAvailability } from './lib/availability';
import { checkPushReceipts, pruneNotifyEvents, runEmailDigests } from './lib/notify';
import { runGuestExpiry } from './lib/control';
import { runInboxSnoozes } from './lib/inbox';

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
     RETURNING m.id`,
  );
  return rows.length;
}

export { runReminders, runScheduledMessages, expireAvailability };

/** Scheduled messages, reminders and status/DND expiry. Every step is safe to run on several instances at once. */
export async function runFrequent(app: FastifyInstance) {
  await runScheduledMessages(app).catch((e) => console.error('scheduled messages job failed', e));
  await runReminders().catch((e) => console.error('reminders job failed', e));
  await expireAvailability().catch((e) => console.error('status expiry job failed', e));
  await runEmailDigests().catch((e) => console.error('notification email job failed', e));
  await checkPushReceipts().catch((e) => console.error('push receipts job failed', e));
  await runGuestExpiry().catch((e) => console.error('guest expiry job failed', e));
  await runInboxSnoozes().catch((e) => console.error('inbox snooze job failed', e));
}

/** Starts background jobs; returns a function that stops them. Pass the app to enable the 15s tick. */
export function startJobs(app?: FastifyInstance) {
  const tick = () => {
    runRetention().catch((e) => console.error('retention job failed', e));
    pruneNotifyEvents().catch((e) => console.error('notify prune failed', e));
  };
  tick();
  const timers = [setInterval(tick, 60 * 60 * 1000)];
  if (app) {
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
