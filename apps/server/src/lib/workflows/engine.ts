import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance } from 'fastify';
import {
  hasArms,
  listAt,
  variableTypes,
  WORKFLOW_LIMITS,
  type StackFrame,
  type VarType,
  type WorkflowDefinition,
  type WorkflowRunInfo,
  type WorkflowStep,
} from '@huddle/shared';
import { one, q } from '../../db';
import { emit, rooms } from '../../realtime';
import { tenantFor, workflowBot, type WorkflowBot } from './bot';
import { executeStep, type StepResult } from './steps';
import type { Tenant } from '../tenant';

/**
 * The workflow engine: a durable job runner on Postgres.
 *
 * Every run is a row in workflow_runs holding its definition snapshot, variables (`context`) and an
 * execution stack (frames of {path, index} into the step tree). Runs are claimed with
 * `FOR UPDATE SKIP LOCKED` and a lease (`locked_until`), so several server instances can work the
 * queue at once and a crashed instance's runs are picked up again when the lease runs out. State is
 * written after every step, and each step's result is stored in workflow_run_steps: a step that
 * already succeeded is never executed again for the same run (steps are idempotent per run).
 *
 * A run waits (status 'waiting') for a delay or HTTP retry (resume_at) — which survives restarts —
 * or for a person (form, approval), whose answer moves it forward and re-queues it.
 */

export interface RunContext {
  trigger: Record<string, unknown>;
  steps: Record<string, Record<string, unknown>>;
  workflow: { id: string; name: string };
}

/** Set while a run's steps execute: event triggers use it for loop protection. */
export const runScope = new AsyncLocalStorage<{ workflowId: string; runId: string; depth: number }>();

let appRef: FastifyInstance | null = null;
export function setWorkflowApp(app: FastifyInstance) {
  appRef = app;
}
export function workflowApp(): FastifyInstance {
  if (!appRef) throw new Error('Workflows are not initialised');
  return appRef;
}

const LEASE = `interval '2 minutes'`;

// ---------------------------------------------------------------- serialisation

export const RUN_SELECT = `SELECT r.*, u.display_name AS triggered_by_name FROM workflow_runs r LEFT JOIN users u ON u.id = r.triggered_by`;

export function toRunInfo(r: any): WorkflowRunInfo {
  const finished = r.finished_at ? new Date(r.finished_at).getTime() : null;
  return {
    id: r.id,
    workflowId: r.workflow_id,
    version: r.version,
    status: r.status,
    test: r.is_test,
    triggerType: r.trigger_type,
    triggeredBy: r.triggered_by,
    triggeredByName: r.triggered_by_name ?? null,
    error: r.error,
    waitingFor: r.status === 'waiting' && r.waiting ? { kind: r.waiting.kind, stepId: r.waiting.stepId, userId: r.waiting.userId ?? null, resumeAt: r.resume_at ?? null } : null,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    durationMs: finished ? finished - new Date(r.created_at).getTime() : null,
    stepCount: r.step_count,
  };
}

function pushRun(r: any) {
  // Live run history for the workflow's owner, collaborators and the person who started it.
  const io = emit();
  if (!io) return;
  q(`SELECT owner_id AS id FROM workflows WHERE id=$1 UNION SELECT user_id FROM workflow_collaborators WHERE workflow_id=$1`, [r.workflow_id])
    .then((rows) => {
      const ids = new Set([...rows.map((x) => x.id).filter(Boolean), ...(r.triggered_by ? [r.triggered_by] : [])]);
      for (const id of ids) io.to(rooms.user(id)).emit('workflow.run', { workspaceId: r.workspace_id, workflowId: r.workflow_id, run: toRunInfo(r) });
    })
    .catch(() => {});
}

// ---------------------------------------------------------------- starting runs

export interface StartOptions {
  workflow: { id: string; workspace_id: string; name: string };
  definition: WorkflowDefinition;
  version: number;
  actorId: string;
  triggerType: string;
  trigger: Record<string, unknown>;
  triggeredBy: string | null;
  test?: boolean;
  depth?: number;
  dedupeKey?: string | null;
  /** Don't kick the background runner (the caller processes the run inline). */
  inline?: boolean;
}

export class RateLimited extends Error {}

