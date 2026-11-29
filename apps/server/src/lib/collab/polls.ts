import type { Message, Poll } from '@huddle/shared';
import { q, type Queryable } from '../../db';

/**
 * Polls for a batch of messages. Counts and (named polls only) voter lists are the same for
 * every viewer, so they're safe in channel broadcasts. `myVotes` is per viewer and only added
 * when `viewerId` is given by a per-viewer response (see pollsFor).
 */
export async function pollsFor(messageIds: string[], viewerId: string | null, db?: Queryable): Promise<Map<string, Poll>> {
  const out = new Map<string, Poll>();
  if (!messageIds.length) return out;
  const polls = await q(`SELECT * FROM polls WHERE message_id = ANY($1)`, [messageIds], db);
  if (!polls.length) return out;
  const ids = polls.map((p) => p.message_id);
  const [opts, votes] = await Promise.all([
    q(`SELECT id, message_id, text FROM poll_options WHERE message_id = ANY($1) ORDER BY position`, [ids], db),
    q(`SELECT option_id, message_id, user_id FROM poll_votes WHERE message_id = ANY($1) ORDER BY created_at`, [ids], db),
  ]);
  for (const p of polls) {
    out.set(p.message_id, {
      messageId: p.message_id,
      question: p.question,
      options: [],
      multiple: p.multiple,
      anonymous: p.anonymous,
      closesAt: p.closes_at ?? null,
      closedAt: p.closed_at ?? null,
      closedBy: p.closed_by ?? null,
      createdBy: p.created_by ?? null,
      totalVotes: 0,
      voterCount: 0,
    });
  }
  const byOption = new Map<string, Poll['options'][number]>();
  for (const o of opts) {
    const poll = out.get(o.message_id)!;
    const opt = { id: o.id, text: o.text, count: 0, ...(poll.anonymous ? {} : { voterIds: [] as string[] }) };
    poll.options.push(opt);
    byOption.set(o.id, opt);
  }
  const voters = new Map<string, Set<string>>();
  const mine = new Map<string, string[]>();
  for (const v of votes) {
    const opt = byOption.get(v.option_id);
    if (!opt) continue;
    opt.count++;
    opt.voterIds?.push(v.user_id);
    const poll = out.get(v.message_id)!;
    poll.totalVotes++;
    if (!voters.has(v.message_id)) voters.set(v.message_id, new Set());
    voters.get(v.message_id)!.add(v.user_id);
    if (viewerId && v.user_id === viewerId) mine.set(v.message_id, [...(mine.get(v.message_id) ?? []), v.option_id]);
  }
  for (const [mid, poll] of out) {
    poll.voterCount = voters.get(mid)?.size ?? 0;
    if (viewerId) poll.myVotes = mine.get(mid) ?? [];
  }
  return out;
}

/** hydrateMessages hook: add viewer-independent poll data. */
export async function attachPolls(msgs: Message[], db?: Queryable): Promise<Message[]> {
  if (!msgs.length) return msgs;
  const polls = await pollsFor(
    msgs.map((m) => m.id),
    null,
    db,
  );
  if (!polls.size) return msgs;
  for (const m of msgs) {
    const p = polls.get(m.id);
    if (p) m.poll = p;
  }
  return msgs;
}
