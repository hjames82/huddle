import type { FastifyInstance } from 'fastify';
import { canvasToMarkdown, conversationScope, DELETED_USER_ID, DELETED_USER_NAME, listCellText, SCOPE_LIST, type ListColumn, type Scope } from '@huddle/shared';
import { one, q } from '../../db';
import { sharedPeople } from '../harden/people';
import { callAs } from '../internal';
import { ApiError, METHOD_MAP, runMethod, type Tier } from '../apps/api';
import { takeShared, TIER_LIMITS } from '../apps/ratelimit';
import type { ApiCaller } from '../apps/tokens';

/**
 * The operations behind Broken's MCP tools (and the assistant's Broken tools). Each one runs an
 * /api/v1 method with runMethod() as the token, or — for the few things the REST API has no method
 * for (Today, action items, status, reminders) — the real workspace route with callAs() and the
 * token's actor, after a scope check. So permissions, channel visibility, guest isolation, profile
 * redaction and tenant scoping are exactly the REST API's; nothing here re-implements them.
 *
 * Results are shaped for language models: readable names instead of bare ids, text clipped, and
 * output kept under a size budget (with `truncated: true` when something was left out).
 */

export interface ToolCtx {
  app: FastifyInstance;
  caller: ApiCaller;
  /** Apply the apps platform's per-token rate tiers (MCP: yes; the assistant has its own limit). */
  rateLimit: boolean;
}

export const MAX_TEXT = 2000;
export const MAX_OUTPUT_CHARS = 60_000;

async function limit(ctx: ToolCtx, key: string, tier: Tier) {
  if (!ctx.rateLimit) return;
  const wait = await takeShared(`api:${ctx.caller.tokenId}:${key}`, TIER_LIMITS[tier]); // same per-token budget as /api/v1
  if (wait) throw new ApiError(429, 'ratelimited', `Rate limited. Try again in ${wait} second${wait === 1 ? '' : 's'}.`, { retryAfter: wait });
}

/** Run one /api/v1 method as the token, with its rate tier. */
export async function method(ctx: ToolCtx, name: string, params: Record<string, unknown>): Promise<any> {
  const def = METHOD_MAP.get(name);
  if (!def) throw new ApiError(500, 'internal', `Unknown method ${name}`);
  await limit(ctx, def.tier === 'post' ? `${name}:${String(params.channel ?? '')}` : name, def.tier);
  return runMethod(ctx.app, ctx.caller, def, params);
}

function need(ctx: ToolCtx, scope: Scope) {
  if (!ctx.caller.scopes.includes(scope))
    throw new ApiError(403, 'missing_scope', `This token needs the ${scope} scope`, { needed: [scope], provided: ctx.caller.scopes });
}

function needAny(ctx: ToolCtx, scopes: Scope[]) {
  if (!scopes.some((s) => ctx.caller.scopes.includes(s)))
    throw new ApiError(403, 'missing_scope', `This token needs one of: ${scopes.join(', ')}`, { needed: scopes, provided: ctx.caller.scopes });
}