/** Queue a run. Null when it was a duplicate (dedupe key). Throws RateLimited past maxRunsPerMinute. */
export async function startRun(o: StartOptions): Promise<any | null> {
  const recent = await one(`SELECT count(*)::int AS n FROM workflow_runs WHERE workflow_id=$1 AND created_at > now() - interval '1 minute' AND NOT is_test`, [o.workflow.id]);
  if (!o.test && recent.n >= WORKFLOW_LIMITS.maxRunsPerMinute) throw new RateLimited('This workflow ran too many times in the last minute');
  const context: RunContext = { trigger: o.trigger, steps: {}, workflow: { id: o.workflow.id, name: o.workflow.name } };
  const stack: StackFrame[] = [{ path: [], index: 0 }];
  const row = await one(
    `INSERT INTO workflow_runs (workflow_id, workspace_id, version, definition, actor_id, is_test, status, trigger_type, trigger_data, triggered_by, context, stack, depth, dedupe_key)
     VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (workflow_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING *`,
    [o.workflow.id, o.workflow.workspace_id, o.version, JSON.stringify(o.definition), o.actorId, !!o.test, o.triggerType, JSON.stringify(o.trigger), o.triggeredBy, JSON.stringify(context), JSON.stringify(stack), o.depth ?? 0, o.dedupeKey ?? null],
  );
  if (!row) return null;
  pushRun(row);
  if (!o.inline) kickWorkflows();
  return row;
}

// ---------------------------------------------------------------- the runner

let active: Promise<void> | null = null;
let again = false;

/** Process due runs soon (one pass at a time per instance; other instances are kept apart by row locks). */
export function kickWorkflows() {
  if (!appRef) return;
  if (active) {
    again = true;
    return;
  }
  active = (async () => {
    do {
      again = false;
      await new Promise((r) => setImmediate(r));
      await processDueRuns().catch((e) => console.error('[workflows] runner failed', e));
    } while (again);
  })().finally(() => (active = null));
}

/** Tests: wait until queued work has been processed. */
export async function settleWorkflows() {
  while (active) await active;
}

