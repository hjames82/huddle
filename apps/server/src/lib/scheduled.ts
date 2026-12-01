import type { FastifyInstance } from 'fastify';
import type { ScheduledMessage } from '@huddle/shared';
import { one, q } from '../db';
import { botSay } from './bots';
import { callAs } from './internal';
import { emit, rooms } from '../realtime';

export const toScheduled = (r: any): ScheduledMessage => ({
  id: r.id,
  workspaceId: r.workspace_id,
  channelId: r.channel_id,
  parentId: r.parent_id,
  body: r.body,
  attachmentIds: r.attachment_ids ?? [],
  sendAt: r.send_at,
  status: r.status,
  error: r.error,
  messageId: r.message_id,
  createdAt: r.created_at,
});

export function pushScheduled(userId: string, s: ScheduledMessage) {
  emit()?.to(rooms.user(userId)).emit('scheduled.updated', { workspaceId: s.workspaceId, scheduled: s });
}

/**
 * Post one claimed scheduled message as its author, through the normal message route —
 * so membership, posting policy, archive state, deactivation and feature switches are all
 * re-checked at send time. On failure the row is marked failed and the author hears from Brokenbot.
 */
async function deliver(app: FastifyInstance, row: any): Promise<ScheduledMessage> {
  const r = await callAs(app, row.user_id, 'POST', `/w/${row.workspace_id}/channels/${row.channel_id}/messages`, {
    body: row.body,
    parentId: row.parent_id ?? undefined,
    attachmentIds: row.attachment_ids ?? [],
    ...(row.meta ?? {}), // actions: tag, assignees, due date, read receipts
  });
  if (r.ok) {
    const done = await one(
      `UPDATE scheduled_messages SET status='sent', message_id=$2, error=NULL, updated_at=now() WHERE id=$1 RETURNING *`,
      [row.id, r.body.message.id],
    );
    return toScheduled(done);
  }
  const reason = r.status === 404 ? "you no longer have access to that conversation" : r.error;
  const failed = await one(`UPDATE scheduled_messages SET status='failed', error=$2, updated_at=now() WHERE id=$1 RETURNING *`, [row.id, reason]);
  // Only tell people who are still in the workspace.
  if (r.status !== 404 || (await one(`SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND deactivated_at IS NULL`, [row.workspace_id, row.user_id]))) {
    const ch = await one(`SELECT name, kind FROM channels WHERE id=$1`, [row.channel_id]);
    const where = ch && (ch.kind === 'public' || ch.kind === 'private') ? `#${ch.name}` : 'a direct message';
    await botSay(row.workspace_id, row.user_id, `⚠️ Your scheduled message to ${where} couldn't be sent: ${reason}. It's waiting in Drafts & sent → Scheduled if you'd like to edit or retry it.`).catch(() => {});
  }
  return toScheduled(failed);
}

/**
 * Send everything that's due. Rows are claimed with `FOR UPDATE SKIP LOCKED` and flipped to
 * 'sending' atomically, so concurrent instances never pick the same row. Rows stuck in
 * 'sending' (instance died mid-send) are failed rather than retried, to avoid duplicates.
 */
export async function runScheduledMessages(app: FastifyInstance, limit = 50): Promise<number> {
  const stuck = await q(
    `UPDATE scheduled_messages SET status='failed', error='Sending was interrupted — check the conversation before retrying', updated_at=now()
     WHERE status='sending' AND attempted_at < now() - interval '5 minutes' RETURNING *`,
  );
  for (const s of stuck) pushScheduled(s.user_id, toScheduled(s));
  const claimed = await q(
    `UPDATE scheduled_messages SET status='sending', attempted_at=now(), updated_at=now()
     WHERE id IN (
       SELECT id FROM scheduled_messages WHERE status='pending' AND send_at <= now()
       ORDER BY send_at LIMIT $1 FOR UPDATE SKIP LOCKED
     ) RETURNING *`,
    [limit],
  );
  for (const row of claimed) {
    const s = await deliver(app, row).catch(async (e) => {
      const f = await one(`UPDATE scheduled_messages SET status='failed', error=$2, updated_at=now() WHERE id=$1 RETURNING *`, [row.id, 'Something went wrong']);
      console.error('scheduled message failed', e);
      return toScheduled(f);
    });
    pushScheduled(row.user_id, s);
  }
  return claimed.length;
}

/** "Send now" from the Drafts page: claim this one row and deliver it immediately. */
export async function sendScheduledNow(app: FastifyInstance, workspaceId: string, userId: string, id: string) {
  const row = await one(
    `UPDATE scheduled_messages SET status='sending', attempted_at=now(), send_at=LEAST(send_at, now()), updated_at=now()
     WHERE id=$1 AND workspace_id=$2 AND user_id=$3 AND status IN ('pending','failed') RETURNING *`,
    [id, workspaceId, userId],
  );
  if (!row) return null;
  const s = await deliver(app, row);
  pushScheduled(userId, s);
  return s;
}
