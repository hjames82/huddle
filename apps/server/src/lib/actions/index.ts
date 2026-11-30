/**
 * Actions: intent tags, action items, "Needs reply" tracking and read receipts.
 *
 * `listOpenActionItemsForUser` is the entry point other features (e.g. the Today inbox) use.
 */
import { messageSeesSql, redactMessages, visibleAmong } from '../clients/scope';
import {
  defaultIntentTargets,
  extractMentions,
  isAdmin,
  MAX_ASSIGNEES,
  MAX_SEEN_BATCH,
  receiptsFor,
  type ActionListItem,
  type Channel,
  type IntentKind,
  type Message,
  type MessageMetaInput,
  type ReceiptDetail,
  type ReceiptSummary,
} from '@huddle/shared';
import { one, q, tx, type Queryable } from '../../db';
import { badRequest } from '../errors';
import { z } from '../validate';
import { hydrateMessages } from '../serialize';
import { resolveMentions } from '../groups';
import type { Tenant } from '../tenant';
import { emit, rooms } from '../../realtime';

// ---------------------------------------------------------------- input

/** Extra fields accepted by POST /channels/:cid/messages and POST /scheduled. */
export const messageMetaShape = {
  intent: z.enum(['fyi', 'reply', 'action']).nullish(),
  assigneeIds: z.array(z.string().uuid()).max(MAX_ASSIGNEES).optional(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  requestReceipts: z.boolean().optional(),
};
export const messageMetaSchema = z.object(messageMetaShape);

/** Pick only the meta fields from a parsed body (undefined when none were given). */
export function metaOf(b: MessageMetaInput): MessageMetaInput | null {
  const m: MessageMetaInput = {};
  if (b.intent !== undefined) m.intent = b.intent;
  if (b.assigneeIds !== undefined) m.assigneeIds = b.assigneeIds;
  if (b.dueAt !== undefined) m.dueAt = b.dueAt;
  if (b.requestReceipts !== undefined) m.requestReceipts = b.requestReceipts;
  return Object.keys(m).length ? m : null;
}

export interface MetaPlan {
  intent: { kind: IntentKind; dueAt: string | null; targets: string[] } | null;
  receipts: boolean;
  automatic: boolean;
}

/** People (from `ids`) who are active, not apps, and can see the channel. */
export async function whoCanSee(wid: string, channel: Pick<Channel, 'id' | 'kind'>, ids: string[], db?: Queryable): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await q<{ user_id: string }>(
    `SELECT wm.user_id FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id=$1 AND wm.user_id = ANY($2) AND wm.deactivated_at IS NULL AND NOT u.is_bot
       AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=$3 AND cm.user_id=wm.user_id)
            OR ($4 = 'public' AND wm.role <> 'guest'))`,
    [wid, ids, channel.id, channel.kind],
    db,
  );
  const ok = new Set(rows.map((r) => r.user_id));
  return ids.filter((id) => ok.has(id)); // keep the caller's order
}

async function dmMemberIds(channel: Pick<Channel, 'id' | 'kind'>): Promise<string[]> {
  if (channel.kind !== 'dm' && channel.kind !== 'group_dm') return [];
  const rows = await q<{ user_id: string }>(`SELECT user_id FROM channel_members WHERE channel_id=$1`, [channel.id]);
  return rows.map((r) => r.user_id);
}

/**
 * Validate a new message's tag / assignees / receipt request before it is stored.
 * Explicit assignees must be able to see the conversation (400 otherwise); default targets
 * (mentions, DM members) quietly skip anyone who can't.
 */