/** Claim and process up to `limit` due runs. Returns how many were processed. */
export async function processDueRuns(limit = 20): Promise<number> {
  const rows = await q(
    `UPDATE workflow_runs SET status='running', locked_until=now() + ${LEASE}, started_at=COALESCE(started_at, now())
     WHERE id IN (
       SELECT id FROM workflow_runs
       WHERE status='queued' OR (status='waiting' AND resume_at IS NOT NULL AND resume_at <= now()) OR (status='running' AND locked_until < now())
       ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [limit],
  );
  for (const r of rows) await processRun(r).catch((e) => failRun(r, `Internal error: ${(e as Error).message}`));
  return rows.length;
}

/** Claim one specific run (for inline processing right after a shortcut). Null when someone else has it. */
export async function claimRun(runId: string) {
  return one(
    `UPDATE workflow_runs SET status='running', locked_until=now() + ${LEASE}, started_at=COALESCE(started_at, now())
     WHERE id = (SELECT id FROM workflow_runs WHERE id=$1 AND (status='queued' OR (status='running' AND locked_until < now())) FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [runId],
  );
}

async function failRun(r: any, error: string) {
  const row = await one(
    `UPDATE workflow_runs SET status='failed', error=$2, locked_until=NULL, finished_at=now() WHERE id=$1 RETURNING *`,
    [r.id, error.slice(0, 1000)],
  );
  if (row) pushRun(row);
}

export interface ExecContext {
  app: FastifyInstance;
  run: any;
  def: WorkflowDefinition;
  ctx: RunContext;
  types: Map<string, VarType>;
  workflow: { id: string; workspace_id: string; name: string; icon_emoji: string | null };
  publisher: Tenant;
  bot: WorkflowBot;
  /** Set when a person is waiting on this request (shortcut): their form is shown right away instead of a DM. */
  inlineUserId: string | null;
  attempts: number;
}

async function recordStep(runId: string, step: WorkflowStep, status: string, output: unknown, error: string | null, startedMs: number) {
  await q(
    `UPDATE workflow_run_steps SET status=$3, output=$4, error=$5, finished_at=CASE WHEN $3 IN ('succeeded','failed','skipped') THEN now() END,
       duration_ms=$6 WHERE run_id=$1 AND step_id=$2`,
    [runId, step.id, status, output === undefined ? null : JSON.stringify(output), error, Date.now() - startedMs],
  );
}

/** Move past the step on top of the stack (and into an arm for branch / approval). */
export function advance(stack: StackFrame[], step: WorkflowStep, arm?: 'then' | 'else') {
  const top = stack[stack.length - 1];
  top.index++;
  if (arm && hasArms(step)) stack.push({ path: [...top.path, [step.id, arm]], index: 0 });
}

async function save(r: any, ctx: RunContext, stack: StackFrame[], stepCount: number) {
  await q(`UPDATE workflow_runs SET context=$2, stack=$3, step_count=$4, locked_until=now() + ${LEASE} WHERE id=$1`, [r.id, JSON.stringify(ctx), JSON.stringify(stack), stepCount]);
}

/** Run steps until the run finishes, fails or has to wait. The run must be claimed (status running). */
export async function processRun(r: any, opts: { inlineUserId?: string | null } = {}): Promise<void> {
  const app = workflowApp();
  const wf = await one(`SELECT id, workspace_id, name, icon_emoji, enabled, admin_disabled_at FROM workflows WHERE id=$1`, [r.workflow_id]);
  if (!wf) return;
  if (!r.is_test && (!wf.enabled || wf.admin_disabled_at)) {
    const row = await one(`UPDATE workflow_runs SET status='cancelled', error='The workflow was turned off', locked_until=NULL, finished_at=now() WHERE id=$1 RETURNING *`, [r.id]);
    if (row) pushRun(row);
    return;
  }
  const publisher = await tenantFor(r.workspace_id, r.actor_id);
  if (!publisher) return failRun(r, 'The person this workflow runs as is no longer an active member of the workspace');
  const def: WorkflowDefinition = r.definition;
  const ctx: RunContext = r.context;
  const stack: StackFrame[] = r.stack;
  let stepCount: number = r.step_count;
  const bot = await workflowBot(r.workspace_id);
  const types = variableTypes(def);

  // Resuming after a delay: the delay step is done.
  if (r.waiting?.kind === 'delay') {
    const list = listAt(def.steps, stack[stack.length - 1]?.path ?? []);
    const step = list[stack[stack.length - 1]?.index ?? -1];
    if (step?.id === r.waiting.stepId) {
      await q(`UPDATE workflow_run_steps SET status='succeeded', finished_at=now(), duration_ms=$3 WHERE run_id=$1 AND step_id=$2`, [r.id, step.id, Date.now() - new Date(r.waiting.since ?? Date.now()).getTime()]);
      advance(stack, step);
    }
  }
  await q(`UPDATE workflow_runs SET waiting=NULL, resume_at=NULL WHERE id=$1`, [r.id]);

  await runScope.run({ workflowId: wf.id, runId: r.id, depth: r.depth }, async () => {
    for (;;) {
      const top = stack[stack.length - 1];
      if (!top) {
        const row = await one(`UPDATE workflow_runs SET status='succeeded', context=$2, stack='[]', step_count=$3, locked_until=NULL, finished_at=now() WHERE id=$1 RETURNING *`, [r.id, JSON.stringify(ctx), stepCount]);
        if (row) pushRun(row);
        return;
      }
      const list = listAt(def.steps, top.path);
      if (top.index >= list.length) {
        stack.pop();
        continue;
      }
      const step = list[top.index];
      // Idempotency: a step that already succeeded in this run is not executed again.
      const prior = await one(`SELECT status, output, attempts FROM workflow_run_steps WHERE run_id=$1 AND step_id=$2`, [r.id, step.id]);
      if (prior?.status === 'succeeded' || prior?.status === 'skipped') {
        if (prior.output) ctx.steps[step.id] = prior.output;
        advance(stack, step, prior.output?.arm);
        continue;
      }
      if (stepCount >= WORKFLOW_LIMITS.maxStepsPerRun) {
        await save(r, ctx, stack, stepCount);
        return failRun(r, `Stopped after ${WORKFLOW_LIMITS.maxStepsPerRun} steps`);
      }
      stepCount++;
      const started = Date.now();
      const attempts = (prior?.attempts ?? 0) + 1;
      await q(
        `INSERT INTO workflow_run_steps (run_id, step_id, step_type, status, attempts, started_at) VALUES ($1,$2,$3,'running',1, now())
         ON CONFLICT (run_id, step_id) DO UPDATE SET status='running', attempts=workflow_run_steps.attempts + 1, error=NULL, started_at=now(), finished_at=NULL`,
        [r.id, step.id, step.type],
      );
      let res: StepResult;
      try {
        res = await executeStep(step, { app, run: r, def, ctx, types, workflow: wf, publisher, bot, inlineUserId: opts.inlineUserId ?? null, attempts });
      } catch (e) {
        res = { kind: 'fail', error: (e as Error).message || 'Step failed' };
      }
      if (res.kind === 'done') {
        const output = { ...(res.output ?? {}), ...(res.arm ? { arm: res.arm } : {}) };
        ctx.steps[step.id] = output;
        await recordStep(r.id, step, 'succeeded', output, null, started);
        advance(stack, step, res.arm);
        await save(r, ctx, stack, stepCount);
        continue;
      }
      if (res.kind === 'wait') {
        await recordStep(r.id, step, 'waiting', res.output ?? null, res.note ?? null, started);
        const waiting = { ...res.waiting, stepId: step.id, since: new Date().toISOString() };
        const row = await one(
          `UPDATE workflow_runs SET status='waiting', waiting=$2, resume_at=$3, context=$4, stack=$5, step_count=$6, locked_until=NULL WHERE id=$1 RETURNING *`,
          [r.id, JSON.stringify(waiting), res.resumeAt ?? null, JSON.stringify(ctx), JSON.stringify(stack), stepCount],
        );
        if (row) pushRun(row);
        return;
      }
      // fail
      await recordStep(r.id, step, 'failed', res.output ?? null, res.error, started);
      await save(r, ctx, stack, stepCount);
      if (res.retryAt) {
        const row = await one(
          `UPDATE workflow_runs SET status='waiting', waiting=$2, resume_at=$3, locked_until=NULL WHERE id=$1 RETURNING *`,
          [r.id, JSON.stringify({ kind: 'retry', stepId: step.id, since: new Date().toISOString() }), res.retryAt],
        );
        if (row) pushRun(row);
        return;
      }
      return failRun(r, `Step “${step.id}” failed: ${res.error}`);
    }
  });
}

/**
 * Finish a waiting step with a person's answer (form / approval) and queue the run again.
 * Returns false when the run isn't waiting on that step (already answered, cancelled…).
 */
export async function resumeWaitingStep(runId: string, stepId: string, output: Record<string, unknown>, arm?: 'then' | 'else'): Promise<boolean> {
  const r = await one(`SELECT * FROM workflow_runs WHERE id=$1 AND status='waiting' AND waiting->>'stepId' = $2`, [runId, stepId]).catch(() => null);
  if (!r) return false;
  const def: WorkflowDefinition = r.definition;
  const stack: StackFrame[] = r.stack;
  const top = stack[stack.length - 1];
  const step = top ? listAt(def.steps, top.path)[top.index] : null;
  if (!step || step.id !== stepId) return false;
  const full = { ...output, ...(arm ? { arm } : {}) };
  const ctx: RunContext = r.context;
  ctx.steps[stepId] = full;
  advance(stack, step, arm);
  const row = await one(
    `UPDATE workflow_runs SET status='queued', waiting=NULL, resume_at=NULL, context=$3, stack=$4 WHERE id=$1 AND status='waiting' AND waiting->>'stepId' = $2 RETURNING *`,
    [runId, stepId, JSON.stringify(ctx), JSON.stringify(stack)],
  );
  if (!row) return false;
  await q(
    `UPDATE workflow_run_steps SET status='succeeded', output=$3, finished_at=now(), duration_ms=(extract(epoch from now() - started_at) * 1000)::int WHERE run_id=$1 AND step_id=$2`,
    [runId, stepId, JSON.stringify(full)],
  );
  pushRun(row);
  kickWorkflows();
  return true;
}

/** Retry a failed run from the step that failed. */
export async function retryRun(runId: string): Promise<any | null> {
  const row = await one(`UPDATE workflow_runs SET status='queued', error=NULL, finished_at=NULL WHERE id=$1 AND status='failed' RETURNING *`, [runId]);
  if (row) {
    pushRun(row);
    kickWorkflows();
  }
  return row;
}

export async function cancelRun(runId: string): Promise<any | null> {
  const row = await one(
    `UPDATE workflow_runs SET status='cancelled', error='Cancelled', waiting=NULL, resume_at=NULL, locked_until=NULL, finished_at=now()
     WHERE id=$1 AND status IN ('queued','waiting') RETURNING *`,
    [runId],
  );
  if (row) {
    await q(`UPDATE workflow_run_steps SET status='skipped', finished_at=now() WHERE run_id=$1 AND status IN ('waiting','running')`, [runId]);
    pushRun(row);
  }
  return row;
}
