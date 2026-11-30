import type { FastifyInstance } from 'fastify';
import { messageSeesSql } from '../lib/clients/scope';
import {
  canAssignManagers,
  canBeManager,
  canConvertChannel,
  canViewEditHistory,
  normalizeChannelName,
  UNREADS_PER_CHANNEL,
  type EditHistory,
  type Role,
  type UnreadGroup,
} from '@huddle/shared';
import { one, q, tx } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { hydrateMessages, MEMBER_SELECT, toChannel, toMember } from '../lib/serialize';
import { loadChannel, loadMessage, requireAdmin } from '../lib/tenant';
import { audit } from '../lib/audit';
import { emit, rooms } from '../realtime';
import { assertWritable, emitMemberUpdated } from '../lib/harden';
import { assertCanAddGuests, assertGuestChannelSlots } from '../lib/chan';
import { broadcastChannel, SIDEBAR_SQL } from './channels';
import { withRefs } from './threads';
import { encodeCursor, pageReq } from '../lib/scale/paginate';

/**
 * chan: channel managers (P1-5), converting channels (P1-6), guest types (P1-8), message
 * edit history (P1-4) and the "All unreads" view (P1-14).
 */
export async function chanRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- channel managers

  /** Make someone a channel manager, or stop them being one (admins and the channel's managers). */
  app.put('/channels/:cid/managers/:uid', async (req) => {
    const t = req.tenant;
    const { cid, uid } = req.params as { cid: string; uid: string };
    const { channel } = await loadChannel(t, cid);
    const { manager } = parse(z.object({ manager: z.boolean() }).strict(), req.body);
    if (!canAssignManagers(t.role, t.userId, channel)) throw forbidden('Only channel managers and admins can change who manages this channel');
    assertWritable(channel);
    if (!/^[0-9a-f-]{36}$/.test(uid)) throw notFound('Member not found');
    const target = await one(
      `SELECT cm.role AS channel_role, wm.role, wm.deactivated_at FROM channel_members cm
       JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
       WHERE cm.channel_id=$1 AND cm.user_id=$2 AND cm.workspace_id=$3`,
      [cid, uid, t.workspace.id],
    );
    if (!target) throw badRequest('Only people in the channel can manage it', 'not_in_channel');
    if (manager && (!canBeManager(target.role as Role) || target.deactivated_at)) throw badRequest('Guests can’t be channel managers', 'guest_manager');
    if ((target.channel_role === 'manager') !== manager) {
      await q(`UPDATE channel_members SET role=$3 WHERE channel_id=$1 AND user_id=$2`, [cid, uid, manager ? 'manager' : 'member']);
      await audit(t.workspace.id, t.userId, manager ? 'channel.manager_added' : 'channel.manager_removed', { type: 'channel', id: cid }, { userId: uid, name: channel.name });
    }
    const updated = (await loadChannel(t, cid)).channel;
    broadcastChannel(updated);
    return { channel: updated };
  });

  // ---------------------------------------------------------------- converting channels

  /**
   * Public ↔ private, or a group DM → a private channel (named here; same members and history).
   * Making a channel private removes it from everyone who isn't in it, straight away.
   */
  app.post('/channels/:cid/convert', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { channel } = await loadChannel(t, cid);
    const b = parse(z.object({ to: z.enum(['public', 'private']), name: z.string().min(1).max(80).optional() }).strict(), req.body);
    if (!canConvertChannel(t.role, t.userId, channel, b.to, t.settings)) {
      if (channel.kind === b.to) throw badRequest(`This channel is already ${b.to}`);
      if (channel.isDefault && b.to === 'private') throw badRequest('Default channels must stay public');
      throw forbidden(b.to === 'public' ? 'Only workspace admins can make a private channel public' : 'Only channel managers and admins can make this channel private');
    }
    const from = channel.kind;
    if (from === 'group_dm') {
      const name = normalizeChannelName(b.name ?? '');
      if (!name) throw badRequest('Give the new channel a name (letters, numbers, - and _)');
      if (await one(`SELECT 1 FROM channels WHERE workspace_id=$1 AND name=$2 AND kind IN ('public','private')`, [t.workspace.id, name]))
        throw conflict(`#${name} already exists`);
      const memberIds = (await q<{ user_id: string }>(`SELECT user_id FROM channel_members WHERE channel_id=$1`, [cid])).map((r) => r.user_id);
      await tx(async (c) => {
        // Guests carried over follow the channel rules (P1-7, P1-8).
        await assertCanAddGuests(t, { createdBy: t.userId, managerIds: [t.userId] }, memberIds, c);
        await q(`UPDATE channels SET kind='private', name=$3, dm_key=NULL WHERE id=$1 AND workspace_id=$2`, [cid, t.workspace.id, name], c);
        await assertGuestChannelSlots(c, t.workspace.id, cid, memberIds);
        await q(`UPDATE channel_members SET role='manager' WHERE channel_id=$1 AND user_id=$2`, [cid, t.userId], c);
        await audit(t.workspace.id, t.userId, 'channel.converted', { type: 'channel', id: cid }, { from, to: 'private', name, members: memberIds.length }, c);
      });
    } else {
      await q(`UPDATE channels SET kind=$3 WHERE id=$1 AND workspace_id=$2`, [cid, t.workspace.id, b.to]);
      await audit(t.workspace.id, t.userId, 'channel.converted', { type: 'channel', id: cid }, { from, to: b.to, name: channel.name });
    }
    const updated = (await loadChannel(t, cid)).channel;
    if (b.to === 'private' && from === 'public') {
      // Non-members (who could preview and browse it) lose it now; members keep it.
      emit()?.to(rooms.members(t.workspace.id)).except(rooms.ch(cid)).emit('channel.removed', { workspaceId: t.workspace.id, channelId: cid });
    }
    broadcastChannel(updated);
    const mine = updated.isMember ? await one(`${SIDEBAR_SQL} AND c.id=$3`, [t.workspace.id, t.userId, cid]) : null;
    return { channel: mine ? toChannel(mine) : updated };
  });

  // ---------------------------------------------------------------- guests

  /** Admin: switch a guest between single-channel and multi-channel. */
  app.put('/members/:uid/guest-kind', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { uid } = req.params as { uid: string };
    if (!/^[0-9a-f-]{36}$/.test(uid)) throw notFound('Member not found');
    const { guestKind } = parse(z.object({ guestKind: z.enum(['multi', 'single']) }).strict(), req.body);
    const target = await one(`SELECT role, guest_kind FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid]);
    if (!target) throw notFound('Member not found');
    if (target.role !== 'guest') throw badRequest('Only guests have a guest type');
    if (guestKind === 'single') {
      const n = await one(
        `SELECT count(*)::int AS n FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
         WHERE cm.workspace_id=$1 AND cm.user_id=$2 AND c.kind IN ('public','private')`,
        [t.workspace.id, uid],
      );
      if (n.n > 1) throw badRequest('This guest is in more than one channel. Remove them from the others first.', 'single_channel_guest');
    }
    if (target.guest_kind !== guestKind) {
      await q(`UPDATE workspace_members SET guest_kind=$3 WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid, guestKind]);
      await audit(t.workspace.id, t.userId, 'member.guest_kind_changed', { type: 'user', id: uid }, { from: target.guest_kind, to: guestKind });
    }
    const m = toMember(await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [t.workspace.id, uid]));
    await emitMemberUpdated(t.workspace.id, m);
    return { member: m };
  });

  // ---------------------------------------------------------------- edit history

  app.get('/messages/:mid/history', async (req): Promise<EditHistory> => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { msg } = await loadMessage(t, mid);
    if (msg.deleted_at) throw notFound('Message not found');
    const viewable = canViewEditHistory(t.role, t.userId, { userId: msg.user_id, editedAt: msg.edited_at }, t.settings);
    if (!viewable) throw forbidden(msg.edited_at ? 'You can’t see this message’s edit history' : 'This message hasn’t been edited');
    const rows = await q(`SELECT body, version_at, replaced_at FROM message_edits WHERE message_id=$1 AND workspace_id=$2 ORDER BY replaced_at`, [mid, t.workspace.id]);
    return {
      messageId: mid,
      authorId: msg.user_id,
      versions: [
        ...rows.map((r) => ({ body: r.body, versionAt: r.version_at, replacedAt: r.replaced_at })),
        { body: msg.body, versionAt: msg.edited_at ?? msg.created_at, replacedAt: null },
      ],
    };
  });

  // ---------------------------------------------------------------- all unreads

  /** Unread timeline messages in your conversations (not muted), grouped by conversation, newest activity first. */
  app.get('/unreads', async (req): Promise<{ groups: UnreadGroup[]; nextCursor?: string | null }> => {
    const t = req.tenant;
    // scale (P1-2): ?limit=&cursor= pages the conversation groups (newest activity first); without a
    // limit everything comes back, as before.
    const pg = pageReq(req.query, 2, 50);
    const rows = await q(`${SIDEBAR_SQL} AND NOT c.is_archived AND NOT cm.muted`, [t.workspace.id, t.userId]);
    const unread = rows.filter((r) => Number(r.unread_count) > 0).slice(0, 200);
    if (!unread.length) return { groups: [] };
    const msgs = await q(
      `SELECT x.* FROM channel_members cm
       CROSS JOIN LATERAL (
         SELECT m.* FROM messages m
         WHERE m.channel_id = cm.channel_id AND (m.parent_id IS NULL OR m.also_in_channel) AND m.deleted_at IS NULL
           AND m.created_at > cm.last_read_at AND m.user_id IS DISTINCT FROM $2 AND ${messageSeesSql('m', '$1', '$2')}
         ORDER BY m.created_at DESC LIMIT ${UNREADS_PER_CHANNEL}
       ) x
       WHERE cm.workspace_id = $1 AND cm.user_id = $2 AND cm.channel_id = ANY($3)`,
      [t.workspace.id, t.userId, unread.map((r) => r.id)],
    );
    const hydrated = await withRefs(t, await hydrateMessages(msgs, t.userId));
    const byChannel = new Map<string, typeof hydrated>();
    for (const m of hydrated) byChannel.set(m.channelId, [...(byChannel.get(m.channelId) ?? []), m]);
    const groups = unread
      .map((r) => {
        const list = (byChannel.get(r.id) ?? []).sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
        return { channel: toChannel(r), messages: list, unreadCount: Number(r.unread_count) };
      })
      .filter((g) => g.messages.length > 0)
      .sort((a, b) => +new Date(b.messages.at(-1)!.createdAt) - +new Date(a.messages.at(-1)!.createdAt) || (a.channel.id < b.channel.id ? 1 : -1));
    if (!pg.limit) return { groups };
    const key = (g: UnreadGroup) => [String(g.messages.at(-1)!.createdAt), g.channel.id] as const;
    const after = pg.cursor as [string, string] | null;
    const rest = after ? groups.filter((g) => { const [at, id] = key(g); return at < after[0] || (at === after[0] && id < after[1]); }) : groups;
    const page = rest.slice(0, pg.limit);
    const last = page.at(-1);
    return { groups: page, nextCursor: rest.length > pg.limit && last ? encodeCursor([...key(last)]) : null };
  });
}
