import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { conversationScope, isReservedEmail, scopeAllows, validateBlocks, type Channel, type Ephemeral, type Member, type Message, type Scope } from '@huddle/shared';
import { one, q } from '../../db';
import { config } from '../../config';
import { callAs } from '../internal';
import { signToken } from '../auth';
import { emit, rooms } from '../../realtime';
import { z } from '../validate';
import type { ApiCaller } from './tokens';

/**
 * Public REST API v1: Slack-style methods (`POST /api/v1/chat.postMessage`) with plain JSON.
 *
 * Every method runs through the real workspace routes as the token's user (`callAs` with the
 * token's actor), so authorization, tenant scoping, side effects, realtime events and Events API
 * taps are exactly those of the app the people use. On top of that this layer only adds:
 *   - scope checks (a token can do less than its user, never more);
 *   - bot visibility: bots only see conversations they are members of (enforced in
 *     loadChannel for every route, and by filtering the few workspace-wide lists here);
 *   - pagination cursors, the response envelope, rate-limit tiers and idempotency keys.
 *
 * Extension point: METHODS is the single table of operations. An MCP server can expose each
 * entry as a tool (name, summary, params schema, scopes) and run it with runMethod(); Workflow
 * Builder steps can do the same. The OpenAPI document (/api/v1/openapi.json) is generated from it.
 */

export class ApiError extends Error {
  constructor(public status: number, public error: string, message?: string, public extra: Record<string, unknown> = {}) {
    super(message ?? error);
  }
}

export type Tier = 1 | 2 | 3 | 4 | 'post';

export interface MethodCtx {
  app: FastifyInstance;
  caller: ApiCaller;
  wid: string;
  params: any;
  req?: FastifyRequest;
  /** Call a workspace route as the token (path is relative to /w/:wid). Throws ApiError on failure. */
  call<T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T>;
  need(scope: Scope | Scope[]): void;
}

export interface MethodDef {
  name: string;
  summary: string;
  /** Scopes needed, for docs (conversation methods need the scope for the conversation's kind). */
  scopes: string[];
  tier: Tier;
  /** Changes something: POST only. */
  write: boolean;
  params: z.ZodObject<any>;
  bots?: boolean;
  people?: boolean;
  /** Example arguments for docs. */
  example?: Record<string, unknown>;
  run(ctx: MethodCtx): Promise<Record<string, unknown>>;
}

// ---------------------------------------------------------------- helpers

const Id = z.string().uuid();
const Bool = z.preprocess((v) => (v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : v), z.boolean());
const List = z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v), z.array(z.string()));
const IdList = z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v), z.array(Id).min(1).max(100));
const Limit = (d: number, max: number) => z.coerce.number().int().min(1).max(max).default(d);
const Cursor = z.string().max(500).optional();

export const encodeCursor = (v: Record<string, unknown>) => Buffer.from(JSON.stringify(v)).toString('base64url');
export function decodeCursor(c: string | undefined): any {
  if (!c) return null;
  try {
    return JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_cursor', 'That cursor is not valid');
  }
}
const meta = (next: Record<string, unknown> | null) => ({ responseMetadata: { nextCursor: next ? encodeCursor(next) : '' } });

function page<T>(items: T[], params: { cursor?: string; limit: number }) {
  const start = Number(decodeCursor(params.cursor)?.offset ?? 0) || 0;
  const slice = items.slice(start, start + params.limit);
  return { slice, ...meta(start + params.limit < items.length ? { offset: start + params.limit } : null) };
}

export const apiChannel = (c: Channel) => ({
  id: c.id,
  name: c.name,
  kind: c.kind,
  topic: c.topic,
  description: c.description,
  isArchived: c.isArchived,
  isDefault: c.isDefault,
  isMember: c.isMember ?? false,
  memberCount: c.memberCount ?? null,
  createdBy: c.createdBy,
  createdAt: c.createdAt,
  ...(c.memberIds ? { memberIds: c.memberIds } : {}),
});