/** A workspace route as the token (for operations without an /api/v1 method). */
async function route(ctx: ToolCtx, key: string, scope: Scope | Scope[], verb: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<any> {
  if (Array.isArray(scope)) needAny(ctx, scope);
  else need(ctx, scope);
  await limit(ctx, `mcp.${key}`, 3);
  const res = await callAs(ctx.app, ctx.caller.userId, verb, `/w/${ctx.caller.workspaceId}${path}`, body, ctx.caller.actor);
  if (!res.ok) throw new ApiError(res.status, res.body?.code ?? 'error', res.error);
  return res.body;
}

// ---------------------------------------------------------------- shaping

export const clip = (s: string, max = MAX_TEXT) => (s.length > max ? `${s.slice(0, max)}… [cut]` : s);

/**
 * Display names of people in this workspace (authors and mentions), as the token's user may see
 * them: harden's guest isolation applies (a guest only gets names of people they share a
 * conversation with), and deleted accounts are "Deleted user".
 */
async function names(wid: string, ids: Iterable<string>, viewerId: string): Promise<Map<string, string>> {
  const list = [...new Set(ids)].filter((x) => /^[0-9a-f-]{36}$/.test(x));
  const out = new Map<string, string>([[DELETED_USER_ID, DELETED_USER_NAME]]);
  if (!list.length) return out;
  const viewer = await one(`SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [wid, viewerId]);
  const vis = viewer?.role === 'guest' ? await sharedPeople(wid, viewerId) : null;
  const rows = await q(
    `SELECT u.id, u.display_name FROM users u JOIN workspace_members wm ON wm.user_id=u.id AND wm.workspace_id=$1 WHERE u.id = ANY($2)`,
    [wid, list.filter((id) => !vis || vis.has(id))],
  );
  for (const r of rows) out.set(r.id, r.display_name);
  return out;
}

const MENTION = /<@([0-9a-f-]{36})>/g;

function mentionIds(texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) for (const m of t.matchAll(MENTION)) out.push(m[1]);
  return out;
}

const readable = (text: string, who: Map<string, string>) =>
  text.replace(MENTION, (_, id) => `@${who.get(id) ?? 'someone'}`).replace(/<@&[0-9a-f-]{36}>/g, '@group');

type ApiMsg = {
  id: string;
  channelId: string;
  userId: string;
  text: string;
  threadId: string | null;
  replyCount: number;
  createdAt: string;
  editedAt: string | null;
  reactions: { emoji: string; userIds: string[] }[];
  files: { filename: string }[];
  channelName?: string;
  app?: { name: string } | null;
};

async function shapeMessages(wid: string, msgs: ApiMsg[], viewerId: string) {
  const who = await names(wid, [...msgs.map((m) => m.userId ?? DELETED_USER_ID), ...mentionIds(msgs.map((m) => m.text))], viewerId);
  return msgs.map((m) => ({
    id: m.id,
    channelId: m.channelId,
    ...(m.channelName ? { channelName: m.channelName } : {}),
    author: m.app?.name ?? who.get(m.userId ?? DELETED_USER_ID) ?? 'Someone',
    authorId: m.userId,
    text: clip(readable(m.text ?? '', who)),
    createdAt: m.createdAt,
    ...(m.editedAt ? { editedAt: m.editedAt } : {}),
    ...(m.threadId ? { threadId: m.threadId } : {}),
    ...(m.replyCount ? { replyCount: m.replyCount } : {}),
    ...(m.reactions?.length ? { reactions: m.reactions.map((r) => `${r.emoji} ${r.userIds.length}`) } : {}),
    ...(m.files?.length ? { files: m.files.map((f) => f.filename) } : {}),
  }));
}

/** Keep the list under the output budget (drops items from the end). */
function fit<T>(items: T[], extra: Record<string, unknown> = {}) {
  let n = items.length;
  while (n > 1 && JSON.stringify(items.slice(0, n)).length > MAX_OUTPUT_CHARS) n = Math.ceil(n * 0.75);
  return { items: items.slice(0, n), truncated: n < items.length, ...extra };
}

const next = (r: any) => r?.responseMetadata?.nextCursor || null;

// ---------------------------------------------------------------- operations

export async function searchMessages(ctx: ToolCtx, a: { query: string; channel_id?: string; limit?: number; cursor?: string }) {
  const r = await method(ctx, 'search.messages', { query: a.query, channel: a.channel_id, limit: a.limit ?? 20, cursor: a.cursor });
  const f = fit(await shapeMessages(ctx.caller.workspaceId, r.matches, ctx.caller.userId));
  return { matches: f.items, truncated: f.truncated, nextCursor: next(r) };
}

export async function listChannels(ctx: ToolCtx, a: { types?: ('public' | 'private' | 'dm' | 'group_dm')[]; include_archived?: boolean; limit?: number; cursor?: string; member_only?: boolean }) {
  const all = ['public', 'private', 'dm', 'group_dm'] as const;
  // By default: every kind this token may read.
  const types = a.types?.length ? a.types : all.filter((k) => ctx.caller.scopes.includes(conversationScope(k, 'read')));
  if (!types.length) throw new ApiError(403, 'missing_scope', 'This token needs channels:read, groups:read or im:read', { needed: ['channels:read'], provided: ctx.caller.scopes });
  const r = await method(ctx, 'conversations.list', { types: types.join(','), excludeArchived: !a.include_archived, limit: a.limit ?? 100, cursor: a.cursor });
  let channels = r.channels as any[];
  if (a.member_only) channels = channels.filter((c) => c.isMember);
  const dmIds = channels.filter((c) => c.kind === 'dm' || c.kind === 'group_dm').flatMap((c) => c.memberIds ?? []);
  const who = await names(ctx.caller.workspaceId, dmIds, ctx.caller.userId);
  return {
    channels: channels.map((c) => ({
      id: c.id,
      name: c.kind === 'dm' || c.kind === 'group_dm' ? `DM: ${(c.memberIds ?? []).filter((id: string) => id !== ctx.caller.userId).map((id: string) => who.get(id) ?? 'someone').join(', ') || 'you'}` : `#${c.name}`,
      kind: c.kind,
      ...(c.topic ? { topic: clip(c.topic, 250) } : {}),
      ...(c.description ? { description: clip(c.description, 500) } : {}),
      isMember: c.isMember,
      ...(c.isArchived ? { isArchived: true } : {}),
      ...(c.memberCount != null ? { memberCount: c.memberCount } : {}),
    })),
    nextCursor: next(r),
  };
}

