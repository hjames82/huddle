import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { DEFAULT_WORKSPACE_SETTINGS, mergeSettings, type ClientToServerEvents, type ServerToClientEvents } from '@huddle/shared';
import { config } from './config';
import { authenticateToken, sessionRoom } from './lib/auth';
import { q, one } from './db';
import { registerNotifySocket } from './lib/notify/presence';
import { emitPresence, roleRooms, sharedPeople } from './lib/harden/people';
import { sessionEnded } from './lib/harden/sessions';
import { dropCollabRooms, recheckCollabRooms, registerCollabSocket } from './lib/collab/socket';
import { workspaceAccessFor } from './lib/sso/access';
import { relay, RESTRICTED_ROOM } from './lib/clients/fanout';
import { dropWorkspacePresence, remoteOnline, sharedPresenceChange, startPresenceSync, stopPresenceSync } from './lib/scale/presence';

type IO = Server<ClientToServerEvents, ServerToClientEvents>;
let io: IO | null = null;

/**
 * Rooms:
 *   user:<uid>         every socket of a user (all workspaces)
 *   ws:<wid>           everyone subscribed to a workspace (presence, public channel metadata)
 *   ch:<cid>           members of a channel (messages, reactions, typing)
 */
export const rooms = {
  user: (id: string) => `user:${id}`,
  ws: (id: string) => `ws:${id}`,
  ch: (id: string) => `ch:${id}`,
  /** One person's sockets that passed this workspace's access policy (sign-in method, 2FA). */
  member: (wid: string, uid: string) => `member:${wid}:${uid}`,
  // ---- harden: guests don't get workspace-wide member/presence/public-channel events.
  /** Non-guest members of a workspace (public channel metadata, presence, member updates). */
  members: (wid: string) => `members:${wid}`,
  /** Admins and owners (full member records). */
  admins: (wid: string) => `admins:${wid}`,
};

// Presence: count of live sockets per (workspace,user). Per-instance; with Redis
// the adapter fans out events, and presence is approximate across instances.
const presence = new Map<string, Map<string, number>>();

function bump(wid: string, uid: string, d: number): boolean {
  if (!presence.has(wid)) presence.set(wid, new Map());
  const m = presence.get(wid)!;
  const before = m.get(uid) ?? 0;
  const after = Math.max(0, before + d);
  if (after === 0) m.delete(uid);
  else m.set(uid, after);
  return (before === 0) !== (after === 0);
}

export function onlineIn(wid: string): string[] {
  const here = [...(presence.get(wid)?.keys() ?? [])];
  const there = remoteOnline(wid); // scale: other instances (REDIS_URL)
  return there?.size ? [...new Set([...here, ...there])] : here;
}

/** scale: tell the workspace only when this changes the person's presence across all instances. */
function presenceChanged(wid: string, uid: string, online: boolean) {
  void sharedPresenceChange(wid, uid, online).then((tell) => {
    if (tell) void emitPresence(wid, uid, online);
  });
}

