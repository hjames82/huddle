import type { Socket } from 'socket.io';
import type { FocusPayload } from '@huddle/shared';
import { q } from '../../db';
import { emit, rooms } from '../../realtime';

/**
 * What each connected client is showing. Clients send `focus` when the visible conversation
 * changes or the tab/app goes to the background. Stored on the socket (socket.data.focus), so
 * with the Redis adapter `fetchSockets()` sees every instance's sockets.
 */
export interface ClientFocus {
  client: 'web' | 'mobile' | 'unknown';
  active: boolean;
  channelId: string | null;
}

const UUID = /^[0-9a-f-]{36}$/;
const lastTouch = new Map<string, number>();

/** Record that the person used Huddle just now (throttled per instance). */
export async function touchActivity(userId: string, force = false) {
  const now = Date.now();
  if (!force && now - (lastTouch.get(userId) ?? 0) < 30_000) return;
  lastTouch.set(userId, now);
  await q(
    `INSERT INTO notify_activity (user_id, last_active_at) VALUES ($1, now())
     ON CONFLICT (user_id) DO UPDATE SET last_active_at = now()`,
    [userId],
  );
}

function parseFocus(p: unknown): FocusPayload | null {
  if (!p || typeof p !== 'object') return null;
  const o = p as Record<string, unknown>;
  if (o.client !== 'web' && o.client !== 'mobile') return null;
  if (typeof o.active !== 'boolean') return null;
  if (o.channelId !== null && (typeof o.channelId !== 'string' || !UUID.test(o.channelId))) return null;
  return { client: o.client, active: o.active, channelId: o.channelId as string | null };
}

/** Called for every new socket (see realtime.ts). */
export function registerNotifySocket(socket: Socket) {
  const uid: string = socket.data.userId;
  socket.data.focus = { client: 'unknown', active: false, channelId: null } satisfies ClientFocus;
  touchActivity(uid).catch(() => {});
  socket.on('focus', (raw: unknown) => {
    const p = parseFocus(raw);
    if (!p) return;
    const was: ClientFocus = socket.data.focus;
    // Only ever suppresses the person's own notifications, so no membership check is needed
    // (and focus may arrive before the workspace subscription completes).
    const channelId = p.active ? p.channelId : null;
    socket.data.focus = { client: p.client, active: p.active, channelId } satisfies ClientFocus;
    // Becoming active, or leaving after being active, both count as "seen just now".
    if (p.active || was.active) touchActivity(uid, was.active !== p.active).catch(() => {});
  });
  socket.on('disconnect', () => {
    if ((socket.data.focus as ClientFocus).active) touchActivity(uid, true).catch(() => {});
  });
}

/** Focus of every connected client of a person (all server instances). */
export async function userClients(userId: string): Promise<ClientFocus[]> {
  const io = emit();
  if (!io) return [];
  const sockets = await io.in(rooms.user(userId)).fetchSockets();
  return sockets.map((s) => (s.data.focus as ClientFocus) ?? { client: 'unknown', active: false, channelId: null });
}

export const isViewing = (clients: ClientFocus[], channelId: string) => clients.some((c) => c.active && c.channelId === channelId);
export const hasForegroundMobile = (clients: ClientFocus[]) => clients.some((c) => c.client === 'mobile' && c.active);
/** A browser tab is open (visible or not): in-tab notifications cover it, so no web push. */
export const hasOpenWebTab = (clients: ClientFocus[]) => clients.some((c) => c.client !== 'mobile');
export const isActiveSomewhere = (clients: ClientFocus[]) => clients.some((c) => c.active);
