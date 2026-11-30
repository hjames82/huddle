import type { FastifyInstance } from 'fastify';
import { DELETED_USER_ID,
  extractPermalinks,
  MAX_UNFURLS,
  type Channel,
  type Message,
  type MessageRef,
  type QuotedMessage,
  type ThreadState,
  type ThreadSummary,
} from '@huddle/shared';
import { one, q } from '../db';
import { forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { hydrateMessages } from '../lib/serialize';
import { loadMessage, requireFeature, type Tenant } from '../lib/tenant';
import { emit, rooms } from '../realtime';
import { hiddenFor, messageSeesSql, whoSees } from '../lib/clients/scope';

/**
 * Threads, sharing, permalinks and unread tools.
 *
 * Security model for quotes and link previews: the content of a referenced message depends on
 * who is looking, so it is never put into channel-wide broadcasts. REST responses resolve refs
 * for the caller (`withRefs`), and realtime sends a per-viewer `message.refs` event to each
 * recipient's own devices (`emitRefs`).
 */

/** Channel alias `c` is visible to user $2 with role $3 (same rule as loadChannel). */
const VISIBLE = `(EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2)
                  OR (c.kind='public' AND $3::text <> 'guest'))`;

const REF_SELECT = `
  SELECT m.id, m.channel_id, m.user_id, m.parent_id, m.body, m.shared_message_id, m.created_at, m.edited_at,
    c.name AS channel_name, c.kind AS channel_kind,
    (SELECT count(*) FROM attachments a WHERE a.message_id = m.id) AS attachment_count
  FROM messages m JOIN channels c ON c.id = m.channel_id`;

const MAX_QUOTE = 4000;

function toRef(r: any): MessageRef {
  const isRoom = r.channel_kind === 'public' || r.channel_kind === 'private';
  return {
    id: r.id,
    channelId: r.channel_id,
    channelName: isRoom ? r.channel_name : '',
    channelKind: r.channel_kind,
    userId: r.user_id ?? DELETED_USER_ID, // harden: deleted account
    parentId: r.parent_id,
    body: r.body.length > MAX_QUOTE ? `${r.body.slice(0, MAX_QUOTE)}…` : r.body,
    attachmentCount: Number(r.attachment_count ?? 0),
    isShare: !!r.shared_message_id,
    createdAt: r.created_at,
    editedAt: r.edited_at,
  };
}

/** Ids of messages linked from a body (same workspace only, not itself). */
function linkedIds(wid: string, m: Pick<Message, 'id' | 'body' | 'sharedMessageId'>): string[] {
  return extractPermalinks(m.body)
    .filter((p) => p.workspaceId === wid && p.messageId !== m.id && p.messageId !== m.sharedMessageId)
    .map((p) => p.messageId)
    .slice(0, MAX_UNFURLS);
}

function refIds(wid: string, msgs: Message[]): string[] {
  const ids = new Set<string>();
  for (const m of msgs) {
    if (m.sharedMessageId) ids.add(m.sharedMessageId);
    for (const id of linkedIds(wid, m)) ids.add(id);
  }
  return [...ids];
}

function attach(wid: string, m: Message, visible: Map<string, MessageRef>): Message {
  let shared: QuotedMessage | null = null;
  if (m.sharedMessageId) {
    const ref = visible.get(m.sharedMessageId);
    shared = ref ? { available: true, message: ref } : { available: false, id: m.sharedMessageId };
  }
  const unfurls = linkedIds(wid, m)
    .map((id) => visible.get(id))
    .filter((r): r is MessageRef => !!r);
  return { ...m, shared, unfurls };
}

/** Resolve shared quotes and link previews for the caller. */
export async function withRefs(t: Tenant, msgs: Message[]): Promise<Message[]> {
  const wid = t.workspace.id;
  const ids = refIds(wid, msgs);
  const rows = ids.length
    ? await q(`${REF_SELECT} WHERE m.workspace_id=$1 AND m.id = ANY($4) AND ${VISIBLE} AND ${messageSeesSql('m', '$1', '$2')}`, [wid, t.userId, t.role, ids]) // clients
    : [];
  const visible = new Map(rows.map((r) => [r.id as string, toRef(r)]));
  return msgs.map((m) => attach(wid, m, visible));
}

/** Send each recipient of a message their own view of its quotes / link previews. */
export async function emitRefs(t: Tenant, m: Message) {
  const io = emit();
  const wid = t.workspace.id;
  const ids = refIds(wid, [m]);
  if (!io || ids.length === 0) return;
  const refs = await q(`${REF_SELECT} WHERE m.workspace_id=$1 AND m.id = ANY($2)`, [wid, ids]);
  const recipients = await q<{ user_id: string; role: string }>(
    `SELECT cm.user_id, wm.role FROM channel_members cm
     JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
     WHERE cm.channel_id=$1 AND cm.workspace_id=$2 AND wm.deactivated_at IS NULL`,
    [m.channelId, wid],
  );
  // clients: only people who may see the message itself hear about it, and each sees only refs by people they may see.
  const seers = await whoSees(wid, { user_id: m.userId, parent_id: m.parentId }, recipients.map((r) => r.user_id));
  const hiddenOf = new Map<string, Set<string>>();
  for (const r of recipients) if (r.role === 'guest' && seers.has(r.user_id)) hiddenOf.set(r.user_id, await hiddenFor(wid, r.user_id));
  if (recipients.length === 0) return;
  const refChannels = [...new Set(refs.map((r) => r.channel_id as string))];
  const memberships = refChannels.length
    ? await q(`SELECT channel_id, user_id FROM channel_members WHERE channel_id = ANY($1) AND user_id = ANY($2)`, [
        refChannels,
        recipients.map((r) => r.user_id),
      ])
    : [];
  const memberOf = new Set(memberships.map((x) => `${x.channel_id}|${x.user_id}`));

  // Group recipients by exactly which refs they may see, then emit once per group.
  const groups = new Map<string, { users: string[]; refs: any[] }>();
  for (const r of recipients) {
    if (!seers.has(r.user_id)) continue;
    const hidden = hiddenOf.get(r.user_id);
    const vis = refs.filter(
      (ref) => (memberOf.has(`${ref.channel_id}|${r.user_id}`) || (ref.channel_kind === 'public' && r.role !== 'guest')) && !(hidden && ref.user_id && hidden.has(ref.user_id)),
    );
    const key = vis.map((v) => v.id).sort().join(',');
    if (!groups.has(key)) groups.set(key, { users: [], refs: vis });
    groups.get(key)!.users.push(r.user_id);
  }
  for (const g of groups.values()) {
    const view = attach(wid, m, new Map(g.refs.map((r) => [r.id as string, toRef(r)])));
    io.to(g.users.map(rooms.user)).emit('message.refs', {
      workspaceId: wid,
      channelId: m.channelId,
      messageId: m.id,
      parentId: m.parentId,
      shared: view.shared ?? null,
      unfurls: view.unfurls ?? [],
    });
  }
}

// ---------------------------------------------------------------- history pages

// clients: $5 is the viewer; people they may not see (and their threads) aren't in their history.
const TIMELINE = `channel_id=$1 AND workspace_id=$2 AND (parent_id IS NULL OR also_in_channel) AND ${messageSeesSql('messages', '$2', '$5')}`;

/** Channel history: latest, `before`, `after`, or `around` a message (limit on each side). */
export async function channelPage(
  t: Tenant,
  cid: string,
  o: { before?: string; after?: string; around?: string; limit: number },
): Promise<{ messages: Message[]; hasMore: boolean; hasMoreAfter: boolean }> {
  const wid = t.workspace.id;
  let rows: any[];
  let hasMore = false;
  let hasMoreAfter = false;
  if (o.around) {
    let anchor = await one(`SELECT * FROM messages WHERE id=$1 AND channel_id=$2 AND workspace_id=$3 AND ${messageSeesSql('messages', '$3', '$4')}`, [o.around, cid, wid, t.userId]);
    if (!anchor) throw notFound('Message not found');
    // A plain thread reply isn't in the timeline: centre on its thread instead.
    if (anchor.parent_id && !anchor.also_in_channel) {
      anchor = await one(`SELECT * FROM messages WHERE id=$1 AND workspace_id=$2`, [anchor.parent_id, wid]);
      if (!anchor) throw notFound('Message not found');
    }
    // Compare in SQL (timestamps reach JS rounded to milliseconds).
    const at = `(SELECT created_at FROM messages WHERE id=$3)`;
    const [older, newer] = await Promise.all([
      q(`SELECT * FROM messages WHERE ${TIMELINE} AND created_at < ${at} ORDER BY created_at DESC LIMIT $4`, [cid, wid, anchor.id, o.limit + 1, t.userId]),
      q(`SELECT * FROM messages WHERE ${TIMELINE} AND created_at > ${at} ORDER BY created_at ASC LIMIT $4`, [cid, wid, anchor.id, o.limit + 1, t.userId]),
    ]);
    hasMore = older.length > o.limit;
    hasMoreAfter = newer.length > o.limit;
    rows = [...older.slice(0, o.limit).reverse(), anchor, ...newer.slice(0, o.limit)];
  } else if (o.after) {
    const r = await q(
      `SELECT * FROM messages WHERE ${TIMELINE}
         AND created_at > (SELECT created_at FROM messages WHERE id=$3 AND workspace_id=$2)
       ORDER BY created_at ASC LIMIT $4`,
      [cid, wid, o.after, o.limit + 1, t.userId],
    );
    hasMore = true; // the `after` message itself is older history the client already has
    hasMoreAfter = r.length > o.limit;
    rows = r.slice(0, o.limit);
  } else {
    const r = await q(
      `SELECT * FROM messages WHERE ${TIMELINE}
         AND ($3::uuid IS NULL OR created_at < (SELECT created_at FROM messages WHERE id=$3 AND workspace_id=$2))
       ORDER BY created_at DESC LIMIT $4`,
      [cid, wid, o.before ?? null, o.limit + 1, t.userId],
    );
    hasMore = r.length > o.limit;
    rows = r.slice(0, o.limit).reverse();
  }
  return { messages: await withRefs(t, await hydrateMessages(rows, t.userId)), hasMore, hasMoreAfter };
}

// ---------------------------------------------------------------- following

/** Users (from `ids`) who are active and can see channel `cid`. */
async function canSeeChannel(wid: string, cid: string, kind: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await q<{ user_id: string }>(
    `SELECT wm.user_id FROM workspace_members wm
     WHERE wm.workspace_id=$1 AND wm.user_id = ANY($2) AND wm.deactivated_at IS NULL
       AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=$3 AND cm.user_id=wm.user_id)
            OR ($4 = 'public' AND wm.role <> 'guest'))`,
    [wid, ids, cid, kind],
  );
  return rows.map((r) => r.user_id);
}

/** Followed threads with unread replies, per user. */
async function unreadThreadCounts(wid: string, userIds: string[]): Promise<Map<string, number>> {
  if (userIds.length === 0) return new Map();
  const rows = await q<{ user_id: string; n: number }>(
    `SELECT f.user_id, count(*)::int AS n
     FROM thread_follows f
     JOIN messages r ON r.id = f.thread_id
     JOIN channels c ON c.id = r.channel_id
     JOIN workspace_members wm ON wm.workspace_id = f.workspace_id AND wm.user_id = f.user_id
     WHERE f.workspace_id=$1 AND f.user_id = ANY($2) AND f.following
       AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=f.user_id)
            OR (c.kind='public' AND wm.role <> 'guest'))
       AND EXISTS (SELECT 1 FROM messages m WHERE m.parent_id=f.thread_id AND m.created_at > f.last_read_at AND m.user_id <> f.user_id AND huddle_client_sees(f.workspace_id, f.user_id, m.user_id))
     GROUP BY f.user_id`,
    [wid, userIds],
  );
  return new Map(rows.map((r) => [r.user_id, r.n]));
}

async function threadState(threadId: string, userId: string): Promise<ThreadState> {
  const r = await one(
    `SELECT f.following, f.last_read_at,
       (SELECT count(*) FROM messages m WHERE m.parent_id=f.thread_id AND m.created_at > f.last_read_at AND m.user_id <> f.user_id AND huddle_client_sees(f.workspace_id, f.user_id, m.user_id))::int AS unread
     FROM thread_follows f WHERE f.thread_id=$1 AND f.user_id=$2`,
    [threadId, userId],
  );
  return { threadId, following: !!r?.following, lastReadAt: r?.last_read_at ?? null, unreadCount: r?.unread ?? 0 };
}

/** Tell users (default: every follower) their new state for a thread. */
export async function emitThreadUpdates(wid: string, threadId: string, channelId: string, extraUserIds: string[] = []) {
  const io = emit();
  if (!io) return;
  const rows = await q(
    `SELECT f.user_id, f.following, f.last_read_at,
       (SELECT count(*) FROM messages m WHERE m.parent_id=f.thread_id AND m.created_at > f.last_read_at AND m.user_id <> f.user_id AND huddle_client_sees(f.workspace_id, f.user_id, m.user_id))::int AS unread
     FROM thread_follows f WHERE f.thread_id=$1 AND (f.following OR f.user_id = ANY($2))`,
    [threadId, extraUserIds],
  );
  const totals = await unreadThreadCounts(wid, rows.map((r) => r.user_id));
  for (const r of rows) {
    io.to(rooms.user(r.user_id)).emit('thread.updated', {
      workspaceId: wid,
      channelId,
      threadId,
      following: r.following,
      lastReadAt: r.last_read_at,
      unreadCount: r.unread,
      unreadThreads: totals.get(r.user_id) ?? 0,
    });
  }
}

/**
 * Called after any message is posted: auto-follow threads (author of the root, repliers and
 * people mentioned), push thread state, and send per-viewer quotes / link previews.
 */
export async function afterPost(t: Tenant, m: Message, channel: Pick<Channel, 'id' | 'kind'>) {
  const wid = t.workspace.id;
  if (m.parentId) {
    const root = await one(`SELECT id, user_id, mentions, created_at FROM messages WHERE id=$1 AND workspace_id=$2`, [m.parentId, wid]);
    if (root) {
      // The replier follows (again) and has read up to their own reply.
      await q(
        `INSERT INTO thread_follows (thread_id, user_id, workspace_id, following, last_read_at) VALUES ($1,$2,$3,true,$4)
         ON CONFLICT (thread_id, user_id) DO UPDATE SET following=true, last_read_at=GREATEST(thread_follows.last_read_at, $4), updated_at=now()`,
        [root.id, t.userId, wid, m.createdAt],
      );
      // The root's author and people mentioned in it follow unless they chose to unfollow.
      const passive = await canSeeChannel(wid, channel.id, channel.kind, [root.user_id, ...(root.mentions ?? [])].filter((u) => u !== t.userId));
      if (passive.length) {
        await q(
          `INSERT INTO thread_follows (thread_id, user_id, workspace_id, following, last_read_at)
           SELECT $1, u, $2, true, $3 FROM unnest($4::uuid[]) u ON CONFLICT (thread_id, user_id) DO NOTHING`,
          [root.id, wid, root.created_at, passive],
        );
      }
      // Being mentioned in a reply always (re)follows the thread.
      const mentioned = await canSeeChannel(wid, channel.id, channel.kind, m.mentions.filter((u) => u !== t.userId));
      if (mentioned.length) {
        await q(
          `INSERT INTO thread_follows (thread_id, user_id, workspace_id, following, last_read_at)
           SELECT $1, u, $2, true, $3 FROM unnest($4::uuid[]) u
           ON CONFLICT (thread_id, user_id) DO UPDATE SET following=true, updated_at=now()`,
          [root.id, wid, root.created_at, mentioned],
        );
      }
      await emitThreadUpdates(wid, root.id, channel.id, [t.userId]);
    }
  }
  await emitRefs(t, m);
}

async function setThreadRead(t: Tenant, threadId: string, at: string | null) {
  // Reading a thread you don't follow still remembers where you got to (following stays off).
  await q(
    `INSERT INTO thread_follows (thread_id, user_id, workspace_id, following, last_read_at)
     VALUES ($1,$2,$3,false,COALESCE($4::timestamptz, now()))
     ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at=COALESCE($4::timestamptz, now()), updated_at=now()`,
    [threadId, t.userId, t.workspace.id, at],
  );
}

/** Resolve the thread root a caller may see for `mid` (a root or one of its replies). */
async function loadRoot(t: Tenant, mid: string) {
  const { msg, channel } = await loadMessage(t, mid);
  if (!msg.parent_id) return { rootId: msg.id as string, channel };
  return { rootId: msg.parent_id as string, channel };
}

// ---------------------------------------------------------------- routes

export async function threadRoutes(app: FastifyInstance) {
  /** One message (for permalinks). 404 if the caller can't see it. */
  app.get('/messages/:mid', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { msg, channel } = await loadMessage(t, mid);
    const [message] = await withRefs(t, await hydrateMessages([msg], t.userId));
    return { message, channel };
  });

  /** "Mark unread from here": the channel (or thread, for replies) becomes unread at this message. */
  app.post('/messages/:mid/unread', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { scope } = parse(z.object({ scope: z.enum(['channel', 'thread']).optional() }), req.body);
    const { msg, ch, channel } = await loadMessage(t, mid);
    if (!channel.isMember) throw forbidden('Join the channel first');
    const lastReadAt = new Date(new Date(msg.created_at).getTime() - 1).toISOString();
    const asThread = msg.parent_id && (scope === 'thread' || (!scope && !msg.also_in_channel));
    if (asThread) {
      await setThreadRead(t, msg.parent_id, lastReadAt);
      await emitThreadUpdates(t.workspace.id, msg.parent_id, msg.channel_id, [t.userId]);
      return { lastReadAt, channelId: msg.channel_id, threadId: msg.parent_id };
    }
    await q(`UPDATE channel_members SET last_read_at=$3 WHERE channel_id=$1 AND user_id=$2`, [msg.channel_id, t.userId, lastReadAt]);
    const counts = await one(
      `SELECT
         (SELECT count(*) FROM messages m WHERE m.channel_id=$1 AND (m.parent_id IS NULL OR m.also_in_channel)
            AND m.created_at > $3 AND m.user_id <> $2 AND huddle_client_sees(m.workspace_id, $2, m.user_id))::int AS unread,
         (SELECT count(*) FROM messages m WHERE m.channel_id=$1 AND m.created_at > $3 AND m.user_id <> $2 AND huddle_client_sees(m.workspace_id, $2, m.user_id)
            AND ($4 IN ('dm','group_dm') OR $2 = ANY(m.mentions) OR m.broadcast))::int AS mentions`,
      [msg.channel_id, t.userId, lastReadAt, ch.kind],
    );
    emit()?.to(rooms.user(t.userId)).emit('channel.unread', {
      workspaceId: t.workspace.id,
      channelId: msg.channel_id,
      lastReadAt,
      unreadCount: counts.unread,
      mentionCount: counts.mentions,
    });
    return { lastReadAt, channelId: msg.channel_id, threadId: null };
  });

  /** Mark every channel read ("All read"). */
  app.post('/read-all', async (req) => {
    const t = req.tenant;
    const rows = await q<{ channel_id: string; last_read_at: string }>(
      `UPDATE channel_members SET last_read_at=now() WHERE workspace_id=$1 AND user_id=$2 RETURNING channel_id, last_read_at`,
      [t.workspace.id, t.userId],
    );
    const io = emit();
    for (const r of rows) {
      io?.to(rooms.user(t.userId)).emit('channel.read', { workspaceId: t.workspace.id, channelId: r.channel_id, lastReadAt: r.last_read_at });
    }
    return { channelIds: rows.map((r) => r.channel_id) };
  });

  /** Followed threads: every thread with unread replies first, then the rest by latest reply. */
  app.get('/threads', async (req) => {
    const t = req.tenant;
    const { before } = parse(z.object({ before: z.string().datetime({ offset: true }).optional() }), req.query);
    if (!t.settings.features.threads) return { threads: [], unreadThreads: 0, hasMore: false };
    const PAGE = 30;
    const base = `
      SELECT r.*, c.name AS channel_name, c.kind AS channel_kind, f.following, f.last_read_at AS follow_read_at,
        (SELECT count(*) FROM messages m WHERE m.parent_id=r.id AND m.created_at > f.last_read_at AND m.user_id <> $2 AND huddle_client_sees(m.workspace_id, $2, m.user_id))::int AS unread_count
      FROM thread_follows f
      JOIN messages r ON r.id=f.thread_id AND r.workspace_id=$1
      JOIN channels c ON c.id=r.channel_id
      WHERE f.workspace_id=$1 AND f.user_id=$2 AND f.following AND r.reply_count > 0 AND ${VISIBLE} AND ${messageSeesSql('r', '$1', '$2')}`;
    const unread = before
      ? []
      : await q(`SELECT * FROM (${base}) x WHERE unread_count > 0 ORDER BY last_reply_at DESC LIMIT 100`, [t.workspace.id, t.userId, t.role]);
    const read = await q(
      `SELECT * FROM (${base}) x WHERE unread_count = 0 AND ($4::timestamptz IS NULL OR last_reply_at < $4)
       ORDER BY last_reply_at DESC LIMIT $5`,
      [t.workspace.id, t.userId, t.role, before ?? null, PAGE + 1],
    );
    const hasMore = read.length > PAGE;
    const roots = [...unread, ...read.slice(0, PAGE)];
    const replyRows = roots.length
      ? await q(
          `SELECT * FROM (SELECT m.*, row_number() OVER (PARTITION BY m.parent_id ORDER BY m.created_at DESC) AS rn
             FROM messages m WHERE m.parent_id = ANY($1) AND m.workspace_id=$2 AND ${messageSeesSql('m', '$2', '$3')}) x
           WHERE rn <= 3 ORDER BY created_at`,
          [roots.map((r) => r.id), t.workspace.id, t.userId],
        )
      : [];
    const all = await withRefs(t, await hydrateMessages([...roots, ...replyRows], t.userId));
    const byId = new Map(all.map((m) => [m.id, m]));
    const threads: ThreadSummary[] = roots.map((r) => ({
      threadId: r.id,
      following: r.following,
      lastReadAt: r.follow_read_at,
      unreadCount: r.unread_count,
      root: byId.get(r.id)!,
      replies: replyRows.filter((x) => x.parent_id === r.id).map((x) => byId.get(x.id)!),
      channelId: r.channel_id,
      channelName: r.channel_kind === 'public' || r.channel_kind === 'private' ? r.channel_name : '',
      channelKind: r.channel_kind,
    }));
    const unreadThreads = (await unreadThreadCounts(t.workspace.id, [t.userId])).get(t.userId) ?? 0;
    return { threads, unreadThreads, hasMore };
  });

  app.get('/threads/unread', async (req) => {
    const t = req.tenant;
    if (!t.settings.features.threads) return { unreadThreads: 0 };
    return { unreadThreads: (await unreadThreadCounts(t.workspace.id, [t.userId])).get(t.userId) ?? 0 };
  });

  app.post('/threads/read-all', async (req, reply) => {
    const t = req.tenant;
    const rows = await q(
      `UPDATE thread_follows f SET last_read_at=now(), updated_at=now()
       FROM messages r WHERE r.id=f.thread_id AND f.workspace_id=$1 AND f.user_id=$2 AND f.following
         AND EXISTS (SELECT 1 FROM messages m WHERE m.parent_id=f.thread_id AND m.created_at > f.last_read_at AND m.user_id <> f.user_id AND huddle_client_sees(f.workspace_id, f.user_id, m.user_id))
       RETURNING f.thread_id, r.channel_id`,
      [t.workspace.id, t.userId],
    );
    for (const r of rows) await emitThreadUpdates(t.workspace.id, r.thread_id, r.channel_id, [t.userId]);
    reply.code(204);
  });

  app.get('/threads/:mid', async (req) => {
    const t = req.tenant;
    const { rootId } = await loadRoot(t, (req.params as { mid: string }).mid);
    return { state: await threadState(rootId, t.userId) };
  });

  for (const following of [true, false]) {
    app.route({
      method: following ? 'POST' : 'DELETE',
      url: '/threads/:mid/follow',
      handler: async (req) => {
        const t = req.tenant;
        requireFeature(t, 'threads');
        const { rootId, channel } = await loadRoot(t, (req.params as { mid: string }).mid);
        await q(
          `INSERT INTO thread_follows (thread_id, user_id, workspace_id, following, last_read_at) VALUES ($1,$2,$3,$4,now())
           ON CONFLICT (thread_id, user_id) DO UPDATE SET following=$4, updated_at=now()`,
          [rootId, t.userId, t.workspace.id, following],
        );
        await emitThreadUpdates(t.workspace.id, rootId, channel.id, [t.userId]);
        return { state: await threadState(rootId, t.userId) };
      },
    });
  }

  app.post('/threads/:mid/read', async (req) => {
    const t = req.tenant;
    const { rootId, channel } = await loadRoot(t, (req.params as { mid: string }).mid);
    await setThreadRead(t, rootId, null);
    await emitThreadUpdates(t.workspace.id, rootId, channel.id, [t.userId]);
    return { state: await threadState(rootId, t.userId) };
  });
}