export async function readChannel(ctx: ToolCtx, a: { channel_id: string; limit?: number; cursor?: string }) {
  const info = await method(ctx, 'conversations.info', { channel: a.channel_id });
  const r = await method(ctx, 'conversations.history', { channel: a.channel_id, limit: a.limit ?? 30, cursor: a.cursor });
  // History comes newest first; present oldest → newest so it reads like a conversation.
  const msgs = await shapeMessages(ctx.caller.workspaceId, [...r.messages].reverse(), ctx.caller.userId);
  const f = fit(msgs.reverse()); // trim from the oldest end
  return {
    channel: { id: info.channel.id, name: info.channel.kind === 'public' || info.channel.kind === 'private' ? `#${info.channel.name}` : info.channel.name, kind: info.channel.kind, topic: info.channel.topic || undefined },
    order: 'oldest first; pass nextCursor to get older messages',
    messages: f.items.reverse(),
    truncated: f.truncated,
    nextCursor: next(r),
  };
}

export async function readThread(ctx: ToolCtx, a: { message_id: string; channel_id?: string }) {
  let channel = a.channel_id;
  if (!channel) channel = (await method(ctx, 'chat.getPermalink', { messageId: a.message_id })).channel as string;
  const r = await method(ctx, 'conversations.replies', { channel, messageId: a.message_id });
  const f = fit(await shapeMessages(ctx.caller.workspaceId, r.messages, ctx.caller.userId));
  return { channelId: channel, order: 'parent first, then replies oldest first', messages: f.items, truncated: f.truncated };
}

export async function postMessage(ctx: ToolCtx, a: { channel_id: string; text: string; thread_id?: string }) {
  const r = await method(ctx, 'chat.postMessage', { channel: a.channel_id, text: a.text, threadId: a.thread_id });
  const link = await method(ctx, 'chat.getPermalink', { messageId: r.message.id }).catch(() => null);
  return { ok: true, messageId: r.message.id, channelId: r.channel, threadId: r.message.threadId, permalink: link?.permalink ?? null };
}

export async function addReaction(ctx: ToolCtx, a: { message_id: string; emoji: string }) {
  const r = await method(ctx, 'reactions.add', { messageId: a.message_id, name: a.emoji });
  return { ok: true, reactions: (r.reactions ?? []).map((x: any) => `${x.emoji} ${x.userIds.length}`) };
}

const userShape = (u: any) => ({
  id: u.id,
  name: u.displayName,
  ...(u.title ? { title: u.title } : {}),
  role: u.role,
  ...(u.isBot ? { isBot: true } : {}),
  ...(u.statusText || u.statusEmoji ? { status: `${u.statusEmoji ?? ''} ${u.statusText ?? ''}`.trim() } : {}),
  ...(u.timezone ? { timezone: u.timezone } : {}),
  ...(u.email ? { email: u.email } : {}),
});

