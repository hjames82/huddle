import type { FastifyInstance } from 'fastify';
import { conversationScope, DELETED_USER_ID, DELETED_USER_NAME, SCOPE_LIST, type Scope } from '@huddle/shared';
import { one, q } from '../../db';
import { sharedPeople } from '../harden/people';
import { callAs } from '../internal';
import { ApiError, METHOD_MAP, runMethod, type Tier } from '../apps/api';
import { takeShared, TIER_LIMITS } from '../apps/ratelimit';
import type { ApiCaller } from '../apps/tokens';

/**
 * The operations behind Huddle's MCP tools (and the assistant's Huddle tools). Each one runs an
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

/** A workspace route as the token (for operations without an /api/v1 method). */
async function route(ctx: ToolCtx, key: string, scope: Scope, verb: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<any> {
  need(ctx, scope);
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

/** A synthetic caller for in-process use by the person themselves (the assistant): their read scopes. */
export function selfCaller(workspaceId: string, userId: string): ApiCaller {
  const scopes = SCOPE_LIST.filter((s) => s.endsWith(':read') || s.endsWith(':history')).filter((s) => s !== 'users:read.email');
  return { tokenId: `assistant:${userId}`, kind: 'user', userId, workspaceId, appId: null, installationId: null, scopes, actor: { tokenId: `assistant:${userId}`, appId: null, installationId: null, bot: false } };
}
