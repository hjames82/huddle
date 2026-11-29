import type { FastifyInstance } from 'fastify';
import { canCloseIntent, canMarkDone, canSeeReceipts, MAX_SEEN_BATCH, type Message } from '@huddle/shared';
import { one, q } from '../db';
import { forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { hydrateMessages } from '../lib/serialize';
import { loadMessage, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import {
  broadcastMessage,
  listOpenActionItemsForUser,
  listWaitingOnOthers,
  messageMetaShape,
  receiptDetail,
  receiptSummaries,
  recordSeen,
  replaceIntent,
} from '../lib/actions';

const Uuid = z.string().uuid();

/** Settings accepted by PATCH /w/:wid (merged into workspace.ts's SettingsPatch). */
export const actionsSettingsShape = {
  allowReadReceipts: z.boolean(),
  defaultQuietHours: z.boolean(),
};

async function loadTagged(t: Tenant, mid: string): Promise<{ msg: any; message: Message }> {
  const { msg } = await loadMessage(t, mid);
  const [message] = await hydrateMessages([msg], t.userId);
  return { msg, message };
}

export async function actionsRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- intent tags

  /** Set, change or clear the tag on your own message. */
  app.put('/messages/:mid/intent', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { msg, channel } = await loadMessage(t, mid);
    if (msg.user_id !== t.userId) throw forbidden('Only the sender can change how a message is tagged');
    const b = parse(z.object({ intent: messageMetaShape.intent, assigneeIds: messageMetaShape.assigneeIds, dueAt: messageMetaShape.dueAt }).strict(), req.body);
    await replaceIntent(t, msg, channel, b);
    return { message: await broadcastMessage(t.workspace.id, mid, t.userId) };
  });

  /** An assignee ticks (or unticks) their own "Done". Nobody can tick for someone else. */
  app.post('/messages/:mid/intent/done', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { done } = parse(z.object({ done: z.boolean() }), req.body);
    const { message } = await loadTagged(t, mid);
    if (!canMarkDone(t.userId, message.intent)) {
      throw forbidden(message.intent?.closedAt ? 'This has been closed' : 'Only the people assigned can mark this done');
    }
    await q(
      `UPDATE message_intent_targets SET done_at = CASE WHEN $4 THEN COALESCE(done_at, now()) ELSE NULL END
       WHERE message_id=$1 AND user_id=$2 AND workspace_id=$3`,
      [mid, t.userId, t.workspace.id, done],
    );
    return { message: await broadcastMessage(t.workspace.id, mid, t.userId) };
  });

  /** The sender or an admin closes (or reopens) a tracked message. */
  app.post('/messages/:mid/intent/close', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { closed } = parse(z.object({ closed: z.boolean() }), req.body);
    const { msg, message } = await loadTagged(t, mid);
    if (!canCloseIntent(t.role, t.userId, message)) throw forbidden('Only the sender or an admin can close this');
    await q(
      `UPDATE message_intents SET closed_at = CASE WHEN $3 THEN COALESCE(closed_at, now()) ELSE NULL END,
         closed_by = CASE WHEN $3 THEN COALESCE(closed_by, $4) ELSE NULL END
       WHERE message_id=$1 AND workspace_id=$2`,
      [mid, t.workspace.id, closed, t.userId],
    );
    if (msg.user_id !== t.userId) {
      await audit(t.workspace.id, t.userId, closed ? 'action.closed_by_admin' : 'action.reopened_by_admin', { type: 'message', id: mid }, { authorId: msg.user_id, channelId: msg.channel_id });
    }
    return { message: await broadcastMessage(t.workspace.id, mid, t.userId) };
  });

  /** "Assigned to me": open action items (and replies you owe), soonest due first. */
  app.get('/actions/assigned', async (req) => {
    const t = req.tenant;
    return { items: await listOpenActionItemsForUser(t.workspace.id, t.userId, { includeReplies: true }) };
  });

  /** "Waiting on others": your tracked messages that still have people outstanding. */
  app.get('/actions/waiting', async (req) => {
    const t = req.tenant;
    return { items: await listWaitingOnOthers(t.workspace.id, t.userId) };
  });

  // ---------------------------------------------------------------- read receipts

  /** The client saw these messages on screen (batched). Only records the caller's own receipts. */
  app.post('/receipts/seen', async (req) => {
    const t = req.tenant;
    const { messageIds } = parse(z.object({ messageIds: z.array(Uuid).min(1).max(MAX_SEEN_BATCH) }), req.body);
    return { recorded: (await recordSeen(t, messageIds)).length };
  });

  /** "Seen by N of M" for messages the caller sent (or any, for admins). Others get an empty list. */
  app.post('/receipts/summary', async (req) => {
    const t = req.tenant;
    const { messageIds } = parse(z.object({ messageIds: z.array(Uuid).min(1).max(200) }), req.body);
    return { summaries: await receiptSummaries(t, messageIds) };
  });

  /** Who has and hasn't seen a message — sender and admins only. */
  app.get('/messages/:mid/receipts', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { message } = await loadTagged(t, mid);
    if (!canSeeReceipts(t.role, t.userId, message, t.settings)) throw notFound('No read receipts for this message');
    const detail = await receiptDetail(t, mid);
    if (!detail) throw notFound('No read receipts for this message');
    return { receipts: detail };
  });

  // ---------------------------------------------------------------- quiet hours by default

  /** Should the first-run "We've set quiet hours for you" line show? */
  app.get('/quiet-hours', async (req) => {
    const t = req.tenant;
    const r = await one(
      `SELECT default_quiet_hours, quiet_hours_notice_seen, dnd_schedule FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`,
      [t.workspace.id, t.userId],
    );
    return {
      state: (r?.default_quiet_hours ?? null) as 'pending' | 'applied' | 'custom' | null,
      notice: r?.default_quiet_hours === 'applied' && !r.quiet_hours_notice_seen && !!r.dnd_schedule,
      schedule: r?.dnd_schedule ?? null,
    };
  });

  app.post('/quiet-hours/notice', async (req, reply) => {
    const t = req.tenant;
    await q(`UPDATE workspace_members SET quiet_hours_notice_seen=true WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, t.userId]);
    reply.code(204);
  });
}
