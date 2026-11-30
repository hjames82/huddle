import {
  canPostInChannel,
  evaluateCondition,
  httpRetryDelayMs,
  renderTemplate,
  WORKFLOW_LIMITS,
  type DelayUnit,
  type ListColumn,
  type MessageBlock,
  type WorkflowStep,
} from '@huddle/shared';
import { one, q } from '../../db';
import { HttpError } from '../errors';
import { loadChannel, loadMessage, type Tenant } from '../tenant';
import { createReminder } from '../reminders';
import { asBot, botDmWith, botJoin } from './bot';
import type { ExecContext } from './engine';
import { HttpStepError, workflowRequest } from './http';
import { openHeaderSecret } from './secrets';
import { loadList } from '../collab/access';
import { callAs } from '../internal';
import { sharedPeople } from '../harden/people';

/**
 * Step executors. Each one checks what the workflow's publisher may do (the run "acts as" them,
 * never beyond), then acts as the workflow bot through the real routes, so posting policies,
 * archived channels, notifications, realtime events and the Events API behave as usual.
 */

export type StepResult =
  | { kind: 'done'; output?: Record<string, unknown>; arm?: 'then' | 'else' }
  | { kind: 'wait'; waiting: { kind: 'form' | 'approval' | 'delay'; userId?: string | null; messageId?: string | null }; resumeAt?: string | null; output?: Record<string, unknown>; note?: string }
  | { kind: 'fail'; error: string; retryAt?: string | null; output?: Record<string, unknown> };

class StepError extends Error {}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MS: Record<DelayUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

export const raw = (x: ExecContext, tpl: string | undefined) => renderTemplate(tpl ?? '', x.ctx, x.types, 'raw').trim();
export const text = (x: ExecContext, tpl: string | undefined) => renderTemplate(tpl ?? '', x.ctx, x.types, 'text').trim().slice(0, WORKFLOW_LIMITS.maxTextLength);

/** A person in this workspace (active, not a bot). */
export async function resolvePerson(workspaceId: string, id: string, what = 'person', pub?: Tenant): Promise<string> {
  if (!UUID.test(id)) throw new StepError(`No ${what} was given (got “${id.slice(0, 60)}”)`);
  // harden: a guest publisher only reaches people they share a conversation with.
  if (pub?.role === 'guest' && !(await sharedPeople(workspaceId, pub.userId)).has(id)) throw new StepError(`The person this workflow runs as can’t see that ${what}`);
  const r = await one(
    `SELECT 1 FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
    [workspaceId, id],
  );
  if (!r) throw new StepError(`That ${what} isn’t an active member of this workspace`);
  return id;
}

/** The publisher may post in this channel (sees it, is in it or may join it, posting policy, not archived). */
export async function publisherChannel(pub: Tenant, raw: string, opts: { post?: boolean } = {}) {
  if (!UUID.test(raw)) throw new StepError(`No channel was given (got “${raw.slice(0, 60)}”)`);
  let ch;
  try {
    ch = (await loadChannel(pub, raw)).channel;
  } catch (e) {
    if (e instanceof HttpError) throw new StepError('The person this workflow runs as can’t see that channel');
    throw e;
  }
  if (ch.kind === 'dm' || ch.kind === 'group_dm') throw new StepError('Workflows post in channels; use “Send a direct message” for people');
  if (!ch.isMember && (ch.kind !== 'public' || pub.role === 'guest')) throw new StepError('The person this workflow runs as isn’t in that channel');
  if (opts.post !== false && !canPostInChannel(pub.role, ch)) throw new StepError(ch.isArchived ? 'That channel is archived' : 'The person this workflow runs as can’t post in that channel');
  return ch;
}

/** `{ onBehalfOf }` when the person is a guest (their input must not reach people who may not see them). */
async function guestBehalf(workspaceId: string, userId: string | null | undefined): Promise<{ onBehalfOf?: string }> {
  if (!userId) return {};
  const g = await one(`SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND role='guest'`, [workspaceId, userId]);
  return g ? { onBehalfOf: userId } : {};
}

const profile = (x: ExecContext) => ({ username: x.workflow.name.slice(0, 80), ...(x.workflow.icon_emoji && !/[<>&"']/.test(x.workflow.icon_emoji) ? { iconEmoji: x.workflow.icon_emoji } : {}) });

/** Post as the workflow (idempotent per run + step + kind). Returns the message id. */
export async function postAsWorkflow(
  x: ExecContext,
  stepId: string,
  channelId: string,
  body: string,
  opts: { parentId?: string | null; blocks?: MessageBlock[]; kind?: string; meta?: Record<string, unknown>; onBehalfOf?: string | null } = {},
): Promise<string> {
  const kind = opts.kind ?? 'message';
  const done = await one(`SELECT message_id FROM workflow_messages WHERE run_id=$1 AND step_id=$2 AND kind=$3`, [x.run.id, stepId, kind]);
  if (done) return done.message_id;
  const res = await asBot(x.app, x.bot, x.run.workspace_id, 'POST', `/channels/${channelId}/messages`, {
    body: body || '(empty)',
    ...(opts.parentId ? { parentId: opts.parentId } : {}),
    ...(opts.blocks ? { blocks: opts.blocks } : {}),
    ...(opts.meta ?? {}),
    appProfile: profile(x),
    // clients: what a guest put into this run is only as visible as that guest.
    ...(await guestBehalf(x.run.workspace_id, opts.onBehalfOf ?? x.run.triggered_by)),
  });
  if (!res.ok) throw new StepError(res.error);
  const id = res.body.message.id as string;
  await q(`INSERT INTO workflow_messages (message_id, workflow_id, run_id, step_id, workspace_id, kind) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [
    id,
    x.workflow.id,
    x.run.id,
    stepId,
    x.run.workspace_id,
    kind,
  ]);
  return id;
}