export const apiMessage = (m: Message) => ({
  id: m.id,
  channelId: m.channelId,
  // harden (P0-9): null when the author's account was deleted; placeholders are flagged `deleted`.
  userId: m.authorDeleted ? null : m.userId,
  ...(m.authorDeleted ? { authorDeleted: true } : {}),
  ...(m.deleted ? { deleted: true } : {}),
  text: m.body,
  threadId: m.parentId,
  replyCount: m.replyCount,
  lastReplyAt: m.lastReplyAt,
  createdAt: m.createdAt,
  editedAt: m.editedAt,
  reactions: m.reactions,
  files: m.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size })),
  pinned: m.pinned,
  blocks: m.blocks ?? null,
  app: m.app ? { id: m.app.id, name: m.app.name } : null,
  // collab: poll messages keep their readable fallback in `text`; the poll itself (counts only).
  poll: m.poll
    ? { question: m.poll.question, multiple: m.poll.multiple, anonymous: m.poll.anonymous, closed: !!m.poll.closedAt, closesAt: m.poll.closesAt, options: m.poll.options.map((o) => ({ id: o.id, text: o.text, count: o.count })), totalVotes: m.poll.totalVotes }
    : null,
});

function apiUser(m: Member, emails: boolean) {
  return {
    id: m.userId,
    displayName: m.displayName,
    title: m.title,
    role: m.role,
    isBot: !!m.isBot,
    deactivated: m.deactivated,
    statusText: m.statusText,
    statusEmoji: m.statusEmoji,
    timezone: m.timezone ?? null,
    avatarUrl: m.avatarUrl,
    // Emails come from /members, already redacted per showEmailTo for the token's user (harden);
    // bot / placeholder addresses on the reserved domain are never shown.
    ...(emails ? { email: m.email && !isReservedEmail(m.email) ? m.email : '' } : {}),
  };
}

const notFoundAs = (error: string) => (e: unknown) => {
  if (e instanceof ApiError && e.status === 404) throw new ApiError(404, error, (e as Error).message);
  throw e;
};

/** Load a conversation the token can see, and check the scope for its kind. */
async function conv(ctx: MethodCtx, id: string, what: 'read' | 'history' | 'write' | null): Promise<Channel> {
  const { channel } = await ctx.call<{ channel: Channel }>('GET', `/channels/${id}`).catch(notFoundAs('channel_not_found'));
  if (what) ctx.need(conversationScope(channel.kind, what));
  return channel;
}

/** A message the token can see (with its thread). */
async function messageOf(ctx: MethodCtx, id: string): Promise<Message> {
  const r = await ctx.call<{ parent: Message; replies: Message[] }>('GET', `/messages/${id}/thread`).catch(notFoundAs('message_not_found'));
  const m = [r.parent, ...r.replies].find((x) => x.id === id);
  if (!m) throw new ApiError(404, 'message_not_found', 'Message not found');
  return m;
}

async function botChannels(ctx: MethodCtx): Promise<Set<string> | null> {
  if (ctx.caller.kind !== 'bot') return null;
  const rows = await q(`SELECT channel_id FROM channel_members WHERE workspace_id=$1 AND user_id=$2`, [ctx.wid, ctx.caller.userId]);
  return new Set(rows.map((r) => r.channel_id));
}

async function members(ctx: MethodCtx): Promise<Member[]> {
  return (await ctx.call<{ members: Member[] }>('GET', '/members')).members.filter((m) => !m.deactivated);
}

// ---------------------------------------------------------------- methods

const KINDS = ['public', 'private', 'dm', 'group_dm'] as const;

