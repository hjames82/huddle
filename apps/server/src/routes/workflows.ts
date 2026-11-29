import type { FastifyInstance } from 'fastify';
import {
  allSteps,
  canCreateWorkflows,
  definitionProblems,
  describeTrigger,
  emptyDefinition,
  isValidTimeZone,
  TRIGGER_INFO,
  WORKFLOW_LIMITS,
  WORKFLOW_TEMPLATES,
  type AdminWorkflowRow,
  type WorkflowDefinition,
  type WorkflowRunDetail,
  type WorkflowShortcut,
  type WorkflowStartResult,
} from '@huddle/shared';
import { one, q, tx } from '../db';
import { config } from '../config';
import { audit } from '../lib/audit';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { loadChannel, requireAdmin, type Tenant } from '../lib/tenant';
import { hashSecret, newSecret, secretHint } from '../lib/apps/crypto';
import { registerInternalActionHandler } from '../lib/apps/interact';
import { DefinitionSchema } from '../lib/workflows/schema';
import { absorbSecrets } from '../lib/workflows/secrets';
import { canView, loadWorkflow, toDetail, toSummaries, WF_SELECT } from '../lib/workflows/model';
import { botJoin, workflowBot } from '../lib/workflows/bot';
import { cancelRun, claimRun, processRun, RateLimited, retryRun, RUN_SELECT, setWorkflowApp, startRun, toRunInfo } from '../lib/workflows/engine';
import { checkWebhookBody, installWorkflowTriggers, scheduleNext } from '../lib/workflows/triggers';
import { formRequestFor, handleWorkflowAction, pendingForms, submitForm } from '../lib/workflows/interactions';
import { publisherChannel } from '../lib/workflows/steps';

/**
 * Workflow Builder routes (see docs/workflows.md).
 *   /api/w/:wid/workflows…        build, publish, run, history, forms, shortcuts
 *   /api/w/:wid/admin/workflows   Admin → Workflows
 *   /api/workflows/hooks/:token   incoming webhook trigger (public, secret URL)
 */

