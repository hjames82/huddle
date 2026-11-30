import { DELETED_USER_ID, MENTION_RE, type Message, type Reaction } from '@huddle/shared';
import { one, q, type Queryable } from '../../db';
import { pollsFor } from '../collab/polls';

/**
 * clients: THE visibility filter.
 *
 * The rule itself is one SQL function, `huddle_client_sees(ws, viewer, author)` (migration
 * 014_clients.sql): staff see everyone, everyone sees staff, and between two guests where either
 * is a client only same-company clients see each other (while clientsSeeSameCompany is on).
 * `huddle_client_hidden(ws, viewer)` lists the people a viewer may not see ('{}' for staff).
 *
 * Everything here derives from those two functions:
 *  - `seesSql()` — the predicate that listing queries (history, threads, search, unreads, Today,
 *    activity, saved, pins, exports, notifications) add to their WHERE clause;
 *  - `hiddenFor()` — the same set in JS, for per-recipient realtime fan-out and redaction;
 *  - `redactMessages()` — per-viewer clean-up of hydrated messages (reactions, thread summaries,
 *    poll votes, assignees and mentions of hidden people), called by hydrateMessages.
 */

/**
 * SQL predicate: content written by `authorCol` is visible to `viewerExpr` in workspace `wsExpr`.
 * With parameters for ws/viewer the hidden list is computed once per query (InitPlan).
 * Deleted authors (NULL) stay visible (they render as "Deleted user").
 */
export function seesSql(authorCol: string, wsExpr: string, viewerExpr: string): string {
  return `(${authorCol} IS NULL OR ${authorCol} <> ALL((SELECT huddle_client_hidden(${wsExpr}::uuid, ${viewerExpr}::uuid))::uuid[]))`;
}

/**
 * SQL predicate for a message row alias `m`: its author is visible, and so is its thread root's
 * author (a reply in a thread a client can't see is hidden too, even when staff wrote it).
 */
export function messageSeesSql(m: string, wsExpr: string, viewerExpr: string): string {
  return `(${seesSql(`${m}.user_id`, wsExpr, viewerExpr)} AND ${seesSql(`${m}.on_behalf_of`, wsExpr, viewerExpr)} AND (${m}.parent_id IS NULL OR ${seesSql(`(SELECT hp.user_id FROM messages hp WHERE hp.id = ${m}.parent_id)`, wsExpr, viewerExpr)}))`;
}

/** Row-wise `messageSeesSql` for queries whose workspace isn't a parameter (uses `${m}.workspace_id`). */
export function messageSeesRowSql(m: string, viewerExpr: string): string {
  return `(huddle_client_sees(${m}.workspace_id, ${viewerExpr}::uuid, ${m}.user_id) AND huddle_client_sees(${m}.workspace_id, ${viewerExpr}::uuid, ${m}.on_behalf_of) AND (${m}.parent_id IS NULL OR huddle_client_sees(${m}.workspace_id, ${viewerExpr}::uuid, (SELECT hp.user_id FROM messages hp WHERE hp.id = ${m}.parent_id))))`;
}

/** Row-wise form for queries that check many viewers at once (e.g. notification recipients). */
export function seesRowSql(authorCol: string, wsExpr: string, viewerExpr: string): string {
  return `huddle_client_sees(${wsExpr}::uuid, ${viewerExpr}::uuid, ${authorCol}::uuid)`;
}

/** The people `viewerId` may not see in this workspace (empty for staff). */
export async function hiddenFor(workspaceId: string, viewerId: string, db?: Queryable): Promise<Set<string>> {
  const r = await one<{ ids: string[] }>(`SELECT huddle_client_hidden($1::uuid, $2::uuid) AS ids`, [workspaceId, viewerId], db);
  return new Set(r?.ids ?? []);
}

/** Can `viewerId` see `authorId`'s content? */
export async function clientSees(workspaceId: string, viewerId: string, authorId: string | null | undefined, db?: Queryable): Promise<boolean> {
  if (!authorId || authorId === viewerId) return true;
  const r = await one<{ ok: boolean }>(`SELECT huddle_client_sees($1::uuid, $2::uuid, $3::uuid) AS ok`, [workspaceId, viewerId, authorId], db);
  return r?.ok !== false;
}

/** Of `userIds`, those `viewerId` may see. */
export async function visibleAmong(workspaceId: string, viewerId: string, userIds: string[], db?: Queryable): Promise<string[]> {
  if (!userIds.length) return [];
  const hidden = await hiddenFor(workspaceId, viewerId, db);
  return hidden.size ? userIds.filter((u) => !hidden.has(u)) : userIds;
}