export async function prepareMessageMeta(
  t: Tenant,
  channel: Pick<Channel, 'id' | 'kind' | 'postingPolicy'>,
  input: MessageMetaInput | null,
  mentions: string[],
  body: string,
): Promise<MetaPlan> {
  const receipts = receiptsFor(t.role, channel, body, input?.requestReceipts, t.settings);
  const automatic = receipts && !input?.requestReceipts;
  const kind = input?.intent ?? null;
  if (!kind) return { intent: null, receipts, automatic };
  let targets: string[] = [];
  if (kind === 'action' && input?.assigneeIds) {
    const wanted = [...new Set(input.assigneeIds)];
    targets = await visibleAmong(t.workspace.id, t.userId, await whoCanSee(t.workspace.id, channel, wanted)); // clients
    if (targets.length !== wanted.length) throw badRequest("Some assignees can't see this conversation", 'invalid_assignees');
  } else if (kind !== 'fyi') {
    // Keep the order people were mentioned in (group members after direct mentions).
    const order = extractMentions(body);
    const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
    const ordered = [...mentions].sort((x, y) => rank(x) - rank(y));
    const base = defaultIntentTargets(t.userId, ordered, { kind: channel.kind, memberIds: await dmMemberIds(channel) });
    targets = await visibleAmong(t.workspace.id, t.userId, await whoCanSee(t.workspace.id, channel, base)); // clients
  }
  const dueAt = kind === 'action' && input?.dueAt ? new Date(input.dueAt).toISOString() : null;
  return { intent: { kind, dueAt, targets: targets.slice(0, MAX_ASSIGNEES) }, receipts, automatic };
}

