import { DEFAULT_WORKSPACE_SETTINGS, mergeSettings } from '@huddle/shared';
import { one, q } from '../../db';
import { emit, rooms } from '../../realtime';
import { workspaceAccessFor } from './access';
import { recheckCollabRooms } from '../collab/socket';

/**
 * sso: after SSO becomes required, live connections from sessions that no longer qualify (e.g.
 * signed in with a password) leave the workspace's rooms at once and are told to re-check, which
 * shows the "Sign in with SSO" screen. Connections that still qualify are untouched.
 */
export async function evictNonCompliant(workspaceId: string) {
  const io = emit();
  if (!io) return;
  const w = await one(`SELECT name, settings FROM workspaces WHERE id=$1`, [workspaceId]);
  if (!w) return;
  const settings = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, w.settings);
  const sockets = await io.in(rooms.ws(workspaceId)).fetchSockets();
  if (!sockets.length) return;
  const chans = (await q<{ id: string }>(`SELECT id FROM channels WHERE workspace_id=$1`, [workspaceId])).map((c) => rooms.ch(c.id));
  for (const s of sockets) {
    const auth = (s.data as any)?.auth;
    const uid = (s.data as any)?.userId as string | undefined;
    if (!auth || !uid) continue;
    const m = await one(`SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, uid]);
    if (m && !(await workspaceAccessFor(workspaceId, w.name, m.role, settings, auth))) continue;
    s.leave(rooms.ws(workspaceId));
    s.leave(rooms.member(workspaceId, uid));
    s.leave(rooms.members(workspaceId));
    s.leave(rooms.admins(workspaceId));
    for (const c of chans) s.leave(c);
    s.emit('workspace.access_changed', { workspaceId });
  }
  // Canvas/list rooms are re-checked with the same rule (collab).
  await recheckCollabRooms(sockets as any, workspaceId).catch(() => {});
}
