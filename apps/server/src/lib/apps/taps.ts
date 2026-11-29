import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Message } from '@huddle/shared';
import { one, q } from '../../db';
import { MEMBER_SELECT, toMember } from '../serialize';
import { publishEvent, type PublishedEvent } from './events';

/**
 * Event taps: turn successful API calls into Events API events, without touching the routes.
 *
 * A tap is keyed by "<METHOD> <route pattern>". It runs after the response was sent with a 2xx,
 * so it sees exactly what the route did (and nothing that failed). Everything goes through the
 * real routes — the web and mobile apps, slash commands, scheduled messages and /api/v1 calls
 * (bots, personal tokens, incoming webhooks) alike — so every path produces the same events.
 *
 * Extension point: add a line to TAPS to publish a new event type.
 */

type Ctx = { req: FastifyRequest; body: any; pre: any; actorId: string | null; wid: string; params: Record<string, string> };
type Tap = (c: Ctx) => Promise<void>;

const channelOf = (wid: string, cid: string) => one(`SELECT id, name, kind FROM channels WHERE id=$1 AND workspace_id=$2`, [cid, wid]);

function messageEvent(m: Message, extra: Record<string, unknown> = {}) {
  return {
    channel: m.channelId,
    user: m.authorDeleted ? null : m.userId, // harden: deleted accounts
    text: m.body,
    messageId: m.id,
    threadId: m.parentId,
    createdAt: m.createdAt,
    blocks: m.blocks ?? null,
    appId: m.app?.id ?? null,
    files: m.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size })),
    ...extra,
  };
}

async function message(c: Ctx, m: Message | undefined, extra: Record<string, unknown> = {}) {
  if (!m?.channelId) return;
  const ch = await channelOf(c.wid, m.channelId);
  if (!ch) return;
  const base = { workspaceId: c.wid, channelId: ch.id, channelKind: ch.kind, actorId: c.actorId } as const;
  await publishEvent({ ...base, type: 'message', mentions: m.mentions, event: { ...messageEvent(m, extra), channelType: ch.kind } });
  if (!extra.subtype)
    for (const f of m.attachments)
      await publishEvent({ ...base, type: 'file_shared', event: { channel: ch.id, user: m.authorDeleted ? null : m.userId, messageId: m.id, file: { id: f.id, filename: f.filename, mimeType: f.mimeType, size: f.size } } });
}

async function channelEvent(c: Ctx, type: PublishedEvent['type'], cid: string, event: Record<string, unknown>) {
  const ch = await channelOf(c.wid, cid);
  if (!ch) return;
  await publishEvent({ workspaceId: c.wid, type, channelId: ch.id, channelKind: ch.kind, actorId: c.actorId, event: { channel: ch.id, channelType: ch.kind, ...event } });
}

async function userChange(workspaceIds: string[], userId: string, actorId: string | null) {
  for (const wid of workspaceIds) {
    const r = await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [wid, userId]);
    if (!r) continue;
    const { email: _email, phone: _phone, ...user } = toMember(r);
    await publishEvent({ workspaceId: wid, type: 'user_change', channelId: null, channelKind: null, actorId, event: { user } });
  }
}
const myWorkspaces = async (uid: string) => (await q(`SELECT workspace_id FROM workspace_members WHERE user_id=$1 AND deactivated_at IS NULL`, [uid])).map((r) => r.workspace_id as string);

const W = '/api/w/:wid';
const TAPS: Record<string, Tap> = {
  [`POST ${W}/channels/:cid/messages`]: (c) => message(c, c.body?.message),
  [`PATCH ${W}/messages/:mid`]: (c) => message(c, c.body?.message, { subtype: 'message_changed' }),
  [`DELETE ${W}/messages/:mid`]: async (c) => {
    if (!c.pre) return;
    await channelEvent(c, 'message', c.pre.channel_id, { subtype: 'message_deleted', messageId: c.params.mid, threadId: c.pre.parent_id, user: c.actorId });
  },
  [`POST ${W}/messages/:mid/reactions`]: async (c) => {
    if (!c.pre) return;
    const emoji = (c.req.body as any)?.emoji;
    const added = (c.body?.reactions ?? []).some((r: any) => r.emoji === emoji && r.userIds.includes(c.actorId));
    await channelEvent(c, added ? 'reaction_added' : 'reaction_removed', c.pre.channel_id, { user: c.actorId, reaction: emoji, messageId: c.params.mid, itemUser: c.pre.user_id });
  },
  [`POST ${W}/channels`]: async (c) => {
    const ch = c.body?.channel;
    if (ch) await channelEvent(c, 'channel_created', ch.id, { name: ch.name, creator: c.actorId });
  },
  [`PATCH ${W}/channels/:cid`]: async (c) => {
    if (c.pre && c.body?.channel && c.body.channel.name !== c.pre.name) await channelEvent(c, 'channel_rename', c.params.cid, { name: c.body.channel.name, oldName: c.pre.name, user: c.actorId });
  },
  [`POST ${W}/channels/:cid/archive`]: (c) => channelEvent(c, 'channel_archive', c.params.cid, { user: c.actorId }),
  [`POST ${W}/channels/:cid/unarchive`]: (c) => channelEvent(c, 'channel_unarchive', c.params.cid, { user: c.actorId }),
  [`POST ${W}/channels/:cid/join`]: (c) => channelEvent(c, 'member_joined_channel', c.params.cid, { user: c.actorId, inviter: null }),
  [`POST ${W}/channels/:cid/members`]: async (c) => {
    const before = new Set<string>(c.pre ?? []);
    for (const u of (c.body?.userIds ?? []) as string[]) if (!before.has(u)) await channelEvent(c, 'member_joined_channel', c.params.cid, { user: u, inviter: c.actorId });
  },
  [`POST ${W}/channels/:cid/leave`]: (c) => channelEvent(c, 'member_left_channel', c.params.cid, { user: c.actorId }),
  [`DELETE ${W}/channels/:cid/members/:uid`]: (c) => channelEvent(c, 'member_left_channel', c.params.cid, { user: c.params.uid, remover: c.actorId }),
  [`POST ${W}/messages/:mid/pin`]: async (c) => {
    if (c.pre) await channelEvent(c, 'pin_added', c.pre.channel_id, { user: c.actorId, messageId: c.params.mid });
  },
  [`DELETE ${W}/messages/:mid/pin`]: async (c) => {
    if (c.pre) await channelEvent(c, 'pin_removed', c.pre.channel_id, { user: c.actorId, messageId: c.params.mid });
  },
  [`PATCH ${W}/members/me`]: (c) => userChange([c.wid], c.actorId!, c.actorId),
  [`PUT ${W}/me/status`]: (c) => userChange([c.wid], c.actorId!, c.actorId),
  [`PATCH ${W}/profiles/:uid`]: (c) => userChange([c.wid], c.params.uid === 'me' ? c.actorId! : c.params.uid, c.actorId),
  'PATCH /api/me': async (c) => userChange(await myWorkspaces(c.actorId!), c.actorId!, c.actorId),
  'PATCH /api/me/profile': async (c) => userChange(await myWorkspaces(c.actorId!), c.actorId!, c.actorId),
};

