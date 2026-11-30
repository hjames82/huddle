import { one, q } from '../../db';
import { hydrateMessages } from '../serialize';
import { pollsFor } from '../collab/polls';
import { filterReactions, hiddenFor } from './scope';
import { messageVisible } from './rules';

/**
 * clients: per-recipient realtime fan-out.
 *
 * Every socket of a person who is a guest in some workspace joins RESTRICTED_ROOM. The wrapped
 * `emit()` in realtime.ts sends every broadcast that targets a channel room `ch:<id>` to
 * everyone EXCEPT that room, and hands the event to `relay()`, which gives each restricted socket
 * its own view (or nothing) using the same rule as REST (lib/clients/scope.ts). Staff sockets get
 * the original broadcast untouched. Unknown channel events are not relayed (fail closed).
 */
export const RESTRICTED_ROOM = 'restricted';

type Sock = { id: string; rooms: Set<string>; data: any; emit: (ev: string, ...args: any[]) => any };

const CH = 'ch:';
const queues = new Map<string, Promise<void>>();

/** Keep each socket's relayed events in order. */
function enqueue(socketId: string, job: () => Promise<void>) {
  const prev = queues.get(socketId) ?? Promise.resolve();
  const next = prev.then(job, job).catch((e) => console.error('clients: relay failed', e?.message ?? e));
  queues.set(socketId, next);
  void next.then(() => {
    if (queues.get(socketId) === next) queues.delete(socketId);
  });
}

const wsOfChannel = new Map<string, string>();
async function workspaceOf(channelId: string, payload: any): Promise<string | null> {
  const known = payload?.workspaceId ?? payload?.message?.workspaceId ?? payload?.channel?.workspaceId ?? payload?.huddle?.workspaceId;
  if (known) return known;
  if (wsOfChannel.has(channelId)) return wsOfChannel.get(channelId)!;
  const r = await one<{ workspace_id: string }>(`SELECT workspace_id FROM channels WHERE id=$1`, [channelId]).catch(() => null);
  if (r) wsOfChannel.set(channelId, r.workspace_id);
  return r?.workspace_id ?? null;
}

async function messageRow(id: string | undefined) {
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return null;
  return one(`SELECT * FROM messages WHERE id=$1`, [id]);
}

/**
 * The view of one channel event for one viewer, or null to send nothing.
 * Exported for tests and for the staff "client view" preview.
 */
export async function viewFor(event: string, payload: any, channelId: string, viewerId: string): Promise<any | null> {
  const ws = await workspaceOf(channelId, payload);
  if (!ws) return null;
  const hidden = await hiddenFor(ws, viewerId);
  if (!hidden.size) return payload;
  switch (event) {
    case 'message.created':
    case 'message.updated': {
      const row = await messageRow(payload?.message?.id);
      if (!row || row.workspace_id !== ws) return null;
      const [view] = await hydrateMessages([row], viewerId);
      if (!view || view.unavailable) return null;
      return { ...payload, message: { ...view, saved: payload.message.saved } };
    }
    case 'message.deleted':
    case 'huddle.ring.ended':
      return payload; // ids only
    case 'reaction.updated': {
      const row = await messageRow(payload?.messageId);
      if (!row || !(await messageVisible(ws, viewerId, row))) return null;
      return { ...payload, reactions: filterReactions(payload.reactions ?? [], hidden) };
    }
    case 'poll.updated': {
      const row = await messageRow(payload?.messageId);
      if (!row || !(await messageVisible(ws, viewerId, row))) return null;
      const poll = (await pollsFor([row.id], null, undefined, [...hidden])).get(row.id);
      return poll ? { ...payload, poll } : null;
    }
    case 'typing':
      return hidden.has(payload?.userId) ? null : payload;
    case 'huddle.updated': {
      const h = payload?.huddle;
      if (!h) return null;
      return {
        ...payload,
        huddle: {
          ...h,
          startedBy: h.startedBy && hidden.has(h.startedBy) ? null : h.startedBy,
          participants: (h.participants ?? []).filter((p: { userId: string }) => !hidden.has(p.userId)),
          everJoinedIds: (h.everJoinedIds ?? []).filter((u: string) => !hidden.has(u)),
        },
      };
    }
    case 'channel.upserted': {
      const c = payload?.channel;
      if (!c) return null;
      const { memberCount: _n, ...rest } = c;
      return { ...payload, channel: { ...rest, ...(c.memberIds ? { memberIds: c.memberIds.filter((u: string) => !hidden.has(u)) } : {}) } };
    }
    case 'bookmarks.updated':
      return payload;
    default:
      return null; // fail closed: a new channel event needs a rule here before clients get it
  }
}

/**
 * Deliver a broadcast to the restricted sockets among `targets` (rooms), skipping `excepts`.
 * `sockets` is how to find sockets (io.in(rooms).fetchSockets()).
 */
export function relay(
  fetch: (rooms: string[]) => Promise<Sock[]>,
  targets: string[],
  excepts: string[],
  event: string,
  payload: any,
  opts: { exceptSocketId?: string } = {},
) {
  void (async () => {
    const sockets = await fetch(targets).catch(() => [] as Sock[]);
    for (const s of sockets) {
      if (!s.rooms.has(RESTRICTED_ROOM) || s.id === opts.exceptSocketId) continue;
      if (excepts.some((r) => s.rooms.has(r))) continue;
      const ch = targets.find((r) => r.startsWith(CH) && s.rooms.has(r));
      const uid = s.data?.userId as string | undefined;
      if (!uid) continue;
      enqueue(s.id, async () => {
        if (!ch) {
          s.emit(event, payload); // reached through a non-channel room (e.g. their own member room)
          return;
        }
        const view = await viewFor(event, payload, ch.slice(CH.length), uid);
        if (view) s.emit(event, view);
      });
    }
  })();
}

/** Is this person a guest anywhere (their sockets then get per-recipient channel events)? */
export async function isGuestAnywhere(userId: string): Promise<boolean> {
  const r = await q(`SELECT 1 FROM workspace_members WHERE user_id=$1 AND role='guest' LIMIT 1`, [userId]);
  return r.length > 0;
}
