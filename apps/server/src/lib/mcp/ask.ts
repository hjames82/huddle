import type { FastifyInstance } from 'fastify';
import { assistantAllowed, assistantPerHour, safeTz, type AskRun, type AssistantInfo, type Ephemeral } from '@huddle/shared';
import { one, q } from '../../db';
import { emit, rooms } from '../../realtime';
import { HttpError } from '../errors';
import { hit } from '../ratelimit';
import { userTimeZone } from '../availability';
import { claudeConfiguredFor } from '../ai/claude';
import { askAssistant } from '../ai/assistant';
import type { Tenant } from '../tenant';
import { connectorServers } from './remote';

/**
 * "Ask Huddle AI" runs: stored per asker (ai_ask_runs), answered in the background, streamed to
 * the asker's own devices only ('ask.updated'; for /ask also as an updating ephemeral in the
 * conversation). Nobody else can read a run; "Share to channel" posts it as the asker.
 */

const KEEP_PER_USER = 50;
const EMIT_EVERY_MS = 250;
/** A run still "running" after this long died with its server process. */
const STALE_MIN = 5;

export const toAskRun = (r: any): AskRun => {
  const stale = r.status === 'running' && Date.now() - new Date(r.created_at).getTime() > STALE_MIN * 60_000;
  return {
    id: r.id,
    question: r.question,
    answer: r.answer,
    status: stale ? 'error' : r.status,
    error: stale ? 'This answer was interrupted. Ask again.' : r.error,
    toolsUsed: r.tools_used ?? [],
    incomplete: r.incomplete,
    channelId: r.channel_id,
    parentId: r.parent_id,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
  };
};

export async function assistantInfo(t: Tenant): Promise<AssistantInfo> {
  const configured = await claudeConfiguredFor(t.workspace.id);
  const allowed = assistantAllowed(t.settings);
  const remote =
    configured && allowed && t.role !== 'guest' ? (await q(`SELECT name, description FROM ai_mcp_servers WHERE workspace_id=$1 AND enabled ORDER BY name`, [t.workspace.id])).map((r) => ({ name: r.name, description: r.description })) : [];
  return { available: configured && allowed, ...(!configured ? { reason: 'no_key' as const } : !allowed ? { reason: 'disabled' as const } : {}), perHour: assistantPerHour(t.settings), remote };
}

export async function requireAssistant(t: Tenant) {
  const info = await assistantInfo(t);
  if (info.reason === 'no_key') throw new HttpError(404, 'ai_unavailable', 'Huddle AI is not available in this workspace');
  if (info.reason === 'disabled') throw new HttpError(403, 'ai_disabled', 'Huddle AI is turned off in this workspace');
  return info;
}

const running = new Set<Promise<void>>();
/** Tests: wait for background answers to finish. */
export async function settleAsks() {
  while (running.size) await Promise.allSettled([...running]);
}

function push(t: Tenant, run: AskRun, ephemeral: boolean) {
  const io = emit();
  if (!io) return;
  io.to(rooms.user(t.userId)).emit('ask.updated', { workspaceId: t.workspace.id, run });
  if (ephemeral && run.channelId) {
    const e: Ephemeral = {
      id: run.id,
      workspaceId: t.workspace.id,
      channelId: run.channelId,
      parentId: run.parentId,
      text: run.status === 'running' ? run.answer || '_Thinking…_' : run.status === 'done' ? run.answer : run.error || 'Something went wrong.',
      createdAt: run.createdAt,
      ask: { runId: run.id, question: run.question, status: run.status },
    };
    io.to(rooms.user(t.userId)).emit('command.ephemeral', { ephemeral: e });
  }
}

/**
 * Start answering. Checks availability, the per-person hourly limit and one-at-a-time, stores the
 * run and returns it at once; the answer arrives over the socket (and GET /ask/:id).
 */
export async function startAsk(app: FastifyInstance, t: Tenant, o: { question: string; channel?: { id: string; name: string } | null; parentId?: string | null; ephemeral?: boolean }): Promise<AskRun> {
  const info = await requireAssistant(t);
  const busy = await one(`SELECT 1 FROM ai_ask_runs WHERE workspace_id=$1 AND user_id=$2 AND status='running' AND created_at > now() - make_interval(mins => $3)`, [t.workspace.id, t.userId, STALE_MIN]);
  if (busy) throw new HttpError(409, 'ask_in_progress', 'Huddle AI is still answering your last question');
  hit(`ask:${t.workspace.id}:${t.userId}`, { max: info.perHour, windowMs: 3600_000 });

  const row = await one(
    `INSERT INTO ai_ask_runs (workspace_id, user_id, channel_id, parent_id, question) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [t.workspace.id, t.userId, o.channel?.id ?? null, o.parentId ?? null, o.question],
  );
  q(
    `DELETE FROM ai_ask_runs WHERE workspace_id=$1 AND user_id=$2 AND id NOT IN (SELECT id FROM ai_ask_runs WHERE workspace_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT $3)`,
    [t.workspace.id, t.userId, KEEP_PER_USER],
  ).catch(() => {});
  const run = toAskRun(row);
  push(t, run, !!o.ephemeral);

  const job = (async () => {
    const [me, tz, remote] = await Promise.all([
      one(`SELECT display_name FROM users WHERE id=$1`, [t.userId]),
      userTimeZone(t.userId).catch(() => null),
      t.role === 'guest' ? Promise.resolve([]) : connectorServers(t.workspace.id),
    ]);
    let last = 0;
    let live = { ...run };
    const progress = (patch: Partial<AskRun>) => {
      live = { ...live, ...patch };
      const now = Date.now();
      if (now - last >= EMIT_EVERY_MS) {
        last = now;
        push(t, live, !!o.ephemeral);
      }
    };
    const out = await askAssistant({
      app,
      workspaceId: t.workspace.id,
      workspaceName: t.workspace.name,
      userId: t.userId,
      userName: me?.display_name ?? 'this person',
      timezone: safeTz(tz),
      question: o.question,
      channelHint: o.channel ?? null,
      remote,
      onText: (answer) => progress({ answer }),
      onTool: (name) => progress({ toolsUsed: [...new Set([...live.toolsUsed, name])] }),
    });
    const fin = out.ok
      ? { status: 'done', answer: out.answer, error: null, incomplete: out.incomplete }
      : out.reason === 'refusal'
        ? { status: 'refused', answer: '', error: 'Claude declined to answer this question.', incomplete: false }
        : { status: 'error', answer: '', error: out.message, incomplete: false };
    const saved = await one(
      `UPDATE ai_ask_runs SET status=$2, answer=$3, error=$4, incomplete=$5, tools_used=$6, finished_at=now() WHERE id=$1 RETURNING *`,
      [run.id, fin.status, fin.answer, fin.error, fin.incomplete, out.toolsUsed],
    );
    if (saved) push(t, toAskRun(saved), !!o.ephemeral);
  })().catch(async (e) => {
    console.error('[ask] run failed', e);
    await q(`UPDATE ai_ask_runs SET status='error', error='Something went wrong while answering.', finished_at=now() WHERE id=$1 AND status='running'`, [run.id]).catch(() => {});
  });
  running.add(job);
  job.finally(() => running.delete(job));
  return run;
}

export async function loadOwnRun(t: Tenant, id: string): Promise<AskRun | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const r = await one(`SELECT * FROM ai_ask_runs WHERE id=$1 AND workspace_id=$2 AND user_id=$3`, [id, t.workspace.id, t.userId]);
  return r ? toAskRun(r) : null;
}
