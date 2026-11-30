import type { FastifyInstance } from 'fastify';
import {
  findStep,
  formatFormResponses,
  validateFormValues,
  variableTypes,
  type FormStep,
  type MessageBlock,
  type WorkflowFormRequest,
} from '@huddle/shared';
import { one, q } from '../../db';
import { badRequest, forbidden, HttpError, notFound } from '../errors';
import { loadChannel, type Tenant } from '../tenant';
import { asBot, botJoin, tenantFor, workflowBot } from './bot';
import { resumeWaitingStep, workflowApp, type ExecContext } from './engine';
import { postAsWorkflow, publisherChannel, raw } from './steps';

/**
 * People answering workflows: filling in forms and deciding approvals. Both come in through the
 * buttons on workflow messages (blocks → /apps/actions → handleWorkflowAction) or the Workflows
 * screens (pending forms).
 */

const UUID = /^[0-9a-f-]{36}$/;

async function loadRun(t: Tenant, runId: string) {
  if (!UUID.test(runId)) throw notFound('This form is no longer available');
  const r = await one(`SELECT r.*, w.name AS wf_name, w.icon_emoji AS wf_emoji FROM workflow_runs r JOIN workflows w ON w.id=r.workflow_id WHERE r.id=$1 AND r.workspace_id=$2`, [runId, t.workspace.id]);
  if (!r) throw notFound('This form is no longer available');
  return r;
}

async function formMessageChannel(runId: string, stepId: string) {
  return one(`SELECT m.channel_id, m.id FROM workflow_messages wm JOIN messages m ON m.id=wm.message_id WHERE wm.run_id=$1 AND wm.step_id=$2 AND wm.kind='form'`, [runId, stepId]);
}

/** The form this person may fill in now, or an error saying why not. */
export async function formRequestFor(t: Tenant, runId: string, stepId: string): Promise<{ request: WorkflowFormRequest; step: FormStep; run: any }> {
  const r = await loadRun(t, runId);
  const step = findStep(r.definition.steps, stepId);
  if (!step || step.type !== 'form') throw notFound('This form is no longer available');
  let previous: Record<string, unknown> | null = null;
  if (step.audience === 'person') {
    if (r.status !== 'waiting' || r.waiting?.kind !== 'form' || r.waiting?.stepId !== stepId) throw new HttpError(409, 'form_closed', 'This form was already submitted or has closed');
    if (r.waiting.userId !== t.userId) throw forbidden('This form is for someone else');
  } else {
    if (r.status === 'cancelled') throw new HttpError(409, 'form_closed', 'This form has closed');
    const m = await formMessageChannel(runId, stepId);
    if (!m) throw notFound('This form is no longer available');
    try {
      const { channel } = await loadChannel(t, m.channel_id);
      if (!channel.isMember) throw forbidden('Join the channel to answer');
    } catch (e) {
      if (e instanceof HttpError && e.status === 403) throw e;
      throw notFound('This form is no longer available');
    }
    previous = (await one(`SELECT "values" FROM workflow_form_responses WHERE run_id=$1 AND step_id=$2 AND user_id=$3`, [runId, stepId, t.userId]))?.values ?? null;
  }
  return {
    run: r,
    step,
    request: {
      runId,
      stepId,
      workflowId: r.workflow_id,
      workflowName: r.wf_name,
      workflowEmoji: r.wf_emoji,
      title: step.title,
      fields: step.fields,
      submitLabel: step.submitLabel?.trim() || 'Submit',
      previous,
      createdAt: r.created_at,
    },
  };
}

/** Forms waiting on this person (person forms only). */
export async function pendingForms(t: Tenant): Promise<WorkflowFormRequest[]> {
  const rows = await q(
    `SELECT r.id, r.waiting->>'stepId' AS step_id FROM workflow_runs r
     WHERE r.workspace_id=$1 AND r.status='waiting' AND r.waiting->>'kind'='form' AND r.waiting->>'userId'=$2 ORDER BY r.created_at DESC LIMIT 50`,
    [t.workspace.id, t.userId],
  );
  const out: WorkflowFormRequest[] = [];
  for (const r of rows) {
    try {
      out.push((await formRequestFor(t, r.id, r.step_id)).request);
    } catch {
      /* closed meanwhile */
    }
  }
  return out;
}

/** A minimal execution context for posting as the workflow outside the runner. */
async function postingContext(app: FastifyInstance, run: any): Promise<ExecContext | null> {
  const wf = await one(`SELECT id, workspace_id, name, icon_emoji FROM workflows WHERE id=$1`, [run.workflow_id]);
  const publisher = await tenantFor(run.workspace_id, run.actor_id);
  if (!wf || !publisher) return null;
  const bot = await workflowBot(run.workspace_id);
  return { app, run, def: run.definition, ctx: run.context, types: variableTypes(run.definition), workflow: wf, publisher, bot, inlineUserId: null, attempts: 1 };
}

