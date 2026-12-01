import type { FastifyInstance } from 'fastify';
import {
  DELETED_USER_ID,
  DELETED_USER_NAME,
  BOOKMARK_TITLE_MAX,
  COLLAB_TITLE_MAX,
  LIST_MAX_ITEMS,
  MAX_BOOKMARKS,
  POLL_MAX_OPTIONS,
  canClosePoll,
  canEditBookmarks,
  canvasTaskItems,
  canvasToMarkdown,
  isChannelManager,
  isSafeBookmarkUrl,
  listCellText,
  listToCsv,
  parsePollCommand,
  pollFallbackBody,
  validateColumns,
  validateListValues,
  validatePollInput,
  voteBlocker,
  defaultListColumns,
  bookmarkFallbackTitle,
  type Bookmark,
  type BookmarksPolicy,
  type CanvasSummary,
  type CollabCard,
  type CollabSearchHit,
  type List,
  type ListColumn,
  type ListComment,
  type ListItem,
  type ListValue,
  type Poll,
} from '@huddle/shared';
import { one, q, tx } from '../db';
import { visiblePeople } from '../lib/harden';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { hydrateMessages } from '../lib/serialize';
import { loadChannel, loadMessage, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { callAs } from '../lib/internal';
import { sendStored } from '../lib/scale/signed';
import { emit, rooms } from '../realtime';
import { registerCommand } from '../commands/registry';
import { pollsFor } from '../lib/collab/polls';
import { canvasAccess, grantChannel, loadCanvas, loadList, replaceShares, sharesOf, visibleSql, type Access } from '../lib/collab/access';
import { compactCanvas, currentDoc, editCanvas, loadState, restoreInto, toggleTask, writeMarkdown } from '../lib/collab/ydoc';
import { canvasAccessChanged, collabRooms } from '../lib/collab/socket';

const Uuid = z.string().uuid();
const Title = z.string().trim().min(1).max(COLLAB_TITLE_MAX);
const Level = z.enum(['view', 'edit']);
const Shares = z
  .array(z.object({ principalType: z.enum(['user', 'channel', 'workspace']), principalId: Uuid, level: Level }).strict())
  .max(100);

// ======================================================================== helpers

async function pollOf(mid: string, viewerId: string | null): Promise<Poll | null> {
  return (await pollsFor([mid], viewerId)).get(mid) ?? null;
}

/** Counts to everyone in the conversation; the voter's own devices also get their choices. */
async function broadcastPoll(t: Tenant, channelId: string, mid: string) {
  const shared = await pollOf(mid, null);
  if (!shared) return;
  const io = emit();
  io?.to(rooms.ch(channelId)).except(rooms.user(t.userId)).emit('poll.updated', { workspaceId: t.workspace.id, channelId, messageId: mid, poll: shared });
  const mine = await pollOf(mid, t.userId);
  if (mine) io?.to(rooms.user(t.userId)).emit('poll.updated', { workspaceId: t.workspace.id, channelId, messageId: mid, poll: mine });
}

const snippetOf = (text: string, n = 160) => (text.length > n ? `${text.slice(0, n).trimEnd()}…` : text);

function toCanvasSummary(r: any, a: Access): CanvasSummary {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    title: r.title,
    channelId: r.channel_id ?? null,
    // harden (P0-9): creators/editors are always set, so null means the account was deleted.
    createdBy: r.created_by ?? DELETED_USER_ID,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by ?? DELETED_USER_ID,
    level: a.level,
    canManage: a.canManage,
    snippet: snippetOf(r.text_content ?? ''),
  };
}

async function toCanvas(t: Tenant, r: any, a: Access) {
  const [doc, shares] = await Promise.all([currentDoc(r.id), r.channel_id ? Promise.resolve([]) : sharesOf(t.workspace.id, 'canvas', r.id)]);
  return { ...toCanvasSummary(r, a), doc, shares };
}

function toListBase(r: any): Omit<List, 'level' | 'canManage' | 'shares'> {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    title: r.title,
    description: r.description,
    columns: r.columns as ListColumn[],
    createdBy: r.created_by ?? DELETED_USER_ID,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...(r.item_count !== undefined ? { itemCount: Number(r.item_count) } : {}),
  };
}

const toItem = (r: any): ListItem => ({
  id: r.id,
  listId: r.list_id,
  values: r.values ?? {},
  position: Number(r.position),
  createdBy: r.created_by ?? DELETED_USER_ID,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  commentCount: Number(r.comment_count ?? 0),
});

const toBookmark = (r: any): Bookmark => ({
  id: r.id,
  channelId: r.channel_id,
  kind: r.kind,
  title: r.title,
  url: r.url ?? null,
  emoji: r.emoji ?? null,
  refId: r.ref_id ?? null,
  parentId: r.parent_id ?? null,
  position: Number(r.position),
  createdBy: r.created_by ?? DELETED_USER_ID,
  createdAt: r.created_at,
});

/** harden (P0-9): person cells pointing at a deleted account show as DELETED_USER_ID ("Deleted user"). */
async function markDeletedPeople(columns: ListColumn[], items: ListItem[]): Promise<ListItem[]> {
  const cols = columns.filter((c) => c.type === 'person').map((c) => c.id);
  const ids = [...new Set(items.flatMap((it) => cols.map((c) => it.values[c]).filter((v): v is string => typeof v === 'string')))];
  if (!ids.length) return items;
  const alive = new Set((await q<{ id: string }>(`SELECT id FROM users WHERE id = ANY($1::uuid[])`, [ids])).map((r) => r.id));
  for (const it of items) for (const c of cols) if (typeof it.values[c] === 'string' && !alive.has(it.values[c] as string)) it.values = { ...it.values, [c]: DELETED_USER_ID };
  return items;
}

/**
 * Names as `t` may see them (list CSV): guests only see people who share a conversation with them
 * (harden); a deleted account is "Deleted user".
 */
async function viewerNames(t: Tenant): Promise<(id: string) => string | undefined> {
  const [names, vis] = await Promise.all([memberNames(t.workspace.id), visiblePeople(t)]);
  return (id) => (id === DELETED_USER_ID ? DELETED_USER_NAME : vis && !vis.has(id) ? 'Someone' : names.get(id) ?? DELETED_USER_NAME);
}

async function memberNames(workspaceId: string): Promise<Map<string, string>> {
  const rows = await q(`SELECT wm.user_id, u.display_name FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1`, [workspaceId]);
  return new Map(rows.map((r) => [r.user_id, r.display_name]));
}

