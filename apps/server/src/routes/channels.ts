import type { FastifyInstance } from 'fastify';
import { CHANNEL_COLORS, canCreateChannel, canManageChannel, canStartDirectMessage, isAdmin, normalizeChannelName, type Channel } from '@huddle/shared';
import { one, pool, q, tx } from '../db';
import { badRequest, conflict, forbidden } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { toChannel } from '../lib/serialize';
import { addChannelMembers, loadChannel, requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { emit, joinChannelRoom, leaveChannelRoom, rooms } from '../realtime';
import { assertWritable, guestDmBlocked } from '../lib/harden';
import { assertCanAddGuests, MANAGER_IDS_SQL } from '../lib/chan';
import { pageReq } from '../lib/scale/paginate';
import { browsePage, channelMembersPage } from '../lib/scale/lists';
import { messageSeesSql, visibleAmong } from '../lib/clients/scope';
import { clientDmBlocked } from '../lib/clients/rules';
import { auditClientMembership } from './clients';

const IconEmoji = z.string().trim().min(1).max(16).refine((v) => !/[<>&"']/.test(v), 'invalid emoji');
const IconColor = z.string().refine((v) => (CHANNEL_COLORS as readonly string[]).includes(v), 'unsupported colour');

/** Sidebar query: the caller's channels with unread + mention counts. */
export const SIDEBAR_SQL = `
  SELECT c.*, true AS is_member, cm.last_read_at, cm.notify, cm.muted,
    (SELECT count(*) FROM messages m WHERE m.channel_id=c.id AND (m.parent_id IS NULL OR m.also_in_channel)
       AND m.created_at > cm.last_read_at AND m.user_id <> $2 AND ${messageSeesSql('m', '$1', '$2')}) AS unread_count,
    (SELECT count(*) FROM messages m WHERE m.channel_id=c.id AND m.created_at > cm.last_read_at AND m.user_id <> $2 AND ${messageSeesSql('m', '$1', '$2')}
       AND (c.kind IN ('dm','group_dm') OR $2 = ANY(m.mentions) OR m.broadcast)) AS mention_count,
    CASE WHEN c.kind IN ('dm','group_dm')
      THEN (SELECT array_agg(user_id) FROM channel_members x WHERE x.channel_id=c.id) END AS member_ids,
    (SELECT count(*) FROM channel_members x WHERE x.channel_id=c.id AND huddle_client_sees($1, $2, x.user_id)) AS member_count, ${MANAGER_IDS_SQL}
  FROM channels c JOIN channel_members cm ON cm.channel_id=c.id AND cm.user_id=$2
  WHERE c.workspace_id=$1`;

async function sidebarChannel(t: Tenant, channelId: string): Promise<Channel | null> {
  const r = await one(`${SIDEBAR_SQL} AND c.id=$3`, [t.workspace.id, t.userId, channelId]);
  return r ? toChannel(r) : null;
}

/** Broadcast channel metadata changes to whoever can see the channel. */
export function broadcastChannel(c: Channel) {
  const io = emit();
  if (!io) return;
  const { isMember, lastReadAt, unreadCount, mentionCount, notify, muted, ...meta } = c;
  // harden: public channel metadata goes to members (not guests), plus whoever is in the channel.
  io.to(c.kind === 'public' ? [rooms.members(c.workspaceId), rooms.ch(c.id)] : rooms.ch(c.id)).emit('channel.upserted', { channel: meta });
}

export async function channelRoutes(app: FastifyInstance) {
  app.get('/channels', async (req) => {
    const t = req.tenant;
    const rows = await q(`${SIDEBAR_SQL} AND NOT c.is_archived ORDER BY c.name`, [t.workspace.id, t.userId]);
    return { channels: rows.map(toChannel) };
  });

  /** Public channels anyone (except guests) can browse and join, plus archived ones. */
  app.get('/channels/browse', async (req) => {
    const t = req.tenant;
    if (t.role === 'guest') return { channels: [], nextCursor: null };
    // scale (P1-2): ?limit=&cursor= (&q=) pages; without limit the whole list, as before.
    const pg = pageReq(req.query, 3);
    if (pg.limit) return browsePage(t, pg, String((req.query as any)?.q ?? '').trim().slice(0, 100));
    const rows = await q(
      `SELECT c.*, EXISTS(SELECT 1 FROM channel_members x WHERE x.channel_id=c.id AND x.user_id=$2) AS is_member,
         (SELECT count(*) FROM channel_members x WHERE x.channel_id=c.id) AS member_count
       FROM channels c WHERE c.workspace_id=$1 AND c.kind='public' ORDER BY c.is_archived, c.name`,
      [t.workspace.id, t.userId],
    );
    return { channels: rows.map(toChannel) };
  });

  app.post('/channels', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({
        name: z.string().min(1).max(80),
        kind: z.enum(['public', 'private']),
        topic: z.string().max(250).default(''),
        description: z.string().max(1000).default(''),
        memberIds: z.array(z.string().uuid()).max(500).default([]),
        iconEmoji: IconEmoji.nullable().optional(),
        iconColor: IconColor.nullable().optional(),
      }),
      req.body,
    );
    if (!canCreateChannel(t.role, b.kind, t.settings)) throw forbidden(`Only admins can create ${b.kind} channels here`);
    const name = normalizeChannelName(b.name);
    if (!name) throw badRequest('Channel names can use letters, numbers, - and _');
    if (await one(`SELECT 1 FROM channels WHERE workspace_id=$1 AND name=$2 AND kind IN ('public','private')`, [t.workspace.id, name]))
      throw conflict(`#${name} already exists`);
    const id = await tx(async (c) => {
      const row = await one(
        `INSERT INTO channels (workspace_id, name, kind, topic, description, created_by, icon_emoji, icon_color)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [t.workspace.id, name, b.kind, b.topic, b.description, t.userId, b.iconEmoji ?? null, b.iconColor ?? null],
        c,
      );
      // chan: the creator is the channel's first manager; guests need an admin (P1-7).
      await assertCanAddGuests(t, { createdBy: t.userId, managerIds: [t.userId] }, b.memberIds, c);
      await addChannelMembers(c, t.workspace.id, row.id, [t.userId, ...b.memberIds]);
      await q(`UPDATE channel_members SET role='manager' WHERE channel_id=$1 AND user_id=$2`, [row.id, t.userId], c);
      await audit(t.workspace.id, t.userId, 'channel.created', { type: 'channel', id: row.id }, { name, kind: b.kind }, c);
      return row.id as string;
    });
    const channel = (await sidebarChannel(t, id))!;
    broadcastChannel(channel);
    return { channel };
  });

  /** Find-or-create a DM / group DM with the given people. */
  app.post('/dms', async (req) => {
    const t = req.tenant;
    const b = parse(z.object({ userIds: z.array(z.string().uuid()).min(1).max(8) }), req.body);
    if (!canStartDirectMessage(t.role, t.settings)) throw forbidden('Direct messages are turned off in this workspace');
    const ids = [...new Set([t.userId, ...b.userIds])].sort();
    const valid = await q(
      `SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND deactivated_at IS NULL`,
      [t.workspace.id, ids],
    );
    if (valid.length !== ids.length) throw badRequest('Some of those people are not in this workspace');
    // clients: clients only DM staff they share a channel with (never other guests or other companies' clients).
    if (await clientDmBlocked(t.workspace.id, ids)) throw forbidden('Clients can only message staff who share a channel with them');
    // harden (P0-3): guests only DM people who share a channel with them (unless the workspace allows more).
    if (!t.settings.guestsCanMessageAnyone && (await guestDmBlocked(t.workspace.id, ids)))
      throw forbidden(t.role === 'guest' ? 'Guests can only message people who share a channel with them' : 'You can only message a guest who shares a channel with you');
    const key = ids.join(',');
    let row = await one(`SELECT id FROM channels WHERE workspace_id=$1 AND dm_key=$2`, [t.workspace.id, key]);
    if (!row) {
      row = await tx(async (c) => {
        const r = await one(
          `INSERT INTO channels (workspace_id, name, kind, dm_key, created_by) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (workspace_id, dm_key) WHERE dm_key IS NOT NULL DO UPDATE SET dm_key=EXCLUDED.dm_key RETURNING id`,
          [t.workspace.id, key, ids.length > 2 ? 'group_dm' : 'dm', key, t.userId],
          c,
        );
        await addChannelMembers(c, t.workspace.id, r.id, ids);
        return r;
      });
    }
    joinChannelRoom(ids, row.id);
    return { channel: await sidebarChannel(t, row.id) };
  });

  app.get('/channels/:cid', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid);
    return { channel: channel.isMember ? await sidebarChannel(t, cid) : channel };
  });

  app.patch('/channels/:cid', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid);
    assertWritable(channel); // harden (P0-12): archived channels are read-only
    const b = parse(
      z
        .object({
          name: z.string().min(1).max(80),
          topic: z.string().max(250),
          description: z.string().max(1000),
          postingPolicy: z.enum(['everyone', 'admins']),
          isDefault: z.boolean(),
          iconEmoji: IconEmoji.nullable(),
          iconColor: IconColor.nullable(),
        })
        .partial()
        .strict(),
      req.body,
    );
    // Any member may change the topic or icon (like Slack's topic); everything else needs manage rights.
    const onlyTopic = Object.keys(b).every((k) => k === 'topic' || k === 'iconEmoji' || k === 'iconColor');
    if (onlyTopic) {
      if (!channel.isMember || t.role === 'guest') throw forbidden();
    } else if (!canManageChannel(t.role, t.userId, channel)) throw forbidden('Only channel managers and admins can change that');
    // chan: channel managers set who can post; default channels stay an admin decision.
    if (b.isDefault !== undefined && !isAdmin(t.role)) throw forbidden('Only admins can change that');
    if (b.isDefault && channel.kind !== 'public') throw badRequest('Only public channels can be default channels');
    let name: string | null = null;
    if (b.name !== undefined) {
      name = normalizeChannelName(b.name);
      if (!name) throw badRequest('Invalid channel name');
      if (await one(`SELECT 1 FROM channels WHERE workspace_id=$1 AND name=$2 AND id<>$3 AND kind IN ('public','private')`, [t.workspace.id, name, cid]))
        throw conflict(`#${name} already exists`);
    }
    await q(
      `UPDATE channels SET name=COALESCE($3,name), topic=COALESCE($4,topic), description=COALESCE($5,description),
         posting_policy=COALESCE($6,posting_policy), is_default=COALESCE($7,is_default),
         icon_emoji=CASE WHEN $8::boolean THEN $9 ELSE icon_emoji END,
         icon_color=CASE WHEN $10::boolean THEN $11 ELSE icon_color END
       WHERE id=$1 AND workspace_id=$2`,
      [cid, t.workspace.id, name, b.topic ?? null, b.description ?? null, b.postingPolicy ?? null, b.isDefault ?? null,
        b.iconEmoji !== undefined, b.iconEmoji ?? null, b.iconColor !== undefined, b.iconColor ?? null],
    );
    await audit(t.workspace.id, t.userId, 'channel.updated', { type: 'channel', id: cid }, b);
    const updated = (await loadChannel(t, cid)).channel;
    broadcastChannel(updated);
    return { channel: updated.isMember ? await sidebarChannel(t, cid) : updated };
  });

  for (const action of ['archive', 'unarchive'] as const) {
    app.post(`/channels/:cid/${action}`, async (req) => {
      const t = req.tenant;
      const { cid } = req.params as { cid: string };
      const { channel } = await loadChannel(t, cid);
      if (!canManageChannel(t.role, t.userId, channel)) throw forbidden();
      await q(`UPDATE channels SET is_archived=$3, is_default = is_default AND NOT $3 WHERE id=$1 AND workspace_id=$2`, [
        cid,
        t.workspace.id,
        action === 'archive',
      ]);
      await audit(t.workspace.id, t.userId, `channel.${action}d`, { type: 'channel', id: cid }, { name: channel.name });
      const updated = (await loadChannel(t, cid)).channel;
      broadcastChannel(updated);
      return { channel: updated };
    });
  }

  app.post('/channels/:cid/join', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid);
    if (channel.kind !== 'public' || t.role === 'guest') throw forbidden();
    if (channel.isArchived) throw badRequest('This channel is archived');
    await addChannelMembers(pool, t.workspace.id, cid, [t.userId]);
    return { channel: await sidebarChannel(t, cid) };
  });

  app.post('/channels/:cid/leave', async (req, reply) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid, { requireMember: true });
    if (channel.kind === 'dm') throw badRequest('You cannot leave a direct message');
    await q(`DELETE FROM channel_members WHERE channel_id=$1 AND user_id=$2`, [cid, t.userId]);
    leaveChannelRoom([t.userId], cid);
    emit()?.to(rooms.user(t.userId)).emit('channel.removed', { workspaceId: t.workspace.id, channelId: cid });
    reply.code(204);
  });

  app.get('/channels/:cid/members', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    await loadChannel(t, cid);
    const pg = pageReq(req.query, 2); // scale (P1-2)
    // clients: a guest only sees the members they may see (staff + same company).
    if (pg.limit) {
      const page = await channelMembersPage(cid, pg);
      return t.role === 'guest' ? { ...page, userIds: await visibleAmong(t.workspace.id, t.userId, (page as any).userIds ?? []) } : page;
    }
    const rows = await q(`SELECT user_id FROM channel_members WHERE channel_id=$1 ORDER BY joined_at`, [cid]);
    return { userIds: await visibleAmong(t.workspace.id, t.userId, rows.map((r) => r.user_id)) };
  });

  app.post('/channels/:cid/members', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid, { requireMember: true });
    const b = parse(z.object({ userIds: z.array(z.string().uuid()).min(1).max(500) }), req.body);
    if (t.role === 'guest' || channel.kind === 'dm' || channel.kind === 'group_dm') throw forbidden();
    if (channel.isArchived) throw badRequest('This channel is archived');
    await assertCanAddGuests(t, channel, b.userIds); // chan (P1-7)
    const added = await addChannelMembers(pool, t.workspace.id, cid, b.userIds);
    await audit(t.workspace.id, t.userId, 'channel.members_added', { type: 'channel', id: cid }, { userIds: added });
    await auditClientMembership(t, cid, added, 'client.added'); // clients
    for (const u of added) emit()?.to(rooms.user(u)).emit('channel.upserted', { channel });
    const rows = await q(`SELECT user_id FROM channel_members WHERE channel_id=$1 ORDER BY joined_at`, [cid]);
    return { userIds: rows.map((r) => r.user_id) };
  });

  app.delete('/channels/:cid/members/:uid', async (req, reply) => {
    const t = req.tenant;
    const { cid, uid } = req.params as { cid: string; uid: string };
    const { channel } = await loadChannel(t, cid);
    if (!canManageChannel(t.role, t.userId, channel)) throw forbidden();
    if (channel.isDefault) throw badRequest('People cannot be removed from default channels');
    await q(`DELETE FROM channel_members WHERE channel_id=$1 AND user_id=$2 AND workspace_id=$3`, [cid, uid, t.workspace.id]);
    leaveChannelRoom([uid], cid);
    emit()?.to(rooms.user(uid)).emit('channel.removed', { workspaceId: t.workspace.id, channelId: cid });
    await audit(t.workspace.id, t.userId, 'channel.member_removed', { type: 'channel', id: cid }, { userId: uid });
    await auditClientMembership(t, cid, [uid], 'client.removed'); // clients
    reply.code(204);
  });

  app.post('/channels/:cid/read', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const r = await one(
      `UPDATE channel_members SET last_read_at=now() WHERE channel_id=$1 AND user_id=$2 AND workspace_id=$3 RETURNING last_read_at`,
      [cid, t.userId, t.workspace.id],
    ).catch(() => null);
    if (!r) throw forbidden('Join the channel first');
    // Sync read state across the user's other devices.
    emit()?.to(rooms.user(t.userId)).emit('channel.read', { workspaceId: t.workspace.id, channelId: cid, lastReadAt: r.last_read_at });
    return { lastReadAt: r.last_read_at };
  });

  app.patch('/channels/:cid/prefs', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    await loadChannel(t, cid, { requireMember: true });
    const b = parse(z.object({ notify: z.enum(['default', 'all', 'mentions', 'none']), muted: z.boolean() }).partial().strict(), req.body);
    await q(`UPDATE channel_members SET notify=COALESCE($3,notify), muted=COALESCE($4,muted) WHERE channel_id=$1 AND user_id=$2`, [
      cid,
      t.userId,
      b.notify ?? null,
      b.muted ?? null,
    ]);
    return { channel: await sidebarChannel(t, cid) };
  });

  // Admin helper: make sure an admin can see all channels' metadata if needed.
  app.get('/admin/channels', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const rows = await q(
      `SELECT c.*, (SELECT count(*) FROM channel_members x WHERE x.channel_id=c.id) AS member_count
       FROM channels c WHERE c.workspace_id=$1 AND c.kind IN ('public','private') ORDER BY c.name`,
      [t.workspace.id],
    );
    return { channels: rows.map(toChannel) };
  });
}
