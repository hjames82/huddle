import type { FastifyInstance } from 'fastify';
import { q } from './db';
import { runReminders } from './lib/reminders';
import { runScheduledMessages } from './lib/scheduled';
import { expireAvailability } from './lib/availability';

/** Enforce each workspace's message retention policy. Runs hourly. */
export async function runRetention(): Promise<number> {
  const rows = await q(
    `DELETE FROM messages m USING workspaces w
     WHERE m.workspace_id = w.id
       AND (w.settings->>'messageRetentionDays') IS NOT NULL
       AND m.created_at < now() - make_interval(days => (w.settings->>'messageRetentionDays')::int)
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
}

export function startJobs(app?: FastifyInstance) {
  const tick = () => runRetention().catch((e) => console.error('retention job failed', e));
  tick();
  const hourly = setInterval(tick, 60 * 60 * 1000);
  if (!app) return hourly;
  let running = false;
  const frequent = setInterval(() => {
    if (running) return; // never overlap on one instance
    running = true;
    runFrequent(app).finally(() => (running = false));
  }, 15 * 1000);
  return { hourly, frequent };
}