const UUID = /^[0-9a-f-]{36}$/;
const IconEmoji = z.string().trim().min(1).max(16).refine((v) => !/[<>&"']/.test(v), 'invalid emoji');
const idOf = (req: any, k = 'id') => String((req.params as Record<string, string>)[k]);
const webhookUrl = (token: string) => `${config.apiPublicUrl}/api/workflows/hooks/${token}`;

function init(app: FastifyInstance) {
  setWorkflowApp(app);
  installWorkflowTriggers();
  registerInternalActionHandler(handleWorkflowAction);
}

/** Literal channel ids a definition posts to or listens in (templates are checked when the run gets there). */
function literalChannels(def: WorkflowDefinition): { id: string; post: boolean }[] {
  const out: { id: string; post: boolean }[] = [];
  if (def.trigger.channelId) out.push({ id: def.trigger.channelId, post: false });
  for (const s of allSteps(def.steps)) {
    const add = (v: string | undefined, post = true) => v && UUID.test(v.trim()) && out.push({ id: v.trim(), post });
    if (s.type === 'send_message' || s.type === 'action_item') add(s.channelId);
    if (s.type === 'form') (add(s.channelId), add(s.postChannelId));
    if (s.type === 'add_to_channel' || s.type === 'set_topic') add(s.channelId, false);
  }
  return out;
}

/** The publisher must be able to do what the workflow does in channels it names. */
async function checkPublisherChannels(t: Tenant, def: WorkflowDefinition) {
  for (const c of literalChannels(def)) {
    try {
      await publisherChannel(t, c.id, { post: c.post });
    } catch (e) {
      const name = (await one(`SELECT name FROM channels WHERE id=$1 AND workspace_id=$2`, [c.id, t.workspace.id]))?.name;
      throw forbidden(`${(e as Error).message}${name ? ` (#${name})` : ''}`);
    }
  }
}

async function runResult(t: Tenant, runId: string): Promise<WorkflowStartResult> {
  const row = await one(`${RUN_SELECT} WHERE r.id=$1`, [runId]);
  let form = null;
  if (row?.status === 'waiting' && row.waiting?.kind === 'form' && row.waiting.userId === t.userId) form = (await formRequestFor(t, runId, row.waiting.stepId)).request;
  return { run: toRunInfo(row), form };
}

/** Start a run and process it right away for the person waiting on it. */
async function startInline(t: Tenant, opts: Parameters<typeof startRun>[0]): Promise<WorkflowStartResult> {
  let row;
  try {
    row = await startRun({ ...opts, inline: true });
  } catch (e) {
    if (e instanceof RateLimited) throw new HttpError(429, 'rate_limited', e.message);
    throw e;
  }
  const claimed = await claimRun(row.id);
  if (claimed) await processRun(claimed, { inlineUserId: t.userId });
  return runResult(t, row.id);
}

async function setSchedule(id: string, def: WorkflowDefinition | null, tz: string, active: boolean) {
  const next = active ? scheduleNext(def, tz) : null;
  await q(`UPDATE workflows SET next_run_at=$2 WHERE id=$1`, [id, next]);
}

// =================================================================== /api/w/:wid

export async function workflowTenantRoutes(app: FastifyInstance) {
  init(app);

  app.get('/workflows', async (req) => {
    const t = req.tenant;
    const { view } = parse(z.object({ view: z.enum(['mine', 'shared', 'workspace', 'all']).default('all') }), req.query);
    let rows: any[];
    if (view === 'workspace') {
      // Published shortcuts you can use (in channels you can see).
      rows = await q(
        `${WF_SELECT} WHERE w.workspace_id=$1 AND w.published IS NOT NULL AND w.enabled AND w.admin_disabled_at IS NULL
           AND EXISTS (SELECT 1 FROM workflow_channels x JOIN channels c ON c.id=x.channel_id
                       WHERE x.workflow_id=w.id AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2) OR (c.kind='public' AND $3 <> 'guest')))
         ORDER BY lower(w.name)`,
        [t.workspace.id, t.userId, t.role],
      );
    } else {
      rows = await q(
        `${WF_SELECT} WHERE w.workspace_id=$1 AND (
           ($2 IN ('mine','all') AND w.owner_id=$3) OR
           ($2 IN ('shared','all') AND EXISTS (SELECT 1 FROM workflow_collaborators c WHERE c.workflow_id=w.id AND c.user_id=$3)))
         ORDER BY w.updated_at DESC`,
        [t.workspace.id, view, t.userId],
      );
    }
    return { workflows: await toSummaries(t, rows), canCreate: canCreateWorkflows(t.role, t.settings) };
  });

  app.post('/workflows', async (req) => {
    const t = req.tenant;
    if (!canCreateWorkflows(t.role, t.settings)) throw forbidden(t.role === 'guest' ? 'Guests can’t build workflows' : 'Only admins can build workflows in this workspace');
    const b = parse(
      z
        .object({
          name: z.string().trim().min(1).max(80),
          description: z.string().trim().max(500).default(''),
          iconEmoji: IconEmoji.nullable().optional(),
          templateId: z.string().max(40).optional(),
          definition: z.unknown().optional(),
        })
        .strict(),
      req.body,
    );
    const count = await one(`SELECT count(*)::int AS n FROM workflows WHERE workspace_id=$1`, [t.workspace.id]);
    if (count.n >= WORKFLOW_LIMITS.workflowsPerWorkspace) throw badRequest('This workspace has too many workflows');
    const tpl = b.templateId ? WORKFLOW_TEMPLATES.find((x) => x.id === b.templateId) : null;
    if (b.templateId && !tpl) throw badRequest('Unknown template');
    const def = parse(DefinitionSchema, b.definition ?? tpl?.definition ?? emptyDefinition());
    const row = await tx(async (c) => {
      const r = await one(
        `INSERT INTO workflows (workspace_id, name, description, icon_emoji, owner_id, draft) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [t.workspace.id, b.name, b.description, b.iconEmoji ?? tpl?.emoji ?? '⚡', t.userId, JSON.stringify({ trigger: {}, steps: [] })],
        c,
      );
      const clean = await absorbSecrets(c, r.id, def);
      await q(`UPDATE workflows SET draft=$2 WHERE id=$1`, [r.id, JSON.stringify(clean)], c);
      await audit(t.workspace.id, t.userId, 'workflow.created', { type: 'workflow', id: r.id }, { name: b.name, template: tpl?.id ?? null }, c);
      return r;
    });
    return { workflow: await toDetail(t, await loadWorkflow(t, row.id)) };
  });

  app.get('/workflows/:id', async (req) => {
    const t = req.tenant;
    return { workflow: await toDetail(t, await loadWorkflow(t, idOf(req))) };
  });

  app.patch('/workflows/:id', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    const b = parse(
      z.object({ name: z.string().trim().min(1).max(80), description: z.string().trim().max(500), iconEmoji: IconEmoji.nullable(), draft: z.unknown() }).partial().strict(),
      req.body,
    );
    let draft: WorkflowDefinition | null = null;
    if (b.draft !== undefined) draft = parse(DefinitionSchema, b.draft);
    await tx(async (c) => {
      if (draft) draft = await absorbSecrets(c, r.id, draft, r.published);
      await q(
        `UPDATE workflows SET name=COALESCE($2,name), description=COALESCE($3,description), icon_emoji=CASE WHEN $4::boolean THEN $5 ELSE icon_emoji END,
           draft=COALESCE($6, draft), draft_updated_at=CASE WHEN $6::jsonb IS NULL THEN draft_updated_at ELSE now() END, updated_at=now()
         WHERE id=$1`,
        [r.id, b.name ?? null, b.description ?? null, b.iconEmoji !== undefined, b.iconEmoji ?? null, draft ? JSON.stringify(draft) : null],
        c,
      );
    });
    return { workflow: await toDetail(t, await loadWorkflow(t, r.id)) };
  });

  app.delete('/workflows/:id', async (req, reply) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    if (r.owner_id !== t.userId && t.role !== 'owner' && t.role !== 'admin') throw forbidden('Only the owner or an admin can delete a workflow');
    await q(`DELETE FROM workflows WHERE id=$1`, [r.id]);
    await audit(t.workspace.id, t.userId, 'workflow.deleted', { type: 'workflow', id: r.id }, { name: r.name });
    reply.code(204);
  });

  /** Problems that stop the draft from being published (also shown live in the builder). */
  app.get('/workflows/:id/problems', async (req) => {
    const r = await loadWorkflow(req.tenant, idOf(req), 'edit');
    return { problems: definitionProblems(r.draft) };
  });

  app.post('/workflows/:id/publish', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    const def: WorkflowDefinition = r.draft;
    const problems = definitionProblems(def);
    if (problems.length) throw badRequest(problems[0].message, 'not_ready');
    await checkPublisherChannels(t, def);
    if (def.trigger.type === 'schedule' && def.trigger.schedule?.timezone && !isValidTimeZone(def.trigger.schedule.timezone)) throw badRequest('Unknown time zone');
    let webhook: string | null = null;
    const version = r.published_version + 1;
    await tx(async (c) => {
      await q(
        `UPDATE workflows SET published=$2, published_version=$3, published_by=$4, published_at=now(), updated_at=now() WHERE id=$1`,
        [r.id, JSON.stringify(def), version, t.userId],
        c,
      );
      await q(`INSERT INTO workflow_versions (workflow_id, version, definition, published_by) VALUES ($1,$2,$3,$4)`, [r.id, version, JSON.stringify(def), t.userId], c);
      if (def.trigger.type === 'webhook' && !r.webhook_token_hash) {
        webhook = newSecret('hdwf_');
        await q(`UPDATE workflows SET webhook_token_hash=$2, webhook_token_hint=$3 WHERE id=$1`, [r.id, hashSecret(webhook), secretHint(webhook)], c);
      }
      // A channel trigger adds the workflow to its channel.
      if (def.trigger.channelId)
        await q(`INSERT INTO workflow_channels (workflow_id, channel_id, workspace_id, added_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [r.id, def.trigger.channelId, t.workspace.id, t.userId], c);
      await audit(t.workspace.id, t.userId, 'workflow.published', { type: 'workflow', id: r.id }, { name: r.name, version, trigger: def.trigger.type }, c);
    });
    if (def.trigger.channelId) await botJoin(await workflowBot(t.workspace.id), t.workspace.id, def.trigger.channelId);
    await setSchedule(r.id, def, t.settings.workflowsTimezone, r.enabled && !r.admin_disabled_at);
    return { workflow: await toDetail(t, await loadWorkflow(t, r.id)), webhookUrl: webhook ? webhookUrl(webhook) : null };
  });

  app.post('/workflows/:id/enabled', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    const { enabled } = parse(z.object({ enabled: z.boolean() }).strict(), req.body);
    if (enabled && r.admin_disabled_at) throw forbidden('An admin turned this workflow off');
    await q(`UPDATE workflows SET enabled=$2, updated_at=now() WHERE id=$1`, [r.id, enabled]);
    await setSchedule(r.id, r.published, t.settings.workflowsTimezone, enabled && !r.admin_disabled_at);
    await audit(t.workspace.id, t.userId, enabled ? 'workflow.enabled' : 'workflow.disabled', { type: 'workflow', id: r.id }, { name: r.name });
    return { workflow: await toDetail(t, await loadWorkflow(t, r.id)) };
  });

  app.post('/workflows/:id/webhook', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    const token = newSecret('hdwf_');
    await q(`UPDATE workflows SET webhook_token_hash=$2, webhook_token_hint=$3, updated_at=now() WHERE id=$1`, [r.id, hashSecret(token), secretHint(token)]);
    await audit(t.workspace.id, t.userId, 'workflow.webhook_regenerated', { type: 'workflow', id: r.id }, { name: r.name });
    return { webhookUrl: webhookUrl(token), hint: secretHint(token) };
  });

  app.put('/workflows/:id/collaborators', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    if (r.owner_id !== t.userId && t.role !== 'owner' && t.role !== 'admin') throw forbidden('Only the owner or an admin can change collaborators');
    const { userIds } = parse(z.object({ userIds: z.array(z.string().uuid()).max(50) }).strict(), req.body);
    const valid = await q(
      `SELECT wm.user_id FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1 AND wm.user_id = ANY($2) AND wm.deactivated_at IS NULL AND wm.role <> 'guest' AND NOT u.is_bot`,
      [t.workspace.id, userIds],
    );
    if (valid.length !== new Set(userIds).size) throw badRequest('Collaborators must be members (not guests) of this workspace');
    await tx(async (c) => {
      await q(`DELETE FROM workflow_collaborators WHERE workflow_id=$1`, [r.id], c);
      for (const v of valid) if (v.user_id !== r.owner_id) await q(`INSERT INTO workflow_collaborators (workflow_id, user_id, added_by) VALUES ($1,$2,$3)`, [r.id, v.user_id, t.userId], c);
    });
    await audit(t.workspace.id, t.userId, 'workflow.collaborators_changed', { type: 'workflow', id: r.id }, { userIds });
    return { workflow: await toDetail(t, await loadWorkflow(t, r.id)) };
  });

  // ---------------------------------------------------------------- channels a workflow is added to
  app.post('/workflows/:id/channels', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }).strict(), req.body);
    const ch = await publisherChannel(t, channelId, { post: false }).catch((e) => {
      throw forbidden(e.message);
    });
    if (!ch.isMember) throw forbidden('Join the channel first');
    await q(`INSERT INTO workflow_channels (workflow_id, channel_id, workspace_id, added_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [r.id, ch.id, t.workspace.id, t.userId]);
    await botJoin(await workflowBot(t.workspace.id), t.workspace.id, ch.id);
    await audit(t.workspace.id, t.userId, 'workflow.channel_added', { type: 'workflow', id: r.id }, { channelId: ch.id });
    return { workflow: await toDetail(t, await loadWorkflow(t, r.id)) };
  });

  app.delete('/workflows/:id/channels/:cid', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    await q(`DELETE FROM workflow_channels WHERE workflow_id=$1 AND channel_id=$2`, [r.id, idOf(req, 'cid')]);
    return { workflow: await toDetail(t, await loadWorkflow(t, r.id)) };
  });

  // ---------------------------------------------------------------- running
  /** Shortcuts available in a channel (the ⚡ Workflows menu). */
  app.get('/workflows/shortcuts', async (req) => {
    const t = req.tenant;
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.query);
    await loadChannel(t, channelId);
    const rows = await q(
      `SELECT w.id, w.name, w.icon_emoji, w.description, w.published FROM workflows w JOIN workflow_channels x ON x.workflow_id=w.id AND x.channel_id=$2
       WHERE w.workspace_id=$1 AND w.published IS NOT NULL AND w.enabled AND w.admin_disabled_at IS NULL AND w.published->'trigger'->>'type'='shortcut'
         AND (w.published->'trigger'->>'channelId' IS NULL OR w.published->'trigger'->>'channelId' = $2::text)
       ORDER BY lower(w.name)`,
      [t.workspace.id, channelId],
    );
    const shortcuts: WorkflowShortcut[] = rows.map((r) => ({ id: r.id, name: r.name, label: r.published.trigger.label?.trim() || r.name, iconEmoji: r.icon_emoji, description: r.description }));
    return { shortcuts };
  });

  app.post('/workflows/:id/run', async (req) => {
    const t = req.tenant;
    const id = idOf(req);
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }).strict(), req.body);
    const { channel } = await loadChannel(t, channelId);
    if (!UUID.test(id)) throw notFound('Workflow not found');
    const w = await one(
      `SELECT w.* FROM workflows w JOIN workflow_channels x ON x.workflow_id=w.id AND x.channel_id=$3 WHERE w.id=$1 AND w.workspace_id=$2
         AND w.published IS NOT NULL AND w.enabled AND w.admin_disabled_at IS NULL`,
      [id, t.workspace.id, channel.id],
    );
    const def: WorkflowDefinition | null = w?.published ?? null;
    if (!w || !def || def.trigger.type !== 'shortcut' || (def.trigger.channelId && def.trigger.channelId !== channel.id)) throw notFound('That workflow isn’t available here');
    return startInline(t, {
      workflow: w,
      definition: def,
      version: w.published_version,
      actorId: w.published_by,
      triggerType: 'shortcut',
      trigger: { user: t.userId, channel: channel.id },
      triggeredBy: t.userId,
    });
  });

  /** Test run: the draft, as you, with sample trigger values. */
  app.post('/workflows/:id/test', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req), 'edit');
    const b = parse(z.object({ channelId: z.string().uuid().optional(), sample: z.record(z.unknown()).default({}) }).strict(), req.body);
    const def: WorkflowDefinition = r.draft;
    const problems = definitionProblems(def);
    if (problems.length) throw badRequest(problems[0].message, 'not_ready');
    const channel = b.channelId ?? def.trigger.channelId ?? null;
    if (channel) await loadChannel(t, channel);
    if (TRIGGER_INFO[def.trigger.type].inChannel && !channel) throw badRequest('Choose a channel to test in');
    let trigger: Record<string, unknown> = { user: t.userId, channel, inviter: null };
    if (def.trigger.type === 'webhook') {
      const c = await checkWebhookBody(t.workspace.id, def.trigger.variables ?? [], b.sample);
      if (!c.ok) throw badRequest(c.errors[0], 'invalid_payload');
      trigger = c.values;
    } else if (def.trigger.type === 'schedule') {
      trigger = { date: new Date().toISOString().slice(0, 10), time: new Date().toISOString() };
    } else trigger = { ...trigger, ...Object.fromEntries(Object.entries(b.sample).filter(([k]) => ['text', 'emoji', 'message', 'messageText'].includes(k))) };
    return startInline(t, { workflow: r, definition: def, version: r.published_version, actorId: t.userId, triggerType: def.trigger.type, trigger, triggeredBy: t.userId, test: true });
  });

  // ---------------------------------------------------------------- run history
  app.get('/workflows/:id/runs', async (req) => {
    const t = req.tenant;
    const r = await loadWorkflow(t, idOf(req));
    const { limit, before } = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), before: z.string().datetime({ offset: true }).optional() }), req.query);
    const rows = await q(`${RUN_SELECT} WHERE r.workflow_id=$1 AND ($2::timestamptz IS NULL OR r.created_at < $2) ORDER BY r.created_at DESC LIMIT $3`, [r.id, before ?? null, limit]);
    return { runs: rows.map(toRunInfo) };
  });

  const loadRunFor = async (t: Tenant, rid: string) => {
    if (!UUID.test(rid)) throw notFound('Run not found');
    const run = await one(`${RUN_SELECT} WHERE r.id=$1 AND r.workspace_id=$2`, [rid, t.workspace.id]);
    if (!run) throw notFound('Run not found');
    const w = await one(`${WF_SELECT} WHERE w.id=$1`, [run.workflow_id]);
    if (!w || !canView(t, w)) throw notFound('Run not found');
    return { run, w };
  };

  app.get('/workflows/runs/:rid', async (req) => {
    const t = req.tenant;
    const { run } = await loadRunFor(t, idOf(req, 'rid'));
    const steps = await q(`SELECT * FROM workflow_run_steps WHERE run_id=$1 ORDER BY started_at`, [run.id]);
    const detail: WorkflowRunDetail = {
      ...toRunInfo(run),
      trigger: run.trigger_data,
      definition: run.definition,
      steps: steps.map((s) => ({
        stepId: s.step_id,
        type: s.step_type,
        status: s.status,
        attempts: s.attempts,
        output: s.output,
        error: s.error,
        startedAt: s.started_at,
        finishedAt: s.finished_at,
        durationMs: s.duration_ms,
      })),
    };
    return { run: detail };
  });

  app.post('/workflows/runs/:rid/retry', async (req) => {
    const t = req.tenant;
    const { run, w } = await loadRunFor(t, idOf(req, 'rid'));
    if (!(await loadWorkflow(t, w.id, 'edit').catch(() => null))) throw forbidden();
    const row = await retryRun(run.id);
    if (!row) throw badRequest('Only failed runs can be retried');
    return { run: toRunInfo(row) };
  });

  app.post('/workflows/runs/:rid/cancel', async (req) => {
    const t = req.tenant;
    const { run, w } = await loadRunFor(t, idOf(req, 'rid'));
    if (!(await loadWorkflow(t, w.id, 'edit').catch(() => null)) && t.role !== 'admin' && t.role !== 'owner') throw forbidden();
    const row = await cancelRun(run.id);
    if (!row) throw badRequest('This run has already finished');
    return { run: toRunInfo(row) };
  });

  // ---------------------------------------------------------------- forms
  app.get('/workflows/forms', async (req) => ({ forms: await pendingForms(req.tenant) }));

  app.get('/workflows/forms/:rid/:sid', async (req) => ({ form: (await formRequestFor(req.tenant, idOf(req, 'rid'), idOf(req, 'sid'))).request }));

  app.post('/workflows/forms/:rid/:sid', async (req) => {
    const t = req.tenant;
    const { values } = parse(z.object({ values: z.record(z.unknown()) }).strict(), req.body);
    const rid = idOf(req, 'rid');
    await submitForm(t, rid, idOf(req, 'sid'), values);
    // The run may have moved on (and be waiting on the same person again: show the next form).
    const row = await one(`${RUN_SELECT} WHERE r.id=$1`, [rid]);
    let next = null;
    if (row?.status === 'queued') {
      const claimed = await claimRun(rid);
      if (claimed) await processRun(claimed, { inlineUserId: t.userId });
      next = (await runResult(t, rid)).form;
    }
    return { ok: true, next };
  });

  // ---------------------------------------------------------------- Admin → Workflows
  app.get('/admin/workflows', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const rows = await q(
      `${WF_SELECT.replace('FROM workflows w', `, (SELECT count(*)::int FROM workflow_runs x WHERE x.workflow_id=w.id AND NOT x.is_test AND x.created_at > now() - interval '7 days') AS runs7d,
         (SELECT count(*)::int FROM workflow_runs x WHERE x.workflow_id=w.id AND NOT x.is_test AND x.status='failed' AND x.created_at > now() - interval '7 days') AS failures7d
       FROM workflows w`)} WHERE w.workspace_id=$1 ORDER BY lower(w.name)`,
      [t.workspace.id],
    );
    const names = new Map((await q(`SELECT id, name FROM channels WHERE workspace_id=$1 AND kind IN ('public','private')`, [t.workspace.id])).map((c) => [c.id, c.name]));
    const out: AdminWorkflowRow[] = rows.map((r) => {
      const def: WorkflowDefinition = r.published ?? r.draft;
      return {
        id: r.id,
        name: r.name,
        iconEmoji: r.icon_emoji,
        ownerId: r.owner_id,
        ownerName: r.owner_name,
        triggerType: def.trigger.type,
        triggerSummary: describeTrigger(def.trigger, { channelName: (id) => names.get(id), timezone: t.settings.workflowsTimezone }),
        published: !!r.published,
        enabled: r.enabled,
        adminDisabled: !!r.admin_disabled_at,
        lastRunAt: r.last_run?.created_at ?? null,
        lastRunStatus: r.last_run?.status ?? null,
        runs7d: r.runs7d,
        failures7d: r.failures7d,
        createdAt: r.created_at,
      };
    });
    return { workflows: out };
  });

  app.patch('/admin/workflows/:id', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const id = idOf(req);
    if (!UUID.test(id)) throw notFound('Workflow not found');
    const { disabled } = parse(z.object({ disabled: z.boolean() }).strict(), req.body);
    const r = await one(
      `UPDATE workflows SET admin_disabled_at=CASE WHEN $3 THEN now() END, admin_disabled_by=CASE WHEN $3 THEN $4::uuid END, updated_at=now()
       WHERE id=$1 AND workspace_id=$2 RETURNING *`,
      [id, t.workspace.id, disabled, t.userId],
    );
    if (!r) throw notFound('Workflow not found');
    await setSchedule(r.id, r.published, t.settings.workflowsTimezone, !disabled && r.enabled);
    if (disabled) await q(`UPDATE workflow_runs SET status='cancelled', error='An admin turned the workflow off', waiting=NULL, resume_at=NULL, finished_at=now() WHERE workflow_id=$1 AND status IN ('queued','waiting') AND NOT is_test`, [r.id]);
    await audit(t.workspace.id, t.userId, disabled ? 'workflow.admin_disabled' : 'workflow.admin_enabled', { type: 'workflow', id: r.id }, { name: r.name });
    return { ok: true };
  });
}

// =================================================================== /api (public)

export async function workflowPublicRoutes(app: FastifyInstance) {
  /** Incoming webhook trigger: POST JSON with the declared variables. */
  app.post('/workflows/hooks/:token', async (req, reply) => {
    const token = idOf(req, 'token');
    if (!/^hdwf_[A-Za-z0-9_-]{30,64}$/.test(token)) return reply.code(404).send({ ok: false, error: 'not_found' });
    const w = await one(
      `SELECT w.*, ws.suspended_at FROM workflows w JOIN workspaces ws ON ws.id=w.workspace_id
       WHERE w.webhook_token_hash=$1 AND w.published IS NOT NULL AND w.enabled AND w.admin_disabled_at IS NULL`,
      [hashSecret(token)],
    );
    const def: WorkflowDefinition | null = w?.published ?? null;
    if (!w || w.suspended_at || !def || def.trigger.type !== 'webhook') return reply.code(404).send({ ok: false, error: 'not_found', message: 'No active workflow at this URL' });
    const check = await checkWebhookBody(w.workspace_id, def.trigger.variables ?? [], req.body);
    if (!check.ok) return reply.code(400).send({ ok: false, error: 'invalid_payload', message: check.errors.join('; '), errors: check.errors });
    const key = String(req.headers['idempotency-key'] ?? '').slice(0, 200) || null;
    try {
      const run = await startRun({
        workflow: w,
        definition: def,
        version: w.published_version,
        actorId: w.published_by,
        triggerType: 'webhook',
        trigger: check.values,
        triggeredBy: null,
        dedupeKey: key ? `webhook:${key}` : null,
      });
      return reply.code(202).send({ ok: true, runId: run?.id ?? null, duplicate: !run });
    } catch (e) {
      if (e instanceof RateLimited) return reply.code(429).header('Retry-After', '60').send({ ok: false, error: 'rate_limited', message: e.message });
      throw e;
    }
  });
}

