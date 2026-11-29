import vm from 'node:vm';
import {
  nextScheduleRun,
  regexProblem,
  WORKFLOW_LIMITS,
  type MessageMatch,
  type WebhookVariable,
  type WorkflowDefinition,
  type WorkflowSchedule,
} from '@huddle/shared';
import { one, q, tx } from '../../db';
import { onAppEvent, type PublishedEvent } from '../apps/events';
import { RateLimited, runScope, startRun } from './engine';

/**
 * Triggers. Channel triggers (someone joins, a reaction, a matching message, app events in a
 * channel) come from the apps event bus (onAppEvent) and only fire in channels the workflow was
 * added to. Loop protection: a workflow never triggers itself from its own messages or actions,
 * and chains started by workflow actions stop at WORKFLOW_LIMITS.maxDepth. Schedules fire from the
 * background job; webhooks arrive at /api/workflows/hooks/:token.
 */

const ACTIVE = `w.published IS NOT NULL AND w.enabled AND w.admin_disabled_at IS NULL`;

// ---------------------------------------------------------------- safe matching

const REGEX_TIMEOUT_MS = 50;

/** Does the message text match? Regexes run in a VM with a time limit (no catastrophic backtracking hangs). */
export function matchesMessage(m: MessageMatch, input: string): boolean {
  const s = (input ?? '').slice(0, WORKFLOW_LIMITS.maxTextLength);
  const pattern = m.pattern ?? '';
  if (!pattern) return false;
  if (m.mode === 'regex') {
    if (regexProblem(pattern)) return false;
    try {
      const ctx = vm.createContext({ p: pattern, f: m.caseSensitive ? '' : 'i', s });
      return vm.runInContext('new RegExp(p, f).test(s)', ctx, { timeout: REGEX_TIMEOUT_MS }) === true;
    } catch {
      return false; // timed out or invalid
    }
  }
  const a = m.caseSensitive ? s : s.toLowerCase();
  const b = m.caseSensitive ? pattern : pattern.toLowerCase();
  if (m.mode === 'equals') return a.trim() === b.trim();
  if (m.mode === 'starts_with') return a.trimStart().startsWith(b);
  return a.includes(b);
}

// ---------------------------------------------------------------- event triggers

const eventSubscription = (e: PublishedEvent) =>
  e.type === 'message' ? (e.channelKind === 'public' ? 'message.channels' : e.channelKind === 'private' ? 'message.groups' : null) : e.type;

async function addedTo(workflowIds: string[], channelId: string): Promise<Set<string>> {
  if (!workflowIds.length) return new Set();
  const rows = await q(`SELECT workflow_id FROM workflow_channels WHERE channel_id=$1 AND workflow_id = ANY($2)`, [channelId, workflowIds]);
  return new Set(rows.map((r) => r.workflow_id));
}

/** Which workflow (if any) posted this message. */
const postedBy = async (messageId: unknown) =>
  typeof messageId === 'string' && /^[0-9a-f-]{36}$/.test(messageId) ? ((await one(`SELECT workflow_id FROM workflow_messages WHERE message_id=$1`, [messageId]))?.workflow_id ?? null) : null;

export async function onEvent(e: PublishedEvent) {
  const scope = runScope.getStore();
  const depth = scope ? scope.depth + 1 : 0;
  if (depth > WORKFLOW_LIMITS.maxDepth) return;
  const ev = e.event as Record<string, any>;
  const types: string[] = ['app_event'];
  if (e.type === 'member_joined_channel') types.push('member_joined');
  if (e.type === 'reaction_added') types.push('reaction_added');
  if (e.type === 'message' && !ev.subtype && e.channelKind !== 'dm' && e.channelKind !== 'group_dm') types.push('message_posted');
  const rows = await q(
    `SELECT w.id, w.workspace_id, w.name, w.published, w.published_version, w.published_by FROM workflows w
     WHERE w.workspace_id=$1 AND ${ACTIVE} AND w.published->'trigger'->>'type' = ANY($2)`,
    [e.workspaceId, types],
  );
  if (!rows.length) return;
  const inChannel = e.channelId ? await addedTo(rows.map((r) => r.id), e.channelId) : new Set<string>();
  const poster = e.type === 'message' ? await postedBy(ev.messageId) : null;
  for (const w of rows) {
    const def: WorkflowDefinition = w.published;
    const t = def.trigger;
    // Loop protection: never react to your own actions.
    if (scope?.workflowId === w.id || poster === w.id) continue;
    let trigger: Record<string, unknown> | null = null;
    if (t.type === 'app_event') {
      if (t.eventType !== eventSubscription(e)) continue;
      if (e.channelId) {
        if (t.channelId && t.channelId !== e.channelId) continue;
        const publicCreate = e.type === 'channel_created' && e.channelKind === 'public';
        if (!publicCreate && !inChannel.has(w.id)) continue;
      } else if (t.channelId) continue;
      trigger = { type: t.eventType, user: ev.user ?? e.actorId ?? null, channel: e.channelId, event: { ...ev, type: e.type } };
    } else {
      if (!e.channelId || t.channelId !== e.channelId || !inChannel.has(w.id)) continue;
      if (t.type === 'member_joined' && e.type === 'member_joined_channel') trigger = { user: ev.user, channel: e.channelId, inviter: ev.inviter ?? null };
      else if (t.type === 'reaction_added' && e.type === 'reaction_added') {
        if ((t.emoji ?? '').trim() !== String(ev.reaction ?? '')) continue;
        const m = await one(`SELECT body, user_id FROM messages WHERE id=$1 AND workspace_id=$2`, [ev.messageId, e.workspaceId]);
        trigger = { user: ev.user, channel: e.channelId, emoji: ev.reaction, message: ev.messageId, messageText: m?.body ?? '', messageAuthor: m?.user_id ?? null };
      } else if (t.type === 'message_posted' && e.type === 'message') {
        if (!t.match || !matchesMessage(t.match, String(ev.text ?? ''))) continue;
        trigger = { user: ev.user, channel: e.channelId, message: ev.messageId, text: ev.text ?? '', threadId: ev.threadId ?? null };
      }
    }
    if (!trigger) continue;
    await startRun({
      workflow: w,
      definition: def,
      version: w.published_version,
      actorId: w.published_by,
      triggerType: t.type,
      trigger,
      triggeredBy: (trigger.user as string) ?? e.actorId,
      depth,
    }).catch((err) => {
      if (!(err instanceof RateLimited)) console.error('[workflows] could not start run', err);
    });
  }
}