/** Read state the tap needs that the route is about to change (only used if the route succeeds). */
const PRE: Record<string, (wid: string, p: Record<string, string>) => Promise<unknown>> = {
  [`DELETE ${W}/messages/:mid`]: (wid, p) => one(`SELECT channel_id, parent_id FROM messages WHERE id=$1 AND workspace_id=$2`, [p.mid, wid]),
  [`POST ${W}/messages/:mid/reactions`]: (wid, p) => one(`SELECT channel_id, user_id FROM messages WHERE id=$1 AND workspace_id=$2`, [p.mid, wid]),
  [`POST ${W}/messages/:mid/pin`]: (wid, p) => one(`SELECT channel_id FROM messages WHERE id=$1 AND workspace_id=$2`, [p.mid, wid]),
  [`DELETE ${W}/messages/:mid/pin`]: (wid, p) => one(`SELECT channel_id FROM messages WHERE id=$1 AND workspace_id=$2`, [p.mid, wid]),
  [`PATCH ${W}/channels/:cid`]: (wid, p) => one(`SELECT name FROM channels WHERE id=$1 AND workspace_id=$2`, [p.cid, wid]),
  [`POST ${W}/channels/:cid/members`]: async (wid, p) => (await q(`SELECT user_id FROM channel_members WHERE channel_id=$1 AND workspace_id=$2`, [p.cid, wid])).map((r) => r.user_id),
};

const pending = new Set<Promise<void>>();

/**
 * Joining a workspace adds people to its default channels (or a guest's invite channels) without
 * going through a channel route, so no tap sees it: publish member_joined_channel for each of those
 * channels here (Events API + Workflow Builder "someone joins a channel"). Call after the commit.
 */
export function publishWorkspaceJoin(workspaceId: string, userId: string, channelIds: string[], inviterId: string | null = null) {
  const p = (async () => {
    for (const cid of channelIds) {
      const ch = await channelOf(workspaceId, cid);
      if (!ch) continue;
      await publishEvent({ workspaceId, type: 'member_joined_channel', channelId: ch.id, channelKind: ch.kind, actorId: userId, event: { channel: ch.id, channelType: ch.kind, user: userId, inviter: inviterId } });
    }
  })()
    .catch((e) => console.error('[apps] workspace join events failed', e))
    .finally(() => pending.delete(p));
  pending.add(p);
}

/** Tests: wait until taps for finished requests have published their events. */
export async function settleTaps() {
  while (pending.size) await Promise.all([...pending]);
}

const UUIDISH = /^[0-9a-f-]{36}$/;

export function installAppEventTaps(app: FastifyInstance) {
  app.addHook('preHandler', async (req) => {
    const key = `${req.method} ${req.routeOptions?.url}`;
    const pre = PRE[key];
    if (!pre || !req.auth) return;
    const p = req.params as Record<string, string>;
    if (!Object.values(p).every((v) => UUIDISH.test(v) || v === 'me')) return;
    (req as any).appTapPre = await pre(p.wid, p).catch(() => null);
  });
  app.addHook('onSend', async (req, reply, payload) => {
    const key = `${req.method} ${req.routeOptions?.url}`;
    const tap = TAPS[key];
    if (!tap || reply.statusCode >= 300 || !req.auth) return payload;
    let body: any = null;
    if (typeof payload === 'string' && payload) {
      try {
        body = JSON.parse(payload);
      } catch {
        body = null;
      }
    }
    const params = (req.params ?? {}) as Record<string, string>;
    const ctx: Ctx = { req, body, pre: (req as any).appTapPre ?? null, actorId: req.auth.userId, wid: params.wid, params };
    const p = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => tap(ctx))
      .catch((e) => console.error('[apps] event tap failed', key, e))
      .finally(() => pending.delete(p));
    pending.add(p);
    return payload;
  });
}
