import { q, type Queryable } from '../db';

/** Record an admin-relevant action. Shown in Admin → Audit log. */
export async function audit(
  workspaceId: string,
  actorId: string | null,
  action: string,
  target?: { type: string; id: string } | null,
  metadata: Record<string, unknown> = {},
  db?: Queryable,
) {
  await q(
    `INSERT INTO audit_log (workspace_id, actor_id, action, target_type, target_id, metadata)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [workspaceId, actorId, action, target?.type ?? null, target?.id ?? null, metadata],
    db,
  );
}
