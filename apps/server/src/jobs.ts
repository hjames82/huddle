import { q } from './db';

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

export function startJobs() {
  const tick = () => runRetention().catch((e) => console.error('retention job failed', e));
  tick();
  return setInterval(tick, 60 * 60 * 1000);
}
