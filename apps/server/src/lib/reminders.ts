import { describeRecurrence, formatWhen, nextOccurrence, safeTz, type Recurrence, type Reminder } from '@huddle/shared';
import { one, pool, q, type Queryable } from '../db';
import { botSay } from './bots';
import { emit, rooms } from '../realtime';

export const toReminder = (r: any): Reminder => ({
  id: r.id,
  workspaceId: r.workspace_id,
  text: r.text,
  remindAt: r.remind_at,
  status: r.status,
  recurrence: r.recurrence ?? null,
  messageId: r.message_id,
  channelId: r.channel_id,
  botMessageId: r.bot_message_id,
  firedAt: r.fired_at,
  completedAt: r.completed_at,
  createdAt: r.created_at,
});

export function pushReminder(userId: string, reminder: Reminder) {
  emit()?.to(rooms.user(userId)).emit('reminder.updated', { workspaceId: reminder.workspaceId, reminder });
}

export async function createReminder(
  workspaceId: string,
  userId: string,
  r: { text: string; remindAt: Date; recurrence?: Recurrence | null; messageId?: string | null; channelId?: string | null },
) {
  const row = await one(
    `INSERT INTO reminders (workspace_id, user_id, text, remind_at, recurrence, message_id, channel_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [workspaceId, userId, r.text, r.remindAt, r.recurrence ? JSON.stringify(r.recurrence) : null, r.messageId ?? null, r.channelId ?? null],
  );
  const reminder = toReminder(row);
  pushReminder(userId, reminder);
  return reminder;
}

/** "I'll remind you “x” tomorrow at 9:00 AM." in the person's own time zone. */
export function confirmText(rem: Reminder, tz: string | null) {
  const when = rem.recurrence ? describeRecurrence(rem.recurrence) : formatWhen(rem.remindAt, new Date(), safeTz(tz));
  return `👍 I'll remind you “${rem.text}” ${when}.`;
}

async function fireOne(db: Queryable, r: any) {
  let body = `⏰ Reminder: ${r.text}`;
  if (r.message_id) {
    const ch = await one(`SELECT c.name, c.kind FROM channels c WHERE c.id=$1`, [r.channel_id], db);
    if (ch) body += ch.kind === 'public' || ch.kind === 'private' ? ` (a message in #${ch.name})` : ' (a message in a direct conversation)';
  }
  const { message, deliver } = await botSay(r.workspace_id, r.user_id, body, { db });
  const rec: Recurrence | null = r.recurrence ?? null;
  const updated = rec
    ? await one(
        `UPDATE reminders SET remind_at=$2, bot_message_id=$3, fired_at=now(), updated_at=now() WHERE id=$1 RETURNING *`,
        [r.id, nextOccurrence(rec, new Date()), message.id],
        db,
      )
    : await one(`UPDATE reminders SET status='fired', bot_message_id=$2, fired_at=now(), updated_at=now() WHERE id=$1 RETURNING *`, [r.id, message.id], db);
  return { deliver, reminder: toReminder(updated), userId: r.user_id as string };
}

/**
 * Deliver due reminders. Each batch runs in one transaction with `FOR UPDATE SKIP LOCKED`,
 * so several server instances can run this at once without double-sending, and a crash
 * mid-batch rolls back cleanly.
 */
export async function runReminders(limit = 50): Promise<number> {
  const c = await pool.connect();
  const after: Awaited<ReturnType<typeof fireOne>>[] = [];
  try {
    await c.query('BEGIN');
    const due = await q(
      `SELECT r.* FROM reminders r
       JOIN workspace_members wm ON wm.workspace_id=r.workspace_id AND wm.user_id=r.user_id AND wm.deactivated_at IS NULL
       WHERE r.status='pending' AND r.remind_at <= now()
       ORDER BY r.remind_at LIMIT $1 FOR UPDATE OF r SKIP LOCKED`,
      [limit],
      c,
    );
    for (const r of due) after.push(await fireOne(c, r));
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  for (const a of after) {
    a.deliver();
    pushReminder(a.userId, a.reminder);
  }
  return after.length;
}

export async function listReminders(workspaceId: string, userId: string) {
  const rows = await q(
    `SELECT * FROM reminders WHERE workspace_id=$1 AND user_id=$2
       AND (status <> 'completed' OR completed_at > now() - interval '7 days')
     ORDER BY CASE status WHEN 'fired' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, remind_at LIMIT 300`,
    [workspaceId, userId],
  );
  return rows.map(toReminder);
}
