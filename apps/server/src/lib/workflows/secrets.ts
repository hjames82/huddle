import { allSteps, type WorkflowDefinition } from '@huddle/shared';
import { one, q, type Queryable } from '../../db';
import { open, seal } from '../secrets';

/**
 * Secret headers of HTTP request steps (API keys, bearer tokens): sealed with AES-256-GCM bound to
 * the workflow, step and header, and write-only over the API — definitions sent to clients carry
 * `secret: true, hasValue: true`, never the value.
 */

const context = (workflowId: string, stepId: string, header: string) => `workflow:${workflowId}:${stepId}:${header.toLowerCase()}`;

export async function openHeaderSecret(workflowId: string, stepId: string, header: string): Promise<string | null> {
  const r = await one(`SELECT sealed FROM workflow_secrets WHERE workflow_id=$1 AND step_id=$2 AND header=$3`, [workflowId, stepId, header.toLowerCase()]);
  return r ? open(r.sealed, context(workflowId, stepId, header)) : null;
}

/**
 * Before saving a draft: store any `newValue` of secret headers, strip values from secret headers,
 * set `hasValue`, and drop secrets no longer used by the draft or the published version.
 */
export async function absorbSecrets(db: Queryable, workflowId: string, def: WorkflowDefinition, published: WorkflowDefinition | null = null): Promise<WorkflowDefinition> {
  const keep = new Set<string>();
  // The published version may still use secrets the draft dropped.
  for (const s of allSteps(published?.steps ?? [])) if (s.type === 'http') for (const h of s.headers) if (h.secret) keep.add(`${s.id}:${h.name.toLowerCase()}`);
  for (const s of allSteps(def.steps)) {
    if (s.type !== 'http') continue;
    for (const h of s.headers) {
      const key = `${s.id}:${h.name.toLowerCase()}`;
      if (h.secret) {
        if (h.newValue !== undefined && h.newValue !== '') {
          await q(
            `INSERT INTO workflow_secrets (workflow_id, step_id, header, sealed, hint) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (workflow_id, step_id, header) DO UPDATE SET sealed=EXCLUDED.sealed, hint=EXCLUDED.hint, updated_at=now()`,
            [workflowId, s.id, h.name.toLowerCase(), seal(h.newValue, context(workflowId, s.id, h.name)), `…${h.newValue.slice(-4)}`],
            db,
          );
        }
        delete h.value;
        delete h.newValue;
        keep.add(key);
      } else {
        delete h.newValue;
        delete h.hasValue;
      }
    }
  }
  const stored = await q(`SELECT step_id, header FROM workflow_secrets WHERE workflow_id=$1`, [workflowId], db);
  for (const r of stored) if (!keep.has(`${r.step_id}:${r.header}`)) await q(`DELETE FROM workflow_secrets WHERE workflow_id=$1 AND step_id=$2 AND header=$3`, [workflowId, r.step_id, r.header], db);
  return def;
}

/** Mark which secret headers have a stored value (for clients). Never includes values. */
export async function decorateSecrets(workflowId: string, def: WorkflowDefinition | null): Promise<WorkflowDefinition | null> {
  if (!def) return def;
  const stored = new Set((await q(`SELECT step_id, header FROM workflow_secrets WHERE workflow_id=$1`, [workflowId])).map((r) => `${r.step_id}:${r.header}`));
  const copy: WorkflowDefinition = JSON.parse(JSON.stringify(def));
  for (const s of allSteps(copy.steps))
    if (s.type === 'http')
      for (const h of s.headers)
        if (h.secret) {
          delete h.value;
          delete h.newValue;
          h.hasValue = stored.has(`${s.id}:${h.name.toLowerCase()}`);
        }
  return copy;
}