export const METHODS: MethodDef[] = [
  {
    name: 'auth.test',
    summary: 'Check the token and see who it acts as.',
    scopes: [],
    tier: 4,
    write: false,
    params: z.object({}),
    async run(ctx) {
      const w = await one(`SELECT name FROM workspaces WHERE id=$1`, [ctx.wid]);
      const t = await one(`SELECT expires_at FROM api_tokens WHERE id=$1`, [ctx.caller.tokenId]);
      return {
        workspaceId: ctx.wid,
        workspaceName: w?.name ?? '',
        userId: ctx.caller.userId,
        kind: ctx.caller.kind,
        appId: ctx.caller.appId,
        botUserId: ctx.caller.kind === 'bot' ? ctx.caller.userId : null,
        scopes: ctx.caller.scopes,
        expiresAt: t?.expires_at ?? null,
        url: `${config.appUrl}/w/${ctx.wid}`,
      };
    },
  },
  {
    name: 'team.info',
    summary: 'The workspace this token belongs to.',
    scopes: ['team:read'],
    tier: 3,
    write: false,
    params: z.object({}),
    async run(ctx) {
      ctx.need('team:read');
      const { workspace } = await ctx.call('GET', '/');
      return { team: { id: workspace.id, name: workspace.name, slug: workspace.slug, iconUrl: workspace.iconUrl, createdAt: workspace.createdAt } };
    },
  },
  // ---- conversations
  {
    name: 'conversations.list',
    summary: 'Conversations the token can see. Bots only see conversations they are members of.',
    scopes: ['channels:read', 'groups:read', 'im:read'],
    tier: 2,
    write: false,
    params: z.object({ types: List.default(['public']), excludeArchived: Bool.default(false), limit: Limit(100, 200), cursor: Cursor }),
    example: { types: 'public,private', limit: 20 },
    async run(ctx) {
      const types = (ctx.params.types as string[]).filter((t): t is (typeof KINDS)[number] => (KINDS as readonly string[]).includes(t));
      if (!types.length) throw new ApiError(400, 'invalid_types', 'types must list public, private, dm or group_dm');
      ctx.need([...new Set(types.map((k) => conversationScope(k, 'read')))]);
      const mine = (await ctx.call<{ channels: Channel[] }>('GET', '/channels')).channels;
      const all = new Map(mine.map((c) => [c.id, c]));
      if (ctx.caller.kind === 'user' && types.includes('public'))
        for (const c of (await ctx.call<{ channels: Channel[] }>('GET', '/channels/browse')).channels) if (!all.has(c.id)) all.set(c.id, c);
      const list = [...all.values()]
        .filter((c) => types.includes(c.kind) && (!ctx.params.excludeArchived || !c.isArchived))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      const p = page(list, ctx.params);
      return { channels: p.slice.map(apiChannel), responseMetadata: p.responseMetadata };
    },
  },
  {
    name: 'conversations.info',
    summary: 'One conversation.',
    scopes: ['channels:read | groups:read | im:read'],
    tier: 3,
    write: false,
    params: z.object({ channel: Id }),
    async run(ctx) {
      return { channel: apiChannel(await conv(ctx, ctx.params.channel, 'read')) };
    },
  },
  {
    name: 'conversations.history',
    summary: 'Messages in a conversation, newest first.',
    scopes: ['channels:history | groups:history | im:history'],
    tier: 3,
    write: false,
    params: z.object({ channel: Id, limit: Limit(50, 200), cursor: Cursor }),
    example: { channel: '<channel id>', limit: 20 },
    async run(ctx) {
      await conv(ctx, ctx.params.channel, 'history');
      const c = decodeCursor(ctx.params.cursor);
      const qs = new URLSearchParams({ limit: String(ctx.params.limit) });
      if (c?.before) qs.set('before', String(c.before));
      const r = await ctx.call<{ messages: Message[]; hasMore: boolean }>('GET', `/channels/${ctx.params.channel}/messages?${qs}`);
      const msgs = [...r.messages].reverse();
      return { messages: msgs.map(apiMessage), hasMore: r.hasMore, ...meta(r.hasMore && msgs.length ? { before: msgs[msgs.length - 1].id } : null) };
    },
  },
  {
    name: 'conversations.replies',
    summary: 'A thread: the parent message and its replies, oldest first.',
    scopes: ['channels:history | groups:history | im:history'],
    tier: 3,
    write: false,
    params: z.object({ channel: Id, messageId: Id }),
    async run(ctx) {
      await conv(ctx, ctx.params.channel, 'history');
      const r = await ctx.call<{ parent: Message; replies: Message[] }>('GET', `/messages/${ctx.params.messageId}/thread`).catch(notFoundAs('thread_not_found'));
      if (r.parent.channelId !== ctx.params.channel) throw new ApiError(404, 'thread_not_found', 'Thread not found');
      return { messages: [r.parent, ...r.replies].map(apiMessage) };
    },
  },
  {
    name: 'conversations.create',
    summary: 'Create a public or private channel.',
    scopes: ['channels:write | groups:write'],
    tier: 2,
    write: true,
    params: z.object({ name: z.string().min(1).max(80), isPrivate: Bool.default(false), topic: z.string().max(250).optional(), description: z.string().max(1000).optional() }),
    example: { name: 'launch-plan', isPrivate: false },
    async run(ctx) {
      const kind = ctx.params.isPrivate ? 'private' : 'public';
      ctx.need(conversationScope(kind, 'write'));
      const { channel } = await ctx.call('POST', '/channels', { name: ctx.params.name, kind, topic: ctx.params.topic, description: ctx.params.description });
      return { channel: apiChannel(channel) };
    },
  },
  {
    name: 'conversations.join',
    summary: 'Join a public channel (personal tokens; add a bot to channels from the channel details).',
    scopes: ['channels:write'],
    tier: 3,
    write: true,
    bots: false,
    params: z.object({ channel: Id }),
    async run(ctx) {
      ctx.need('channels:write');
      const { channel } = await ctx.call('POST', `/channels/${ctx.params.channel}/join`).catch(notFoundAs('channel_not_found'));
      return { channel: apiChannel(channel) };
    },
  },
  {
    name: 'conversations.invite',
    summary: 'Add people (or bots) to a channel.',
    scopes: ['channels:write | groups:write'],
    tier: 3,
    write: true,
    params: z.object({ channel: Id, users: IdList }),
    async run(ctx) {
      await conv(ctx, ctx.params.channel, 'write');
      const { userIds } = await ctx.call('POST', `/channels/${ctx.params.channel}/members`, { userIds: ctx.params.users });
      return { memberIds: userIds };
    },
  },
  {
    name: 'conversations.archive',
    summary: 'Archive a channel.',
    scopes: ['channels:write | groups:write'],
    tier: 2,
    write: true,
    params: z.object({ channel: Id }),
    async run(ctx) {
      await conv(ctx, ctx.params.channel, 'write');
      const { channel } = await ctx.call('POST', `/channels/${ctx.params.channel}/archive`);
      return { channel: apiChannel(channel) };
    },
  },
  {
    name: 'conversations.members',
    summary: 'Member ids of a conversation.',
    scopes: ['channels:read | groups:read | im:read'],
    tier: 4,
    write: false,
    params: z.object({ channel: Id, limit: Limit(100, 1000), cursor: Cursor }),
    async run(ctx) {
      await conv(ctx, ctx.params.channel, 'read');
      const { userIds } = await ctx.call<{ userIds: string[] }>('GET', `/channels/${ctx.params.channel}/members`);
      const p = page(userIds, ctx.params);
      return { members: p.slice, responseMetadata: p.responseMetadata };
    },
  },
  {
    name: 'conversations.open',
    summary: 'Open (find or create) a direct message with up to 8 people.',
    scopes: ['im:write'],
    tier: 3,
    write: true,
    params: z.object({ users: IdList }),
    async run(ctx) {
      ctx.need('im:write');
      const { channel } = await ctx.call('POST', '/dms', { userIds: ctx.params.users });
      return { channel: apiChannel(channel) };
    },
  },
  // ---- chat
  {
    name: 'chat.postMessage',
    summary: 'Post a message (text is required: it is the fallback when blocks are sent). Send an Idempotency-Key header to make retries safe.',
    scopes: ['chat:write', 'chat:write.customize (username / iconEmoji)'],
    tier: 'post',
    write: true,
    params: z.object({
      channel: Id,
      text: z.string().trim().min(1).max(40_000),
      blocks: z.unknown().optional(),
      threadId: Id.optional(),
      replyBroadcast: Bool.default(false),
      username: z.string().trim().min(1).max(80).optional(),
      iconEmoji: z.string().trim().min(1).max(16).optional(),
    }),
    example: { channel: '<channel id>', text: 'Deploy finished', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Deploy finished* :rocket:' } }] },
    async run(ctx) {
      ctx.need('chat:write');
      const p = ctx.params;
      const custom = p.username || p.iconEmoji;
      if (custom) ctx.need('chat:write.customize');
      if (p.blocks !== undefined && ctx.caller.kind !== 'bot') throw new ApiError(400, 'not_allowed', 'Blocks can only be sent with a bot token');
      const { message } = await ctx
        .call('POST', `/channels/${p.channel}/messages`, {
          body: p.text,
          parentId: p.threadId,
          alsoInChannel: p.replyBroadcast && !!p.threadId,
          ...(p.blocks !== undefined ? { blocks: p.blocks } : {}),
          ...(custom ? { appProfile: { username: p.username, iconEmoji: p.iconEmoji } } : {}),
        })
        .catch(notFoundAs('channel_not_found'));
      return { channel: p.channel, message: apiMessage(message) };
    },
  },
  {
    name: 'chat.update',
    summary: "Edit one of the token's own messages (text and blocks).",
    scopes: ['chat:write'],
    tier: 3,
    write: true,
    params: z.object({ messageId: Id, text: z.string().trim().min(1).max(40_000), blocks: z.unknown().optional() }),
    async run(ctx) {
      ctx.need('chat:write');
      const { message } = await ctx
        .call('PATCH', `/messages/${ctx.params.messageId}`, { body: ctx.params.text, ...(ctx.params.blocks !== undefined ? { blocks: ctx.params.blocks } : {}) })
        .catch(notFoundAs('message_not_found'));
      return { message: apiMessage(message) };
    },
  },
  {
    name: 'chat.delete',
    summary: 'Delete a message.',
    scopes: ['chat:write'],
    tier: 3,
    write: true,
    params: z.object({ messageId: Id }),
    async run(ctx) {
      ctx.need('chat:write');
      await ctx.call('DELETE', `/messages/${ctx.params.messageId}`).catch(notFoundAs('message_not_found'));
      return { messageId: ctx.params.messageId };
    },
  },
  {
    name: 'chat.postEphemeral',
    summary: 'Show a message to one member of a conversation, only to them (not stored in history).',
    scopes: ['chat:write'],
    tier: 4,
    write: true,
    params: z.object({ channel: Id, user: Id, text: z.string().trim().min(1).max(40_000), blocks: z.unknown().optional(), threadId: Id.optional() }),
    async run(ctx) {
      ctx.need('chat:write');
      await conv(ctx, ctx.params.channel, null); // chat:write is enough, like Slack
      const inChannel = await one(`SELECT 1 FROM channel_members WHERE channel_id=$1 AND user_id=$2 AND workspace_id=$3`, [ctx.params.channel, ctx.params.user, ctx.wid]);
      if (!inChannel) throw new ApiError(404, 'user_not_in_channel', 'That person is not in this conversation');
      const e = await sendEphemeral(ctx.caller.appId, ctx.wid, ctx.params.channel, ctx.params.user, ctx.params.threadId ?? null, ctx.params.text, ctx.params.blocks);
      return { ephemeralId: e.id };
    },
  },
  {
    name: 'chat.getPermalink',
    summary: 'A link to a message in the Huddle web app.',
    scopes: [],
    tier: 4,
    write: false,
    params: z.object({ messageId: Id }),
    async run(ctx) {
      const m = await messageOf(ctx, ctx.params.messageId);
      return { channel: m.channelId, permalink: `${config.appUrl}/w/${ctx.wid}/c/${m.channelId}/m/${m.id}` };
    },
  },
  // ---- reactions
  {
    name: 'reactions.add',
    summary: 'Add an emoji reaction.',
    scopes: ['reactions:write'],
    tier: 3,
    write: true,
    params: z.object({ messageId: Id, name: z.string().min(1).max(32) }),
    example: { messageId: '<message id>', name: '👍' },
    async run(ctx) {
      ctx.need('reactions:write');
      const m = await messageOf(ctx, ctx.params.messageId);
      if (m.reactions.some((r) => r.emoji === ctx.params.name && r.userIds.includes(ctx.caller.userId))) throw new ApiError(409, 'already_reacted', 'Already reacted with that emoji');
      const { reactions } = await ctx.call('POST', `/messages/${m.id}/reactions`, { emoji: ctx.params.name });
      return { reactions };
    },
  },
  {
    name: 'reactions.remove',
    summary: 'Remove your emoji reaction.',
    scopes: ['reactions:write'],
    tier: 2,
    write: true,
    params: z.object({ messageId: Id, name: z.string().min(1).max(32) }),
    async run(ctx) {
      ctx.need('reactions:write');
      const m = await messageOf(ctx, ctx.params.messageId);
      if (!m.reactions.some((r) => r.emoji === ctx.params.name && r.userIds.includes(ctx.caller.userId))) throw new ApiError(404, 'no_reaction', 'You have not reacted with that emoji');
      const { reactions } = await ctx.call('POST', `/messages/${m.id}/reactions`, { emoji: ctx.params.name });
      return { reactions };
    },
  },
  {
    name: 'reactions.get',
    summary: 'Reactions on a message.',
    scopes: ['reactions:read'],
    tier: 3,
    write: false,
    params: z.object({ messageId: Id }),
    async run(ctx) {
      ctx.need('reactions:read');
      const m = await messageOf(ctx, ctx.params.messageId);
      return { messageId: m.id, channel: m.channelId, reactions: m.reactions };
    },
  },
  // ---- users
  {
    name: 'users.list',
    summary: 'People in the workspace (emails need users:read.email).',
    scopes: ['users:read'],
    tier: 2,
    write: false,
    params: z.object({ limit: Limit(100, 500), cursor: Cursor }),
    async run(ctx) {
      ctx.need('users:read');
      const emails = scopeAllows(ctx.caller.scopes, 'users:read.email');
      const p = page(await members(ctx), ctx.params);
      return { members: p.slice.map((m) => apiUser(m, emails)), responseMetadata: p.responseMetadata };
    },
  },
  {
    name: 'users.info',
    summary: 'One person.',
    scopes: ['users:read'],
    tier: 4,
    write: false,
    params: z.object({ user: Id }),
    async run(ctx) {
      ctx.need('users:read');
      const m = (await members(ctx)).find((x) => x.userId === ctx.params.user);
      if (!m) throw new ApiError(404, 'user_not_found', 'Person not found');
      return { user: apiUser(m, scopeAllows(ctx.caller.scopes, 'users:read.email')) };
    },
  },
  {
    name: 'users.lookupByEmail',
    summary: 'Find a person by email address.',
    scopes: ['users:read.email'],
    tier: 3,
    write: false,
    params: z.object({ email: z.string().email().max(320) }),
    async run(ctx) {
      ctx.need(['users:read', 'users:read.email']);
      const m = (await members(ctx)).find((x) => x.email.toLowerCase() === String(ctx.params.email).toLowerCase());
      if (!m) throw new ApiError(404, 'user_not_found', 'Nobody with that email address is in this workspace');
      return { user: apiUser(m, true) };
    },
  },
  {
    name: 'users.profile.get',
    summary: "A person's full profile (yours by default), with the fields the token's user may see.",
    scopes: ['users:read'],
    tier: 4,
    write: false,
    params: z.object({ user: Id.optional() }),
    async run(ctx) {
      ctx.need('users:read');
      const { profile } = await ctx.call('GET', `/profiles/${ctx.params.user ?? 'me'}`).catch(notFoundAs('user_not_found'));
      const p = { ...profile };
      if (!scopeAllows(ctx.caller.scopes, 'users:read.email')) {
        delete p.email;
        if (p.member) p.member = { ...p.member, email: undefined };
      }
      return { profile: p };
    },
  },
  // ---- files
  {
    name: 'files.upload',
    summary: 'Upload a file (multipart "file", or JSON with filename + content / contentBase64), optionally sharing it in a conversation.',
    scopes: ['files:write'],
    tier: 2,
    write: true,
    params: z.object({
      filename: z.string().min(1).max(255).optional(),
      content: z.string().max(1_000_000).optional(),
      contentBase64: z.string().max(14_000_000).optional(),
      mimeType: z.string().max(120).optional(),
      channel: Id.optional(),
      initialComment: z.string().max(40_000).optional(),
      threadId: Id.optional(),
    }),
    example: { filename: 'report.csv', content: 'a,b\n1,2', channel: '<channel id>' },
    async run(ctx) {
      ctx.need('files:write');
      const p = ctx.params;
      let file: { filename: string; mimeType: string; data: Buffer } | null = (ctx.req as any)?.apiFile ?? null;
      if (!file) {
        if (!p.filename || (p.content === undefined && p.contentBase64 === undefined)) throw new ApiError(400, 'no_file_data', 'Send a multipart "file", or filename with content or contentBase64');
        file = { filename: p.filename, mimeType: p.mimeType || 'application/octet-stream', data: p.content !== undefined ? Buffer.from(p.content, 'utf8') : Buffer.from(p.contentBase64, 'base64') };
        if (p.content !== undefined && !p.mimeType) file.mimeType = 'text/plain';
      }
      const attachment = await uploadAs(ctx, file);
      let messageId: string | null = null;
      if (p.channel) {
        const { message } = await ctx
          .call('POST', `/channels/${p.channel}/messages`, { body: p.initialComment ?? '', attachmentIds: [attachment.id], parentId: p.threadId })
          .catch(notFoundAs('channel_not_found'));
        messageId = message.id;
      }
      return { file: { id: attachment.id, filename: attachment.filename, mimeType: attachment.mimeType, size: attachment.size }, messageId };
    },
  },
  {
    name: 'files.list',
    summary: 'Files shared in conversations the token can see, newest first.',
    scopes: ['files:read'],
    tier: 3,
    write: false,
    params: z.object({ channel: Id.optional(), limit: Limit(50, 100), cursor: Cursor }),
    async run(ctx) {
      ctx.need('files:read');
      const c = decodeCursor(ctx.params.cursor);
      const qs = new URLSearchParams({ limit: String(ctx.params.limit) });
      if (ctx.params.channel) qs.set('channelId', ctx.params.channel);
      if (c?.before) qs.set('before', String(c.before));
      const r = await ctx.call<{ files: any[]; hasMore: boolean }>('GET', `/files?${qs}`);
      const mine = await botChannels(ctx);
      const files = r.files.filter((f) => !mine || mine.has(f.channelId));
      const last = r.files[r.files.length - 1];
      return {
        files: files.map((f) => ({ id: f.attachment.id, filename: f.attachment.filename, mimeType: f.attachment.mimeType, size: f.attachment.size, channelId: f.channelId, messageId: f.messageId, userId: f.uploaderId, createdAt: f.createdAt })),
        ...meta(r.hasMore && last ? { before: last.createdAt } : null),
      };
    },
  },
  {
    name: 'files.info',
    summary: 'One file. Download it with files.download.',
    scopes: ['files:read'],
    tier: 4,
    write: false,
    params: z.object({ file: Id }),
    async run(ctx) {
      ctx.need('files:read');
      const a = await visibleFile(ctx, ctx.params.file);
      return { file: { id: a.id, filename: a.filename, mimeType: a.mime_type, size: a.size, messageId: a.message_id, userId: a.uploader_id, createdAt: a.created_at, download: `${config.apiPublicUrl}/api/v1/files.download?file=${a.id}` } };
    },
  },
  // ---- search & pins
  {
    name: 'search.messages',
    summary: 'Search messages the token can see (same syntax as the search box).',
    scopes: ['search:read'],
    tier: 2,
    write: false,
    params: z.object({ query: z.string().trim().min(1).max(200), channel: Id.optional(), limit: Limit(20, 50), cursor: Cursor }),
    example: { query: 'deploy' },
    async run(ctx) {
      ctx.need('search:read');
      const qs = new URLSearchParams({ q: ctx.params.query });
      if (ctx.params.channel) qs.set('channelId', ctx.params.channel);
      const r = await ctx.call<{ results: { message: Message; channelName: string }[] }>('GET', `/search?${qs}`);
      const mine = await botChannels(ctx);
      const hits = r.results.filter((x) => !mine || mine.has(x.message.channelId));
      const p = page(hits, ctx.params);
      return { matches: p.slice.map((x) => ({ ...apiMessage(x.message), channelName: x.channelName })), responseMetadata: p.responseMetadata };
    },
  },
  {
    name: 'pins.add',
    summary: 'Pin a message.',
    scopes: ['pins:write'],
    tier: 2,
    write: true,
    params: z.object({ messageId: Id }),
    async run(ctx) {
      ctx.need('pins:write');
      await ctx.call('POST', `/messages/${ctx.params.messageId}/pin`).catch(notFoundAs('message_not_found'));
      return { messageId: ctx.params.messageId };
    },
  },
  {
    name: 'pins.remove',
    summary: 'Unpin a message.',
    scopes: ['pins:write'],
    tier: 2,
    write: true,
    params: z.object({ messageId: Id }),
    async run(ctx) {
      ctx.need('pins:write');
      await ctx.call('DELETE', `/messages/${ctx.params.messageId}/pin`).catch(notFoundAs('message_not_found'));
      return { messageId: ctx.params.messageId };
    },
  },
  {
    name: 'pins.list',
    summary: 'Pinned messages in a conversation.',
    scopes: ['pins:read'],
    tier: 2,
    write: false,
    params: z.object({ channel: Id }),
    async run(ctx) {
      ctx.need('pins:read');
      await conv(ctx, ctx.params.channel, 'read');
      const { messages } = await ctx.call('GET', `/channels/${ctx.params.channel}/pins`);
      return { messages: messages.map(apiMessage) };
    },
  },
];

export const METHOD_MAP = new Map(METHODS.map((m) => [m.name, m]));

// ---------------------------------------------------------------- pieces used by several methods

async function visibleFile(ctx: MethodCtx, id: string) {
  const a = await one(`SELECT * FROM attachments WHERE id=$1 AND workspace_id=$2`, [id, ctx.wid]);
  if (!a) throw new ApiError(404, 'file_not_found', 'File not found');
  if (a.message_id) await messageOf(ctx, a.message_id).catch(notFoundAs('file_not_found'));
  else if (a.uploader_id !== ctx.caller.userId) throw new ApiError(404, 'file_not_found', 'File not found');
  return a;
}

/** Upload through the real POST /files route (size limits, feature switch) as the token. */
async function uploadAs(ctx: MethodCtx, f: { filename: string; mimeType: string; data: Buffer }) {
  const boundary = `----huddle${randomUUID().replace(/-/g, '')}`;
  const safeName = f.filename.replace(/["\r\n]/g, '_');
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${f.mimeType.replace(/[\r\n]/g, '')}\r\n\r\n`),
    f.data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/w/${ctx.wid}/files`,
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${signToken(ctx.caller.userId, ctx.caller.actor)}` },
  });
  const body = res.json();
  if (res.statusCode >= 300) throw new ApiError(res.statusCode, body.code ?? 'upload_failed', body.message);
  return body.attachment;
}

/** Download through the real GET /files/:fid route. */
export async function downloadAs(app: FastifyInstance, caller: ApiCaller, fileId: string) {
  return app.inject({ method: 'GET', url: `/api/w/${caller.workspaceId}/files/${fileId}`, headers: { authorization: `Bearer ${signToken(caller.userId, caller.actor)}` } });
}

/** Show an ephemeral message to one person (from an app when appId is set). */
export async function sendEphemeral(appId: string | null, wid: string, channelId: string, userId: string, parentId: string | null, text: string, blocks?: unknown): Promise<Ephemeral> {
  let valid = null;
  if (blocks !== undefined) {
    if (!appId) throw new ApiError(400, 'not_allowed', 'Blocks can only be sent with a bot token');
    const v = validateBlocks(blocks);
    if (!v.ok) throw new ApiError(400, 'invalid_blocks', `blocks: ${v.error}`);
    valid = v.value.length ? v.value : null;
  }
  const app = appId ? await one(`SELECT id, name, icon_emoji, icon_color FROM apps WHERE id=$1`, [appId]) : null;
  const e: Ephemeral = {
    id: randomUUID(),
    workspaceId: wid,
    channelId,
    parentId,
    text,
    createdAt: new Date().toISOString(),
    blocks: valid,
    app: app ? { id: app.id, name: app.name, iconEmoji: app.icon_emoji, iconColor: app.icon_color } : null,
  };
  if (app)
    await q(`INSERT INTO app_ephemerals (id, app_id, workspace_id, channel_id, user_id, parent_id, text, blocks, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + interval '30 minutes')`, [
      e.id,
      app.id,
      wid,
      channelId,
      userId,
      parentId,
      text,
      valid ? JSON.stringify(valid) : null,
    ]);
  emit()?.to(rooms.user(userId)).emit('command.ephemeral', { ephemeral: e });
  return e;
}

// ---------------------------------------------------------------- running a method

export async function runMethod(app: FastifyInstance, caller: ApiCaller, def: MethodDef, rawParams: unknown, req?: FastifyRequest) {
  if (def.bots === false && caller.kind === 'bot') throw new ApiError(400, 'not_allowed_token_type', `${def.name} needs a personal token`);
  if (def.people === false && caller.kind === 'user') throw new ApiError(400, 'not_allowed_token_type', `${def.name} needs a bot token`);
  const r = def.params.safeParse(rawParams ?? {});
  if (!r.success) {
    const i = r.error.issues[0];
    throw new ApiError(400, 'invalid_arguments', `${i.path.join('.') || 'arguments'}: ${i.message}`);
  }
  const wid = caller.workspaceId;
  const ctx: MethodCtx = {
    app,
    caller,
    wid,
    params: r.data,
    req,
    async call(method, path, body) {
      const res = await callAs(app, caller.userId, method, `/w/${wid}${path}`, body, caller.actor);
      if (!res.ok) throw new ApiError(res.status, res.body?.code ?? 'error', res.error);
      return res.body;
    },
    need(scope) {
      const list = Array.isArray(scope) ? scope : [scope];
      const missing = list.filter((s) => !caller.scopes.includes(s));
      if (missing.length) throw new ApiError(403, 'missing_scope', `This token needs the ${missing.join(', ')} scope${missing.length > 1 ? 's' : ''}`, { needed: missing, provided: caller.scopes });
    },
  };
  return def.run(ctx);
}