export async function listUsers(ctx: ToolCtx, a: { query?: string; limit?: number; cursor?: string }) {
  if (a.query) {
    // Filter the whole directory (still one users.list per page of 500), then page the matches.
    const needle = a.query.toLowerCase();
    const r = await method(ctx, 'users.list', { limit: 500 });
    const hits = (r.members as any[]).filter((m) => `${m.displayName} ${m.title ?? ''} ${m.email ?? ''}`.toLowerCase().includes(needle));
    return { users: hits.slice(0, a.limit ?? 50).map(userShape), nextCursor: null };
  }
  const r = await method(ctx, 'users.list', { limit: a.limit ?? 50, cursor: a.cursor });
  return { users: (r.members as any[]).map(userShape), nextCursor: next(r) };
}

export async function getUser(ctx: ToolCtx, a: { user_id?: string }) {
  const id = a.user_id ?? ctx.caller.userId;
  const { user } = await method(ctx, 'users.info', { user: id });
  // Extended profile: only what the profile route lets this person see (admin-only fields stay hidden).
  const p = await method(ctx, 'users.profile.get', { user: id }).then((r) => r.profile).catch(() => null);
  return {
    user: {
      ...userShape(user),
      ...(p?.about ? { about: clip(String(p.about), 1000) } : {}),
      ...(p?.expertise?.length ? { expertise: p.expertise } : {}),
      ...(p?.startDate ? { startDate: p.startDate } : {}),
      ...(p?.managerId ? { managerId: p.managerId } : {}),
      ...(p?.links?.length ? { links: p.links.map((l: any) => ({ label: l.label, url: l.url })) } : {}),
    },
  };
}

export async function myToday(ctx: ToolCtx) {
  const r = await route(ctx, 'today', 'today:read', 'GET', '/inbox');
  const items = (r.items as any[]).map((i) => ({
    kind: i.kind,
    title: i.title,
    subtitle: i.subtitle,
    preview: clip(String(i.preview ?? ''), 500),
    channelId: i.channelId,
    count: i.count,
    at: i.activityAt,
    ...(i.target?.messageId ? { messageId: i.target.messageId } : {}),
  }));
  const f = fit(items);
  return { items: f.items, truncated: f.truncated, snoozed: (r.snoozed ?? []).length };
}

export async function actionItems(ctx: ToolCtx, a: { which?: 'assigned' | 'waiting' }) {
  const which = a.which ?? 'assigned';
  const r = await route(ctx, `actions.${which}`, 'today:read', 'GET', `/actions/${which}`);
  const list = r.items as any[];
  const msgs = await shapeMessages(ctx.caller.workspaceId, list.map((i) => ({ ...i.message, text: i.message.body, threadId: i.message.parentId, files: [], reactions: [] })), ctx.caller.userId);
  const items = list.map((i, n) => ({ kind: i.kind, channel: i.channelKind === 'public' || i.channelKind === 'private' ? `#${i.channelName}` : i.channelName, dueAt: i.dueAt, overdue: i.overdue, message: msgs[n] }));
  const f = fit(items);
  return { which, items: f.items, truncated: f.truncated };
}

export async function setStatus(ctx: ToolCtx, a: { emoji?: string; text?: string; expires_in_minutes?: number; clear?: boolean }) {
  const expiresAt = a.expires_in_minutes ? new Date(Date.now() + a.expires_in_minutes * 60_000).toISOString() : null;
  const body = a.clear ? { statusEmoji: '', statusText: '', expiresAt: null } : { statusEmoji: a.emoji ?? '', statusText: a.text ?? '', expiresAt };
  const r = await route(ctx, 'status', 'users.profile:write', 'PUT', '/me/status', body);
  return { ok: true, status: `${r.member?.statusEmoji ?? ''} ${r.member?.statusText ?? ''}`.trim() || null, expiresAt };
}

export async function createReminder(ctx: ToolCtx, a: { text?: string; when?: string; remind_at?: string; message_id?: string }) {
  if (!a.when && !a.remind_at) throw new ApiError(400, 'invalid_arguments', 'Give "when" (e.g. "tomorrow at 9am") or "remind_at" (ISO 8601)');
  const r = await route(ctx, 'reminder', 'reminders:write', 'POST', '/reminders', { text: a.text, when: a.when, remindAt: a.remind_at, messageId: a.message_id });
  return { ok: true, reminder: { id: r.reminder.id, text: r.reminder.text, remindAt: r.reminder.remindAt, recurrence: r.reminder.recurrence ?? null } };
}

