import type { Socket } from 'socket.io';
import { CANVAS_MAX_UPDATE_BYTES, DEFAULT_WORKSPACE_SETTINGS, mergeSettings, workspaceAccessProblem } from '@huddle/shared';
import { one } from '../../db';
import { appendUpdate, syncStep } from './ydoc';
import { canvasAccess, listAccess, type Who } from './access';

export const collabRooms = {
  canvas: (id: string) => `canvas:${id}`,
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

/** The same membership + sign-in policy checks as resolveTenant, for a socket. */
async function socketWho(socket: Socket, wid: string): Promise<Who | null> {
  if (!UUID.test(wid)) return null;
  const uid: string = socket.data.userId;
  const m = await one(
    `SELECT wm.role, w.settings FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL`,
    [wid, uid],
  );
  if (!m) return null;
  if (workspaceAccessProblem(mergeSettings(DEFAULT_WORKSPACE_SETTINGS, m.settings), socket.data.auth)) return null;
  return { userId: uid, role: m.role, workspace: { id: wid } };
}

async function canvasPerm(socket: Socket, wid: string, canvasId: string) {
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
      const access = await canvasPerm(socket, p?.workspaceId, p?.canvasId);
      if (!access) return ack?.({ ok: false, error: 'Canvas not found' });
      const sync = await syncStep(p.canvasId, toU8(p.stateVector));
      joined.set(p.canvasId, { wid: p.workspaceId, canEdit: access.level === 'edit', checkedAt: Date.now() });
      socket.join(collabRooms.canvas(p.canvasId));
      ack?.({ ok: true, update: sync.update, stateVector: sync.stateVector, canEdit: access.level === 'edit' });
    } catch {
      ack?.({ ok: false, error: 'Could not open the canvas' });
    }
  });

  socket.on('canvas.leave', (p: { canvasId: string }) => {
    if (!p?.canvasId) return;
    joined.delete(p.canvasId);
    socket.leave(collabRooms.canvas(p.canvasId));
  });

  socket.on('canvas.update', async (p: { canvasId: string; update: unknown }, ack?: (r: object) => void) => {
    try {
      const j = joined.get(p?.canvasId);
      const update = toU8(p?.update);
      if (!j || !update) return ack?.({ ok: false, error: 'Open the canvas first' });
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
    if (!p?.canvasId || !joined.has(p.canvasId) || !update || update.byteLength > 64 * 1024) return;
    socket.to(collabRooms.canvas(p.canvasId)).emit('canvas.awareness', { canvasId: p.canvasId, update });
  });

  socket.on('list.join', async (p: { workspaceId: string; listId: string }, ack?: (r: object) => void) => {
    try {
      const who = await socketWho(socket, p?.workspaceId);
      if (!who || !UUID.test(p.listId ?? '')) return ack?.({ ok: false });
      const row = await one(`SELECT id, created_by FROM lists WHERE id=$1 AND workspace_id=$2`, [p.listId, p.workspaceId]);
      if (!row || !(await listAccess(who, row))) return ack?.({ ok: false });
      socket.join(collabRooms.list(p.listId));
      ack?.({ ok: true });
    } catch {
      ack?.({ ok: false });
    }
  });

  socket.on('list.leave', (p: { listId: string }) => {
    if (p?.listId) socket.leave(collabRooms.list(p.listId));
  });
}