/** Of `userIds`, those who may see message `msg` (its author and its thread root's author). */
export async function whoSees(workspaceId: string, msg: { id?: string; user_id: string | null; parent_id: string | null; on_behalf_of?: string | null }, userIds: string[], db?: Queryable): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const rows = await q<{ u: string }>(
    `SELECT u FROM unnest($2::uuid[]) u
     WHERE huddle_client_sees($1, u, $3::uuid) AND huddle_client_sees($1, u, $5::uuid)
       AND ($4::uuid IS NULL OR huddle_client_sees($1, u, (SELECT p.user_id FROM messages p WHERE p.id = $4)))`,
    [workspaceId, userIds, msg.user_id, msg.parent_id, msg.on_behalf_of ?? null],
    db,
  );
  return new Set(rows.map((r) => r.u));
}

/** The viewer's client record (null for anyone who isn't a client). */
export async function clientRecord(workspaceId: string, userId: string, db?: Queryable): Promise<{ company: string } | null> {
  const r = await one(`SELECT client_company FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND role='guest' AND is_client`, [workspaceId, userId], db);
  return r ? { company: r.client_company as string } : null;
}

/** How a hidden person is named when staff mention them in a message a client can read. */
export const HIDDEN_PERSON_TEXT = '@a guest';

export function redactMentions(body: string, hidden: Set<string>): string {
  if (!body || !hidden.size) return body;
  return body.replace(MENTION_RE, (tok, id: string) => (hidden.has(id) ? HIDDEN_PERSON_TEXT : tok));
}

export function filterReactions(reactions: Reaction[], hidden: Set<string>): Reaction[] {
  if (!hidden.size) return reactions;
  return reactions.map((r) => ({ ...r, userIds: r.userIds.filter((u) => !hidden.has(u)) })).filter((r) => r.userIds.length > 0);
}

/** A message by someone the viewer may not see: nothing of it survives. */
function unavailable(m: Message): Message {
  return {
    ...m,
    userId: DELETED_USER_ID,
    body: '',
    mentions: [],
    reactions: [],
    attachments: [],
    replyCount: 0,
    replyUserIds: [],
    lastReplyAt: null,
    sharedMessageId: null,
    shared: null,
    unfurls: [],
    gif: null,
    previews: [],
    poll: null,
    intent: undefined,
    blocks: undefined,
    deleted: true,
    unavailable: true,
  } as Message;
}

/**
 * Per-viewer clean-up of hydrated messages. A no-op (one cheap query) for staff. Keeps the array
 * aligned with its input (callers zip it with their rows): a message by a hidden author becomes an
 * empty "unavailable" placeholder — listing queries already leave those out with `seesSql`.
 */
export async function redactMessages(msgs: Message[], viewerId: string, db?: Queryable): Promise<Message[]> {
  if (!msgs.length || !viewerId) return msgs;
  const hidden = await hiddenFor(msgs[0].workspaceId, viewerId, db);
  if (!hidden.size) return msgs;
  const threaded = msgs.filter((m) => m.replyCount > 0 && !hidden.has(m.userId)).map((m) => m.id);
  const polled = msgs.filter((m) => m.poll && !hidden.has(m.userId)).map((m) => m.id);
  const [replies, polls] = await Promise.all([
    threaded.length
      ? q<{ parent_id: string; n: number; last: string | null }>(
          `SELECT parent_id, count(*)::int AS n, max(created_at) AS last FROM messages
           WHERE parent_id = ANY($1) AND (user_id IS NULL OR user_id <> ALL($2::uuid[])) GROUP BY parent_id`,
          [threaded, [...hidden]],
          db,
        )
      : Promise.resolve([]),
    polled.length ? pollsFor(polled, null, db, [...hidden]) : Promise.resolve(new Map()),
  ]);
  const replyMap = new Map(replies.map((r) => [r.parent_id, r]));
  const parentIds = [...new Set(msgs.filter((m) => m.parentId).map((m) => m.parentId!))];
  const parents = parentIds.length ? await q<{ id: string; user_id: string | null }>(`SELECT id, user_id FROM messages WHERE id = ANY($1)`, [parentIds], db) : [];
  const hiddenThreads = new Set(parents.filter((p) => p.user_id && hidden.has(p.user_id)).map((p) => p.id));
  return msgs.map((m) => {
    const behalf = (m as { onBehalfOf?: string }).onBehalfOf;
    if (hidden.has(m.userId) || (behalf && hidden.has(behalf)) || (m.parentId && hiddenThreads.has(m.parentId))) return unavailable(m);
    const out: Message = {
      ...m,
      body: redactMentions(m.body, hidden),
      mentions: m.mentions.filter((u) => !hidden.has(u)),
      reactions: filterReactions(m.reactions, hidden),
      replyUserIds: (m.replyUserIds ?? []).filter((u) => !hidden.has(u)),
    };
    if (m.replyCount > 0) {
      const r = replyMap.get(m.id);
      out.replyCount = r?.n ?? 0;
      out.lastReplyAt = r?.last ?? null;
    }
    if (m.poll) out.poll = polls.get(m.id) ?? m.poll;
    const intent = (m as any).intent;
    if (intent?.targets) (out as any).intent = { ...intent, targets: intent.targets.filter((x: { userId: string }) => !hidden.has(x.userId)) };
    return out;
  });
}