async function dmAsWorkflow(x: ExecContext, stepId: string, userId: string, body: string, opts: { blocks?: MessageBlock[]; kind?: string } = {}) {
  const ch = await botDmWith(x.bot, x.run.workspace_id, userId);
  const id = await postAsWorkflow(x, stepId, ch, body, opts);
  return { channelId: ch, messageId: id };
}

export const formButtonBlocks = (prompt: string, label: string, value: string): MessageBlock[] => [
  { type: 'section', text: { type: 'mrkdwn', text: prompt.slice(0, 3000) } },
  { type: 'actions', blockId: 'wf_form', elements: [{ type: 'button', actionId: 'wf_form', text: label.slice(0, 75), value, style: 'primary' }] },
];

export async function executeStep(step: WorkflowStep, x: ExecContext): Promise<StepResult> {
  try {
    return await run(step, x);
  } catch (e) {
    if (e instanceof StepError) return { kind: 'fail', error: e.message };
    throw e;
  }
}

async function run(step: WorkflowStep, x: ExecContext): Promise<StepResult> {
  const wid = x.run.workspace_id as string;
  switch (step.type) {
    case 'send_message': {
      const ch = await publisherChannel(x.publisher, raw(x, step.channelId));
      const thread = raw(x, step.threadId);
      let parentId: string | null = null;
      if (thread) {
        const p = await one(`SELECT id, parent_id FROM messages WHERE id=$1 AND channel_id=$2 AND workspace_id=$3`, [UUID.test(thread) ? thread : null, ch.id, wid]);
        parentId = p ? (p.parent_id ?? p.id) : null;
      }
      await botJoin(x.bot, wid, ch.id);
      const id = await postAsWorkflow(x, step.id, ch.id, text(x, step.text), { parentId });
      return { kind: 'done', output: { message: id, channel: ch.id } };
    }
    case 'send_dm': {
      const uid = await resolvePerson(wid, raw(x, step.userId), 'person', x.publisher);
      const m = await dmAsWorkflow(x, step.id, uid, text(x, step.text));
      return { kind: 'done', output: { message: m.messageId } };
    }
    case 'form': {
      const label = step.submitLabel?.trim() || 'Fill out form';
      const value = `${x.run.id}:${step.id}`;
      if (step.audience === 'channel') {
        const ch = await publisherChannel(x.publisher, raw(x, step.channelId));
        await botJoin(x.bot, wid, ch.id);
        const prompt = text(x, step.prompt) || `*${step.title}*`;
        const id = await postAsWorkflow(x, step.id, ch.id, `${prompt}\n(Use the “${label}” button to answer.)`, { blocks: formButtonBlocks(prompt, `📝 ${label}`, value), kind: 'form' });
        return { kind: 'done', output: { message: id } };
      }
      const uid = await resolvePerson(wid, raw(x, step.userId || '{{trigger.user}}'), 'person', x.publisher);
      let messageId: string | null = null;
      // The person who just used the shortcut sees the form right away; anyone else gets a DM with a button.
      if (x.inlineUserId !== uid) {
        const prompt = `*${x.workflow.name}* needs a few answers from you: *${step.title}*`;
        messageId = (await dmAsWorkflow(x, step.id, uid, `${prompt}`, { blocks: formButtonBlocks(prompt, label, value), kind: 'form' })).messageId;
      }
      return { kind: 'wait', waiting: { kind: 'form', userId: uid, messageId } };
    }
    case 'add_to_channel': {
      const ch = await publisherChannel(x.publisher, raw(x, step.channelId), { post: false });
      if (ch.kind === 'private' && !ch.isMember) throw new StepError('The person this workflow runs as isn’t in that private channel');
      if (ch.isArchived) throw new StepError('That channel is archived');
      const uid = await resolvePerson(wid, raw(x, step.userId), 'person', x.publisher);
      const already = await one(`SELECT 1 FROM channel_members WHERE channel_id=$1 AND user_id=$2`, [ch.id, uid]);
      if (!already) {
        await botJoin(x.bot, wid, ch.id);
        const res = await asBot(x.app, x.bot, wid, 'POST', `/channels/${ch.id}/members`, { userIds: [uid] });
        if (!res.ok) throw new StepError(res.error);
      }
      return { kind: 'done', output: { added: !already } };
    }
    case 'reminder': {
      const uid = await resolvePerson(wid, raw(x, step.userId), 'person', x.publisher);
      const remindAt = new Date(Date.now() + Math.max(1, step.amount) * MS[step.unit]);
      const body = text(x, step.text) || x.workflow.name;
      // Idempotent: one reminder per run + step.
      const prior = await one(`SELECT output FROM workflow_run_steps WHERE run_id=$1 AND step_id=$2 AND output ? 'reminderId'`, [x.run.id, step.id]);
      if (prior) return { kind: 'done', output: prior.output };
      const rem = await createReminder(wid, uid, { text: body.slice(0, 1000), remindAt });
      return { kind: 'done', output: { remindAt: rem.remindAt, reminderId: rem.id } };
    }
    case 'add_reaction': {
      const mid = raw(x, step.messageId);
      if (!UUID.test(mid)) throw new StepError('No message was given');
      let channel;
      try {
        channel = (await loadMessage(x.publisher, mid)).channel;
      } catch {
        throw new StepError('The person this workflow runs as can’t see that message');
      }
      if (channel.kind === 'dm' || channel.kind === 'group_dm') {
        // Only the workflow's own DMs.
        if (!(await one(`SELECT 1 FROM channel_members WHERE channel_id=$1 AND user_id=$2`, [channel.id, x.bot.botUserId]))) throw new StepError('Workflows react only in channels');
      } else await publisherChannel(x.publisher, channel.id, { post: false });
      await botJoin(x.bot, wid, channel.id);
      const emoji = step.emoji.trim();
      const has = await one(`SELECT 1 FROM reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3`, [mid, x.bot.botUserId, emoji]);
      if (!has) {
        const res = await asBot(x.app, x.bot, wid, 'POST', `/messages/${mid}/reactions`, { emoji });
        if (!res.ok) throw new StepError(res.error);
      }
      return { kind: 'done', output: {} };
    }
    case 'set_topic': {
      const ch = await publisherChannel(x.publisher, raw(x, step.channelId), { post: false });
      if (!ch.isMember || x.publisher.role === 'guest') throw new StepError('The person this workflow runs as must be in the channel to change its topic');
      await botJoin(x.bot, wid, ch.id);
      const res = await asBot(x.app, x.bot, wid, 'PATCH', `/channels/${ch.id}`, { topic: raw(x, step.topic).slice(0, 250) });
      if (!res.ok) throw new StepError(res.error);
      return { kind: 'done', output: {} };
    }
    case 'action_item': {
      const ch = await publisherChannel(x.publisher, raw(x, step.channelId));
      const ids = [...new Set(raw(x, step.assigneeIds).split(/[\s,]+/).filter((s) => UUID.test(s)))];
      if (!ids.length) throw new StepError('No one to assign it to');
      for (const id of ids) await resolvePerson(wid, id, 'assignee', x.publisher);
      await botJoin(x.bot, wid, ch.id);
      const dueAt = step.dueInDays ? new Date(Date.now() + step.dueInDays * MS.days).toISOString() : undefined;
      const id = await postAsWorkflow(x, step.id, ch.id, text(x, step.text), { meta: { intent: 'action', assigneeIds: ids.slice(0, 20), ...(dueAt ? { dueAt } : {}) } });
      return { kind: 'done', output: { message: id } };
    }
    case 'add_list_row':
      return addListRow(step, x);
    case 'http':
      return httpStep(step, x);
    case 'branch': {
      const left = raw(x, step.left);
      const right = raw(x, step.right);
      const result = evaluateCondition(left, step.op, right);
      return { kind: 'done', output: { result, left: left.slice(0, 200) }, arm: result ? 'then' : 'else' };
    }
    case 'delay': {
      const ms = Math.min(Math.max(1, step.amount) * MS[step.unit], WORKFLOW_LIMITS.maxDelayDays * MS.days);
      return { kind: 'wait', waiting: { kind: 'delay' }, resumeAt: new Date(Date.now() + ms).toISOString() };
    }
    case 'approval': {
      const uid = await resolvePerson(wid, raw(x, step.approverId), 'approver', x.publisher);
      const request = text(x, step.text);
      const value = `${x.run.id}:${step.id}`;
      const blocks: MessageBlock[] = [
        { type: 'section', text: { type: 'mrkdwn', text: `*${x.workflow.name}* — approval requested\n${request}`.slice(0, 3000) } },
        {
          type: 'actions',
          blockId: 'wf_approval',
          elements: [
            { type: 'button', actionId: 'wf_approve', text: 'Approve', value, style: 'primary' },
            { type: 'button', actionId: 'wf_deny', text: 'Deny', value, style: 'danger' },
          ],
        },
      ];
      const m = await dmAsWorkflow(x, step.id, uid, `Approval requested: ${request}`, { blocks, kind: 'approval' });
      return { kind: 'wait', waiting: { kind: 'approval', userId: uid, messageId: m.messageId }, output: { message: m.messageId } };
    }
  }
}