let installed = false;
export function installWorkflowTriggers() {
  if (installed) return;
  installed = true;
  onAppEvent(onEvent);
}

// ---------------------------------------------------------------- schedules

/** When a published schedule fires next (null if it isn't a schedule). */
export function scheduleNext(def: WorkflowDefinition | null, tz: string, after = new Date()): Date | null {
  if (!def || def.trigger.type !== 'schedule' || !def.trigger.schedule) return null;
  return nextScheduleRun(def.trigger.schedule as WorkflowSchedule, tz, after);
}

/** Start runs for schedules that are due. Safe on several instances (row locks + dedupe keys). */
export async function fireDueSchedules(): Promise<number> {
  return tx(async (c) => {
    const due = await q(
      `SELECT w.id, w.workspace_id, w.name, w.published, w.published_version, w.published_by, w.next_run_at, ws.settings->>'workflowsTimezone' AS tz
       FROM workflows w JOIN workspaces ws ON ws.id = w.workspace_id
       WHERE w.next_run_at IS NOT NULL AND w.next_run_at <= now() ORDER BY w.next_run_at LIMIT 20 FOR NO KEY UPDATE OF w SKIP LOCKED`,
      [],
      c,
    );
    let n = 0;
    for (const w of due) {
      const def: WorkflowDefinition | null = w.published;
      const active = (await one(`SELECT 1 FROM workflows w WHERE w.id=$1 AND ${ACTIVE}`, [w.id], c)) !== null;
      const fireAt = new Date(w.next_run_at);
      const next = active ? scheduleNext(def, w.tz || 'UTC', new Date(Math.max(Date.now(), fireAt.getTime()))) : null;
      await q(`UPDATE workflows SET next_run_at=$2 WHERE id=$1`, [w.id, next], c);
      if (!active || !def) continue;
      const local = new Intl.DateTimeFormat('en-CA', { timeZone: def.trigger.schedule?.timezone || w.tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(fireAt);
      const run = await startRun({
        workflow: w,
        definition: def,
        version: w.published_version,
        actorId: w.published_by,
        triggerType: 'schedule',
        trigger: { date: local, time: fireAt.toISOString() },
        triggeredBy: null,
        dedupeKey: `schedule:${fireAt.toISOString()}`,
      }).catch((e) => (e instanceof RateLimited ? null : Promise.reject(e)));
      if (run) n++;
    }
    return n;
  });
}

// ---------------------------------------------------------------- webhooks

export interface WebhookCheck {
  ok: boolean;
  values: Record<string, unknown>;
  errors: string[];
}

/** Check a webhook's JSON body against the declared variables (people may be given by id or email). */
export async function checkWebhookBody(workspaceId: string, vars: WebhookVariable[], body: unknown): Promise<WebhookCheck> {
  const errors: string[] = [];
  const values: Record<string, unknown> = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, values, errors: ['Send a JSON object'] };
  const b = body as Record<string, unknown>;
  for (const v of vars) {
    const x = Object.prototype.hasOwnProperty.call(b, v.name) ? b[v.name] : undefined;
    if (x === undefined || x === null || x === '') {
      if (v.required) errors.push(`${v.name} is required`);
      values[v.name] = null;
      continue;
    }
    switch (v.type) {
      case 'text':
        if (typeof x !== 'string' && typeof x !== 'number' && typeof x !== 'boolean') errors.push(`${v.name} must be text`);
        else if (String(x).length > WORKFLOW_LIMITS.maxTextLength) errors.push(`${v.name} is too long`);
        values[v.name] = String(x);
        break;
      case 'number': {
        const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN;
        if (!Number.isFinite(n)) errors.push(`${v.name} must be a number`);
        values[v.name] = n;
        break;
      }
      case 'boolean':
        if (typeof x === 'boolean') values[v.name] = x;
        else if (x === 'true' || x === 'false') values[v.name] = x === 'true';
        else errors.push(`${v.name} must be true or false`);
        break;
      case 'user': {
        const s = String(x).trim();
        const r = /^[0-9a-f-]{36}$/.test(s)
          ? await one(`SELECT wm.user_id FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND NOT u.is_bot`, [workspaceId, s])
          : await one(`SELECT wm.user_id FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1 AND lower(u.email)=lower($2) AND wm.deactivated_at IS NULL AND NOT u.is_bot`, [workspaceId, s]);
        if (!r) errors.push(`${v.name}: no member with that id or email`);
        values[v.name] = r?.user_id ?? null;
        break;
      }
    }
  }
  return { ok: errors.length === 0, values, errors };
}