export async function submitForm(t: Tenant, runId: string, stepId: string, input: Record<string, unknown>) {
  const { run, step } = await formRequestFor(t, runId, stepId);
  const v = validateFormValues(step.fields, input);
  // People and channels must be real (and channels visible to the person answering).
  for (const f of step.fields) {
    const val = v.values[f.id];
    if (typeof val !== 'string' || v.errors[f.id]) continue;
    if (f.type === 'user') {
      const ok = await one(`SELECT 1 FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND NOT u.is_bot`, [t.workspace.id, val]);
      if (!ok) v.errors[f.id] = 'Pick a person in this workspace';
    }
    if (f.type === 'channel') {
      try {
        const { channel } = await loadChannel(t, val);
        if (channel.kind === 'dm' || channel.kind === 'group_dm') v.errors[f.id] = 'Pick a channel';
      } catch {
        v.errors[f.id] = 'Pick a channel you can see';
      }
    }
  }
  const bad = step.fields.find((f) => v.errors[f.id]);
  if (bad) throw badRequest(`${bad.label}: ${v.errors[bad.id]}`, 'invalid_form');

  const app = workflowApp();
  const answers = { ...v.values, submitter: t.userId };
  const summary = `<@${t.userId}> filled in *${step.title}*\n${formatFormResponses(step.fields, v.values)}`;
  const x = await postingContext(app, run);

  if (step.audience === 'person') {
    // Post first (the run may continue in another instance as soon as it's resumed).
    if (x && step.postResponses === 'channel' && step.postChannelId) {
      try {
        const ch = await publisherChannel(x.publisher, raw(x, step.postChannelId));
        await botJoin(x.bot, run.workspace_id, ch.id);
        await postAsWorkflow(x, stepId, ch.id, summary, { kind: 'response' });
      } catch (e) {
        console.error('[workflows] posting form responses failed', (e as Error).message);
      }
    }
    if (!(await resumeWaitingStep(runId, stepId, answers))) throw new HttpError(409, 'form_closed', 'This form was already submitted');
    // Tidy the DM prompt: no button once answered.
    const prompt = await one(`SELECT message_id FROM workflow_messages WHERE run_id=$1 AND step_id=$2 AND kind='form'`, [runId, stepId]);
    if (prompt && x) await asBot(app, x.bot, run.workspace_id, 'PATCH', `/messages/${prompt.message_id}`, { body: `✅ You filled in *${step.title}*.`, blocks: [] }).catch(() => {});
    return { ok: true };
  }

  // Channel form: store (or update) this person's answer and post it.
  const prev = await one(`SELECT message_id FROM workflow_form_responses WHERE run_id=$1 AND step_id=$2 AND user_id=$3`, [runId, stepId, t.userId]);
  let messageId: string | null = prev?.message_id ?? null;
  if (x && step.postResponses !== 'none') {
    try {
      if (messageId) {
        await asBot(app, x.bot, run.workspace_id, 'PATCH', `/messages/${messageId}`, { body: summary });
      } else {
        const m = await formMessageChannel(runId, stepId);
        const target = step.postResponses === 'channel' && step.postChannelId ? (await publisherChannel(x.publisher, raw(x, step.postChannelId))).id : m!.channel_id;
        await botJoin(x.bot, run.workspace_id, target);
        messageId = await postAsWorkflow(x, stepId, target, summary, { kind: `response:${t.userId}`, parentId: step.postResponses === 'thread' ? m!.id : null, onBehalfOf: t.userId });
      }
    } catch (e) {
      console.error('[workflows] posting form responses failed', (e as Error).message);
    }
  }
  await q(
    `INSERT INTO workflow_form_responses (run_id, step_id, user_id, workspace_id, "values", message_id) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (run_id, step_id, user_id) DO UPDATE SET "values"=EXCLUDED."values", message_id=COALESCE(workflow_form_responses.message_id, EXCLUDED.message_id), updated_at=now()`,
    [runId, stepId, t.userId, t.workspace.id, JSON.stringify(v.values), messageId],
  );
  return { ok: true };
}

/** Approve / Deny. Only the approver may decide, once. */
export async function decideApproval(t: Tenant, runId: string, stepId: string, decision: 'approved' | 'denied') {
  const r = await loadRun(t, runId);
  if (r.status !== 'waiting' || r.waiting?.kind !== 'approval' || r.waiting?.stepId !== stepId) throw new HttpError(409, 'decided', 'This request was already decided');
  if (r.waiting.userId !== t.userId) throw forbidden('Only the approver can decide');
  const ok = await resumeWaitingStep(runId, stepId, { decision, decidedBy: t.userId, message: r.waiting.messageId ?? null }, decision === 'approved' ? 'then' : 'else');
  if (!ok) throw new HttpError(409, 'decided', 'This request was already decided');
  const app = workflowApp();
  const bot = await workflowBot(r.workspace_id);
  if (r.waiting.messageId) {
    const msg = await one(`SELECT body, blocks FROM messages WHERE id=$1`, [r.waiting.messageId]);
    const first = (msg?.blocks ?? []).find((b: MessageBlock) => b.type === 'section') as MessageBlock | undefined;
    const label = decision === 'approved' ? `✅ Approved by <@${t.userId}>` : `❌ Denied by <@${t.userId}>`;
    const blocks: MessageBlock[] = [...(first ? [first] : []), { type: 'context', elements: [{ type: 'mrkdwn', text: label }] }];
    await asBot(app, bot, r.workspace_id, 'PATCH', `/messages/${r.waiting.messageId}`, { body: `${msg?.body ?? ''}\n${label}`.trim(), blocks }).catch(() => {});
  }
  return { ok: true };
}

/** Clicks on workflow buttons (registered with the apps interaction handler). */
export async function handleWorkflowAction(t: Tenant, a: { appId: string; actionId: string; value: string | null }) {
  const bot = await one(`SELECT 1 FROM apps WHERE id=$1 AND workspace_id=$2 AND system_kind='workflows'`, [a.appId, t.workspace.id]);
  if (!bot) return null; // not ours
  const [runId, stepId] = String(a.value ?? '').split(':');
  try {
    if (a.actionId === 'wf_form') return { ok: true, workflowForm: (await formRequestFor(t, runId, stepId ?? '')).request };
    if (a.actionId === 'wf_approve' || a.actionId === 'wf_deny') return decideApproval(t, runId, stepId ?? '', a.actionId === 'wf_approve' ? 'approved' : 'denied');
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, error: e.message };
    throw e;
  }
  return { ok: false, error: 'Unknown action' };
}
