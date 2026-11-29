import { workspaceAccessFor } from '../sso/access';
import type { Socket } from 'socket.io';
import { CANVAS_MAX_UPDATE_BYTES, DEFAULT_WORKSPACE_SETTINGS, mergeSettings } from '@huddle/shared';
import { one } from '../../db';
import { appendUpdate, syncStep } from './ydoc';
import { canvasAccess, listAccess, type Who } from './access';
import { sessionEnded } from '../harden/sessions';
import { sharedPeople } from '../harden/people';

export const collabRooms = {
  canvas: (id: string) => `canvas:${id}`,
  /** Guests who opened a canvas: they only get cursors/names of people they may see (harden). */
  canvasGuests: (id: string) => `canvas-guests:${id}`,
  list: (id: string) => `list:${id}`,
};

const UUID = /^[0-9a-f-]{36}$/;
/** How long a socket's canvas permission is trusted before it's checked again. */
const RECHECK_MS = 30_000;

interface Joined {
  wid: string;
  canEdit: boolean;
  checkedAt: number;
}

/** canvas id → when its sharing changed (sockets re-check access on their next edit). */
const accessChanged = new Map<string, number>();
export function canvasAccessChanged(canvasId: string) {
  accessChanged.set(canvasId, Date.now());
  if (accessChanged.size > 10_000) accessChanged.clear();
}

const toU8 = (x: unknown): Uint8Array | null => {
  if (x instanceof Uint8Array) return x;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  return null;
};

type SocketLike = Pick<Socket, 'data'>;

/**
 * The same checks as resolveTenant, for a socket: active membership, workspace not suspended
 * (platform), sign-in policies (auth) and harden's per-workspace sign-out (sessions_valid_after).
 */
async function socketWho(socket: SocketLike, wid: string): Promise<Who | null> {
  if (!UUID.test(wid)) return null;
  const uid: string = socket.data.userId;
  const m = await one(
    `SELECT wm.role, wm.sessions_valid_after, w.settings, w.name FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL`,
    [wid, uid],
  );
  if (!m) return null;
  // Same rule as resolveTenant / realtime subscribe, incl. SSO enforcement (sso).
  if (await workspaceAccessFor(wid, m.name, m.role, mergeSettings(DEFAULT_WORKSPACE_SETTINGS, m.settings), socket.data.auth)) return null;
  if (sessionEnded(m.sessions_valid_after, socket.data.auth)) return null; // harden (P0-6)
  return { userId: uid, role: m.role, workspace: { id: wid } };
}

/** Rooms this socket joined through collab, with what's needed to re-check them (kept in socket.data). */
type CollabJoin = { wid: string; kind: 'canvas' | 'list'; id: string };
const joinsOf = (socket: SocketLike): Record<string, CollabJoin> => (socket.data.collab ??= {});

/**
 * Re-check every canvas/list room these sockets joined in `workspaceId` and drop the ones they
 * may no longer open. Called when someone is signed out of / removed from a workspace, leaves a
 * channel, changes role (e.g. demoted to guest), or the workspace is suspended or deleted, so
 * live canvas updates, cursors and list events stop at once instead of at the next edit.
 */
export async function recheckCollabRooms(sockets: (SocketLike & Pick<Socket, 'leave'>)[], workspaceId: string) {
  for (const s of sockets) {
    for (const [room, j] of Object.entries(joinsOf(s))) {
      if (j.wid !== workspaceId) continue;
      let ok = false;
      try {
        if (j.kind === 'canvas') ok = !!(await canvasPerm(s, j.wid, j.id));
        else {
          const who = await socketWho(s, j.wid);
          const row = who && (await one(`SELECT id, created_by FROM lists WHERE id=$1 AND workspace_id=$2`, [j.id, j.wid]));
          ok = !!(who && row && (await listAccess(who, row)));
        }
      } catch {
        ok = false;
      }
      if (!ok) {
        delete joinsOf(s)[room];
        s.leave(room);
      }
    }
  }
}

/** Leave every canvas/list room of a workspace (suspension, deletion). */
export function dropCollabRooms(sockets: (SocketLike & Pick<Socket, 'leave'>)[], workspaceId: string) {
  for (const s of sockets)
    for (const [room, j] of Object.entries(joinsOf(s)))
      if (j.wid === workspaceId) {
        delete joinsOf(s)[room];
        s.leave(room);
      }
}

async function canvasPerm(socket: SocketLike, wid: string, canvasId: string) {
  const who = await socketWho(socket, wid);
  if (!who || !UUID.test(canvasId)) return null;
  const row = await one(`SELECT id, channel_id, created_by FROM canvases WHERE id=$1 AND workspace_id=$2`, [canvasId, wid]);
  if (!row) return null;
  return canvasAccess(who, row);
}

/**
 * Canvas sync (Yjs over the existing Socket.IO connection) and list watching. Every join checks
 * access; edits are re-checked at most every 30 s so removed members lose access promptly.
 */
