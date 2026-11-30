import { DEFAULT_WORKSPACE_SETTINGS, isAdmin, mergeSettings, redactMember, canSeeContactDetails, type Member, type Role, type WorkspaceSettings } from '@huddle/shared';
import { one, q, type Queryable } from '../../db';
import { MEMBER_SELECT, toMember } from '../serialize';
import { emit, recheckCollabFor, rooms } from '../../realtime';
import type { Tenant } from '../tenant';
import { clientDmBlocked } from '../clients/rules';

/**
 * harden: guest isolation and contact-detail visibility.
 *
 * Guests only see (and are seen live by) people who share a conversation with them; everyone
 * sees email and phone only as the workspace's showEmailTo policy allows.
 */

/** Everyone who shares any conversation (channel, DM, group DM) with `userId`, plus themselves. */
export async function sharedPeople(workspaceId: string, userId: string, db?: Queryable): Promise<Set<string>> {
  const rows = await q<{ user_id: string }>(
    `SELECT DISTINCT b.user_id FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id
     WHERE a.workspace_id=$1 AND a.user_id=$2 AND huddle_client_sees($1, $2, b.user_id)`, // clients: other companies' clients stay invisible
    [workspaceId, userId],
    db,
  );
  const out = new Set(rows.map((r) => r.user_id));
  out.add(userId);
  return out;
}

/** The people `t` may see in member lists, search and profiles: null means everyone. */
export async function visiblePeople(t: Pick<Tenant, 'workspace' | 'userId' | 'role'>): Promise<Set<string> | null> {
  if (t.role !== 'guest') return null;
  return sharedPeople(t.workspace.id, t.userId);
}

/** Member as `t` may see it (email/phone policy). */
export function memberFor(t: Pick<Tenant, 'userId' | 'role' | 'settings'>) {
  return <M extends Member>(m: M): M => redactMember(m, t);
}

/** Members visible to `t`, with contact details redacted. */
export async function visibleMembers<M extends Member>(t: Tenant, members: M[]): Promise<M[]> {
  const vis = await visiblePeople(t);
  const shape = memberFor(t);
  return members.filter((m) => !vis || vis.has(m.userId)).map(shape);
}

/** 404 unless a guest shares a conversation with this person. */
export async function canSeePerson(t: Tenant, userId: string): Promise<boolean> {
  const vis = await visiblePeople(t);
  return !vis || vis.has(userId);
}

async function settingsOf(workspaceId: string): Promise<WorkspaceSettings> {
  const w = await one(`SELECT settings FROM workspaces WHERE id=$1`, [workspaceId]);
  return mergeSettings(DEFAULT_WORKSPACE_SETTINGS, w?.settings);
}

/** Guests (active) who share a conversation with `userId`. */
async function guestsSharingWith(workspaceId: string, userId: string): Promise<string[]> {
  const rows = await q<{ user_id: string }>(
    `SELECT DISTINCT g.user_id FROM channel_members a
     JOIN channel_members g ON g.channel_id = a.channel_id AND g.user_id <> a.user_id
     JOIN workspace_members wm ON wm.workspace_id = g.workspace_id AND wm.user_id = g.user_id AND wm.role='guest' AND wm.deactivated_at IS NULL
     WHERE a.workspace_id=$1 AND a.user_id=$2 AND huddle_client_sees($1, g.user_id, $2)`, // clients
    [workspaceId, userId],
  );
  return rows.map((r) => r.user_id);
}

/**
 * Send `member.updated` to everyone who may see this person, each with what they may see:
 * admins in full, members per showEmailTo, guests only if they share a conversation.
 * The person's own devices always get their full record.
 */