export async function attachRealtime(server: HttpServer) {
  io = new Server(server, {
    cors: { origin: config.corsOrigins.length ? config.corsOrigins : true },
  });

  if (config.redisUrl) {
    const { createClient } = await import('redis');
    const { createAdapter } = await import('@socket.io/redis-adapter');
    const pub = createClient({ url: config.redisUrl });
    const sub = pub.duplicate();
    await Promise.all([pub.connect(), sub.connect()]);
    io.adapter(createAdapter(pub, sub));
    startPresenceSync(() => presence, (wid, uid, online) => void emitPresence(wid, uid, online)); // scale
  }

  io.use((socket, next) => {
    const token = (socket.handshake.auth?.token as string) ?? '';
    authenticateToken(token).then((auth) => {
      // Only device sessions may hold a socket; revoking the session disconnects it.
      if (!auth?.sessionId) return next(new Error('unauthorized'));
      socket.data.userId = auth.userId;
      socket.data.auth = auth;
      socket.data.workspaces = new Set<string>();
      socket.join(sessionRoom(auth.sessionId));
      next();
    }, () => next(new Error('unauthorized')));
  });

  io.on('connection', (socket) => {
    const uid: string = socket.data.userId;
    socket.join(rooms.user(uid));
    registerNotifySocket(socket);
    registerCollabSocket(socket); // collab: canvas sync (Yjs) and list watching

    socket.on('workspace.subscribe', async ({ workspaceId }, ack) => {
      try {
        const m = await one(
          `SELECT w.settings, wm.role, wm.sessions_valid_after FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
           WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL`,
          [workspaceId, uid],
        );
        if (!m) return ack?.({ ok: false });
        // auth: the workspace's sign-in method / 2FA policy applies to realtime too.
        // sso: plus the workspace's SSO enforcement (and its own SSO sessions count as allowed).
        if (await workspaceAccessFor(workspaceId, '', m.role, mergeSettings(DEFAULT_WORKSPACE_SETTINGS, m.settings), socket.data.auth)) return ack?.({ ok: false });
        // harden: an admin signed this person out of the workspace after this session started.
        if (sessionEnded(m.sessions_valid_after, socket.data.auth)) return ack?.({ ok: false });
        const chans = await q<{ channel_id: string }>(
          `SELECT channel_id FROM channel_members WHERE workspace_id=$1 AND user_id=$2`,
          [workspaceId, uid],
        );
        socket.join([rooms.ws(workspaceId), rooms.member(workspaceId, uid), ...roleRooms(workspaceId, m.role), ...chans.map((c) => rooms.ch(c.channel_id))]);
        if (m.role === 'guest') socket.join(RESTRICTED_ROOM); // clients: channel events reach guests per recipient
        if (!socket.data.workspaces.has(workspaceId)) {
          socket.data.workspaces.add(workspaceId);
          if (bump(workspaceId, uid, 1)) presenceChanged(workspaceId, uid, true);
        }
        await q(`UPDATE workspace_members SET last_seen_at=now() WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, uid]);
        // harden: guests only learn who's online among people they share a conversation with.
        let online = onlineIn(workspaceId);
        if (m.role === 'guest') {
          const vis = await sharedPeople(workspaceId, uid);
          online = online.filter((u) => vis.has(u));
        }
        ack?.({ ok: true, online });
      } catch {
        ack?.({ ok: false });
      }
    });

    socket.on('typing', async (p) => {
      // P1-18: relay only what the server can vouch for — a channel room this socket is in, that
      // channel's own workspace (not the client's word for it) and a well-formed thread id.
      const { channelId, parentId } = (p ?? {}) as { channelId?: unknown; parentId?: unknown };
      if (typeof channelId !== 'string' || !socket.rooms.has(rooms.ch(channelId))) return;
      if (parentId != null && (typeof parentId !== 'string' || !UUID_RE.test(parentId))) return;
      const workspaceId = await channelWorkspace(channelId).catch(() => null);
      if (!workspaceId || !(socket.data.workspaces as Set<string>).has(workspaceId)) return;
      const payload = { workspaceId, channelId, userId: uid, parentId: parentId ?? null };
      socket.to(rooms.ch(channelId)).except(RESTRICTED_ROOM).emit('typing', payload);
      if (io) relay((r) => io!.in(r).fetchSockets() as any, [rooms.ch(channelId)], [], 'typing', payload, { exceptSocketId: socket.id }); // clients
    });

    socket.on('disconnect', () => {
      for (const wid of socket.data.workspaces as Set<string>) {
        if (bump(wid, uid, -1)) presenceChanged(wid, uid, false);
      }
    });
  });
  return io;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Channel → workspace (a channel never moves), cached for typing relays. */
const channelWs = new Map<string, string>();
async function channelWorkspace(channelId: string): Promise<string | null> {
  const hit = channelWs.get(channelId);
  if (hit) return hit;
  if (!UUID_RE.test(channelId)) return null;
  const row = await one(`SELECT workspace_id FROM channels WHERE id=$1`, [channelId]);
  if (!row) return null;
  if (channelWs.size > 50_000) channelWs.clear();
  channelWs.set(channelId, row.workspace_id);
  return row.workspace_id;
}

/**
 * Emit helper that is a no-op when realtime isn't attached (e.g. in unit tests).
 * clients: broadcasts to channel rooms skip guests' sockets, which get their own view (lib/clients/fanout.ts).
 */
export function emit(): IO | null {
  return io ? filtered(io) : null;
}

let wrapped: { raw: IO; proxy: IO } | null = null;
function filtered(raw: IO): IO {
  if (wrapped?.raw === raw) return wrapped.proxy;
  const fetch = (r: string[]) => raw.in(r).fetchSockets() as any;
  const op = (target: any, targets: string[], excepts: string[]): any =>
    new Proxy(target, {
      get(t, prop) {
        if (prop === 'to' || prop === 'in') return (r: string | string[]) => op(t[prop](r), [...targets, ...([] as string[]).concat(r)], excepts);
        if (prop === 'except') return (r: string | string[]) => op(t.except(r), targets, [...excepts, ...([] as string[]).concat(r)]);
        if (prop === 'emit')
          return (ev: string, ...args: any[]) => {
            if (!targets.some((r) => r.startsWith('ch:'))) return t.emit(ev, ...args);
            const ok = t.except(RESTRICTED_ROOM).emit(ev, ...args);
            relay(fetch, targets, excepts, ev, args[0]);
            return ok;
          };
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  const proxy = new Proxy(raw, {
    get(t: any, prop) {
      if (prop === 'to' || prop === 'in') return (r: string | string[]) => op(t[prop](r), ([] as string[]).concat(r), []);
      const v = t[prop];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  }) as IO;
  wrapped = { raw, proxy };
  return proxy;
}

export function joinChannelRoom(userIds: string[], channelId: string) {
  if (!io) return;
  for (const u of userIds) io.in(rooms.user(u)).socketsJoin(rooms.ch(channelId));
}
export function leaveChannelRoom(userIds: string[], channelId: string) {
  if (!io) return;
  for (const u of userIds) io.in(rooms.user(u)).socketsLeave(rooms.ch(channelId));
  // collab: a channel's canvas (and things shared with it) may no longer be visible.
  void (async () => {
    const ch = await one<{ workspace_id: string }>(`SELECT workspace_id FROM channels WHERE id=$1`, [channelId]).catch(() => null);
    if (ch) recheckCollabFor(userIds, ch.workspace_id);
  })();
}
/** collab: re-check the canvas/list rooms these people's sockets joined in a workspace. */
export function recheckCollabFor(userIds: string[], workspaceId: string) {
  if (!io) return;
  const server = io;
  void (async () => {
    for (const u of userIds) await recheckCollabRooms(await server.in(rooms.user(u)).fetchSockets(), workspaceId).catch(() => {});
  })();
}
export function kickFromWorkspace(userId: string, workspaceId: string, channelIds: string[]) {
  if (!io) return;
  io.in(rooms.user(userId)).socketsLeave([
    rooms.ws(workspaceId),
    rooms.member(workspaceId, userId),
    rooms.members(workspaceId),
    rooms.admins(workspaceId),
    ...channelIds.map(rooms.ch),
  ]);
  recheckCollabFor([userId], workspaceId); // collab: canvas/list rooms too
}
/** platform: drop every socket out of a workspace's rooms (suspension, deletion). */
export async function evictWorkspace(workspaceId: string) {
  if (!io) return;
  const sockets = await io.in(rooms.ws(workspaceId)).fetchSockets();
  const chans = await q<{ id: string }>(`SELECT id FROM channels WHERE workspace_id=$1`, [workspaceId]).catch(() => []);
  const leave = [rooms.ws(workspaceId), ...chans.map((c) => rooms.ch(c.id))];
  for (const s of sockets) {
    s.leave(rooms.member(workspaceId, s.data.userId));
    s.leave(rooms.members(workspaceId));
    s.leave(rooms.admins(workspaceId));
  }
  io.in(rooms.ws(workspaceId)).socketsLeave(leave.filter((r) => r !== rooms.ws(workspaceId)));
  io.in(rooms.ws(workspaceId)).socketsLeave(rooms.ws(workspaceId));
  dropCollabRooms(sockets, workspaceId); // collab: suspended/deleted → no canvas or list rooms
  presence.delete(workspaceId);
  void dropWorkspacePresence(workspaceId); // scale
}

/** Live socket connections on this instance (platform overview). */
export function connectionCount(): number {
  return io?.engine?.clientsCount ?? 0;
}

export function closeRealtime() {
  void stopPresenceSync(); // scale
  io?.close();
  io = null;
}