export function registerCollabSocket(socket: Socket) {
  const joined = new Map<string, Joined>();

  socket.on('canvas.join', async (p: { workspaceId: string; canvasId: string; stateVector?: unknown }, ack?: (r: object) => void) => {
    try {
      const who = await socketWho(socket, p?.workspaceId);
      const access = who ? await canvasPerm(socket, p?.workspaceId, p?.canvasId) : null;
      if (!who || !access) return ack?.({ ok: false, error: 'Canvas not found' });
      if (who.role === 'guest') {
        socket.join(collabRooms.canvasGuests(p.canvasId));
        joinsOf(socket)[collabRooms.canvasGuests(p.canvasId)] = { wid: p.workspaceId, kind: 'canvas', id: p.canvasId };
      } else socket.leave(collabRooms.canvasGuests(p.canvasId));
      const sync = await syncStep(p.canvasId, toU8(p.stateVector));
      joined.set(p.canvasId, { wid: p.workspaceId, canEdit: access.level === 'edit', checkedAt: Date.now() });
      joinsOf(socket)[collabRooms.canvas(p.canvasId)] = { wid: p.workspaceId, kind: 'canvas', id: p.canvasId };
      socket.join(collabRooms.canvas(p.canvasId));
      ack?.({ ok: true, update: sync.update, stateVector: sync.stateVector, canEdit: access.level === 'edit' });
    } catch {
      ack?.({ ok: false, error: 'Could not open the canvas' });
    }
  });

  socket.on('canvas.leave', (p: { canvasId: string }) => {
    if (!p?.canvasId) return;
    joined.delete(p.canvasId);
    delete joinsOf(socket)[collabRooms.canvas(p.canvasId)];
    delete joinsOf(socket)[collabRooms.canvasGuests(p.canvasId)];
    socket.leave(collabRooms.canvas(p.canvasId));
    socket.leave(collabRooms.canvasGuests(p.canvasId));
  });

  socket.on('canvas.update', async (p: { canvasId: string; update: unknown }, ack?: (r: object) => void) => {
    try {
      const j = joined.get(p?.canvasId);
      const update = toU8(p?.update);
      // Not in the room any more (dropped by recheckCollabRooms): open it again.
      if (!j || !update || !socket.rooms.has(collabRooms.canvas(p.canvasId))) return ack?.({ ok: false, error: 'Open the canvas first' });
      if (update.byteLength > CANVAS_MAX_UPDATE_BYTES) return ack?.({ ok: false, error: 'That change is too large' });
      if (Date.now() - j.checkedAt > RECHECK_MS || (accessChanged.get(p.canvasId) ?? 0) >= j.checkedAt) {
        const access = await canvasPerm(socket, j.wid, p.canvasId);
        if (!access) {
          joined.delete(p.canvasId);
          socket.leave(collabRooms.canvas(p.canvasId));
          return ack?.({ ok: false, error: 'You no longer have access to this canvas' });
        }
        j.canEdit = access.level === 'edit';
        j.checkedAt = Date.now();
      }
      if (!j.canEdit) return ack?.({ ok: false, error: 'You can only view this canvas' });
      await appendUpdate(p.canvasId, update, socket.data.userId);
      socket.to(collabRooms.canvas(p.canvasId)).emit('canvas.update', { canvasId: p.canvasId, update });
      ack?.({ ok: true });
    } catch (e) {
      ack?.({ ok: false, error: (e as Error).message || 'Could not save' });
    }
  });

  socket.on('canvas.awareness', (p: { canvasId: string; update: unknown }) => {
    const update = toU8(p?.update);
    if (!p?.canvasId || !joined.has(p.canvasId) || !socket.rooms.has(collabRooms.canvas(p.canvasId)) || !update || update.byteLength > 64 * 1024) return;
    const room = collabRooms.canvas(p.canvasId);
    const guests = collabRooms.canvasGuests(p.canvasId);
    socket.to(room).except(guests).emit('canvas.awareness', { canvasId: p.canvasId, update });
    // harden (guest isolation): a guest sees someone's cursor and name only if they share a conversation.
    void (async () => {
      const wid = joined.get(p.canvasId)?.wid;
      if (!wid) return;
      for (const g of await socket.nsp.in(guests).fetchSockets()) {
        if (g.id === socket.id) continue;
        if (g.data.userId === socket.data.userId || (await sharedPeople(wid, g.data.userId)).has(socket.data.userId)) g.emit('canvas.awareness', { canvasId: p.canvasId, update });
      }
    })().catch(() => {});
  });

  socket.on('list.join', async (p: { workspaceId: string; listId: string }, ack?: (r: object) => void) => {
    try {
      const who = await socketWho(socket, p?.workspaceId);
      if (!who || !UUID.test(p.listId ?? '')) return ack?.({ ok: false });
      const row = await one(`SELECT id, created_by FROM lists WHERE id=$1 AND workspace_id=$2`, [p.listId, p.workspaceId]);
      if (!row || !(await listAccess(who, row))) return ack?.({ ok: false });
      joinsOf(socket)[collabRooms.list(p.listId)] = { wid: p.workspaceId, kind: 'list', id: p.listId };
      socket.join(collabRooms.list(p.listId));
      ack?.({ ok: true });
    } catch {
      ack?.({ ok: false });
    }
  });

  socket.on('list.leave', (p: { listId: string }) => {
    if (!p?.listId) return;
    delete joinsOf(socket)[collabRooms.list(p.listId)];
    socket.leave(collabRooms.list(p.listId));
  });
}

