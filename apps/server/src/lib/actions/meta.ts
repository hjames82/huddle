import type { IntentKind, Message, MessageIntent } from '@huddle/shared';
import { q, type Queryable } from '../../db';

/**
 * Adds `intent` (tag, assignees / repliers and their progress) and `receipts` (read receipts
 * requested) to hydrated messages. Both are the same for every viewer, so they are safe to
 * broadcast with `message.created` / `message.updated`. Who has *seen* a message is never part
 * of a message — only the sender and admins can fetch it (see routes/actions.ts).
 */
export async function attachActionMeta(msgs: Message[], db?: Queryable): Promise<Message[]> {
  if (msgs.length === 0) return msgs;
  const ids = msgs.map((m) => m.id);
  const [intents, targets, receipts] = await Promise.all([
    q(`SELECT * FROM message_intents WHERE message_id = ANY($1)`, [ids], db),
    q(`SELECT message_id, user_id, done_at FROM message_intent_targets WHERE message_id = ANY($1) ORDER BY position, user_id`, [ids], db),
    q<{ message_id: string }>(`SELECT message_id FROM message_receipt_requests WHERE message_id = ANY($1)`, [ids], db),
  ]);
  if (!intents.length && !receipts.length) return msgs;
  const byMsg = new Map<string, MessageIntent>();
  for (const i of intents) byMsg.set(i.message_id, toIntent(i));
  for (const t of targets) byMsg.get(t.message_id)?.targets.push({ userId: t.user_id, doneAt: t.done_at ?? null });
  const withReceipts = new Set(receipts.map((r) => r.message_id));
  for (const m of msgs) {
    const intent = byMsg.get(m.id);
    if (intent) m.intent = intent;
    if (withReceipts.has(m.id)) m.receipts = true;
  }
  return msgs;
}

export const toIntent = (r: any): MessageIntent => ({
  kind: r.kind as IntentKind,
  dueAt: r.due_at ?? null,
  closedAt: r.closed_at ?? null,
  closedBy: r.closed_by ?? null,
  targets: [],
});
