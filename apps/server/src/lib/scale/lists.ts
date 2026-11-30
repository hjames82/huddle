import type { ActivityItem, AuditEntry, Member, SearchResult } from '@huddle/shared';
import { q } from '../../db';
import { onlineIn } from '../../realtime';
import { MEMBER_SELECT, hydrateMessages, toChannel, toMember } from '../serialize';
import type { Tenant } from '../tenant';
import { visibleMembers } from '../harden';
import { parse, z } from '../validate';
import { exactTs, pageOf, type PageReq } from './paginate';
import { messageSeesSql } from '../clients/scope';

/**
 * scale (P1-2): the paginated versions of list endpoints. Each orders by a unique key (a sort
 * column plus the row id) so `nextCursor` resumes exactly after the last row returned.
 */

/** Visible channels filter: member of, or public (non-guests). $2 = viewer, $3 = role. */
const VISIBLE = `(EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2)
                  OR (c.kind='public' AND $3::text <> 'guest'))`;

const MEMBER_SORTED = MEMBER_SELECT.replace('SELECT wm.*,', 'SELECT wm.*, lower(u.display_name) AS sort_name,');

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function membersPage(t: Tenant, pg: PageReq, text: string, isAdmin: boolean, humansOnly = false): Promise<{ members: Member[]; nextCursor: string | null }> {
  const [name, id] = (pg.cursor ?? [null, null]) as [string | null, string | null];
  const rows = await q(
    `${MEMBER_SORTED} WHERE wm.workspace_id=$1
       AND ($2::boolean OR wm.deactivated_at IS NULL)
       AND ($3::text IS NULL OR (lower(u.display_name), wm.user_id) > ($3, $4::uuid))
       AND ($5::text = '' OR u.display_name ILIKE $6 OR wm.title ILIKE $6)
       AND (NOT $8::boolean OR NOT u.is_bot) -- polish: admin lists of people leave bots out (?bots=0)
     ORDER BY lower(u.display_name), wm.user_id LIMIT $7`,
    [t.workspace.id, isAdmin, name, id, text, `%${escapeLike(text)}%`, pg.limit! + 1, humansOnly],
  );
  const page = pageOf(rows, pg.limit!, (r) => [r.sort_name, r.user_id]);
  const online = new Set(onlineIn(t.workspace.id));
  // harden: guests only see people they share a conversation with (a page can come back short).
  const members = await visibleMembers(t, page.rows.map((r) => toMember(r)));
  return { members: members.map((m) => ({ ...m, online: online.has(m.userId) })), nextCursor: page.nextCursor };
}

const AuditQ = z.object({
  action: z.string().trim().max(80).optional(),
  from: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  to: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
});

export const toAuditEntry = (r: any): AuditEntry => ({
  id: r.id,
  workspaceId: r.workspace_id,
  actorId: r.actor_id,
  actorName: r.actor_name,
  action: r.action,
  targetType: r.target_type,
  targetId: r.target_id,
  metadata: r.metadata,
  createdAt: r.created_at,
});