/** Store a prepared plan for a freshly inserted message (call inside the posting transaction). */
export async function saveMessageMeta(db: Queryable, t: Tenant, plan: MetaPlan, messageId: string, channelId: string) {
  if (plan.intent) {
    await q(
      `INSERT INTO message_intents (message_id, workspace_id, channel_id, kind, due_at) VALUES ($1,$2,$3,$4,$5)`,
      [messageId, t.workspace.id, channelId, plan.intent.kind, plan.intent.dueAt],
      db,
    );
    if (plan.intent.targets.length) {
      await q(
        `INSERT INTO message_intent_targets (message_id, user_id, workspace_id, position)
         SELECT $1, u, $2, n FROM unnest($3::uuid[]) WITH ORDINALITY AS x(u, n) ON CONFLICT DO NOTHING`,
        [messageId, t.workspace.id, plan.intent.targets],
        db,
      );
    }
  }
  if (plan.receipts) {
    await q(`INSERT INTO message_receipt_requests (message_id, workspace_id, automatic) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [
      messageId,
      t.workspace.id,
      plan.automatic,
    ], db);
  }
}

/** Replace (or clear) the tag on an existing message, keeping the progress of people who stay. */
export async function replaceIntent(t: Tenant, msg: any, channel: Channel, input: MessageMetaInput) {
  const plan = await prepareMessageMeta(t, channel, { intent: input.intent ?? null, assigneeIds: input.assigneeIds, dueAt: input.dueAt, requestReceipts: false }, msg.mentions ?? [], msg.body);
  await tx(async (c) => {
    if (!plan.intent) {
      await q(`DELETE FROM message_intents WHERE message_id=$1 AND workspace_id=$2`, [msg.id, t.workspace.id], c);
      return;
    }
    const prev = await one(`SELECT kind FROM message_intents WHERE message_id=$1 AND workspace_id=$2 FOR UPDATE`, [msg.id, t.workspace.id], c);
    if (prev) {
      await q(`UPDATE message_intents SET kind=$2, due_at=$3 WHERE message_id=$1`, [msg.id, plan.intent.kind, plan.intent.dueAt], c);
      // Progress means something different for another kind, so it only carries over within a kind.
      if (prev.kind !== plan.intent.kind) await q(`DELETE FROM message_intent_targets WHERE message_id=$1`, [msg.id], c);
      else await q(`DELETE FROM message_intent_targets WHERE message_id=$1 AND NOT (user_id = ANY($2))`, [msg.id, plan.intent.targets], c);
      if (plan.intent.targets.length) {
        await q(
          `INSERT INTO message_intent_targets (message_id, user_id, workspace_id, position)
           SELECT $1, u, $2, n FROM unnest($3::uuid[]) WITH ORDINALITY AS x(u, n)
           ON CONFLICT (message_id, user_id) DO UPDATE SET position = EXCLUDED.position`,
          [msg.id, t.workspace.id, plan.intent.targets],
          c,
        );
      }
    } else {
      await saveMessageMeta(c, t, { ...plan, receipts: false }, msg.id, msg.channel_id);
    }
  });
}

// ---------------------------------------------------------------- realtime

/** Re-broadcast a message (with its fresh intent) to everyone in the conversation. */
export async function broadcastMessage(workspaceId: string, messageId: string, viewerId: string) {
  const row = await one(`SELECT * FROM messages WHERE id=$1 AND workspace_id=$2`, [messageId, workspaceId]);
  if (!row) return null;
  const [message] = await hydrateMessages([row], viewerId, undefined, { raw: true });
  emit()?.to(rooms.ch(row.channel_id)).emit('message.updated', { message: { ...message, saved: undefined } });
  return viewerId ? (await redactMessages([message], viewerId))[0] : message; // clients: the caller's view
}

/**
 * "Needs reply" tracking, run after every new message: a thread reply answers the root's
 * request; in a DM, any later message from a target answers the open requests there.
 */
export async function onMessagePosted(t: Tenant, m: Message, channel: Pick<Channel, 'id' | 'kind'>) {
  const wid = t.workspace.id;
  let answered: { message_id: string }[] = [];
  if (m.parentId) {
    answered = await q(
      `UPDATE message_intent_targets tg SET done_at = now()
       FROM message_intents i
       WHERE i.message_id = tg.message_id AND tg.message_id=$1 AND tg.user_id=$2 AND tg.workspace_id=$3
         AND tg.done_at IS NULL AND i.kind='reply' AND i.closed_at IS NULL
       RETURNING tg.message_id`,
      [m.parentId, t.userId, wid],
    );
  } else if (channel.kind === 'dm' || channel.kind === 'group_dm') {
    answered = await q(
      `UPDATE message_intent_targets tg SET done_at = now()
       FROM message_intents i JOIN messages im ON im.id = i.message_id
       WHERE i.message_id = tg.message_id AND i.channel_id=$1 AND tg.user_id=$2 AND tg.workspace_id=$3
         AND tg.done_at IS NULL AND i.kind='reply' AND i.closed_at IS NULL
         AND im.user_id <> $2 AND im.created_at < $4
       RETURNING tg.message_id`,
      [channel.id, t.userId, wid, m.createdAt],
    );
  }
  for (const id of new Set(answered.map((a) => a.message_id))) await broadcastMessage(wid, id, t.userId);
}

// ---------------------------------------------------------------- lists

/** Visible-channel test for `c` (channel) and `wm` (the viewer's membership row). */
const VISIBLE = `(EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=wm.user_id)
                  OR (c.kind='public' AND wm.role <> 'guest'))`;

async function toItems(rows: any[], viewerId: string): Promise<ActionListItem[]> {
  const msgs = await hydrateMessages(rows, viewerId);
  const now = Date.now();
  return msgs.map((message, i) => {
    const r = rows[i];
    const dueAt = r.due_at ?? null;
    return {
      message,
      channelName: r.channel_name,
      channelKind: r.channel_kind,
      kind: r.intent_kind,
      dueAt,
      overdue: !!dueAt && new Date(dueAt).getTime() < now,
    };
  });
}

/**
 * Open action items assigned to `userId` in `workspaceId`: "Action needed" messages where
 * they are an assignee, haven't ticked Done, the item isn't closed, and they can still see
 * the conversation. Ordered by due date (soonest first, undated last), then newest.
 *
 * Returns `ActionListItem[]` (from @huddle/shared):
 *   {
 *     message: Message;        // hydrated, incl. message.intent = { kind, dueAt, closedAt, closedBy, targets[{ userId, doneAt }] }
 *     channelName: string;     // channel name (DMs: internal name; label DMs from the client's channel list)
 *     channelKind: ChannelKind;
 *     kind: 'action' | 'reply';
 *     dueAt: string | null;    // ISO
 *     overdue: boolean;        // due date passed
 *   }
 *
 * With `{ includeReplies: true }` it also returns "Needs reply" messages still waiting for
 * the user's reply (used by the "Assigned to me" page).
 */
export async function listOpenActionItemsForUser(
  workspaceId: string,
  userId: string,
  opts: { includeReplies?: boolean; limit?: number } = {},
): Promise<ActionListItem[]> {
  const rows = await q(
    `SELECT m.*, c.name AS channel_name, c.kind AS channel_kind, i.kind AS intent_kind, i.due_at
     FROM message_intent_targets tg
     JOIN message_intents i ON i.message_id = tg.message_id
     JOIN messages m ON m.id = i.message_id
     JOIN channels c ON c.id = m.channel_id
     JOIN workspace_members wm ON wm.workspace_id = tg.workspace_id AND wm.user_id = tg.user_id AND wm.deactivated_at IS NULL
     WHERE tg.workspace_id=$1 AND tg.user_id=$2 AND tg.done_at IS NULL AND i.closed_at IS NULL
       AND i.kind = ANY($3) AND m.user_id <> $2 AND ${VISIBLE} AND ${messageSeesSql('m', '$1', '$2')}
     ORDER BY i.due_at ASC NULLS LAST, m.created_at DESC LIMIT $4`,
    [workspaceId, userId, opts.includeReplies ? ['action', 'reply'] : ['action'], opts.limit ?? 200],
  );
  return toItems(rows, userId);
}

/** Messages `userId` sent that are still waiting on someone (open, with outstanding people). */
export async function listWaitingOnOthers(workspaceId: string, userId: string): Promise<ActionListItem[]> {
  const rows = await q(
    `SELECT m.*, c.name AS channel_name, c.kind AS channel_kind, i.kind AS intent_kind, i.due_at
     FROM message_intents i
     JOIN messages m ON m.id = i.message_id
     JOIN channels c ON c.id = m.channel_id
     JOIN workspace_members wm ON wm.workspace_id = i.workspace_id AND wm.user_id = $2 AND wm.deactivated_at IS NULL
     WHERE i.workspace_id=$1 AND m.user_id=$2 AND i.kind IN ('action','reply') AND i.closed_at IS NULL
       AND EXISTS (SELECT 1 FROM message_intent_targets tg WHERE tg.message_id = i.message_id AND tg.done_at IS NULL)
       AND ${VISIBLE}
     ORDER BY i.due_at ASC NULLS LAST, m.created_at DESC LIMIT 200`,
    [workspaceId, userId],
  );
  return toItems(rows, userId);
}

// ---------------------------------------------------------------- read receipts

/**
 * Receipt counts for messages the caller may see receipts for: they sent it or are an admin,
 * receipts were requested, and they can see the conversation. Everyone else gets nothing.
 * Recipients = current active members of the conversation except the sender and apps.
 */
async function receiptRows(t: Tenant, ids: string[], withLists: boolean) {
  if (!t.settings.allowReadReceipts || !ids.length) return [];
  return q(
    `WITH target AS (
       SELECT m.id, m.channel_id, m.user_id AS author_id
       FROM message_receipt_requests r
       JOIN messages m ON m.id = r.message_id
       JOIN channels c ON c.id = m.channel_id
       JOIN workspace_members wm ON wm.workspace_id = r.workspace_id AND wm.user_id = $2
       WHERE r.workspace_id=$1 AND r.message_id = ANY($3) AND (m.user_id = $2 OR $4) AND ${VISIBLE}
     ), recipients AS (
       SELECT tg.id AS message_id, cm.user_id, mr.seen_at
       FROM target tg
       JOIN channel_members cm ON cm.channel_id = tg.channel_id AND cm.user_id <> tg.author_id
         AND huddle_client_sees($1, $2, cm.user_id) -- clients: "seen by" only counts people the asker may see
       JOIN users u ON u.id = cm.user_id AND NOT u.is_bot
       JOIN workspace_members wm ON wm.workspace_id = $1 AND wm.user_id = cm.user_id AND wm.deactivated_at IS NULL
       LEFT JOIN message_reads mr ON mr.message_id = tg.id AND mr.user_id = cm.user_id
     )
     SELECT tg.id AS message_id, tg.channel_id, tg.author_id,
       count(rc.user_id)::int AS total, count(rc.seen_at)::int AS seen
       ${withLists ? `, COALESCE(json_agg(json_build_object('userId', rc.user_id, 'seenAt', rc.seen_at) ORDER BY rc.seen_at NULLS LAST) FILTER (WHERE rc.user_id IS NOT NULL), '[]') AS people` : ''}
     FROM target tg LEFT JOIN recipients rc ON rc.message_id = tg.id
     GROUP BY tg.id, tg.channel_id, tg.author_id`,
    [t.workspace.id, t.userId, ids, isAdmin(t.role)],
  );
}

export async function receiptSummaries(t: Tenant, ids: string[]): Promise<ReceiptSummary[]> {
  const rows = await receiptRows(t, ids, false);
  return rows.map((r) => ({ messageId: r.message_id, seen: r.seen, total: r.total }));
}

export async function receiptDetail(t: Tenant, id: string): Promise<ReceiptDetail | null> {
  const [r] = await receiptRows(t, [id], true);
  if (!r) return null;
  const people = r.people as { userId: string; seenAt: string | null }[];
  return {
    messageId: r.message_id,
    seen: r.seen,
    total: r.total,
    seenBy: people.filter((p) => p.seenAt).map((p) => ({ userId: p.userId, seenAt: new Date(p.seenAt!).toISOString() })),
    notSeen: people.filter((p) => !p.seenAt).map((p) => p.userId),
  };
}

/**
 * The caller saw these messages on screen. Only their own receipt is recorded, only for
 * messages that request receipts, that they didn't send, in conversations they belong to.
 * Returns the ids that were newly recorded.
 */
export async function recordSeen(t: Tenant, ids: string[]): Promise<string[]> {
  if (!t.settings.allowReadReceipts) return [];
  const uniq = [...new Set(ids)].slice(0, MAX_SEEN_BATCH);
  if (!uniq.length) return [];
  const rows = await q<{ message_id: string }>(
    `INSERT INTO message_reads (message_id, user_id, workspace_id)
     SELECT r.message_id, $2, $1
     FROM message_receipt_requests r
     JOIN messages m ON m.id = r.message_id
     JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = $2
     WHERE r.workspace_id=$1 AND r.message_id = ANY($3) AND m.user_id <> $2 AND huddle_client_sees($1, $2, m.user_id)
     ON CONFLICT DO NOTHING RETURNING message_id`,
    [t.workspace.id, t.userId, uniq],
  );
  const fresh = rows.map((r) => r.message_id);
  if (fresh.length) await pushReceiptCounts(t.workspace.id, fresh);
  return fresh;
}

/** Live "Seen by N of M" for the sender's and the conversation's admins' devices only. */
async function pushReceiptCounts(wid: string, ids: string[]) {
  const io = emit();
  if (!io) return;
  const rows = await q(
    `SELECT m.id, m.channel_id, m.user_id AS author_id,
       (SELECT count(*)::int FROM channel_members cm JOIN users u ON u.id=cm.user_id AND NOT u.is_bot
          JOIN workspace_members wm ON wm.workspace_id=$1 AND wm.user_id=cm.user_id AND wm.deactivated_at IS NULL
          WHERE cm.channel_id=m.channel_id AND cm.user_id<>m.user_id AND huddle_client_sees($1, m.user_id, cm.user_id)) AS total,
       (SELECT count(*)::int FROM message_reads mr JOIN channel_members cm ON cm.channel_id=m.channel_id AND cm.user_id=mr.user_id
          JOIN users u ON u.id=mr.user_id AND NOT u.is_bot
          JOIN workspace_members wm ON wm.workspace_id=$1 AND wm.user_id=mr.user_id AND wm.deactivated_at IS NULL
          WHERE mr.message_id=m.id AND mr.user_id<>m.user_id AND huddle_client_sees($1, m.user_id, mr.user_id)) AS seen,
       ARRAY(SELECT cm.user_id FROM channel_members cm JOIN workspace_members wm ON wm.workspace_id=$1 AND wm.user_id=cm.user_id
          WHERE cm.channel_id=m.channel_id AND wm.role IN ('owner','admin') AND wm.deactivated_at IS NULL) AS admins
     FROM messages m WHERE m.workspace_id=$1 AND m.id = ANY($2)`,
    [wid, ids],
  );
  for (const r of rows) {
    const payload = { workspaceId: wid, channelId: r.channel_id, summary: { messageId: r.id, seen: r.seen, total: r.total } };
    const to = new Set<string>([r.author_id, ...(r.admins as string[])]);
    for (const uid of to) io.to(rooms.member(wid, uid)).emit('receipts.updated', payload);
  }
}

/** Validate a scheduled message's tag now (so mistakes show up when scheduling, not at send time). */
export async function checkScheduledMeta(t: Tenant, channel: Pick<Channel, 'id' | 'kind' | 'postingPolicy'>, meta: MessageMetaInput | null, body: string) {
  if (!meta) return null;
  await prepareMessageMeta(t, channel, meta, (await resolveMentions(t.workspace.id, body)).mentions, body);
  return meta;
}