export async function emitMemberUpdated(workspaceId: string, member: Member | string | null | undefined) {
  const io = emit();
  if (!io || !member) return;
  let m: Member;
  if (typeof member === 'string') {
    const row = await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [workspaceId, member]);
    if (!row) return;
    m = toMember(row);
  } else m = member;
  const s = await settingsOf(workspaceId);
  const stripped = { ...m, email: '', phone: '' };
  const self = rooms.member(workspaceId, m.userId);
  io.to(rooms.admins(workspaceId)).to(self).emit('member.updated', { member: m });
  io.to(rooms.members(workspaceId)).except([rooms.admins(workspaceId), self]).emit('member.updated', {
    member: canSeeContactDetails('member', s) ? m : stripped,
  });
  const guests = (await guestsSharingWith(workspaceId, m.userId)).filter((g) => g !== m.userId);
  if (guests.length) {
    io.to(guests.map((g) => rooms.member(workspaceId, g))).except(self).emit('member.updated', { member: canSeeContactDetails('guest', s) ? m : stripped });
  }
}

/** Presence goes to members, and to guests who share a conversation with the person. */
export async function emitPresence(workspaceId: string, userId: string, online: boolean) {
  const io = emit();
  if (!io) return;
  const payload = { workspaceId, userId, online };
  const guests = await guestsSharingWith(workspaceId, userId).catch(() => [] as string[]);
  io.to([rooms.members(workspaceId), ...guests.map((g) => rooms.member(workspaceId, g))]).emit('presence', payload);
}

/** Rooms that depend on the role: members:<wid> for non-guests, admins:<wid> for admins and owners. */
export function roleRooms(workspaceId: string, role: Role): string[] {
  const out: string[] = [];
  if (role !== 'guest') out.push(rooms.members(workspaceId));
  if (isAdmin(role)) out.push(rooms.admins(workspaceId));
  return out;
}

/** After a role change: move the person's live sockets into the rooms their new role allows. */
export function refreshRoleRooms(workspaceId: string, userId: string, role: Role) {
  const io = emit();
  if (!io) return;
  const mine = io.in(rooms.member(workspaceId, userId));
  mine.socketsLeave([rooms.members(workspaceId), rooms.admins(workspaceId)]);
  const next = roleRooms(workspaceId, role);
  if (next.length) mine.socketsJoin(next);
  if (role === 'guest') mine.socketsJoin('restricted'); // clients: RESTRICTED_ROOM (lib/clients/fanout.ts)
  recheckCollabFor([userId], workspaceId); // collab: e.g. a new guest loses public-channel canvases
}

/**
 * Guest isolation for DMs: true when a guest among `userIds` doesn't share a channel with
 * every other (human) participant. Bots are exempt (they DM people about requests and reminders).
 */
export async function guestDmBlocked(workspaceId: string, userIds: string[], db?: Queryable): Promise<boolean> {
  if (userIds.length < 2) return false;
  const r = await one(
    `WITH p AS (SELECT DISTINCT unnest($2::uuid[]) AS uid)
     SELECT 1 FROM p g
     JOIN workspace_members wm ON wm.workspace_id=$1 AND wm.user_id=g.uid AND wm.role='guest'
     JOIN p o ON o.uid <> g.uid
     JOIN users ou ON ou.id = o.uid AND NOT ou.is_bot
     WHERE NOT EXISTS (
       SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id
       JOIN channels c ON c.id = a.channel_id
       WHERE a.user_id = g.uid AND b.user_id = o.uid AND c.workspace_id=$1 AND c.kind IN ('public','private'))
     LIMIT 1`,
    [workspaceId, userIds],
    db,
  );
  return !!r;
}

/** Does any guest in this DM / group DM no longer share a channel with the others? */
export async function guestDmChannelBlocked(t: Tenant, channelId: string): Promise<boolean> {
  const rows = await q<{ user_id: string }>(`SELECT user_id FROM channel_members WHERE channel_id=$1`, [channelId]);
  if (await clientDmBlocked(t.workspace.id, rows.map((r) => r.user_id))) return true; // clients: whatever the setting says
  if (t.settings.guestsCanMessageAnyone) return false;
  return guestDmBlocked(t.workspace.id, rows.map((r) => r.user_id));
}