async function httpStep(step: Extract<WorkflowStep, { type: 'http' }>, x: ExecContext): Promise<StepResult> {
  const url = raw(x, step.url);
  const headers: Record<string, string> = {};
  for (const h of step.headers) {
    if (!h.name) continue;
    const v = h.secret ? await openHeaderSecret(x.workflow.id, step.id, h.name) : raw(x, h.value);
    if (v === null) return { kind: 'fail', error: `The secret value for header ${h.name} is missing; enter it again in the builder` };
    if (/[\r\n]/.test(v)) return { kind: 'fail', error: `Header ${h.name} contains a line break` };
    headers[h.name] = v;
  }
  let body: string | null = null;
  if (step.method !== 'GET' && step.method !== 'DELETE' && step.body?.trim()) {
    body = renderTemplate(step.body, x.ctx, x.types, 'json');
    try {
      JSON.parse(body);
    } catch {
      return { kind: 'fail', error: 'The body isn’t valid JSON once the variables are filled in' };
    }
  }
  const retry = (error: string, output?: Record<string, unknown>): StepResult =>
    x.attempts < WORKFLOW_LIMITS.httpAttempts
      ? { kind: 'fail', error: `${error} (attempt ${x.attempts} of ${WORKFLOW_LIMITS.httpAttempts}, retrying)`, retryAt: new Date(Date.now() + httpRetryDelayMs(x.attempts)).toISOString(), output }
      : { kind: 'fail', error: `${error} (after ${x.attempts} attempts)`, output };
  try {
    const res = await workflowRequest(step.method, url, headers, body);
    const output = { status: res.status, ok: res.status >= 200 && res.status < 300, body: res.json, text: res.text.slice(0, 4000), ms: res.ms };
    if (JSON.stringify(output).length > 64_000) output.body = null;
    if (output.ok) return { kind: 'done', output };
    if (res.status === 429 || res.status >= 500) return retry(`The server answered ${res.status}`, output);
    return { kind: 'fail', error: `The server answered ${res.status}`, output };
  } catch (e) {
    if (e instanceof HttpStepError && !e.retryable) return { kind: 'fail', error: e.message };
    return retry((e as Error).message);
  }
}