// ---------------------------------------------------------------- canvases & lists
//
// Through the real /canvases, /lists and /collab routes as the token's person, so sharing rules,
// channel visibility, guest read-only access and client isolation are the app's own.

const has = (ctx: ToolCtx, s: Scope) => ctx.caller.scopes.includes(s);

/** The same workspace route again within one tool call (the call's rate-limit take already happened). */
async function again(ctx: ToolCtx, verb: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<any> {
  const res = await callAs(ctx.app, ctx.caller.userId, verb, `/w/${ctx.caller.workspaceId}${path}`, body, ctx.caller.actor);
  if (!res.ok) throw new ApiError(res.status, res.body?.code ?? 'error', res.error);
  return res.body;
}

/** A multi-step write failed after the object was created: say so, so the model doesn't create it twice. */
async function thenSteps<T>(what: string, id: string, steps: () => Promise<T>): Promise<T> {
  try {
    return await steps();
  } catch (e) {
    if (e instanceof ApiError) throw new ApiError(e.status, e.error, `Created ${what} ${id}, but then: ${e.message}`, e.extra);
    throw e;
  }
}

const canvasRef = (c: any) => ({
  id: c.id,
  title: c.title,
  ...(c.channelId ? { channelId: c.channelId } : {}),
  canEdit: c.level === 'edit',
  updatedAt: c.updatedAt,
  ...(c.snippet ? { snippet: clip(c.snippet, 300) } : {}),
});
const listRef = (l: any) => ({
  id: l.id,
  title: l.title,
  ...(l.description ? { description: clip(l.description, 300) } : {}),
  canEdit: l.level === 'edit',
  ...(l.itemCount != null ? { itemCount: l.itemCount } : {}),
  updatedAt: l.updatedAt,
});

export async function findCollab(ctx: ToolCtx, a: { query?: string; kind?: 'canvas' | 'list' | 'all'; limit?: number }) {
  const scopes: Scope[] = ['canvases:read', 'lists:read'];
  const kind = a.kind ?? 'all';
  const canvases = has(ctx, 'canvases:read') && kind !== 'list';
  const lists = has(ctx, 'lists:read') && kind !== 'canvas';
  const max = a.limit ?? 30;
  if (a.query) {
    const r = await route(ctx, 'collab.search', scopes, 'GET', `/collab/search?q=${encodeURIComponent(a.query)}`);
    const hits = (r.hits as any[])
      .filter((h) => (h.kind === 'canvas' ? canvases : lists))
      .slice(0, max)
      .map((h) => ({
        kind: h.kind,
        id: h.id,
        title: h.title,
        ...(h.listId ? { listId: h.listId, listTitle: h.listTitle } : {}),
        ...(h.channelId ? { channelId: h.channelId } : {}),
        snippet: clip(String(h.snippet ?? ''), 300),
        updatedAt: h.updatedAt,
      }));
    const f = fit(hits);
    return { results: f.items, truncated: f.truncated };
  }
  const r = await route(ctx, 'collab.library', scopes, 'GET', '/collab/library');
  const f = fit([...(canvases ? (r.canvases as any[]).map((c) => ({ kind: 'canvas', ...canvasRef(c) })) : []), ...(lists ? (r.lists as any[]).map((l) => ({ kind: 'list', ...listRef(l) })) : [])].slice(0, max));
  return { results: f.items, truncated: f.truncated };
}

export async function readCanvas(ctx: ToolCtx, a: { canvas_id?: string; channel_id?: string }) {
  if (!a.canvas_id && !a.channel_id) throw new ApiError(400, 'invalid_arguments', 'Give canvas_id, or channel_id for a conversation’s canvas');
  const r = a.canvas_id
    ? await route(ctx, 'canvas.read', 'canvases:read', 'GET', `/canvases/${a.canvas_id}`)
    : await route(ctx, 'canvas.read', 'canvases:read', 'GET', `/channels/${a.channel_id}/canvas`);
  if (!r.canvas) return { canvas: null, note: 'This conversation has no canvas yet' };
  const md = canvasToMarkdown(r.canvas.doc);
  const MAX = 50_000;
  return { canvas: canvasRef({ ...r.canvas, snippet: undefined }), format: 'markdown', content: md.length > MAX ? md.slice(0, MAX) : md, truncated: md.length > MAX };
}

export async function createCanvas(ctx: ToolCtx, a: { title: string; content?: string; channel_id?: string; channel_level?: 'view' | 'edit' }) {
  const { canvas } = await route(ctx, 'canvas.create', 'canvases:write', 'POST', '/canvases', { title: a.title });
  return thenSteps('canvas', canvas.id, async () => {
    let c = canvas;
    if (a.content) c = (await again(ctx, 'POST', `/canvases/${canvas.id}/content`, { markdown: a.content, mode: 'append' })).canvas;
    if (a.channel_id) await again(ctx, 'POST', `/canvases/${canvas.id}/share-channel`, { channelId: a.channel_id, level: a.channel_level ?? 'view' });
    return { ok: true, canvas: canvasRef(c), ...(a.channel_id ? { sharedWith: a.channel_id } : {}) };
  });
}

export async function updateCanvas(ctx: ToolCtx, a: { canvas_id: string; title?: string; content?: string; mode?: 'append' | 'replace' }) {
  if (!a.title && a.content === undefined) throw new ApiError(400, 'invalid_arguments', 'Give a new title, content, or both');
  let c: any = null;
  if (a.title) c = (await route(ctx, 'canvas.update', 'canvases:write', 'PATCH', `/canvases/${a.canvas_id}`, { title: a.title })).canvas;
  if (a.content !== undefined) {
    const path = `/canvases/${a.canvas_id}/content`;
    const body = { markdown: a.content, mode: a.mode ?? 'append' };
    c = (c ? await again(ctx, 'POST', path, body) : await route(ctx, 'canvas.update', 'canvases:write', 'POST', path, body)).canvas;
  }
  return { ok: true, canvas: canvasRef(c), ...(a.mode === 'replace' ? { note: 'The previous text was saved in the canvas’s version history' } : {}) };
}

type Col = { id: string; name: string; type: string; options?: { id: string; label: string }[] };

/** Cell values keyed by column name (or id) → the API's column-id keyed values (select: label → option id). */
function toValues(columns: Col[], input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const col = columns.find((c) => c.id === k) ?? columns.find((c) => c.name.toLowerCase() === k.trim().toLowerCase());
    if (!col) throw new ApiError(400, 'invalid_arguments', `Unknown column "${k}". Columns: ${columns.map((c) => c.name).join(', ')}`);
    let val = v;
    if (col.type === 'select' && typeof v === 'string') {
      const opt = (col.options ?? []).find((o) => o.id === v || o.label.toLowerCase() === v.trim().toLowerCase());
      if (!opt && v !== '') throw new ApiError(400, 'invalid_arguments', `"${v}" isn’t an option of ${col.name}. Options: ${(col.options ?? []).map((o) => o.label).join(', ')}`);
      val = opt?.id ?? null;
    } else if (col.type === 'checkbox' && typeof v === 'string') val = /^(true|yes|y|1|x|done|checked)$/i.test(v.trim());
    out[col.id] = val;
  }
  return out;
}

