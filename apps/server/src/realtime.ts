import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { DEFAULT_WORKSPACE_SETTINGS, mergeSettings, workspaceAccessProblem, type ClientToServerEvents, type ServerToClientEvents } from '@huddle/shared';
import { config } from './config';
import { authenticateToken, sessionRoom } from './lib/auth';
import { q, one } from './db';
import { registerNotifySocket } from './lib/notify/presence';
import { registerCollabSocket } from './lib/collab/socket';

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
  return [...(presence.get(wid)?.keys() ?? [])];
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
          `SELECT w.settings FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
           WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL`,
          [workspaceId, uid],
        );
        if (!m) return ack?.({ ok: false });
        // auth: the workspace's sign-in method / 2FA policy applies to realtime too.
        if (workspaceAccessProblem(mergeSettings(DEFAULT_WORKSPACE_SETTINGS, m.settings), socket.data.auth)) return ack?.({ ok: false });
        const chans = await q<{ channel_id: string }>(
          `SELECT channel_id FROM channel_members WHERE workspace_id=$1 AND user_id=$2`,
          [workspaceId, uid],
        );
        socket.join([rooms.ws(workspaceId), rooms.member(workspaceId, uid), ...chans.map((c) => rooms.ch(c.channel_id))]);
        if (!socket.data.workspaces.has(workspaceId)) {
          socket.data.workspaces.add(workspaceId);
          if (bump(workspaceId, uid, 1)) io!.to(rooms.ws(workspaceId)).emit('presence', { workspaceId, userId: uid, online: true });
        }
        await q(`UPDATE workspace_members SET last_seen_at=now() WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, uid]);
        ack?.({ ok: true, online: onlineIn(workspaceId) });
      } catch {
        ack?.({ ok: false });
      }
    });

    socket.on('typing', ({ workspaceId, channelId, parentId }) => {
      if (!socket.rooms.has(rooms.ch(channelId))) return;
      socket.to(rooms.ch(channelId)).emit('typing', { workspaceId, channelId, userId: uid, parentId: parentId ?? null });
    });

    socket.on('disconnect', () => {
      for (const wid of socket.data.workspaces as Set<string>) {
        if (bump(wid, uid, -1)) io!.to(rooms.ws(wid)).emit('presence', { workspaceId: wid, userId: uid, online: false });
      }
    });
  });
  return io;
}

/** Emit helper that is a no-op when realtime isn't attached (e.g. in unit tests). */
export function emit() {
  return io;
}

export function joinChannelRoom(userIds: string[], channelId: string) {
  if (!io) return;
  for (const u of userIds) io.in(rooms.user(u)).socketsJoin(rooms.ch(channelId));
}
export function leaveChannelRoom(userIds: string[], channelId: string) {
  if (!io) return;
  for (const u of userIds) io.in(rooms.user(u)).socketsLeave(rooms.ch(channelId));
}
export function kickFromWorkspace(userId: string, workspaceId: string, channelIds: string[]) {
  if (!io) return;
  io.in(rooms.user(userId)).socketsLeave([rooms.ws(workspaceId), ...channelIds.map(rooms.ch)]);
}
/** platform: drop every socket out of a workspace's rooms (suspension, deletion). */
export async function evictWorkspace(workspaceId: string) {
  if (!io) return;
  const sockets = await io.in(rooms.ws(workspaceId)).fetchSockets();
  const chans = await q<{ id: string }>(`SELECT id FROM channels WHERE workspace_id=$1`, [workspaceId]).catch(() => []);
  const leave = [rooms.ws(workspaceId), ...chans.map((c) => rooms.ch(c.id))];
  for (const s of sockets) s.leave(rooms.member(workspaceId, s.data.userId));
  io.in(rooms.ws(workspaceId)).socketsLeave(leave.filter((r) => r !== rooms.ws(workspaceId)));
  io.in(rooms.ws(workspaceId)).socketsLeave(rooms.ws(workspaceId));
  presence.delete(workspaceId);
}

/** Live socket connections on this instance (platform overview). */
export function connectionCount(): number {
  return io?.engine?.clientsCount ?? 0;
}

export function closeRealtime() {
  io?.close();
  io = null;
}
