import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import {
  canCreateChannel,
  canInvite,
  canManageClientChannel,
  emailDomainAllowed,
  isAdmin,
  MAX_CLIENT_COMPANY,
  normalizeChannelName,
  type ClientInviteResult,
  type ClientViewPreview,
  type Member,
} from '@huddle/shared';
import { one, pool, q, tx, type Queryable } from '../db';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { MEMBER_SELECT, toChannel, toMember } from '../lib/serialize';
import { addChannelMembers, loadChannel, requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { config } from '../config';
import { emit, rooms } from '../realtime';
import { sendInviteEmail } from '../lib/security';
import { inviteGuestExpiry } from '../lib/control';
import { emitMemberUpdated, memberFor } from '../lib/harden';
import { MANAGER_IDS_SQL } from '../lib/chan';
import { broadcastChannel, SIDEBAR_SQL } from './channels';
import { channelPage } from './threads';
import { visibleAmong } from '../lib/clients/scope';
import { hit, LIMITS } from '../lib/ratelimit';

/**
 * clients: client guests and client channels (lib/clients/* holds the rules).
 *
 *   PUT  /channels/:cid/client-channel           mark / unmark a client channel (admins, channel managers)
 *   POST /client-channels                        "New client channel": private client channel (+ invite clients)
 *   POST /clients/invites                        "Invite a client": emails, company, client channels, expiry
 *   GET  /clients                                clients grouped by company (admins)
 *   PATCH /clients/:uid                          change a client's company, or make a guest a client / not (admins)
 *   GET  /channels/:cid/client-view/:uid         "See this channel as <client>" (staff in the channel)
 */

const Company = z.string().trim().max(MAX_CLIENT_COMPANY);

async function clientChannelRow(t: Tenant, cid: string) {
  const { row, channel } = await loadChannel(t, cid);
  return { row, channel: { ...channel, clientChannel: !!row.client_channel } };
}

function assertCanManage(t: Tenant, channel: Parameters<typeof canManageClientChannel>[2]) {
  if (!canManageClientChannel(t.role, t.userId, channel)) throw forbidden('Only workspace admins and channel managers can manage client channels');
}

/** Channels the caller may invite clients into: client channels they manage (admins: any client channel). */
async function invitableClientChannels(t: Tenant, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = await q<{ id: string }>(
    `SELECT c.id FROM channels c WHERE c.workspace_id=$1 AND c.id = ANY($2) AND c.client_channel AND NOT c.is_archived
       AND c.kind IN ('public','private')
       AND ($4::boolean OR EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$3 AND cm.role='manager'))`,
    [t.workspace.id, unique, t.userId, isAdmin(t.role)],
  );
  return rows.map((r) => r.id);
}

/** Create invites (or add existing clients to the channels) — shared by both invite flows. */
async function inviteClients(t: Tenant, b: { emails: string[]; company: string; channelIds: string[]; guestExpiresAt?: string | null }, db: Queryable = pool): Promise<ClientInviteResult> {
  if (!t.settings.allowGuests) throw forbidden('Guests are turned off in this workspace');
  if (!isAdmin(t.role) && !canInvite(t.role, t.settings, 'guest')) throw forbidden('You cannot invite guests in this workspace');
  if (!b.channelIds.length) throw badRequest('Pick at least one client channel');
  const ok = await invitableClientChannels(t, b.channelIds);
  if (ok.length !== new Set(b.channelIds).size) throw badRequest('Clients can only be invited to client channels you manage', 'client_channel_required');
  await hit(`invite:${t.workspace.id}:${t.userId}`, LIMITS.invitesPerUser);
  const result: ClientInviteResult = { invites: [], skipped: [] };
  const emails = [...new Set(b.emails.map((e) => e.trim().toLowerCase()))];
  for (const email of emails) {
    if (!emailDomainAllowed(email, t.settings)) {
      result.skipped.push({ email, reason: 'That email domain is not allowed in this workspace' });
      continue;
    }
    const existing = await one(
      `SELECT wm.user_id, wm.role, wm.is_client, wm.deactivated_at FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id=$1 AND lower(u.email)=$2`,
      [t.workspace.id, email],
      db,
    );
    if (existing) {
      if (existing.role !== 'guest' || !existing.is_client || existing.deactivated_at) {
        result.skipped.push({ email, reason: existing.role === 'guest' ? 'Already a guest here (make them a client from Admin → Members)' : 'Already a member of this workspace' });
        continue;
      }
      // An existing client: just add them to the channels.
      for (const cid of ok) {
        const added = await addChannelMembers(db, t.workspace.id, cid, [existing.user_id]);
        if (added.length) {
          await audit(t.workspace.id, t.userId, 'client.added', { type: 'user', id: existing.user_id }, { channelId: cid }, db);
          emit()?.to(rooms.user(existing.user_id)).emit('channel.upserted', { channel: toChannel(await one(`SELECT c.*, ${MANAGER_IDS_SQL} FROM channels c WHERE id=$1`, [cid], db)) });
        }
      }
      result.skipped.push({ email, reason: 'Already a client here: added to the channels' });
      continue;
    }
    try {
      await hit(`invite-to:${t.workspace.id}:${email}`, LIMITS.invitesPerAddress);
    } catch {
      result.skipped.push({ email, reason: 'Invited too many times today. Share the earlier invite link instead.' });
      continue;
    }
    const token = randomBytes(18).toString('base64url');
    const row = await one(
      `INSERT INTO invites (workspace_id, email, token, role, channel_ids, invited_by, expires_at, guest_expires_at, guest_kind, is_client, client_company)
       VALUES ($1,$2,$3,'guest',$4,$5, now() + interval '14 days', $6, $7, true, $8) RETURNING *`,
      [t.workspace.id, email, token, ok, t.userId, inviteGuestExpiry(t.settings, 'guest', b.guestExpiresAt), 'multi', b.company],
      db,
    );
    await audit(t.workspace.id, t.userId, 'client.invited', { type: 'invite', id: row.id }, { email, company: b.company, channelIds: ok }, db);
    const url = `${config.appUrl}/invite/${token}`;
    await sendInviteEmail(t.workspace.id, t.userId, row, url);
    result.invites.push({ email, url, inviteId: row.id });
  }
  return result;
}

const InviteBody = z.object({
  emails: z.array(z.string().trim().toLowerCase().email()).min(1).max(50),
  company: Company.default(''),
  guestExpiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});

export async function clientsRoutes(app: FastifyInstance) {
  app.put('/channels/:cid/client-channel', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { clientChannel } = parse(z.object({ clientChannel: z.boolean() }), req.body);
    const { channel } = await clientChannelRow(t, cid);
    assertCanManage(t, channel);
    if (channel.clientChannel === clientChannel) return { channel };
    if (!clientChannel) {
      const n = await one(
        `SELECT count(*)::int AS n FROM channel_members cm JOIN workspace_members wm ON wm.workspace_id=cm.workspace_id AND wm.user_id=cm.user_id
         WHERE cm.channel_id=$1 AND wm.role='guest' AND wm.is_client`,
        [cid],
      );
      if (n.n > 0) throw new HttpError(400, 'clients_in_channel', 'Remove the clients from this channel first');
    }
    await q(`UPDATE channels SET client_channel=$2 WHERE id=$1 AND workspace_id=$3`, [cid, clientChannel, t.workspace.id]);
    await audit(t.workspace.id, t.userId, 'channel.client_channel_changed', { type: 'channel', id: cid }, { clientChannel });
    const row = await one(`${SIDEBAR_SQL} AND c.id=$3`, [t.workspace.id, t.userId, cid]);
    const updated = row ? toChannel(row) : { ...channel, clientChannel };
    broadcastChannel(updated);
    return { channel: updated };
  });

  app.post('/client-channels', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({
        name: z.string().min(1).max(80),
        topic: z.string().max(250).default(''),
        description: z.string().max(1000).default(''),
        memberIds: z.array(z.string().uuid()).max(500).default([]),
        invite: InviteBody.nullable().optional(),
      }),
      req.body,
    );
    if (t.role === 'guest' || !canCreateChannel(t.role, 'private', t.settings)) throw forbidden('Only admins can create private channels here');
    const name = normalizeChannelName(b.name);
    if (!name) throw badRequest('Channel names can use letters, numbers, - and _');
    if (await one(`SELECT 1 FROM channels WHERE workspace_id=$1 AND name=$2 AND kind IN ('public','private')`, [t.workspace.id, name])) throw conflict(`#${name} already exists`);
    // Staff only here: clients come in through the invite (so it's audited and emailed).
    const staff = b.memberIds.length
      ? await q<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND role <> 'guest' AND deactivated_at IS NULL`, [t.workspace.id, b.memberIds])
      : [];
    const id = await tx(async (c) => {
      const row = await one(
        `INSERT INTO channels (workspace_id, name, kind, topic, description, created_by, client_channel) VALUES ($1,$2,'private',$3,$4,$5,true) RETURNING id`,
        [t.workspace.id, name, b.topic, b.description, t.userId],
        c,
      );
      await addChannelMembers(c, t.workspace.id, row.id, [t.userId, ...staff.map((s) => s.user_id)]);
      await q(`UPDATE channel_members SET role='manager' WHERE channel_id=$1 AND user_id=$2`, [row.id, t.userId], c);
      await audit(t.workspace.id, t.userId, 'channel.created', { type: 'channel', id: row.id }, { name, kind: 'private', clientChannel: true }, c);
      return row.id as string;
    });
    const channel = toChannel(await one(`${SIDEBAR_SQL} AND c.id=$3`, [t.workspace.id, t.userId, id]));
    broadcastChannel(channel);
    const invited = b.invite ? await inviteClients(t, { ...b.invite, channelIds: [id] }) : null;
    return { channel, invited };
  });

  app.post('/clients/invites', async (req) => {
    const t = req.tenant;
    const b = parse(InviteBody.extend({ channelIds: z.array(z.string().uuid()).min(1).max(50) }), req.body);
    return inviteClients(t, b);
  });

  app.get('/clients', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const rows = await q(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.role='guest' AND wm.is_client ORDER BY lower(wm.client_company), lower(u.display_name)`, [t.workspace.id]);
    const channels = await q<{ user_id: string; ids: string[] }>(
      `SELECT cm.user_id, array_agg(cm.channel_id) AS ids FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
       WHERE cm.workspace_id=$1 AND c.kind IN ('public','private') AND cm.user_id = ANY($2) GROUP BY cm.user_id`,
      [t.workspace.id, rows.map((r) => r.user_id)],
    );
    const chans = new Map(channels.map((c) => [c.user_id, c.ids]));
    const shape = memberFor(t);
    const groups = new Map<string, { company: string; members: (Member & { channelIds: string[] })[] }>();
    for (const r of rows) {
      const m = shape(toMember(r));
      const key = (m.clientCompany ?? '').toLowerCase();
      if (!groups.has(key)) groups.set(key, { company: m.clientCompany ?? '', members: [] });
      groups.get(key)!.members.push({ ...m, channelIds: chans.get(r.user_id) ?? [] });
    }
    return { companies: [...groups.values()] };
  });

  app.patch('/clients/:uid', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { uid } = req.params as { uid: string };
    const b = parse(z.object({ isClient: z.boolean().optional(), company: Company.optional() }).strict(), req.body);
    if (!/^[0-9a-f-]{36}$/.test(uid)) throw notFound('Person not found');
    const target = await one(`SELECT role, is_client, client_company FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid]);
    if (!target) throw notFound('Person not found');
    if (target.role !== 'guest') throw badRequest('Only guests can be clients. Change their role to guest first.', 'not_a_guest');
    const isClient = b.isClient ?? target.is_client;
    const company = b.company ?? target.client_company;
    if (isClient && !target.is_client) {
      const outside = await one(
        `SELECT 1 FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
         WHERE cm.workspace_id=$1 AND cm.user_id=$2 AND c.kind IN ('public','private') AND NOT c.client_channel LIMIT 1`,
        [t.workspace.id, uid],
      );
      if (outside) throw badRequest('This guest is in channels that aren’t client channels. Remove them from those (or make them client channels) first.', 'client_channel_required');
    }
    await q(`UPDATE workspace_members SET is_client=$3, client_company=$4 WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid, isClient, isClient ? company : '']);
    await audit(t.workspace.id, t.userId, 'client.updated', { type: 'user', id: uid }, { from: { isClient: target.is_client, company: target.client_company }, to: { isClient, company } });
    if (isClient) emit()?.in(rooms.user(uid)).socketsJoin('restricted'); // lib/clients/fanout.ts RESTRICTED_ROOM
    const m = toMember(await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [t.workspace.id, uid]));
    await emitMemberUpdated(t.workspace.id, m);
    emit()?.to(rooms.member(t.workspace.id, uid)).emit('workspace.updated', { workspaceId: t.workspace.id });
    return { member: memberFor(t)(m) };
  });

  /** "See this channel as <client>": exactly what that client gets from the same filter. */
  app.get('/channels/:cid/client-view/:uid', async (req): Promise<ClientViewPreview> => {
    const t = req.tenant;
    const { cid, uid } = req.params as { cid: string; uid: string };
    if (t.role === 'guest') throw notFound('Channel not found');
    const { channel } = await loadChannel(t, cid);
    if (!channel.isMember && !isAdmin(t.role)) throw forbidden('Join the channel first');
    if (!/^[0-9a-f-]{36}$/.test(uid)) throw notFound('Client not found');
    const row = await one(
      `${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.role='guest' AND wm.is_client
         AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=$3 AND cm.user_id=wm.user_id)`,
      [t.workspace.id, uid, cid],
    );
    if (!row) throw notFound('That client isn’t in this channel');
    const query = parse(z.object({ before: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
    const asClient: Tenant = { ...t, userId: uid, role: 'guest', isClient: true, clientCompany: row.client_company ?? '', app: null };
    const page = await channelPage(asClient, cid, query);
    const members = await q<{ user_id: string }>(`SELECT user_id FROM channel_members WHERE channel_id=$1 ORDER BY joined_at`, [cid]);
    await audit(t.workspace.id, t.userId, 'client.view_previewed', { type: 'channel', id: cid }, { clientId: uid });
    return {
      client: memberFor(t)(toMember(row)),
      channel,
      messages: page.messages,
      memberIds: await visibleAmong(t.workspace.id, uid, members.map((m) => m.user_id)),
      hasMore: page.hasMore,
    };
  });
}

/** Invite acceptance (routes/account.ts): a client invite only ever opens client channels. */
export async function clientInviteChannels(inv: { workspace_id: string; is_client?: boolean }, channelIds: string[]): Promise<string[]> {
  if (!inv.is_client || !channelIds.length) return channelIds;
  const rows = await q<{ id: string }>(`SELECT id FROM channels WHERE workspace_id=$1 AND id = ANY($2) AND client_channel`, [inv.workspace_id, channelIds]);
  return rows.map((r) => r.id);
}

/** Invite acceptance: mark the new member as a client of the invite's company, and audit it. */
export async function applyClientInvite(db: Queryable, inv: { id: string; workspace_id: string; is_client?: boolean; client_company?: string; invited_by: string | null }, uid: string, channelIds: string[]) {
  if (!inv.is_client) return;
  await q(`UPDATE workspace_members SET is_client=true, client_company=$3 WHERE workspace_id=$1 AND user_id=$2`, [inv.workspace_id, uid, inv.client_company ?? ''], db);
  await audit(inv.workspace_id, uid, 'client.joined', { type: 'user', id: uid }, { inviteId: inv.id, company: inv.client_company ?? '', channelIds, invitedBy: inv.invited_by }, db);
}

/** Audit clients added to / removed from a channel through the regular members endpoints. */
export async function auditClientMembership(t: Tenant, channelId: string, userIds: string[], action: 'client.added' | 'client.removed') {
  if (!userIds.length) return;
  const clients = await q<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND role='guest' AND is_client`, [t.workspace.id, userIds]);
  for (const c of clients) await audit(t.workspace.id, t.userId, action, { type: 'user', id: c.user_id }, { channelId });
}