const SELECT_COLORS = ['gray', 'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'pink'];
const MAX_ITEMS_PER_CALL = 100;

export async function readList(ctx: ToolCtx, a: { list_id: string; limit?: number }) {
  const { list, items } = await route(ctx, 'list.read', 'lists:read', 'GET', `/lists/${a.list_id}`);
  const columns = list.columns as Col[];
  const people = columns.filter((c) => c.type === 'person').flatMap((c) => (items as any[]).map((i) => i.values?.[c.id]).filter((x) => typeof x === 'string'));
  const who = await names(ctx.caller.workspaceId, people, ctx.caller.userId);
  const max = a.limit ?? 200;
  const rows = (items as any[]).slice(0, max).map((i) => ({
    id: i.id,
    values: Object.fromEntries(columns.map((c) => [c.name, clip(listCellText(c as ListColumn, i.values?.[c.id], (id) => who.get(id)), 1000)]).filter(([, v]) => v !== '')),
    ...(i.commentCount ? { comments: i.commentCount } : {}),
  }));
  const f = fit(rows);
  return {
    list: listRef(list),
    columns: columns.map((c) => ({ name: c.name, type: c.type, ...(c.options?.length ? { options: c.options.map((o) => o.label) } : {}) })),
    items: f.items,
    total: items.length,
    truncated: f.truncated || items.length > max,
  };
}

export async function createList(
  ctx: ToolCtx,
  a: { title: string; description?: string; columns?: { name: string; type: 'text' | 'person' | 'date' | 'select' | 'checkbox' | 'number'; options?: string[] }[]; items?: Record<string, unknown>[]; channel_id?: string; channel_level?: 'view' | 'edit' },
) {
  if ((a.items?.length ?? 0) > MAX_ITEMS_PER_CALL) throw new ApiError(400, 'invalid_arguments', `Add up to ${MAX_ITEMS_PER_CALL} items per call`);
  const columns = a.columns?.length
    ? a.columns.map((c, i) => ({
        id: `c${i + 1}`,
        name: c.name,
        type: c.type,
        ...(c.type === 'select' ? { options: (c.options ?? []).map((label, j) => ({ id: `o${j + 1}`, label, color: SELECT_COLORS[j % SELECT_COLORS.length] })) } : {}),
      }))
    : undefined;
  const { list } = await route(ctx, 'list.create', 'lists:write', 'POST', '/lists', { title: a.title, description: a.description ?? '', ...(columns ? { columns } : {}) });
  return thenSteps('list', list.id, async () => {
    for (const item of a.items ?? []) await again(ctx, 'POST', `/lists/${list.id}/items`, { values: toValues(list.columns, item) });
    if (a.channel_id) await again(ctx, 'POST', `/lists/${list.id}/share-channel`, { channelId: a.channel_id, level: a.channel_level ?? 'view' });
    return { ok: true, list: listRef({ ...list, itemCount: a.items?.length ?? 0 }), columns: (list.columns as Col[]).map((c) => c.name), ...(a.channel_id ? { sharedWith: a.channel_id } : {}) };
  });
}

export async function updateList(
  ctx: ToolCtx,
  a: { list_id: string; title?: string; description?: string; add_items?: Record<string, unknown>[]; update_items?: { item_id: string; values: Record<string, unknown> }[]; remove_item_ids?: string[] },
) {
  const n = (a.add_items?.length ?? 0) + (a.update_items?.length ?? 0) + (a.remove_item_ids?.length ?? 0);
  if (n > MAX_ITEMS_PER_CALL) throw new ApiError(400, 'invalid_arguments', `Change up to ${MAX_ITEMS_PER_CALL} items per call`);
  if (!n && a.title === undefined && a.description === undefined) throw new ApiError(400, 'invalid_arguments', 'Nothing to change');
  const { list } = await route(ctx, 'list.update', 'lists:write', 'GET', `/lists/${a.list_id}`);
  if (list.level !== 'edit') throw new ApiError(403, 'forbidden', 'You can only view this list');
  let current = list;
  if (a.title !== undefined || a.description !== undefined)
    current = (await again(ctx, 'PATCH', `/lists/${list.id}`, { ...(a.title !== undefined ? { title: a.title } : {}), ...(a.description !== undefined ? { description: a.description } : {}) })).list;
  const added: string[] = [];
  for (const item of a.add_items ?? []) added.push((await again(ctx, 'POST', `/lists/${list.id}/items`, { values: toValues(list.columns, item) })).item.id);
  for (const u of a.update_items ?? []) await again(ctx, 'PATCH', `/lists/${list.id}/items/${u.item_id}`, { values: toValues(list.columns, u.values) });
  for (const id of a.remove_item_ids ?? []) await again(ctx, 'DELETE', `/lists/${list.id}/items/${id}`);
  return { ok: true, list: listRef(current), added, updated: a.update_items?.length ?? 0, removed: a.remove_item_ids?.length ?? 0 };
}

/** A synthetic caller for in-process use by the person themselves (the assistant): their read scopes. */
export function selfCaller(workspaceId: string, userId: string): ApiCaller {
  const scopes = SCOPE_LIST.filter((s) => s.endsWith(':read') || s.endsWith(':history')).filter((s) => s !== 'users:read.email');
  return { tokenId: `assistant:${userId}`, kind: 'user', userId, workspaceId, appId: null, installationId: null, scopes, actor: { tokenId: `assistant:${userId}`, appId: null, installationId: null, bot: false } };
}