function itemSearchText(columns: ListColumn[], values: Record<string, ListValue>, names: Map<string, string>) {
  return columns
    .filter((c) => c.type !== 'checkbox')
    .map((c) => listCellText(c, values[c.id] ?? null, (id) => names.get(id)))
    .filter(Boolean)
    .join(' ')
    .slice(0, 20_000);
}

/** People in person columns must be active members of this workspace that the editor may see (guests: harden). */
async function checkPeople(t: Tenant, columns: ListColumn[], values: Record<string, ListValue>) {
  const ids = columns.filter((c) => c.type === 'person' && typeof values[c.id] === 'string').map((c) => values[c.id] as string).filter((id) => id !== DELETED_USER_ID);
  if (!ids.length) return;
  const vis = await visiblePeople(t);
  if (vis && ids.some((id) => !vis.has(id))) throw badRequest('That person is not in this workspace');
  const ok = await q(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND deactivated_at IS NULL`, [t.workspace.id, ids]);
  if (ok.length !== new Set(ids).size) throw badRequest('That person is not in this workspace');
}

function requireEdit(a: Access, what: string) {
  if (a.level !== 'edit') throw forbidden(`You can only view this ${what}`);
}
function requireManage(a: Access, what: string) {
  if (!a.canManage) throw forbidden(`Only the ${what}'s owner or an admin can do that`);
}

async function bookmarksState(t: Tenant, cid: string, row: any, channel: any) {
  const rows = await q(`SELECT * FROM channel_bookmarks WHERE channel_id=$1 AND workspace_id=$2 ORDER BY position, created_at`, [cid, t.workspace.id]);
  const policy = (row.bookmarks_policy ?? 'members') as BookmarksPolicy;
  return {
    bookmarks: rows.map(toBookmark),
    policy,
    canEdit: canEditBookmarks(t.role, t.userId, channel, policy),
    canSetPolicy: !!channel.isMember && !channel.isArchived && t.role !== 'guest' && isChannelManager(t.role, t.userId, channel),
  };
}

async function broadcastBookmarks(workspaceId: string, cid: string) {
  const [rows, ch] = await Promise.all([
    q(`SELECT * FROM channel_bookmarks WHERE channel_id=$1 AND workspace_id=$2 ORDER BY position, created_at`, [cid, workspaceId]),
    one(`SELECT bookmarks_policy FROM channels WHERE id=$1`, [cid]),
  ]);
  emit()?.to(rooms.ch(cid)).emit('bookmarks.updated', { workspaceId, channelId: cid, bookmarks: rows.map(toBookmark), policy: ch?.bookmarks_policy ?? 'members' });
}

/** Bookmarks pointing at a deleted canvas/list go too. */
async function dropBookmarksFor(workspaceId: string, kind: 'canvas' | 'list', id: string) {
  const gone = await q<{ channel_id: string }>(`DELETE FROM channel_bookmarks WHERE workspace_id=$1 AND kind=$2 AND ref_id=$3 RETURNING channel_id`, [workspaceId, kind, id]);
  for (const cid of new Set(gone.map((g) => g.channel_id))) await broadcastBookmarks(workspaceId, cid);
}

function download(reply: any, filename: string, type: string, body: string) {
  const safe = filename.replace(/[^\w .()-]+/g, '').trim().slice(0, 80) || 'export';
  return reply
    .header('Content-Type', `${type}; charset=utf-8`)
    .header('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(filename.slice(0, 80))}`)
    .header('X-Content-Type-Options', 'nosniff')
    .send(body);
}

// ======================================================================== /poll

registerCommand({
  name: 'poll',
  usage: '/poll "Question" "Option A" "Option B"',
  description: 'Ask a question with up to 10 options',
  source: 'builtin',
  async handler(ctx) {
    if (!ctx.args) return { ok: false, reply: 'Usage: `/poll "Question" "Option A" "Option B"` — or use “Create a poll” in the + menu for more options.' };
    const p = parsePollCommand(ctx.args);
    if ('error' in p) return { ok: false, reply: `${p.error}. Usage: \`/poll "Question" "Option A" "Option B"\`` };
    const r = await ctx.call<{ message: { id: string } }>('POST', `/channels/${ctx.channel.id}/polls`, { question: p.question, options: p.options, parentId: ctx.parentId ?? undefined });
    if (!r.ok) return { ok: false, reply: `Couldn't create the poll: ${r.error}` };
    return { messageId: r.body.message.id };
  },
});

// ======================================================================== routes

export async function collabRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- polls

  app.post('/channels/:cid/polls', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const b = parse(
      z
        .object({
          question: z.string().max(1000),
          options: z.array(z.string().max(1000)).max(POLL_MAX_OPTIONS),
          multiple: z.boolean().default(false),
          anonymous: z.boolean().default(false),
          closesAt: z.string().datetime({ offset: true }).nullish(),
          parentId: Uuid.optional(),
        })
        .strict(),
      req.body,
    );
    const err = validatePollInput(b);
    if (err) throw badRequest(err);
    await loadChannel(t, cid);
    const question = b.question.trim();
    const options = b.options.map((o) => o.trim()).filter(Boolean);
    // The message goes through the normal route: posting rules, joins, threads, notifications.
    const r = await callAs<{ message: { id: string } }>(app, t.userId, 'POST', `/w/${t.workspace.id}/channels/${cid}/messages`, { body: pollFallbackBody(question), parentId: b.parentId });
    if (!r.ok) throw new HttpError(r.status, (r.body as any)?.code ?? 'error', r.error);
    const mid = r.body.message.id;
    await tx(async (c) => {
      await q(
        `INSERT INTO polls (message_id, workspace_id, channel_id, created_by, question, multiple, anonymous, closes_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [mid, t.workspace.id, cid, t.userId, question, b.multiple, b.anonymous, b.closesAt ?? null],
        c,
      );
      for (const [i, text] of options.entries()) await q(`INSERT INTO poll_options (message_id, position, text) VALUES ($1,$2,$3)`, [mid, i, text], c);
    });
    const row = await one(`SELECT * FROM messages WHERE id=$1`, [mid]);
    const [message] = await hydrateMessages([row], t.userId, undefined, { raw: true });
    emit()?.to(rooms.ch(cid)).emit('message.updated', { message: { ...message, saved: undefined } });
    return { message: { ...message, poll: await pollOf(mid, t.userId) } };
  });

  app.get('/messages/:mid/poll', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    await loadMessage(t, mid);
    const poll = await pollOf(mid, t.userId);
    if (!poll) throw notFound('Poll not found');
    return { poll };
  });

  /** Set your choices (replaces them; [] removes your vote). */
  app.put('/messages/:mid/poll/votes', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { optionIds } = parse(z.object({ optionIds: z.array(Uuid).max(POLL_MAX_OPTIONS) }).strict(), req.body);
    const { msg, channel } = await loadMessage(t, mid);
    if (msg.deleted_at) throw notFound('Poll not found'); // harden (P0-9): placeholders have no poll
    await tx(async (c) => {
      // Lock the poll so two quick taps can't both count for a single-choice poll.
      const poll = await one(`SELECT * FROM polls WHERE message_id=$1 AND workspace_id=$2 FOR UPDATE`, [mid, t.workspace.id], c);
      if (!poll) throw notFound('Poll not found');
      const blocked = voteBlocker({ closedAt: poll.closed_at, closesAt: poll.closes_at }, channel);
      if (blocked) throw forbidden(blocked);
      const ids = [...new Set(optionIds)];
      if (!poll.multiple && ids.length > 1) throw badRequest('Pick one option');
      if (ids.length) {
        const ok = await q(`SELECT id FROM poll_options WHERE message_id=$1 AND id = ANY($2)`, [mid, ids], c);
        if (ok.length !== ids.length) throw badRequest('Unknown option');
      }
      await q(`DELETE FROM poll_votes WHERE message_id=$1 AND user_id=$2 AND NOT (option_id = ANY($3))`, [mid, t.userId, ids], c);
      for (const id of ids) {
        await q(`INSERT INTO poll_votes (option_id, message_id, user_id, workspace_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [id, mid, t.userId, t.workspace.id], c);
      }
    });
    await broadcastPoll(t, msg.channel_id, mid);
    return { poll: await pollOf(mid, t.userId) };
  });

  app.post('/messages/:mid/poll/close', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { closed } = parse(z.object({ closed: z.boolean() }).strict(), req.body);
    const { msg } = await loadMessage(t, mid);
    const poll = await one(`SELECT created_by FROM polls WHERE message_id=$1 AND workspace_id=$2`, [mid, t.workspace.id]);
    if (!poll) throw notFound('Poll not found');
    if (!canClosePoll(t.role, t.userId, { createdBy: poll.created_by })) throw forbidden('Only the person who made the poll or an admin can close it');
    await q(
      `UPDATE polls SET closed_at = CASE WHEN $2 THEN COALESCE(closed_at, now()) ELSE NULL END,
         closed_by = CASE WHEN $2 THEN COALESCE(closed_by, $3) ELSE NULL END,
         closes_at = CASE WHEN NOT $2 AND closes_at <= now() THEN NULL ELSE closes_at END
       WHERE message_id=$1`,
      [mid, closed, t.userId],
    );
    if (poll.created_by !== t.userId) await audit(t.workspace.id, t.userId, closed ? 'poll.closed_by_admin' : 'poll.reopened_by_admin', { type: 'message', id: mid }, { channelId: msg.channel_id });
    await broadcastPoll(t, msg.channel_id, mid);
    return { poll: await pollOf(mid, t.userId) };
  });

  // ---------------------------------------------------------------- canvases

  /** Everything you can open: standalone canvases, your channels' canvases, and lists. */
  app.get('/collab/library', async (req) => {
    const t = req.tenant;
    const rows = await q(
      `SELECT cv.* FROM canvases cv WHERE cv.workspace_id=$1 AND (
         (cv.channel_id IS NULL AND ${visibleSql('canvas', 'cv', '$2', '$3')})
         OR (cv.channel_id IS NOT NULL AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=cv.channel_id AND cm.user_id=$2)))
       ORDER BY cv.updated_at DESC LIMIT 200`,
      [t.workspace.id, t.userId, t.role],
    );
    const canvases: CanvasSummary[] = [];
    for (const r of rows) {
      const a = await canvasAccess(t, r);
      if (a) canvases.push(toCanvasSummary(r, a));
    }
    const lrows = await q(
      `SELECT l.*, (SELECT count(*) FROM list_items i WHERE i.list_id=l.id) AS item_count FROM lists l
       WHERE l.workspace_id=$1 AND ${visibleSql('list', 'l', '$2', '$3')} ORDER BY l.updated_at DESC LIMIT 200`,
      [t.workspace.id, t.userId, t.role],
    );
    const lists = [];
    for (const r of lrows) {
      const { row, access } = await loadList(t, r.id);
      const { columns: _c, ...base } = toListBase({ ...row, item_count: r.item_count });
      lists.push({ ...base, itemCount: Number(r.item_count), level: access.level, canManage: access.canManage });
    }
    return { canvases, lists };
  });

  app.post('/canvases', async (req) => {
    const t = req.tenant;
    const b = parse(z.object({ title: Title.default('Untitled'), shares: Shares.default([]) }).strict(), req.body);
    if (t.role === 'guest') throw forbidden('Guests can’t create canvases');
    const row = await tx(async (c) => {
      const r = await one(`INSERT INTO canvases (workspace_id, title, created_by, updated_by) VALUES ($1,$2,$3,$3) RETURNING *`, [t.workspace.id, b.title, t.userId], c);
      if (b.shares.length) await replaceShares(t, 'canvas', r.id, b.shares, c);
      return r;
    });
    return { canvas: await toCanvas(t, row, { level: 'edit', canManage: true }) };
  });

  /** A channel's (or DM's) own canvas — null until someone starts it. */
  app.get('/channels/:cid/canvas', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid);
    const row = await one(`SELECT * FROM canvases WHERE channel_id=$1 AND workspace_id=$2`, [cid, t.workspace.id]);
    const canCreate = !!channel.isMember && !channel.isArchived && t.role !== 'guest';
    if (!row) return { canvas: null, canCreate };
    const a = await canvasAccess(t, row);
    if (!a) throw notFound('Canvas not found');
    return { canvas: await toCanvas(t, row, a), canCreate };
  });

  app.post('/channels/:cid/canvas', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid, { requireMember: true });
    if (channel.isArchived) throw forbidden('This channel is archived');
    if (t.role === 'guest') throw forbidden('Guests can’t start a channel canvas');
    const title = channel.kind === 'public' || channel.kind === 'private' ? `#${channel.name}` : 'Conversation canvas';
    await q(
      `INSERT INTO canvases (workspace_id, channel_id, title, created_by, updated_by) VALUES ($1,$2,$3,$4,$4) ON CONFLICT (channel_id) WHERE channel_id IS NOT NULL DO NOTHING`,
      [t.workspace.id, cid, title, t.userId],
    );
    const row = await one(`SELECT * FROM canvases WHERE channel_id=$1`, [cid]);
    const a = (await canvasAccess(t, row))!;
    return { canvas: await toCanvas(t, row, a) };
  });

  app.get('/canvases/:id', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    return { canvas: await toCanvas(t, row, access) };
  });

  app.patch('/canvases/:id', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    const b = parse(z.object({ title: Title }).strict(), req.body);
    requireEdit(access, 'canvas');
    const r = await one(`UPDATE canvases SET title=$2, updated_at=now(), updated_by=$3 WHERE id=$1 RETURNING *`, [row.id, b.title, t.userId]);
    await q(`UPDATE channel_bookmarks SET title=$3 WHERE workspace_id=$1 AND kind='canvas' AND ref_id=$2`, [t.workspace.id, row.id, b.title]);
    emit()?.to(collabRooms.canvas(row.id)).emit('canvas.meta', { workspaceId: t.workspace.id, canvasId: row.id, title: b.title });
    return { canvas: await toCanvas(t, r, access) };
  });

  app.delete('/canvases/:id', async (req, reply) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    requireManage(access, 'canvas');
    await tx(async (c) => {
      await q(`DELETE FROM collab_access WHERE workspace_id=$1 AND object_type='canvas' AND object_id=$2`, [t.workspace.id, row.id], c);
      await q(`DELETE FROM canvases WHERE id=$1`, [row.id], c);
    });
    await dropBookmarksFor(t.workspace.id, 'canvas', row.id);
    if (row.created_by !== t.userId) await audit(t.workspace.id, t.userId, 'canvas.deleted', { type: 'canvas', id: row.id }, { title: row.title, createdBy: row.created_by });
    const io = emit();
    io?.to(collabRooms.canvas(row.id)).emit('canvas.meta', { workspaceId: t.workspace.id, canvasId: row.id, deleted: true });
    io?.in(collabRooms.canvas(row.id)).socketsLeave(collabRooms.canvas(row.id));
    canvasAccessChanged(row.id);
    reply.code(204);
  });

  app.put('/canvases/:id/shares', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    const { shares } = parse(z.object({ shares: Shares }).strict(), req.body);
    if (row.channel_id) throw badRequest('A channel canvas is shared with its channel');
    requireManage(access, 'canvas');
    await tx((c) => replaceShares(t, 'canvas', row.id, shares, c));
    canvasAccessChanged(row.id);
    emit()?.to(collabRooms.canvas(row.id)).emit('canvas.meta', { workspaceId: t.workspace.id, canvasId: row.id });
    return { shares: await sharesOf(t.workspace.id, 'canvas', row.id) };
  });

  /** Share into a channel: its members get access (editors may share, but only managers can grant edit). */
  app.post('/canvases/:id/share-channel', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    const b = parse(z.object({ channelId: Uuid, level: Level.default('view') }).strict(), req.body);
    await shareIntoChannel(t, 'canvas', row, access, b.channelId, b.level);
    canvasAccessChanged(row.id);
    return { shares: row.channel_id ? [] : await sharesOf(t.workspace.id, 'canvas', row.id) };
  });

  app.get('/canvases/:id/markdown', async (req, reply) => {
    const t = req.tenant;
    const { row } = await loadCanvas(t, (req.params as any).id);
    const md = canvasToMarkdown(await currentDoc(row.id), row.title);
    return download(reply, `${row.title}.md`, 'text/markdown', md);
  });

  app.get('/canvases/:id/versions', async (req) => {
    const t = req.tenant;
    const { row } = await loadCanvas(t, (req.params as any).id);
    const rows = await q(`SELECT id, created_at, created_by, reason, title FROM canvas_versions WHERE canvas_id=$1 ORDER BY created_at DESC LIMIT 100`, [row.id]);
    return { versions: rows.map((r) => ({ id: r.id, createdAt: r.created_at, createdBy: r.created_by ?? DELETED_USER_ID, reason: r.reason, title: r.title })) };
  });

  /** Save a named point in history now. */
  app.post('/canvases/:id/versions', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    requireEdit(access, 'canvas');
    await compactCanvas(row.id, { forceVersion: 'manual', userId: t.userId });
    return { ok: true };
  });

  app.get('/canvases/:id/versions/:vid', async (req) => {
    const t = req.tenant;
    const { row } = await loadCanvas(t, (req.params as any).id);
    const v = await one(`SELECT * FROM canvas_versions WHERE id=$1 AND canvas_id=$2`, [(req.params as any).vid, row.id]);
    if (!v) throw notFound('Version not found');
    const { stateToJson } = await import('../lib/collab/ydoc');
    return { version: { id: v.id, createdAt: v.created_at, createdBy: v.created_by, reason: v.reason, title: v.title }, doc: stateToJson(new Uint8Array(v.state)) };
  });

  /** Restore an older version (as a new edit, so everyone's open copy converges; the current text is saved first). */
  app.post('/canvases/:id/versions/:vid/restore', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    requireEdit(access, 'canvas');
    const v = await one(`SELECT state FROM canvas_versions WHERE id=$1 AND canvas_id=$2`, [(req.params as any).vid, row.id]);
    if (!v) throw notFound('Version not found');
    await compactCanvas(row.id, { forceVersion: 'restore', userId: t.userId });
    const update = await editCanvas(row.id, t.userId, (frag) => restoreInto(frag, new Uint8Array(v.state)));
    if (update) emit()?.to(collabRooms.canvas(row.id)).emit('canvas.update', { canvasId: row.id, update });
    await compactCanvas(row.id);
    const fresh = await one(`SELECT * FROM canvases WHERE id=$1`, [row.id]);
    return { canvas: await toCanvas(t, fresh, access) };
  });

  /**
   * Write Markdown into a canvas without the editor (API tokens, MCP): append it, or replace the
   * whole document (the current text is kept as a version first, so it can be restored).
   */
  app.post('/canvases/:id/content', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    requireEdit(access, 'canvas');
    const b = parse(z.object({ markdown: z.string().max(100_000), mode: z.enum(['append', 'replace']).default('append') }).strict(), req.body);
    if (b.mode === 'replace') await compactCanvas(row.id, { forceVersion: 'manual', userId: t.userId });
    const update = await editCanvas(row.id, t.userId, (frag) => writeMarkdown(frag, b.markdown, b.mode));
    if (update) emit()?.to(collabRooms.canvas(row.id)).emit('canvas.update', { canvasId: row.id, update });
    await compactCanvas(row.id);
    const fresh = await one(`UPDATE canvases SET updated_at=now(), updated_by=$2 WHERE id=$1 RETURNING *`, [row.id, t.userId]);
    return { canvas: await toCanvas(t, fresh, access) };
  });

  /** Tick a checklist item without the editor (mobile). */
  app.post('/canvases/:id/checklist', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    requireEdit(access, 'canvas');
    const b = parse(z.object({ index: z.number().int().min(0).max(10_000), checked: z.boolean() }).strict(), req.body);
    let found = false;
    const update = await editCanvas(row.id, t.userId, (frag) => {
      found = toggleTask(frag, b.index, b.checked);
    });
    if (!found) throw notFound('Checklist item not found');
    if (update) emit()?.to(collabRooms.canvas(row.id)).emit('canvas.update', { canvasId: row.id, update });
    const doc = await currentDoc(row.id);
    return { doc, item: canvasTaskItems(doc)[b.index] ?? null };
  });

  /** Attach an image you uploaded (POST /files) so everyone who can open the canvas can load it. */
  app.post('/canvases/:id/files', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadCanvas(t, (req.params as any).id);
    requireEdit(access, 'canvas');
    const { attachmentId } = parse(z.object({ attachmentId: Uuid }).strict(), req.body);
    const a = await one(`SELECT * FROM attachments WHERE id=$1 AND workspace_id=$2 AND uploader_id=$3 AND message_id IS NULL`, [attachmentId, t.workspace.id, t.userId]);
    if (!a) throw badRequest('Upload the image first');
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(a.mime_type)) throw badRequest('Only PNG, JPEG, GIF and WebP images can go in a canvas');
    await q(`INSERT INTO canvas_files (canvas_id, attachment_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [row.id, a.id, t.workspace.id]);
    return { fileId: a.id };
  });

  app.get('/canvases/:id/files/:fid', async (req, reply) => {
    const t = req.tenant;
    const { row } = await loadCanvas(t, (req.params as any).id);
    const a = await one(
      `SELECT a.* FROM canvas_files f JOIN attachments a ON a.id=f.attachment_id WHERE f.canvas_id=$1 AND f.attachment_id=$2 AND a.workspace_id=$3`,
      [row.id, (req.params as any).fid, t.workspace.id],
    );
    if (!a) throw notFound('File not found');
    return sendStored(req, reply, { key: a.storage_key, mime: a.mime_type, filename: a.filename, inline: true, csp: "default-src 'none'; img-src 'self'" }); // scale
  });

  /** Raw Yjs state (debugging/export tooling; same access as opening the canvas). */
  app.get('/canvases/:id/state', async (req, reply) => {
    const t = req.tenant;
    const { row } = await loadCanvas(t, (req.params as any).id);
    return reply.header('Content-Type', 'application/octet-stream').send(Buffer.from(await loadState(row.id)));
  });

  // ---------------------------------------------------------------- cards & search

  /** Card for a canvas/list link in a message — 404 unless the viewer can open it. */
  app.get('/collab/card/:kind/:id', async (req): Promise<{ card: CollabCard }> => {
    const t = req.tenant;
    const { kind, id } = req.params as { kind: string; id: string };
    if (kind === 'canvas') {
      const { row, access } = await loadCanvas(t, id);
      return { card: { kind, id, title: row.title, snippet: snippetOf(row.text_content ?? ''), updatedAt: row.updated_at, level: access.level } };
    }
    if (kind === 'list') {
      const { row, access } = await loadList(t, id);
      const n = await one(`SELECT count(*) AS n FROM list_items WHERE list_id=$1`, [id]);
      return { card: { kind, id, title: row.title, snippet: snippetOf(row.description ?? ''), updatedAt: row.updated_at, level: access.level, itemCount: Number(n.n) } };
    }
    throw notFound();
  });

  app.get('/collab/search', async (req) => {
    const t = req.tenant;
    const { q: term } = parse(z.object({ q: z.string().trim().min(1).max(200) }), req.query);
    const like = term.replace(/[%_\\]/g, '');
    const P = [t.workspace.id, t.userId, t.role, term, like];
    const [canvases, lists, items] = await Promise.all([
      q(
        `SELECT cv.id, cv.title, cv.text_content, cv.channel_id, cv.updated_at FROM canvases cv, websearch_to_tsquery('english', $4) query
         WHERE cv.workspace_id=$1 AND ${visibleSql('canvas', 'cv', '$2', '$3')}
           AND (cv.search @@ query OR cv.title ILIKE '%' || $5 || '%' OR cv.text_content ILIKE '%' || $5 || '%')
         ORDER BY ts_rank(cv.search, query) DESC, cv.updated_at DESC LIMIT 30`,
        P,
      ),
      q(
        `SELECT l.id, l.title, l.description, l.updated_at FROM lists l, websearch_to_tsquery('english', $4) query
         WHERE l.workspace_id=$1 AND ${visibleSql('list', 'l', '$2', '$3')}
           AND (l.search @@ query OR l.title ILIKE '%' || $5 || '%')
         ORDER BY l.updated_at DESC LIMIT 20`,
        P,
      ),
      q(
        `SELECT i.id, i.list_id, i.search_text, i.updated_at, l.title AS list_title, i."values"->>(l.columns->0->>'id') AS item_title FROM list_items i JOIN lists l ON l.id=i.list_id,
           websearch_to_tsquery('english', $4) query
         WHERE i.workspace_id=$1 AND ${visibleSql('list', 'l', '$2', '$3')}
           AND (i.search @@ query OR i.search_text ILIKE '%' || $5 || '%')
         ORDER BY ts_rank(i.search, query) DESC, i.updated_at DESC LIMIT 30`,
        P,
      ),
    ]);
    const around = (text: string) => {
      const i = text.toLowerCase().indexOf(like.toLowerCase());
      if (i < 0) return snippetOf(text);
      const start = Math.max(0, i - 60);
      return `${start ? '…' : ''}${text.slice(start, i + like.length + 100).trim()}${i + like.length + 100 < text.length ? '…' : ''}`;
    };
    const hits: CollabSearchHit[] = [
      ...canvases.map((r) => ({ kind: 'canvas' as const, id: r.id, title: r.title, snippet: around(r.text_content), channelId: r.channel_id, updatedAt: r.updated_at })),
      ...lists.map((r) => ({ kind: 'list' as const, id: r.id, title: r.title, snippet: snippetOf(r.description), updatedAt: r.updated_at })),
      ...items.map((r) => ({ kind: 'list_item' as const, id: r.id, listId: r.list_id, listTitle: r.list_title, title: r.item_title ?? 'Untitled item', snippet: around(r.search_text), updatedAt: r.updated_at })),
    ];
    return { hits };
  });

  // ---------------------------------------------------------------- lists

  async function listPayload(t: Tenant, row: any, access: Access): Promise<List> {
    return { ...toListBase(row), level: access.level, canManage: access.canManage, shares: await sharesOf(t.workspace.id, 'list', row.id) };
  }
  const itemsSql = `SELECT i.*, (SELECT count(*) FROM list_item_comments c WHERE c.item_id=i.id) AS comment_count FROM list_items i`;

  app.post('/lists', async (req) => {
    const t = req.tenant;
    if (t.role === 'guest') throw forbidden('Guests can’t create lists');
    const b = parse(
      z.object({ title: Title, description: z.string().max(2000).default(''), columns: z.array(z.any()).optional(), shares: Shares.default([]) }).strict(),
      req.body,
    );
    const columns = (b.columns as ListColumn[] | undefined) ?? defaultListColumns();
    const err = validateColumns(columns);
    if (err) throw badRequest(err);
    const row = await tx(async (c) => {
      const r = await one(`INSERT INTO lists (workspace_id, title, description, columns, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [t.workspace.id, b.title, b.description, JSON.stringify(columns), t.userId], c);
      if (b.shares.length) await replaceShares(t, 'list', r.id, b.shares, c);
      return r;
    });
    return { list: await listPayload(t, row, { level: 'edit', canManage: true }), items: [] };
  });

  app.get('/lists/:id', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    const items = await q(`${itemsSql} WHERE i.list_id=$1 ORDER BY i.position, i.created_at`, [row.id]);
    return { list: await listPayload(t, row, access), items: await markDeletedPeople(row.columns, items.map(toItem)) };
  });

  app.patch('/lists/:id', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    requireEdit(access, 'list');
    const b = parse(z.object({ title: Title.optional(), description: z.string().max(2000).optional(), columns: z.array(z.any()).optional() }).strict(), req.body);
    let columns = row.columns as ListColumn[];
    if (b.columns) {
      const err = validateColumns(b.columns as ListColumn[]);
      if (err) throw badRequest(err);
      columns = (b.columns as ListColumn[]).map((c) => ({ id: c.id, name: c.name.trim(), type: c.type, ...(c.type === 'select' ? { options: c.options ?? [] } : {}) }));
    }
    const updated = await tx(async (c) => {
      const r = await one(
        `UPDATE lists SET title=COALESCE($2,title), description=COALESCE($3,description), columns=$4, updated_at=now() WHERE id=$1 RETURNING *`,
        [row.id, b.title ?? null, b.description ?? null, JSON.stringify(columns)],
        c,
      );
      if (b.columns) {
        // Drop values for removed columns, changed types, or deleted options.
        const names = await memberNames(t.workspace.id);
        const items = await q(`SELECT id, "values" FROM list_items WHERE list_id=$1`, [row.id], c);
        for (const it of items) {
          const next: Record<string, ListValue> = {};
          for (const col of columns) {
            const v = it.values?.[col.id];
            if (v === undefined) continue;
            const ok = validateListValues([col], { [col.id]: v });
            if (ok.ok && ok.values[col.id] !== null) next[col.id] = ok.values[col.id];
          }
          if (JSON.stringify(next) !== JSON.stringify(it.values)) {
            await q(`UPDATE list_items SET "values"=$2, search_text=$3 WHERE id=$1`, [it.id, JSON.stringify(next), itemSearchText(columns, next, names)], c);
          }
        }
      }
      return r;
    });
    await q(`UPDATE channel_bookmarks SET title=$3 WHERE workspace_id=$1 AND kind='list' AND ref_id=$2`, [t.workspace.id, row.id, updated.title]);
    emit()?.to(collabRooms.list(row.id)).emit('list.updated', { workspaceId: t.workspace.id, listId: row.id, list: toListBase(updated) });
    const items = b.columns ? await q(`${itemsSql} WHERE i.list_id=$1 ORDER BY i.position, i.created_at`, [row.id]) : null;
    return { list: await listPayload(t, updated, access), ...(items ? { items: items.map(toItem) } : {}) };
  });

  app.delete('/lists/:id', async (req, reply) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    requireManage(access, 'list');
    await tx(async (c) => {
      await q(`DELETE FROM collab_access WHERE workspace_id=$1 AND object_type='list' AND object_id=$2`, [t.workspace.id, row.id], c);
      await q(`DELETE FROM lists WHERE id=$1`, [row.id], c);
    });
    await dropBookmarksFor(t.workspace.id, 'list', row.id);
    if (row.created_by !== t.userId) await audit(t.workspace.id, t.userId, 'list.deleted', { type: 'list', id: row.id }, { title: row.title, createdBy: row.created_by });
    const io = emit();
    io?.to(collabRooms.list(row.id)).emit('list.updated', { workspaceId: t.workspace.id, listId: row.id, deleted: true });
    io?.in(collabRooms.list(row.id)).socketsLeave(collabRooms.list(row.id));
    reply.code(204);
  });

  app.put('/lists/:id/shares', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    const { shares } = parse(z.object({ shares: Shares }).strict(), req.body);
    requireManage(access, 'list');
    await tx((c) => replaceShares(t, 'list', row.id, shares, c));
    // Watchers rejoin (re-checking access) when told the list changed.
    const io = emit();
    io?.to(collabRooms.list(row.id)).emit('list.updated', { workspaceId: t.workspace.id, listId: row.id });
    io?.in(collabRooms.list(row.id)).socketsLeave(collabRooms.list(row.id));
    return { shares: await sharesOf(t.workspace.id, 'list', row.id) };
  });

  app.post('/lists/:id/share-channel', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    const b = parse(z.object({ channelId: Uuid, level: Level.default('view') }).strict(), req.body);
    await shareIntoChannel(t, 'list', row, access, b.channelId, b.level);
    return { shares: await sharesOf(t.workspace.id, 'list', row.id) };
  });

  app.get('/lists/:id/csv', async (req, reply) => {
    const t = req.tenant;
    const { row } = await loadList(t, (req.params as any).id);
    const items = await q(`SELECT "values" FROM list_items WHERE list_id=$1 ORDER BY position, created_at`, [row.id]);
    const nameOf = await viewerNames(t);
    return download(reply, `${row.title}.csv`, 'text/csv', listToCsv(row.columns, items.map((i) => ({ values: i.values })), nameOf));
  });

  app.post('/lists/:id/items', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    requireEdit(access, 'list');
    const b = parse(z.object({ values: z.record(z.unknown()).default({}), position: z.number().finite().optional() }).strict(), req.body);
    const v = validateListValues(row.columns, b.values);
    if (!v.ok) throw badRequest(v.error);
    await checkPeople(t, row.columns, v.values);
    const n = await one(`SELECT count(*) AS n, COALESCE(max(position), 0) AS max FROM list_items WHERE list_id=$1`, [row.id]);
    if (Number(n.n) >= LIST_MAX_ITEMS) throw badRequest(`Lists can have up to ${LIST_MAX_ITEMS} items`);
    const values = Object.fromEntries(Object.entries(v.values).filter(([, x]) => x !== null));
    const names = await memberNames(t.workspace.id);
    const r = await one(
      `INSERT INTO list_items (list_id, workspace_id, "values", position, search_text, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING *, 0 AS comment_count`,
      [row.id, t.workspace.id, JSON.stringify(values), b.position ?? Number(n.max) + 1, itemSearchText(row.columns, values, names), t.userId],
    );
    await q(`UPDATE lists SET updated_at=now() WHERE id=$1`, [row.id]);
    const item = toItem(r);
    emit()?.to(collabRooms.list(row.id)).emit('list.item', { workspaceId: t.workspace.id, listId: row.id, item });
    return { item };
  });

  app.patch('/lists/:id/items/:iid', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    requireEdit(access, 'list');
    const b = parse(z.object({ values: z.record(z.unknown()).optional(), position: z.number().finite().optional() }).strict(), req.body);
    const it = await one(`SELECT * FROM list_items WHERE id=$1 AND list_id=$2`, [(req.params as any).iid, row.id]);
    if (!it) throw notFound('Item not found');
    let values = it.values as Record<string, ListValue>;
    if (b.values) {
      const v = validateListValues(row.columns, b.values);
      if (!v.ok) throw badRequest(v.error);
      await checkPeople(t, row.columns, v.values);
      values = { ...values, ...v.values };
      for (const k of Object.keys(values)) if (values[k] === null) delete values[k];
    }
    const names = await memberNames(t.workspace.id);
    const r = await one(
      `UPDATE list_items SET "values"=$2, position=COALESCE($3, position), search_text=$4, updated_at=now(), updated_by=$5 WHERE id=$1
       RETURNING *, (SELECT count(*) FROM list_item_comments c WHERE c.item_id=list_items.id) AS comment_count`,
      [it.id, JSON.stringify(values), b.position ?? null, itemSearchText(row.columns, values, names), t.userId],
    );
    await q(`UPDATE lists SET updated_at=now() WHERE id=$1`, [row.id]);
    const item = toItem(r);
    emit()?.to(collabRooms.list(row.id)).emit('list.item', { workspaceId: t.workspace.id, listId: row.id, item });
    return { item };
  });

  app.delete('/lists/:id/items/:iid', async (req, reply) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    requireEdit(access, 'list');
    const r = await one(`DELETE FROM list_items WHERE id=$1 AND list_id=$2 RETURNING id`, [(req.params as any).iid, row.id]);
    if (!r) throw notFound('Item not found');
    emit()?.to(collabRooms.list(row.id)).emit('list.itemRemoved', { workspaceId: t.workspace.id, listId: row.id, itemId: r.id });
    reply.code(204);
  });

  const toComment = (r: any): ListComment => ({ id: r.id, itemId: r.item_id, userId: r.user_id ?? DELETED_USER_ID, body: r.body, createdAt: r.created_at });

  app.get('/lists/:id/items/:iid/comments', async (req) => {
    const t = req.tenant;
    const { row } = await loadList(t, (req.params as any).id);
    const it = await one(`SELECT id FROM list_items WHERE id=$1 AND list_id=$2`, [(req.params as any).iid, row.id]);
    if (!it) throw notFound('Item not found');
    const rows = await q(`SELECT * FROM list_item_comments WHERE item_id=$1 AND huddle_client_sees($2, $3, user_id) ORDER BY created_at LIMIT 500`, [it.id, t.workspace.id, t.userId]); // clients
    return { comments: rows.map(toComment) };
  });

  /** Anyone who can open the list can comment on its items. */
  app.post('/lists/:id/items/:iid/comments', async (req) => {
    const t = req.tenant;
    const { row, access } = await loadList(t, (req.params as any).id);
    // clients: comments on shared lists would reach other clients live; clients comment on their own lists only.
    if (t.isClient && access.level !== 'edit') throw forbidden('Clients can only comment on lists they can edit');
    const { body } = parse(z.object({ body: z.string().trim().min(1).max(4000) }).strict(), req.body);
    const it = await one(`SELECT id FROM list_items WHERE id=$1 AND list_id=$2`, [(req.params as any).iid, row.id]);
    if (!it) throw notFound('Item not found');
    const r = await one(`INSERT INTO list_item_comments (item_id, workspace_id, user_id, body) VALUES ($1,$2,$3,$4) RETURNING *`, [it.id, t.workspace.id, t.userId, body]);
    const comment = toComment(r);
    emit()?.to(collabRooms.list(row.id)).emit('list.comment', { workspaceId: t.workspace.id, listId: row.id, itemId: it.id, comment });
    return { comment };
  });

  // ---------------------------------------------------------------- bookmarks

  app.get('/channels/:cid/bookmarks', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { row, channel } = await loadChannel(t, cid);
    return bookmarksState(t, cid, row, channel);
  });

  async function editableChannel(t: Tenant, cid: string) {
    const { row, channel } = await loadChannel(t, cid);
    if (!canEditBookmarks(t.role, t.userId, channel, row.bookmarks_policy ?? 'members')) {
      throw forbidden(t.role === 'guest' ? 'Guests can’t change bookmarks' : row.bookmarks_policy === 'managers' ? 'Only channel managers can change bookmarks here' : 'Join the channel first');
    }
    return { row, channel };
  }

  app.post('/channels/:cid/bookmarks', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { row, channel } = await editableChannel(t, cid);
    const b = parse(
      z
        .object({
          kind: z.enum(['link', 'canvas', 'list', 'folder']),
          title: z.string().trim().max(BOOKMARK_TITLE_MAX).default(''),
          url: z.string().trim().max(2000).optional(),
          emoji: z.string().max(32).nullish(),
          refId: Uuid.optional(),
          parentId: Uuid.nullish(),
        })
        .strict(),
      req.body,
    );
    const n = await one(`SELECT count(*) AS n, COALESCE(max(position),0) AS max FROM channel_bookmarks WHERE channel_id=$1`, [cid]);
    if (Number(n.n) >= MAX_BOOKMARKS) throw badRequest(`Channels can have up to ${MAX_BOOKMARKS} bookmarks`);
    let title = b.title;
    let url: string | null = null;
    let refId: string | null = null;
    if (b.kind === 'link') {
      if (!b.url || !isSafeBookmarkUrl(b.url)) throw badRequest('Enter a link starting with https://');
      url = b.url;
      title ||= bookmarkFallbackTitle(b.url);
    } else if (b.kind === 'canvas' || b.kind === 'list') {
      if (!b.refId) throw badRequest('Pick a canvas or list');
      const obj = b.kind === 'canvas' ? await loadCanvas(t, b.refId) : await loadList(t, b.refId);
      refId = obj.row.id;
      title ||= obj.row.title;
    } else if (!title) throw badRequest('Name the folder');
    if (b.parentId) {
      if (b.kind === 'folder') throw badRequest('Folders can’t be nested');
      const parent = await one(`SELECT id FROM channel_bookmarks WHERE id=$1 AND channel_id=$2 AND kind='folder'`, [b.parentId, cid]);
      if (!parent) throw badRequest('Folder not found');
    }
    const r = await one(
      `INSERT INTO channel_bookmarks (workspace_id, channel_id, kind, title, url, emoji, ref_id, parent_id, position, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [t.workspace.id, cid, b.kind, title, url, b.emoji || null, refId, b.parentId ?? null, Number(n.max) + 1, t.userId],
    );
    await broadcastBookmarks(t.workspace.id, cid);
    return { bookmark: toBookmark(r), ...(await bookmarksState(t, cid, row, channel)) };
  });

  app.patch('/channels/:cid/bookmarks/:bid', async (req) => {
    const t = req.tenant;
    const { cid, bid } = req.params as { cid: string; bid: string };
    const { row, channel } = await editableChannel(t, cid);
    const b = parse(
      z.object({ title: z.string().trim().min(1).max(BOOKMARK_TITLE_MAX).optional(), url: z.string().trim().max(2000).optional(), emoji: z.string().max(32).nullish(), parentId: Uuid.nullish() }).strict(),
      req.body,
    );
    const bm = await one(`SELECT * FROM channel_bookmarks WHERE id=$1 AND channel_id=$2 AND workspace_id=$3`, [bid, cid, t.workspace.id]);
    if (!bm) throw notFound('Bookmark not found');
    if (b.url !== undefined && (bm.kind !== 'link' || !isSafeBookmarkUrl(b.url))) throw badRequest('Enter a link starting with https://');
    if (b.parentId) {
      if (bm.kind === 'folder') throw badRequest('Folders can’t be nested');
      const parent = await one(`SELECT id FROM channel_bookmarks WHERE id=$1 AND channel_id=$2 AND kind='folder'`, [b.parentId, cid]);
      if (!parent) throw badRequest('Folder not found');
    }
    await q(
      `UPDATE channel_bookmarks SET title=COALESCE($2,title), url=COALESCE($3,url), emoji=CASE WHEN $4 THEN $5 ELSE emoji END,
         parent_id=CASE WHEN $6 THEN $7::uuid ELSE parent_id END WHERE id=$1`,
      [bid, b.title ?? null, b.url ?? null, b.emoji !== undefined, b.emoji || null, b.parentId !== undefined, b.parentId ?? null],
    );
    await broadcastBookmarks(t.workspace.id, cid);
    return bookmarksState(t, cid, row, channel);
  });

  app.delete('/channels/:cid/bookmarks/:bid', async (req) => {
    const t = req.tenant;
    const { cid, bid } = req.params as { cid: string; bid: string };
    const { row, channel } = await editableChannel(t, cid);
    const r = await one(`DELETE FROM channel_bookmarks WHERE id=$1 AND channel_id=$2 AND workspace_id=$3 RETURNING id`, [bid, cid, t.workspace.id]);
    if (!r) throw notFound('Bookmark not found');
    await broadcastBookmarks(t.workspace.id, cid);
    return bookmarksState(t, cid, row, channel);
  });

  /** Reorder: ids in their new order (others keep theirs, after these). */
  app.put('/channels/:cid/bookmarks/order', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { row, channel } = await editableChannel(t, cid);
    const { ids } = parse(z.object({ ids: z.array(Uuid).max(MAX_BOOKMARKS) }).strict(), req.body);
    await tx(async (c) => {
      for (const [i, id] of ids.entries()) await q(`UPDATE channel_bookmarks SET position=$3 WHERE id=$1 AND channel_id=$2`, [id, cid, i + 1], c);
    });
    await broadcastBookmarks(t.workspace.id, cid);
    return bookmarksState(t, cid, row, channel);
  });

  /** Channel setting: who can change bookmarks (managers = workspace admins and the channel's creator). */
  app.put('/channels/:cid/bookmarks/policy', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { row, channel } = await loadChannel(t, cid, { requireMember: true });
    const { policy } = parse(z.object({ policy: z.enum(['members', 'managers']) }).strict(), req.body);
    if (t.role === 'guest' || !isChannelManager(t.role, t.userId, channel)) throw forbidden('Only channel managers can change this');
    await q(`UPDATE channels SET bookmarks_policy=$2 WHERE id=$1`, [cid, policy]);
    await audit(t.workspace.id, t.userId, 'channel.bookmarks_policy', { type: 'channel', id: cid }, { policy });
    await broadcastBookmarks(t.workspace.id, cid);
    return bookmarksState(t, cid, { ...row, bookmarks_policy: policy }, channel);
  });
}

/** Give a channel's members access to a standalone canvas/list (sharing it into the conversation). */
async function shareIntoChannel(t: Tenant, kind: 'canvas' | 'list', row: any, access: Access, channelId: string, level: 'view' | 'edit') {
  const { channel } = await loadChannel(t, channelId, { requireMember: true });
  if (kind === 'canvas' && row.channel_id) return; // channel canvases follow their own channel
  if (access.level !== 'edit') throw forbidden(`You can only view this ${kind}`);
  if (level === 'edit' && !access.canManage) throw forbidden(`Only the ${kind}'s owner can let others edit it`);
  if (channel.isArchived) throw forbidden('This channel is archived');
  await grantChannel(t, kind, row.id, channelId, level);
}