/**
 * collab: add a row to a List. It runs as the publisher through the real Lists route (their edit
 * permission, column validation, people they may see, realtime updates), so the row is theirs.
 * Values are templates per column, converted to the column's type (select: option label or id;
 * checkbox: yes/true/1; person: a user variable; date: YYYY-MM-DD; number).
 */
async function addListRow(step: Extract<WorkflowStep, { type: 'add_list_row' }>, x: ExecContext): Promise<StepResult> {
  const wid = x.run.workspace_id as string;
  const prior = await one(`SELECT output FROM workflow_run_steps WHERE run_id=$1 AND step_id=$2 AND output ? 'item'`, [x.run.id, step.id]);
  if (prior) return { kind: 'done', output: prior.output };
  const listId = raw(x, step.listId);
  if (!UUID.test(listId)) throw new StepError('No list was given');
  let list;
  try {
    list = await loadList(x.publisher, listId);
  } catch {
    throw new StepError('The person this workflow runs as can’t open that list');
  }
  if (list.access.level !== 'edit') throw new StepError('The person this workflow runs as can only view that list');
  const columns = list.row.columns as ListColumn[];
  const values: Record<string, unknown> = {};
  for (const [colId, tpl] of Object.entries(step.values ?? {})) {
    const col = columns.find((c) => c.id === colId);
    if (!col) continue; // a column removed since the workflow was built
    const v = col.type === 'text' ? text(x, tpl) : raw(x, tpl);
    if (!v) continue;
    switch (col.type) {
      case 'number': {
        const n = Number(v);
        if (!Number.isFinite(n)) throw new StepError(`${col.name} must be a number (got “${v.slice(0, 40)}”)`);
        values[colId] = n;
        break;
      }
      case 'checkbox':
        values[colId] = /^(true|yes|y|1|on|x|✓|checked)$/i.test(v);
        break;
      case 'date':
        if (!/^\d{4}-\d{2}-\d{2}/.test(v)) throw new StepError(`${col.name} must be a date (YYYY-MM-DD)`);
        values[colId] = v.slice(0, 10);
        break;
      case 'select': {
        const opt = (col.options ?? []).find((o) => o.id === v || o.label.toLowerCase() === v.toLowerCase());
        if (!opt) throw new StepError(`${col.name}: “${v.slice(0, 40)}” isn’t one of its options`);
        values[colId] = opt.id;
        break;
      }
      case 'person':
        values[colId] = await resolvePerson(wid, v, `person for ${col.name}`, x.publisher);
        break;
      default:
        values[colId] = v;
    }
  }
  if (!Object.keys(values).length) throw new StepError('Nothing to add: every column came out empty');
  const res = await callAs(x.app, x.publisher.userId, 'POST', `/w/${wid}/lists/${listId}/items`, { values });
  if (!res.ok) throw new StepError(res.error);
  return { kind: 'done', output: { item: res.body.item.id, list: listId } };
}
