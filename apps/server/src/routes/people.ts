import type { FastifyInstance, FastifyRequest } from 'fastify';
import { messageSeesSql } from '../lib/clients/scope';
import {
  canDeleteFile,
  canManageUserGroups,
  groupHandleProblem,
  hasSearchCriteria,
  isValidTimeZone,
  normalizeGroupHandle,
  parseSearchQuery,
  type FileItem,
  type FileTextMatch,
  type ParsedSearch,
  type SearchResult,
  type SearchSort,
  type SidebarState,
} from '@huddle/shared';
import { one, pool, q, tx } from '../db';
import { requireUser } from '../lib/auth';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { hit, LIMITS } from '../lib/ratelimit';
import { parse, z } from '../lib/validate';
import { withRefs } from './threads';
import { hydrateMessages, MEMBER_SELECT, toAttachment, toChannel, toMember, toUser } from '../lib/serialize';
import { addChannelMembers, loadMessage, resolveTenant, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { storage } from '../lib/storage';
import { GROUP_SELECT, toGroup } from '../lib/groups';
import { emit, onlineIn, rooms } from '../realtime';
import { emitMemberUpdated, visibleMembers, visiblePeople } from '../lib/harden';
import { canSeeContactDetails } from '@huddle/shared';
import { encodeCursor, exactTs, pageOf, pageReq } from '../lib/scale/paginate';
import { pageArray } from '../lib/scale/lists';

const UUID = /^[0-9a-f-]{36}$/;
const MAX_AVATAR = 2 * 1024 * 1024;

/** Sniff the image type from its first bytes; only these four are accepted as profile photos. */
function imageType(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Tell every workspace the user belongs to that their profile changed. */
async function broadcastProfile(userId: string) {
  const io = emit();
  if (!io) return;
  const rows = await q(`${MEMBER_SELECT} WHERE wm.user_id=$1 AND wm.deactivated_at IS NULL`, [userId]);
  for (const r of rows) await emitMemberUpdated(r.workspace_id, toMember(r)); // harden: per-viewer visibility
}

/**
 * People: profiles & photos (account level) plus user groups, sidebar sections,
 * search with modifiers and the files browser (workspace level, under /w/:wid).
 */
export async function peopleRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- profile (not tenant-scoped)
  app.patch('/me/profile', async (req) => {
    const uid = requireUser(req);
    const b = parse(
      z
        .object({
          pronouns: z.string().trim().max(40),
          phone: z
            .string()
            .trim()
            .max(40)
            .regex(/^[0-9+()./\s-]*$/, 'use digits, spaces and + ( ) - . only'),
          timezone: z.string().max(64).nullable(),
        })
        .partial()
        .strict(),
      req.body,
    );
    if (b.timezone && !isValidTimeZone(b.timezone)) throw badRequest('timezone: unknown time zone', 'validation');
    const row = await one(
      `UPDATE users SET pronouns=COALESCE($2,pronouns), phone=COALESCE($3,phone),
         timezone=CASE WHEN $4::boolean THEN $5 ELSE timezone END
       WHERE id=$1 RETURNING *`,
      [uid, b.pronouns ?? null, b.phone ?? null, b.timezone !== undefined, b.timezone ?? null],
    );
    if (!row) throw notFound();
    await broadcastProfile(uid);
    return { user: toUser(row) };
  });

  app.post('/me/avatar', async (req) => {
    const uid = requireUser(req);
    const file = await req.file({ limits: { fileSize: MAX_AVATAR } });
    if (!file) throw badRequest('No file');
    const tooBig = () => badRequest('Profile photos must be 2 MB or smaller', 'file_too_large');
    const buf = await file.toBuffer().catch(() => {
      throw tooBig();
    });
    if (file.file.truncated || buf.length > MAX_AVATAR) throw tooBig();
    if (!imageType(buf)) throw badRequest('Profile photos must be PNG, JPEG, GIF or WebP images', 'invalid_image');
    const old = await one(`SELECT avatar_key FROM users WHERE id=$1`, [uid]);
    const key = await storage.put('avatars', buf);
    const row = await one(`UPDATE users SET avatar_key=$2, avatar_url=$3 WHERE id=$1 RETURNING *`, [uid, key, `/api/avatars/${uid}?v=${Date.now()}`]);
    if (old?.avatar_key) await storage.remove(old.avatar_key);
    await broadcastProfile(uid);
    return { user: toUser(row) };
  });

  app.delete('/me/avatar', async (req) => {
    const uid = requireUser(req);
    const old = await one(`SELECT avatar_key FROM users WHERE id=$1`, [uid]);
    const row = await one(`UPDATE users SET avatar_key=NULL, avatar_url=NULL WHERE id=$1 RETURNING *`, [uid]);
    if (old?.avatar_key) await storage.remove(old.avatar_key);
    await broadcastProfile(uid);
    return { user: toUser(row) };
  });

  /** Profile photos are only served to people who share a workspace with their owner. */
  app.get('/avatars/:uid', async (req, reply) => {
    const viewer = requireUser(req);
    const { uid } = req.params as { uid: string };
    if (!UUID.test(uid)) throw notFound();
    const row = await one(
      `SELECT u.avatar_key FROM users u WHERE u.id=$1 AND u.avatar_key IS NOT NULL AND ($1 = $2 OR EXISTS (
         SELECT 1 FROM workspace_members a JOIN workspace_members b ON a.workspace_id = b.workspace_id
         WHERE a.user_id=$1 AND b.user_id=$2 AND b.deactivated_at IS NULL))`,
      [uid, viewer],
    );
    if (!row) throw notFound();
    const buf = await storage.read(row.avatar_key).catch(() => null);
    const type = buf && imageType(buf);
    if (!buf || !type) throw notFound();
    return reply
      .header('Content-Type', type)
      .header('Cache-Control', 'private, max-age=86400')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'")
      .send(buf);
  });

  // ---------------------------------------------------------------- workspace-scoped
  await app.register(
    async (w) => {
      w.decorateRequest('tenant', null as any);
      w.addHook('preHandler', resolveTenant);
      await workspacePeopleRoutes(w);
    },
    { prefix: '/w/:wid' },
  );
}

// ======================================================================== groups

const Handle = z.string().max(40).transform(normalizeGroupHandle);
const GroupBody = z.object({
  handle: Handle,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  memberIds: z.array(z.string().uuid()).max(2000).default([]),
  defaultChannelIds: z.array(z.string().uuid()).max(20).default([]),
});

async function loadGroup(t: Tenant, gid: string) {
  if (!UUID.test(gid)) throw notFound('Group not found');
  const row = await one(`${GROUP_SELECT} WHERE g.id=$1 AND g.workspace_id=$2`, [gid, t.workspace.id]);
  if (!row) throw notFound('Group not found');
  return toGroup(row);
}

/** Active workspace members among `ids`. */
async function validMembers(t: Tenant, ids: string[]) {
  if (!ids.length) return [];
  const rows = await q(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND deactivated_at IS NULL`, [
    t.workspace.id,
    ids,
  ]);
  return rows.map((r) => r.user_id as string);
}

/** Channels a group may auto-join people to: public ones, or private ones the editor is in. */
async function validDefaultChannels(t: Tenant, ids: string[]) {
  if (!ids.length) return [];
  const rows = await q(
    `SELECT c.id FROM channels c WHERE c.workspace_id=$1 AND c.id = ANY($2) AND NOT c.is_archived AND (
       c.kind='public' OR (c.kind='private' AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$3)))`,
    [t.workspace.id, ids, t.userId],
  );
  if (rows.length !== new Set(ids).size) throw badRequest('Default channels must be public channels, or private channels you are in');
  return rows.map((r) => r.id as string);
}

/** Put `userIds` into each channel and tell their clients about it. */
async function joinChannels(t: Tenant, channelIds: string[], userIds: string[]) {
  if (!channelIds.length || !userIds.length) return;
  for (const cid of channelIds) {
    const added = await addChannelMembers(pool, t.workspace.id, cid, userIds);
    if (!added.length) continue;
    const row = await one(`SELECT * FROM channels WHERE id=$1`, [cid]);
    const channel = toChannel(row);
    for (const u of added) emit()?.to(rooms.user(u)).emit('channel.upserted', { channel });
  }
}

async function handleTaken(t: Tenant, handle: string, exceptId?: string) {
  return !!(await one(`SELECT 1 FROM user_groups WHERE workspace_id=$1 AND handle=$2 AND ($3::uuid IS NULL OR id <> $3)`, [
    t.workspace.id,
    handle,
    exceptId ?? null,
  ]));
}

// ======================================================================== search helpers

function escapeLike(s: string) {
  return s.replace(/[%_\\]/g, (c) => `\\${c}`);
}

/** Resolve people named in from:/with:/in:@ — by display name, first name, email name, "me" or id. */
async function resolvePeople(t: Tenant, names: string[]): Promise<string[] | null> {
  if (!names.length) return null;
  const ids = new Set<string>();
  for (const n of names) {
    if (n === 'me') {
      ids.add(t.userId);
      continue;
    }
    const rows = await q(
      `SELECT u.id FROM users u JOIN workspace_members wm ON wm.user_id=u.id AND wm.workspace_id=$1
       WHERE u.id::text = $2 OR lower(u.display_name) = $2 OR lower(replace(u.display_name,' ','')) = $2
          OR lower(split_part(u.display_name,' ',1)) = $2 OR lower(split_part(u.email,'@',1)) = $2`,
      [t.workspace.id, n],
    );
    for (const r of rows) ids.add(r.id);
  }
  return [...ids];
}

/** Translate parsed modifiers into SQL conditions on `m` (messages) and `c` (channels). */
class Where {
  conds: string[] = [];
  params: unknown[];
  empty = false;
  constructor(t: Tenant) {
    this.params = [t.workspace.id, t.userId, t.role];
    this.conds.push(
      `m.workspace_id=$1`,
      `(EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2) OR (c.kind='public' AND $3::text <> 'guest'))`,
      messageSeesSql('m', '$1', '$2'), // clients: messages and files by people the searcher may not see never match
    );
  }
  p(v: unknown) {
    this.params.push(v);
    return `$${this.params.length}`;
  }
  add(cond: string) {
    this.conds.push(cond);
  }
  get sql() {
    return this.conds.join(' AND ');
  }
}

async function applyModifiers(t: Tenant, w: Where, ps: ParsedSearch, tz: string, opts: { uploaderColumn?: string } = {}) {
  const from = await resolvePeople(t, ps.from);
  if (from) {
    if (!from.length) w.empty = true;
    w.add(`${opts.uploaderColumn ?? 'm.user_id'} = ANY(${w.p(from)})`);
  }
  if (ps.in.length) {
    const ors: string[] = [];
    const names = ps.in.filter((v) => !v.startsWith('@'));
    const people = await resolvePeople(t, ps.in.filter((v) => v.startsWith('@')).map((v) => v.slice(1)));
    if (names.length) ors.push(`(c.kind IN ('public','private') AND c.name = ANY(${w.p(names)}))`);
    if (people?.length) {
      const pp = w.p(people);
      // A DM "with" someone: they're in it (or it's your notes-to-self DM when you name yourself).
      ors.push(
        `(c.kind IN ('dm','group_dm') AND EXISTS (SELECT 1 FROM channel_members x WHERE x.channel_id=c.id AND x.user_id = ANY(${pp}) AND (x.user_id <> $2 OR c.dm_key = $2::text)))`,
      );
    }
    if (!ors.length) w.empty = true;
    else w.add(`(${ors.join(' OR ')})`);
  }
  const withIds = await resolvePeople(t, ps.with);
  if (withIds) {
    if (!withIds.length) w.empty = true;
    w.add(`(c.kind IN ('dm','group_dm') AND EXISTS (SELECT 1 FROM channel_members x WHERE x.channel_id=c.id AND x.user_id = ANY(${w.p(withIds)})))`);
  }
  if (ps.toMe) w.add(`(m.user_id <> $2 AND (c.kind IN ('dm','group_dm') OR $2 = ANY(m.mentions)))`);
  for (const h of ps.has) {
    if (h === 'link') w.add(`m.body ~* 'https?://'`);
    if (h === 'file') w.add(`EXISTS (SELECT 1 FROM attachments a2 WHERE a2.message_id=m.id)`);
    if (h === 'image') w.add(`EXISTS (SELECT 1 FROM attachments a2 WHERE a2.message_id=m.id AND a2.mime_type LIKE 'image/%')`);
    if (h === 'reaction') w.add(`EXISTS (SELECT 1 FROM reactions r2 WHERE r2.message_id=m.id)`);
    if (h === 'pin') w.add(`EXISTS (SELECT 1 FROM pins p2 WHERE p2.message_id=m.id)`);
  }
  for (const i of ps.is) {
    if (i === 'thread') w.add(`(m.parent_id IS NOT NULL OR m.reply_count > 0)`);
    if (i === 'saved') w.add(`EXISTS (SELECT 1 FROM saved_items s2 WHERE s2.message_id=m.id AND s2.user_id=$2)`);
  }
  if (ps.dateFrom || ps.dateTo) {
    const tzp = w.p(tz);
    if (ps.dateFrom) w.add(`(m.created_at AT TIME ZONE ${tzp}) >= ${w.p(ps.dateFrom)}::date`);
    if (ps.dateTo) w.add(`(m.created_at AT TIME ZONE ${tzp}) < ${w.p(ps.dateTo)}::date`);
  }
}

/** The searcher's zone: their profile, else what the client says, else UTC. */
async function searchZone(t: Tenant, hint?: string) {
  const u = await one(`SELECT timezone FROM users WHERE id=$1`, [t.userId]);
  if (u?.timezone && isValidTimeZone(u.timezone)) return u.timezone as string;
  return hint && isValidTimeZone(hint) ? hint : 'UTC';
}

// ======================================================================== search engine (scale, P1-3)

/** Message search: full-text + trigram partial-word matches, sorted by relevance or date, keyset-paginated. */
export async function searchMessagesFor(
  t: Tenant,
  o: { q: string; tz?: string; sort?: SearchSort; limit: number; cursor?: unknown[] | null; channelId?: string; userId?: string },
): Promise<{ results: SearchResult[]; terms: string[]; invalid: string[]; nextCursor: string | null }> {
  const tz = await searchZone(t, o.tz);
  const ps = parseSearchQuery(o.q, new Date(), tz);
  const none = { results: [], terms: ps.terms, invalid: ps.invalid, nextCursor: null };
  if (!hasSearchCriteria(ps)) return none;
  const w = new Where(t);
  await applyModifiers(t, w, ps, tz);
  if (o.channelId) w.add(`m.channel_id = ${w.p(o.channelId)}`);
  if (o.userId) w.add(`m.user_id = ${w.p(o.userId)}`);
  if (w.empty) return none;
  w.add('m.deleted_at IS NULL');
  const text = ps.text.trim();
  let score = '0::bigint';
  if (text) {
    const tp = w.p(text);
    const like = w.p(`%${escapeLike(text)}%`);
    // Whole words (stemmed), any substring (pg_trgm index), or a close match for longer words (typos).
    w.add(`(m.search @@ websearch_to_tsquery('english', ${tp}) OR m.body ILIKE ${like} OR (char_length(${tp}) >= 4 AND ${tp} <% m.body))`);
    score = `((ts_rank(m.search, websearch_to_tsquery('english', ${tp})) + word_similarity(${tp}, m.body)) * 1000000)::bigint`;
  }
  const sort: SearchSort = o.sort === 'relevance' && !text ? 'newest' : o.sort ?? 'relevance';
  const cur = o.cursor;
  if (cur) {
    if (sort === 'relevance') w.add(`(${score}, m.created_at, m.id) < (${w.p(Number(cur[0]))}::bigint, ${w.p(cur[1])}::timestamptz, ${w.p(cur[2])}::uuid)`);
    else if (sort === 'newest') w.add(`(m.created_at, m.id) < (${w.p(cur[1])}::timestamptz, ${w.p(cur[2])}::uuid)`);
    else w.add(`(m.created_at, m.id) > (${w.p(cur[1])}::timestamptz, ${w.p(cur[2])}::uuid)`);
  }
  const order = sort === 'relevance' ? `score DESC, m.created_at DESC, m.id DESC` : sort === 'newest' ? `m.created_at DESC, m.id DESC` : `m.created_at ASC, m.id ASC`;
  const rows = await q(
    `SELECT m.*, c.name AS channel_name, ${score} AS score, ${exactTs('m.created_at')} AS cur_at FROM messages m JOIN channels c ON c.id=m.channel_id
     WHERE ${w.sql} ORDER BY ${order} LIMIT ${w.p(o.limit + 1)}`,
    w.params,
  );
  const page = pageOf(rows, o.limit, (r) => [Number(r.score), r.cur_at, r.id]);
  const msgs = await withRefs(t, await hydrateMessages(page.rows, t.userId)); // chan: shared quotes render in results
  return { results: msgs.map((m, i) => ({ message: m, channelName: page.rows[i].channel_name })), terms: ps.terms, invalid: ps.invalid, nextCursor: page.nextCursor };
}

/** ~200 characters of extracted file text around the first match. */
function snippetOf(content: string | null, text: string): FileTextMatch | null {
  if (!content || !text) return null;
  const i = content.toLowerCase().indexOf(text.toLowerCase());
  const at = i === -1 ? 0 : i;
  if (i === -1 && !content) return null;
  const start = Math.max(0, at - 80);
  const raw = content.slice(start, start + 200).replace(/\s+/g, ' ').trim();
  return { snippet: `${start > 0 ? '…' : ''}${raw}${start + 200 < content.length ? '…' : ''}` };
}

// ======================================================================== files helpers

const FILE_SELECT = `
  SELECT a.*, m.id AS m_id, m.parent_id AS m_parent_id, m.channel_id AS m_channel_id, c.name AS channel_name, c.kind AS channel_kind
  FROM attachments a JOIN messages m ON m.id = a.message_id JOIN channels c ON c.id = m.channel_id`;

const toFileItem = (r: any): FileItem => ({
  attachment: toAttachment(r),
  uploaderId: r.uploader_id,
  messageId: r.m_id,
  parentId: r.m_parent_id,
  channelId: r.m_channel_id,
  channelName: r.channel_name,
  channelKind: r.channel_kind,
  createdAt: r.created_at,
});

const DOC_MIME = `(a.mime_type LIKE 'text/%' OR a.mime_type ~ '(msword|wordprocessing|spreadsheet|ms-excel|presentation|ms-powerpoint|opendocument|rtf|csv|markdown)'
  OR a.filename ~* '\\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf|txt|md|csv)$')`;
const PDF_MIME = `(a.mime_type = 'application/pdf' OR a.filename ~* '\\.pdf$')`;

// ======================================================================== routes

async function workspacePeopleRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- user groups
  app.get('/groups', async (req) => {
    const t = req.tenant;
    const rows = await q(`${GROUP_SELECT} WHERE g.workspace_id=$1 ORDER BY g.handle`, [t.workspace.id]);
    const groups = rows.map(toGroup);
    if (t.role !== 'guest') return { groups };
    // harden/clients: guests only see the members they may see.
    const vis = await visiblePeople(t);
    return { groups: groups.map((g) => ({ ...g, memberIds: g.memberIds.filter((u) => !vis || vis.has(u)) })) };
  });

  app.post('/groups', async (req) => {
    const t = req.tenant;
    if (!canManageUserGroups(t.role, t.settings)) throw forbidden('Only admins can manage user groups here');
    const b = parse(GroupBody, req.body);
    const problem = groupHandleProblem(b.handle);
    if (problem) throw badRequest(problem, 'validation');
    if (await handleTaken(t, b.handle)) throw conflict(`@${b.handle} is already taken`);
    const memberIds = await validMembers(t, b.memberIds);
    const channelIds = await validDefaultChannels(t, b.defaultChannelIds);
    const id = await tx(async (c) => {
      const row = await one(
        `INSERT INTO user_groups (workspace_id, handle, name, description, default_channel_ids, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [t.workspace.id, b.handle, b.name, b.description, channelIds, t.userId],
        c,
      );
      for (const u of memberIds) {
        await q(`INSERT INTO user_group_members (group_id, user_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [row.id, u, t.workspace.id], c);
      }
      await audit(t.workspace.id, t.userId, 'group.created', { type: 'group', id: row.id }, { handle: b.handle, members: memberIds.length }, c);
      return row.id as string;
    });
    await joinChannels(t, channelIds, memberIds);
    const group = await loadGroup(t, id);
    emit()?.to(rooms.ws(t.workspace.id)).emit('group.upserted', { group });
    return { group };
  });

  app.patch('/groups/:gid', async (req) => {
    const t = req.tenant;
    if (!canManageUserGroups(t.role, t.settings)) throw forbidden('Only admins can manage user groups here');
    const before = await loadGroup(t, (req.params as any).gid);
    const b = parse(GroupBody.partial().strict(), req.body);
    if (b.handle !== undefined) {
      const problem = groupHandleProblem(b.handle);
      if (problem) throw badRequest(problem, 'validation');
      if (await handleTaken(t, b.handle, before.id)) throw conflict(`@${b.handle} is already taken`);
    }
    const memberIds = b.memberIds ? await validMembers(t, b.memberIds) : null;
    const channelIds = b.defaultChannelIds ? await validDefaultChannels(t, b.defaultChannelIds) : null;
    await tx(async (c) => {
      await q(
        `UPDATE user_groups SET handle=COALESCE($3,handle), name=COALESCE($4,name), description=COALESCE($5,description),
           default_channel_ids=COALESCE($6,default_channel_ids), updated_at=now()
         WHERE id=$1 AND workspace_id=$2`,
        [before.id, t.workspace.id, b.handle ?? null, b.name ?? null, b.description ?? null, channelIds],
        c,
      );
      if (memberIds) {
        await q(`DELETE FROM user_group_members WHERE group_id=$1 AND NOT (user_id = ANY($2))`, [before.id, memberIds], c);
        for (const u of memberIds) {
          await q(`INSERT INTO user_group_members (group_id, user_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [before.id, u, t.workspace.id], c);
        }
      }
      const added = memberIds ? memberIds.filter((u) => !before.memberIds.includes(u)) : [];
      const removed = memberIds ? before.memberIds.filter((u) => !memberIds.includes(u)) : [];
      await audit(t.workspace.id, t.userId, 'group.updated', { type: 'group', id: before.id }, {
        handle: b.handle ?? before.handle,
        changed: Object.keys(b),
        ...(added.length ? { added } : {}),
        ...(removed.length ? { removed } : {}),
      }, c);
    });
    const group = await loadGroup(t, before.id);
    // New members join every default channel; existing members join newly added defaults.
    const newMembers = group.memberIds.filter((u) => !before.memberIds.includes(u));
    const newChannels = group.defaultChannelIds.filter((c) => !before.defaultChannelIds.includes(c));
    await joinChannels(t, group.defaultChannelIds, newMembers);
    await joinChannels(t, newChannels, group.memberIds.filter((u) => !newMembers.includes(u)));
    emit()?.to(rooms.ws(t.workspace.id)).emit('group.upserted', { group });
    return { group };
  });

  app.delete('/groups/:gid', async (req, reply) => {
    const t = req.tenant;
    if (!canManageUserGroups(t.role, t.settings)) throw forbidden('Only admins can manage user groups here');
    const g = await loadGroup(t, (req.params as any).gid);
    await q(`DELETE FROM user_groups WHERE id=$1 AND workspace_id=$2`, [g.id, t.workspace.id]);
    await audit(t.workspace.id, t.userId, 'group.deleted', { type: 'group', id: g.id }, { handle: g.handle });
    emit()?.to(rooms.ws(t.workspace.id)).emit('group.removed', { workspaceId: t.workspace.id, groupId: g.id });
    reply.code(204);
  });

  // ---------------------------------------------------------------- sidebar
  const sidebarChanged = (t: Tenant) => emit()?.to(rooms.user(t.userId)).emit('sidebar.updated', { workspaceId: t.workspace.id });

  app.get('/sidebar', async (req) => {
    const t = req.tenant;
    const [sections, items, prefs, activity] = await Promise.all([
      q(`SELECT * FROM sidebar_sections WHERE workspace_id=$1 AND user_id=$2 ORDER BY position, created_at`, [t.workspace.id, t.userId]),
      q(
        `SELECT i.* FROM sidebar_items i JOIN channel_members cm ON cm.channel_id=i.channel_id AND cm.user_id=i.user_id
         WHERE i.workspace_id=$1 AND i.user_id=$2`,
        [t.workspace.id, t.userId],
      ),
      one(`SELECT * FROM sidebar_prefs WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, t.userId]),
      q(
        `SELECT cm.channel_id, (SELECT max(m.created_at) FROM messages m WHERE m.channel_id=cm.channel_id AND m.parent_id IS NULL) AS last_at
         FROM channel_members cm WHERE cm.workspace_id=$1 AND cm.user_id=$2`,
        [t.workspace.id, t.userId],
      ),
    ]);
    const sidebar: SidebarState = {
      sections: sections.map((s) => ({ id: s.id, name: s.name, position: s.position, collapsed: s.collapsed })),
      items: items.map((i) => ({ channelId: i.channel_id, sectionId: i.section_id, starred: i.starred })),
      sort: prefs?.sort ?? 'alpha',
      unreadsOnly: prefs?.unreads_only ?? false,
      collapsed: prefs?.collapsed ?? [],
      lastActivity: Object.fromEntries(activity.filter((a) => a.last_at).map((a) => [a.channel_id, a.last_at])),
    };
    return { sidebar };
  });

  app.post('/sidebar/sections', async (req) => {
    const t = req.tenant;
    const { name } = parse(z.object({ name: z.string().trim().min(1).max(50) }), req.body);
    const n = await one(`SELECT count(*)::int AS n, COALESCE(max(position), -1) AS max FROM sidebar_sections WHERE workspace_id=$1 AND user_id=$2`, [
      t.workspace.id,
      t.userId,
    ]);
    if (n.n >= 50) throw badRequest('You can have up to 50 sections');
    const s = await one(`INSERT INTO sidebar_sections (workspace_id, user_id, name, position) VALUES ($1,$2,$3,$4) RETURNING *`, [
      t.workspace.id,
      t.userId,
      name,
      n.max + 1,
    ]);
    sidebarChanged(t);
    return { section: { id: s.id, name: s.name, position: s.position, collapsed: s.collapsed } };
  });

  app.put('/sidebar/sections/order', async (req, reply) => {
    const t = req.tenant;
    const { ids } = parse(z.object({ ids: z.array(z.string().uuid()).max(50) }), req.body);
    await tx(async (c) => {
      for (const [i, id] of ids.entries()) {
        await q(`UPDATE sidebar_sections SET position=$4 WHERE id=$1 AND workspace_id=$2 AND user_id=$3`, [id, t.workspace.id, t.userId, i], c);
      }
    });
    sidebarChanged(t);
    reply.code(204);
  });

  app.patch('/sidebar/sections/:sid', async (req) => {
    const t = req.tenant;
    const { sid } = req.params as { sid: string };
    if (!UUID.test(sid)) throw notFound('Section not found');
    const b = parse(z.object({ name: z.string().trim().min(1).max(50), collapsed: z.boolean() }).partial().strict(), req.body);
    const s = await one(
      `UPDATE sidebar_sections SET name=COALESCE($4,name), collapsed=COALESCE($5,collapsed)
       WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING *`,
      [sid, t.workspace.id, t.userId, b.name ?? null, b.collapsed ?? null],
    );
    if (!s) throw notFound('Section not found');
    sidebarChanged(t);
    return { section: { id: s.id, name: s.name, position: s.position, collapsed: s.collapsed } };
  });

  app.delete('/sidebar/sections/:sid', async (req, reply) => {
    const t = req.tenant;
    const { sid } = req.params as { sid: string };
    if (!UUID.test(sid)) throw notFound('Section not found');
    const r = await q(`DELETE FROM sidebar_sections WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING id`, [sid, t.workspace.id, t.userId]);
    if (!r.length) throw notFound('Section not found');
    sidebarChanged(t);
    reply.code(204);
  });

  app.put('/sidebar/channels/:cid', async (req, reply) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    if (!UUID.test(cid)) throw notFound('Channel not found');
    const b = parse(z.object({ sectionId: z.string().uuid().nullable(), starred: z.boolean() }).partial().strict(), req.body);
    if (!(await one(`SELECT 1 FROM channel_members WHERE channel_id=$1 AND user_id=$2 AND workspace_id=$3`, [cid, t.userId, t.workspace.id])))
      throw notFound('Channel not found');
    if (b.sectionId && !(await one(`SELECT 1 FROM sidebar_sections WHERE id=$1 AND workspace_id=$2 AND user_id=$3`, [b.sectionId, t.workspace.id, t.userId])))
      throw notFound('Section not found');
    await q(
      `INSERT INTO sidebar_items (channel_id, user_id, workspace_id, section_id, starred) VALUES ($1,$2,$3,$4,COALESCE($6,false))
       ON CONFLICT (channel_id, user_id) DO UPDATE SET
         section_id = CASE WHEN $5::boolean THEN EXCLUDED.section_id ELSE sidebar_items.section_id END,
         starred = COALESCE($6, sidebar_items.starred)`,
      [cid, t.userId, t.workspace.id, b.sectionId ?? null, b.sectionId !== undefined, b.starred ?? null],
    );
    sidebarChanged(t);
    reply.code(204);
  });

  app.patch('/sidebar/prefs', async (req, reply) => {
    const t = req.tenant;
    const b = parse(
      z
        .object({ sort: z.enum(['alpha', 'recent']), unreadsOnly: z.boolean(), collapsed: z.array(z.enum(['starred', 'channels', 'dms'])).max(3) })
        .partial()
        .strict(),
      req.body,
    );
    await q(
      `INSERT INTO sidebar_prefs (workspace_id, user_id, sort, unreads_only, collapsed) VALUES ($1,$2,COALESCE($3::text,'alpha'),COALESCE($4::boolean,false),COALESCE($5::text[],'{}'))
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET sort=COALESCE($3::text, sidebar_prefs.sort),
         unreads_only=COALESCE($4::boolean, sidebar_prefs.unreads_only), collapsed=COALESCE($5::text[], sidebar_prefs.collapsed)`,
      [t.workspace.id, t.userId, b.sort ?? null, b.unreadsOnly ?? null, b.collapsed ?? null],
    );
    sidebarChanged(t);
    reply.code(204);
  });

  // ---------------------------------------------------------------- search
  const SearchQ = z.object({
    q: z.string().trim().min(1).max(300),
    tz: z.string().max(64).optional(),
    sort: z.enum(['relevance', 'newest', 'oldest']).optional(), // scale
    limit: z.coerce.number().optional(),
    cursor: z.string().max(1000).optional(),
  });

  app.get('/search/:tab', async (req: FastifyRequest) => {
    const t = req.tenant;
    const { tab } = req.params as { tab: string };
    const b = parse(SearchQ, req.query);
    await hit(`search:${t.userId}`, LIMITS.searchPerUser);
    const tz = await searchZone(t, b.tz);
    const ps = parseSearchQuery(b.q, new Date(), tz);
    const text = ps.text.replace(/[%_\\]/g, '');

    const pg = pageReq(req.query, 3); // scale (P1-2): ?limit=&cursor=; default page size 50, as before
    if (tab === 'messages') {
      const r = await searchMessagesFor(t, { q: b.q, tz: b.tz, sort: b.sort, limit: pg.limit ?? 50, cursor: pg.cursor });
      return { results: r.results, terms: r.terms, invalid: r.invalid, nextCursor: r.nextCursor };
    }

    if (tab === 'files') {
      const none = { files: [], terms: ps.terms, invalid: ps.invalid, nextCursor: null };
      if (!hasSearchCriteria(ps)) return none;
      const w = new Where(t);
      // For files, "from:" means who uploaded it, and has:image narrows to images.
      await applyModifiers(t, w, { ...ps, has: ps.has.filter((h) => h !== 'file' && h !== 'image') }, tz, { uploaderColumn: 'a.uploader_id' });
      if (ps.has.includes('image')) w.add(`a.mime_type LIKE 'image/%'`);
      if (w.empty) return none;
      let score = '0::bigint';
      if (text) {
        const tp = w.p(`%${escapeLike(ps.text)}%`);
        const raw = w.p(ps.text);
        // scale: file names, the message, and the text inside PDF/DOCX/TXT/MD files (same visibility as the message).
        w.add(`(a.filename ILIKE ${tp} OR m.body ILIKE ${tp} OR (ft.status = 'done' AND (ft.search @@ websearch_to_tsquery('english', ${raw}) OR ft.content ILIKE ${tp})))`);
        score = `((word_similarity(${raw}, a.filename) * 2 + COALESCE(ts_rank(ft.search, websearch_to_tsquery('english', ${raw})), 0)) * 1000000)::bigint`;
      }
      const sort: SearchSort = b.sort === 'relevance' && text ? 'relevance' : b.sort === 'oldest' ? 'oldest' : 'newest';
      const cur = pg.cursor;
      if (cur) {
        if (sort === 'relevance') w.add(`(${score}, a.created_at, a.id) < (${w.p(Number(cur[0]))}::bigint, ${w.p(cur[1])}::timestamptz, ${w.p(cur[2])}::uuid)`);
        else if (sort === 'newest') w.add(`(a.created_at, a.id) < (${w.p(cur[1])}::timestamptz, ${w.p(cur[2])}::uuid)`);
        else w.add(`(a.created_at, a.id) > (${w.p(cur[1])}::timestamptz, ${w.p(cur[2])}::uuid)`);
      }
      const order = sort === 'relevance' ? `score DESC, a.created_at DESC, a.id DESC` : sort === 'newest' ? `a.created_at DESC, a.id DESC` : `a.created_at ASC, a.id ASC`;
      const limit = pg.limit ?? 50;
      const rows = await q(
        `${FILE_SELECT.replace('SELECT a.*,', `SELECT a.*, ${exactTs('a.created_at')} AS cur_at, ft.content AS ft_content, ${score} AS score,`)}
         LEFT JOIN attachment_texts ft ON ft.attachment_id = a.id
         WHERE ${w.sql} ORDER BY ${order} LIMIT ${w.p(limit + 1)}`,
        w.params,
      );
      const page = pageOf(rows, limit, (r) => [Number(r.score), r.cur_at, r.id]);
      return {
        files: page.rows.map((r) => ({ ...toFileItem(r), textMatch: text ? snippetOf(r.ft_content, ps.text) : null })),
        terms: ps.terms,
        invalid: ps.invalid,
        nextCursor: page.nextCursor,
      };
    }

    const like = `%${escapeLike(b.q)}%`;
    // Channels and people are ranked by name match; their cursor is an offset (small, rarely-changing lists).
    const off = Math.max(0, Math.min(10_000, Number(pg.cursor?.[0] ?? 0) || 0));
    const lim = pg.limit ?? 50;
    const more = <T,>(rows: T[]) => ({ rows: rows.slice(0, lim), nextCursor: rows.length > lim ? encodeCursor([off + lim, 0, 0]) : null });
    if (tab === 'channels') {
      const rows = await q(
        `SELECT c.*, EXISTS(SELECT 1 FROM channel_members x WHERE x.channel_id=c.id AND x.user_id=$2) AS is_member,
           (SELECT count(*) FROM channel_members x WHERE x.channel_id=c.id AND huddle_client_sees($1, $2, x.user_id)) AS member_count
         FROM channels c WHERE c.workspace_id=$1 AND c.kind IN ('public','private')
           AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2) OR (c.kind='public' AND $3::text <> 'guest'))
           AND (c.name ILIKE $4 OR c.topic ILIKE $4 OR c.description ILIKE $4)
         ORDER BY c.is_archived, (c.name ILIKE $5) DESC, c.name, c.id LIMIT $6 OFFSET $7`,
        [t.workspace.id, t.userId, t.role, like, `${escapeLike(b.q.replace(/^#/, ''))}%`, lim + 1, off],
      );
      const pageRows = more(rows);
      return { channels: pageRows.rows.map(toChannel), nextCursor: pageRows.nextCursor };
    }

    if (tab === 'people') {
      // harden: matching on email only for people allowed to see emails; guests only find people they share a conversation with.
      const rows = await q(
        `${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.deactivated_at IS NULL
           AND (u.display_name ILIKE $2 OR ($3::boolean AND u.email ILIKE $2) OR wm.title ILIKE $2 OR u.pronouns ILIKE $2)
           AND ($4::text <> 'guest' OR EXISTS (SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id
                 WHERE a.workspace_id=$1 AND a.user_id=$5 AND b.user_id = wm.user_id) OR wm.user_id=$5)
         ORDER BY u.display_name, wm.user_id LIMIT $6 OFFSET $7`,
        [t.workspace.id, `%${escapeLike(b.q.replace(/^@/, ''))}%`, canSeeContactDetails(t.role, t.settings), t.role, t.userId, lim + 1, off],
      );
      const pageRows = more(rows);
      const online = new Set(onlineIn(t.workspace.id));
      const members = await visibleMembers(t, pageRows.rows.map((r) => toMember(r)));
      return { members: members.map((m) => ({ ...m, online: online.has(m.userId) })), nextCursor: pageRows.nextCursor };
    }
    throw notFound();
  });

  // ---------------------------------------------------------------- files browser
  app.get('/files', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({
        scope: z.enum(['all', 'mine']).default('all'),
        channelId: z.string().uuid().optional(),
        type: z.enum(['all', 'images', 'pdfs', 'docs']).default('all'),
        q: z.string().trim().max(200).optional(),
        before: z.string().datetime({ offset: true }).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        cursor: z.string().max(500).optional(), // scale (P1-2): keyset cursor (stable when files are added)
      }),
      req.query,
    );
    const cur = pageReq({ cursor: b.cursor }, 2).cursor;
    const w = new Where(t);
    if (b.scope === 'mine') w.add(`a.uploader_id = $2`);
    if (b.channelId) w.add(`m.channel_id = ${w.p(b.channelId)}`);
    if (b.type === 'images') w.add(`a.mime_type LIKE 'image/%'`);
    if (b.type === 'pdfs') w.add(PDF_MIME);
    if (b.type === 'docs') w.add(`${DOC_MIME} AND NOT ${PDF_MIME}`);
    if (b.q) w.add(`a.filename ILIKE ${w.p(`%${escapeLike(b.q)}%`)}`);
    if (b.before) w.add(`a.created_at < ${w.p(b.before)}`);
    if (cur) w.add(`(a.created_at, a.id) < (${w.p(cur[0])}::timestamptz, ${w.p(cur[1])}::uuid)`);
    const rows = await q(
      `${FILE_SELECT.replace('SELECT a.*,', `SELECT a.*, ${exactTs('a.created_at')} AS cur_at,`)} WHERE ${w.sql} ORDER BY a.created_at DESC, a.id DESC LIMIT ${w.p(b.limit + 1)}`,
      w.params,
    );
    const page = pageOf(rows, b.limit, (r) => [r.cur_at, r.id]);
    return { files: page.rows.map(toFileItem), hasMore: rows.length > b.limit, nextCursor: page.nextCursor };
  });

  app.delete('/files/:fid', async (req, reply) => {
    const t = req.tenant;
    const { fid } = req.params as { fid: string };
    if (!UUID.test(fid)) throw notFound('File not found');
    const a = await one(`SELECT * FROM attachments WHERE id=$1 AND workspace_id=$2`, [fid, t.workspace.id]);
    if (!a) throw notFound('File not found');
    // Visibility first: a file you can't see is "not found", never "forbidden".
    const ctx = a.message_id ? await loadMessage(t, a.message_id) : null;
    if (!ctx && a.uploader_id !== t.userId) throw notFound('File not found');
    if (!canDeleteFile(t.role, t.userId, { uploaderId: a.uploader_id })) throw forbidden('Only the person who shared a file, or an admin, can delete it');

    let messageGone = false;
    await tx(async (c) => {
      await q(`DELETE FROM attachments WHERE id=$1`, [fid], c);
      if (!ctx) return;
      const { msg } = ctx;
      const left = await one(`SELECT count(*)::int AS n FROM attachments WHERE message_id=$1`, [msg.id], c);
      // A message that was only this file disappears with it (unless it has a thread).
      if (!msg.body.trim() && left.n === 0 && msg.reply_count === 0) {
        await q(`DELETE FROM messages WHERE id=$1`, [msg.id], c);
        if (msg.parent_id) {
          await q(
            `UPDATE messages SET reply_count = GREATEST(reply_count - 1, 0),
               last_reply_at = (SELECT max(created_at) FROM messages WHERE parent_id=$1) WHERE id=$1`,
            [msg.parent_id],
            c,
          );
        }
        messageGone = true;
      }
    });
    await storage.remove(a.storage_key);
    if (a.uploader_id !== t.userId) {
      await audit(t.workspace.id, t.userId, 'file.deleted_by_admin', { type: 'file', id: fid }, { filename: a.filename, uploaderId: a.uploader_id });
    }
    if (ctx) {
      const { msg } = ctx;
      const io = emit();
      if (messageGone) {
        io?.to(rooms.ch(msg.channel_id)).emit('message.deleted', { workspaceId: t.workspace.id, channelId: msg.channel_id, messageId: msg.id, parentId: msg.parent_id });
        if (msg.parent_id) {
          const parent = await one(`SELECT * FROM messages WHERE id=$1`, [msg.parent_id]);
          if (parent) io?.to(rooms.ch(msg.channel_id)).emit('message.updated', { message: { ...(await hydrateMessages([parent], t.userId, undefined, { raw: true }))[0], saved: undefined } });
        }
      } else {
        const row = await one(`SELECT * FROM messages WHERE id=$1`, [msg.id]);
        if (row) io?.to(rooms.ch(msg.channel_id)).emit('message.updated', { message: { ...(await hydrateMessages([row], t.userId, undefined, { raw: true }))[0], saved: undefined } });
      }
    }
    reply.code(204);
  });
}