/** "2026-01-31" as the end of a range means the whole day. */
export const rangeEnd = (to: string | undefined) => (to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999999Z` : to ?? null);

export async function auditPage(workspaceId: string, pg: PageReq, query: unknown): Promise<{ entries: AuditEntry[]; nextCursor: string | null }> {
  const f = parse(AuditQ, query);
  const [at, id] = (pg.cursor ?? [null, null]) as [string | null, string | null];
  const rows = await q(
    `SELECT a.*, u.display_name AS actor_name, ${exactTs('a.created_at')} AS cur_at FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.workspace_id=$1 AND ($2::timestamptz IS NULL OR (a.created_at, a.id) < ($2::timestamptz, $3::uuid))
       AND ($4::text IS NULL OR a.action LIKE $4 || '%') AND ($5::timestamptz IS NULL OR a.created_at >= $5) AND ($6::timestamptz IS NULL OR a.created_at <= $6)
     ORDER BY a.created_at DESC, a.id DESC LIMIT $7`,
    [workspaceId, at, id, f.action || null, f.from ?? null, rangeEnd(f.to), pg.limit! + 1],
  );
  const page = pageOf(rows, pg.limit!, (r) => [r.cur_at, r.id]);
  return { entries: page.rows.map(toAuditEntry), nextCursor: page.nextCursor };
}

export async function browsePage(t: Tenant, pg: PageReq, text: string) {
  const [arch, name, id] = (pg.cursor ?? [null, null, null]) as [boolean | null, string | null, string | null];
  const rows = await q(
    `SELECT c.*, EXISTS(SELECT 1 FROM channel_members x WHERE x.channel_id=c.id AND x.user_id=$2) AS is_member,
       (SELECT count(*) FROM channel_members x WHERE x.channel_id=c.id) AS member_count
     FROM channels c WHERE c.workspace_id=$1 AND c.kind='public'
       AND ($3::boolean IS NULL OR (c.is_archived, c.name, c.id) > ($3, $4, $5::uuid))
       AND ($6::text = '' OR c.name ILIKE $7 OR c.topic ILIKE $7 OR c.description ILIKE $7)
     ORDER BY c.is_archived, c.name, c.id LIMIT $8`,
    [t.workspace.id, t.userId, arch, name, id, text, `%${escapeLike(text)}%`, pg.limit! + 1],
  );
  const page = pageOf(rows, pg.limit!, (r) => [r.is_archived, r.name, r.id]);
  return { channels: page.rows.map(toChannel), nextCursor: page.nextCursor };
}

export async function channelMembersPage(channelId: string, pg: PageReq) {
  const [at, id] = (pg.cursor ?? [null, null]) as [string | null, string | null];
  const rows = await q(
    `SELECT user_id, ${exactTs('joined_at')} AS cur_at FROM channel_members WHERE channel_id=$1
       AND ($2::timestamptz IS NULL OR (joined_at, user_id) > ($2::timestamptz, $3::uuid))
     ORDER BY joined_at, user_id LIMIT $4`,
    [channelId, at, id, pg.limit! + 1],
  );
  const page = pageOf(rows, pg.limit!, (r) => [r.cur_at, r.user_id]);
  return { userIds: page.rows.map((r) => r.user_id as string), nextCursor: page.nextCursor };
}

export async function savedPage(t: Tenant, pg: PageReq): Promise<{ items: SearchResult[]; nextCursor: string | null }> {
  const [at, id] = (pg.cursor ?? [null, null]) as [string | null, string | null];
  const rows = await q(
    `SELECT m.*, c.name AS channel_name, ${exactTs('s.created_at')} AS cur_at FROM saved_items s
     JOIN messages m ON m.id=s.message_id JOIN channels c ON c.id=m.channel_id
     WHERE s.user_id=$2 AND s.workspace_id=$1 AND ${VISIBLE} AND ${messageSeesSql('m', '$1', '$2')}
       AND ($4::timestamptz IS NULL OR (s.created_at, s.message_id) < ($4::timestamptz, $5::uuid))
     ORDER BY s.created_at DESC, s.message_id DESC LIMIT $6`,
    [t.workspace.id, t.userId, t.role, at, id, pg.limit! + 1],
  );
  const page = pageOf(rows, pg.limit!, (r) => [r.cur_at, r.id]);
  const msgs = await hydrateMessages(page.rows, t.userId);
  return { items: msgs.map((m, i) => ({ message: m, channelName: page.rows[i].channel_name })), nextCursor: page.nextCursor };
}

export async function activityPage(t: Tenant, pg: PageReq): Promise<{ items: ActivityItem[]; nextCursor: string | null }> {
  const [at, id] = (pg.cursor ?? [null, null]) as [string | null, string | null];
  const rows = await q(
    `SELECT m.*, c.name AS channel_name, ${exactTs('m.created_at')} AS cur_at,
       CASE WHEN $2 = ANY(m.mentions) OR m.broadcast THEN 'mention' ELSE 'thread_reply' END AS activity_kind
     FROM messages m JOIN channels c ON c.id=m.channel_id
     JOIN channel_members cm ON cm.channel_id=c.id AND cm.user_id=$2
     WHERE m.workspace_id=$1 AND m.user_id <> $2 AND (
       $2 = ANY(m.mentions) OR m.broadcast OR
       (m.parent_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM messages p WHERE (p.id = m.parent_id AND p.user_id=$2)
            OR (p.parent_id = m.parent_id AND p.user_id=$2)))
     ) AND ${messageSeesSql('m', '$1', '$2')}
       AND ($3::timestamptz IS NULL OR (m.created_at, m.id) < ($3::timestamptz, $4::uuid))
     ORDER BY m.created_at DESC, m.id DESC LIMIT $5`,
    [t.workspace.id, t.userId, at, id, pg.limit! + 1],
  );
  const page = pageOf(rows, pg.limit!, (r) => [r.cur_at, r.id]);
  const msgs = await hydrateMessages(page.rows, t.userId);
  return { items: msgs.map((m, i) => ({ kind: page.rows[i].activity_kind, message: m, channelName: page.rows[i].channel_name })), nextCursor: page.nextCursor };
}

/** Paginate an in-memory list that is already sorted by `key` (small lists, e.g. profiles). */
export function pageArray<T>(items: T[], pg: PageReq, key: (x: T) => string): { items: T[]; nextCursor: string | null } {
  const after = (pg.cursor?.[0] as string | undefined) ?? null;
  const sorted = [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const rest = after === null ? sorted : sorted.filter((x) => key(x) > after);
  const page = pageOf(rest, pg.limit!, (x) => [key(x)]);
  return { items: page.rows, nextCursor: page.nextCursor };
}
