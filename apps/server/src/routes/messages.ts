import type { FastifyInstance } from 'fastify';
import { canAlsoSendToChannel, canDeleteMessage, canEditMessage, canPostInChannel, hasBroadcast } from '@huddle/shared';
import { one, pool, q, tx } from '../db';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { hit, LIMITS } from '../lib/ratelimit';
import { parse, z } from '../lib/validate';
import { hydrateMessages, reactionsFor, toAttachment } from '../lib/serialize';
import { addChannelMembers, loadChannel, loadMessage, requireFeature, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { sendStored } from '../lib/scale/signed';
import { streamUpload } from '../lib/scale/upload';
import { emit, rooms } from '../realtime';
import { afterPost, channelPage, emitRefs, withRefs } from './threads';
import { resolveMentions } from '../lib/groups';
import { scheduleUnfurl } from '../lib/unfurl';
import { checkBroadcast, queueNotify } from '../lib/notify';
import { messageMetaShape, metaOf, onMessagePosted, prepareMessageMeta, saveMessageMeta } from '../lib/actions';
import { validateGif } from '../lib/giphy';
import { uploadCapMb } from '../lib/platform';
import { assertWritable, guestDmChannelBlocked, removeMessage } from '../lib/harden';
import { isAdmin } from '@huddle/shared';
import { appMessageShape, prepareAppMessage, saveAppMessage } from '../lib/apps/messages';
import { recordEdit } from '../lib/chan';
import { newlyMentioned } from '@huddle/shared';
import { pageReq } from '../lib/scale/paginate';
import { activityPage, savedPage } from '../lib/scale/lists';
import { searchMessagesFor } from './people';
import { messageSeesSql, redactMentions, redactMessages } from '../lib/clients/scope';
import { allowedMentions, messageVisible } from '../lib/clients/rules';

const MAX_BODY = 40_000;

/** clients: `raw` for channel broadcasts (realtime filters those per recipient); otherwise the caller's view. */
async function messageById(t: Tenant, id: string, raw = false) {
  const row = await one(`SELECT * FROM messages WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
  return row ? (await hydrateMessages([row], t.userId, undefined, { raw }))[0] : null;
}
/** The caller's view of a raw (broadcast) message. */
const mine = async (t: Tenant, m: any) => (await redactMessages([m], t.userId))[0];

/** Visible channels filter: member of, or public (non-guests). Used by search/saved/activity. */
const VISIBLE = `(EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2)
                  OR (c.kind='public' AND $3::text <> 'guest'))`;

export async function messageRoutes(app: FastifyInstance) {
  app.get('/channels/:cid/messages', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    await loadChannel(t, cid);
    const query = parse(
      z.object({
        before: z.string().uuid().optional(),
        after: z.string().uuid().optional(),
        around: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      req.query,
    );
    return channelPage(t, cid, query);
  });

  app.post('/channels/:cid/messages', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    let { channel } = await loadChannel(t, cid);
    const b = parse(
      z.object({
        body: z.string().max(MAX_BODY).default(''),
        parentId: z.string().uuid().optional(),
        attachmentIds: z.array(z.string().uuid()).max(10).default([]),
        alsoInChannel: z.boolean().default(false),
        sharedMessageId: z.string().uuid().optional(),
        ...messageMetaShape, // actions: intent tag, assignees, due date, read receipts
        gif: z.unknown().optional(),
        ...appMessageShape, // apps: blocks + name/icon override (API tokens only)
        clientMsgId: z.string().uuid().optional(), // polish: retried sends post once
        onBehalfOf: z.string().uuid().optional(), // clients: bots posting for a person (workflow form responses)
      }),
      req.body,
    );
    // polish: a retry of a send that already went through returns the original message.
    if (b.clientMsgId) {
      const prev = await one(`SELECT id FROM messages WHERE channel_id=$1 AND user_id=$2 AND client_msg_id=$3 AND workspace_id=$4`, [cid, t.userId, b.clientMsgId, t.workspace.id]);
      if (prev) {
        const m = await messageById(t, prev.id);
        if (m && !m.deleted) return { message: (await withRefs(t, [m]))[0] };
        throw badRequest('This message was already sent and then deleted');
      }
    }
    let body = b.body.trim();
    const appPlan = prepareAppMessage(t, b);
    // giphy: only GIPHY-hosted GIFs, and only where the workspace allows them.
    const gif = b.gif === undefined || b.gif === null ? null : validateGif(t.settings, b.gif);
    if (!body && b.attachmentIds.length === 0 && !b.sharedMessageId && !gif) throw badRequest('Message is empty');
    if (b.alsoInChannel && !b.parentId) throw badRequest('Only thread replies can also be sent to the channel');
    // You can only share what you can see.
    if (b.sharedMessageId) await loadMessage(t, b.sharedMessageId);
    if (!channel.isMember) {
      // Posting in a public channel you're previewing joins it — one less step.
      if (channel.kind !== 'public' || t.role === 'guest') throw forbidden('Join the channel first');
      await addChannelMembers(pool, t.workspace.id, cid, [t.userId]);
      channel = { ...channel, isMember: true };
    }
    if (!canPostInChannel(t.role, channel)) {
      throw forbidden(channel.isArchived ? 'This channel is archived' : 'Only admins can post in this channel');
    }
    if (b.parentId) {
      requireFeature(t, 'threads');
      const parent = await one(`SELECT parent_id, user_id FROM messages WHERE id=$1 AND channel_id=$2`, [b.parentId, cid]);
      // clients: a thread started by someone the caller may not see doesn't exist for them.
      if (!parent || (t.role === 'guest' && !(await messageVisible(t.workspace.id, t.userId, parent)))) throw notFound('Thread not found');
      if (parent.parent_id) throw badRequest('Replies cannot have replies');
    }
    if (b.attachmentIds.length) requireFeature(t, 'fileUploads');
    // harden (P0-3): a guest can't keep a DM going with someone they no longer share a channel with.
    if ((channel.kind === 'dm' || channel.kind === 'group_dm') && (await guestDmChannelBlocked(t, cid)))
      throw forbidden('Guests can only message people who share a channel with them');
    if (b.alsoInChannel && !canAlsoSendToChannel(t.role, channel)) throw forbidden('Only admins can post in this channel');
    await checkBroadcast(t, channel, body);

    // clients: only bots may post on someone's behalf (the message is then only as visible as that person).
    const onBehalfOf = b.onBehalfOf && t.app?.bot ? b.onBehalfOf : null;
    // Only keep mentions of people who are actually in this workspace (user groups expand to their members).
    let { mentions, groupMentions } = await resolveMentions(t.workspace.id, body);
    // clients: nobody mentions (or notifies) people they may not see — those mentions are stripped.
    if (t.role === 'guest') {
      const allowed = await allowedMentions(t.workspace.id, t.userId, mentions);
      if (allowed.rejected.length) {
        mentions = allowed.mentions;
        body = redactMentions(body, new Set(allowed.rejected));
      }
    }
    const metaPlan = await prepareMessageMeta(t, channel, metaOf(b), mentions, body);

    let id: string;
    try {
    id = await tx(async (c) => {
      const row = await one(
        `INSERT INTO messages (workspace_id, channel_id, user_id, parent_id, body, mentions, broadcast, shared_message_id, also_in_channel, group_mentions, gif, client_msg_id, on_behalf_of)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, created_at`,
        [t.workspace.id, cid, t.userId, b.parentId ?? null, body, mentions, channel.kind !== 'dm' && hasBroadcast(body), b.sharedMessageId ?? null, b.alsoInChannel, groupMentions, gif ? JSON.stringify(gif) : null, b.clientMsgId ?? null, onBehalfOf],
        c,
      );
      if (b.attachmentIds.length) {
        const r = await q(
          `UPDATE attachments SET message_id=$1 WHERE id = ANY($2) AND workspace_id=$3 AND uploader_id=$4 AND message_id IS NULL RETURNING id`,
          [row.id, b.attachmentIds, t.workspace.id, t.userId],
          c,
        );
        if (r.length !== b.attachmentIds.length) throw badRequest('Some attachments are invalid');
      }
      if (b.parentId) {
        await q(`UPDATE messages SET reply_count = reply_count + 1, last_reply_at = $2 WHERE id=$1`, [b.parentId, row.created_at], c);
      }
      await saveMessageMeta(c, t, metaPlan, row.id, cid);
      await saveAppMessage(c, appPlan, row.id);
      // Your own message marks the channel read for you.
      await q(`UPDATE channel_members SET last_read_at = $3 WHERE channel_id=$1 AND user_id=$2 AND NOT $4`, [cid, t.userId, row.created_at, !!b.parentId], c);
      return row.id as string;
    });
    } catch (e: any) {
      // polish: the same send raced itself (double retry) — answer with the copy that won.
      if (e?.code === '23505' && e?.constraint === 'messages_client_msg_id_key' && b.clientMsgId) {
        const won = await one(`SELECT id FROM messages WHERE channel_id=$1 AND user_id=$2 AND client_msg_id=$3`, [cid, t.userId, b.clientMsgId]);
        const m = won ? await messageById(t, won.id) : null;
        if (m) return { message: (await withRefs(t, [m]))[0] };
      }
      throw e;
    }

    const message = (await messageById(t, id, true))!;
    const io = emit();
    io?.to(rooms.ch(cid)).emit('message.created', { message: { ...message, saved: false } });
    if (b.parentId) {
      const parent = await messageById(t, b.parentId, true);
      if (parent) io?.to(rooms.ch(cid)).emit('message.updated', { message: { ...parent, saved: undefined } });
    }
    scheduleUnfurl(t.workspace.id, id, body);
    await afterPost(t, message, channel);
    await onMessagePosted(t, message, channel);
    queueNotify(t.workspace.id, id);
    return { message: (await withRefs(t, [await mine(t, message)]))[0] };
  });

  app.patch('/messages/:mid', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { msg, channel } = await loadMessage(t, mid);
    const b = parse(z.object({ body: z.string().trim().min(1).max(MAX_BODY), ...appMessageShape }), req.body);
    if (msg.deleted_at) throw notFound('Message not found');
    const appPlan = prepareAppMessage(t, b, msg);
    if (!canEditMessage(t.userId, { userId: msg.user_id, createdAt: msg.created_at }, t.settings))
      throw forbidden(msg.user_id === t.userId ? 'The edit window for this message has passed' : 'You can only edit your own messages');
    // harden (P0-12): same rules as posting — archived channels are read-only, and adding
    // @channel/@here follows the large-channel rule. DMs never broadcast.
    assertWritable(channel);
    if (!msg.broadcast) await checkBroadcast(t, channel, b.body);
    const broadcast = channel.kind !== 'dm' && channel.kind !== 'group_dm' && hasBroadcast(b.body);
    let { mentions, groupMentions } = await resolveMentions(t.workspace.id, b.body);
    if (t.role === 'guest') {
      const allowed = await allowedMentions(t.workspace.id, t.userId, mentions); // clients: as when posting
      if (allowed.rejected.length) {
        mentions = allowed.mentions;
        b.body = redactMentions(b.body, new Set(allowed.rejected));
      }
    }
    await tx(async (c) => {
      await recordEdit(c, msg, t.userId, b.body); // chan (P1-4): keep the previous version
      await q(`UPDATE messages SET body=$2, mentions=$3, broadcast=$4, group_mentions=$5, edited_at=now() WHERE id=$1`, [mid, b.body, mentions, broadcast, groupMentions], c);
    });
    await saveAppMessage(pool, appPlan, mid);
    const message = (await messageById(t, mid, true))!;
    emit()?.to(rooms.ch(msg.channel_id)).emit('message.updated', { message: { ...message, saved: undefined } });
    scheduleUnfurl(t.workspace.id, mid, b.body);
    await emitRefs(t, message);
    // chan: people the edit newly mentions are notified (only them, only for the mention).
    const added = newlyMentioned(msg.mentions ?? [], mentions);
    if (added.length) queueNotify(t.workspace.id, mid, { onlyMentioned: added });
    return { message: (await withRefs(t, [await mine(t, message)]))[0] };
  });

  app.delete('/messages/:mid', async (req, reply) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { msg, channel } = await loadMessage(t, mid);
    if (msg.deleted_at) throw notFound('Message not found');
    if (!canDeleteMessage(t.role, t.userId, { userId: msg.user_id }, t.settings)) throw forbidden();
    if (!isAdmin(t.role)) assertWritable(channel); // harden: admins can still remove content from archived channels
    // harden (P0-9): a thread root with replies becomes a placeholder; files go via storage_gc.
    const r = await removeMessage(msg);
    if (msg.user_id !== t.userId) {
      await audit(t.workspace.id, t.userId, 'message.deleted_by_admin', { type: 'message', id: mid }, { authorId: msg.user_id, channelId: msg.channel_id });
    }
    const io = emit();
    if (r.tombstoned) {
      const message = (await messageById(t, mid, true))!;
      io?.to(rooms.ch(msg.channel_id)).emit('message.updated', { message: { ...message, saved: undefined } });
    }
    for (const id of r.removedIds) {
      io?.to(rooms.ch(msg.channel_id)).emit('message.deleted', {
        workspaceId: t.workspace.id,
        channelId: msg.channel_id,
        messageId: id,
        parentId: id === mid ? msg.parent_id : null,
      });
    }
    if (r.parentId) {
      const parent = await messageById(t, r.parentId, true);
      if (parent) io?.to(rooms.ch(msg.channel_id)).emit('message.updated', { message: { ...parent, saved: undefined } });
    }
    reply.code(204);
  });

  app.get('/messages/:mid/thread', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { msg } = await loadMessage(t, mid);
    const rootId = msg.parent_id ?? msg.id;
    const root = await one(`SELECT * FROM messages WHERE id=$1`, [rootId]);
    const replies = await q(`SELECT * FROM messages m WHERE parent_id=$1 AND ${messageSeesSql('m', '$2', '$3')} ORDER BY created_at`, [rootId, t.workspace.id, t.userId]); // clients
    const [parent, ...rest] = await withRefs(t, await hydrateMessages([root, ...replies], t.userId));
    return { parent, replies: rest };
  });

  app.post('/messages/:mid/reactions', async (req) => {
    const t = req.tenant;
    requireFeature(t, 'reactions');
    const { mid } = req.params as { mid: string };
    const { msg, channel } = await loadMessage(t, mid);
    if (!channel.isMember) throw forbidden('Join the channel first');
    assertWritable(channel); // harden (P0-12)
    if (msg.deleted_at) throw notFound('Message not found');
    const { emoji } = parse(z.object({ emoji: z.string().min(1).max(32) }), req.body);
    const del = await q(`DELETE FROM reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3 RETURNING 1`, [mid, t.userId, emoji]);
    if (!del.length) {
      await q(`INSERT INTO reactions (message_id, user_id, workspace_id, emoji) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [
        mid,
        t.userId,
        t.workspace.id,
        emoji,
      ]);
    }
    const reactions = await reactionsFor(mid);
    emit()?.to(rooms.ch(msg.channel_id)).emit('reaction.updated', { workspaceId: t.workspace.id, channelId: msg.channel_id, messageId: mid, reactions });
    return { reactions };
  });

  // ---- pins
  async function pinChange(t: Tenant, mid: string, pin: boolean) {
    requireFeature(t, 'pins');
    const { msg, channel } = await loadMessage(t, mid);
    if (!channel.isMember || t.role === 'guest') throw forbidden();
    assertWritable(channel); // harden (P0-12)
    if (pin && msg.deleted_at) throw notFound('Message not found');
    if (pin) {
      await q(`INSERT INTO pins (message_id, channel_id, workspace_id, pinned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [
        mid,
        msg.channel_id,
        t.workspace.id,
        t.userId,
      ]);
    } else await q(`DELETE FROM pins WHERE message_id=$1`, [mid]);
    const message = (await messageById(t, mid, true))!;
    emit()?.to(rooms.ch(msg.channel_id)).emit('message.updated', { message: { ...message, saved: undefined } });
  }
  app.post('/messages/:mid/pin', async (req, reply) => {
    await pinChange(req.tenant, (req.params as any).mid, true);
    reply.code(204);
  });
  app.delete('/messages/:mid/pin', async (req, reply) => {
    await pinChange(req.tenant, (req.params as any).mid, false);
    reply.code(204);
  });
  app.get('/channels/:cid/pins', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    await loadChannel(t, cid);
    const rows = await q(
      `SELECT m.* FROM pins p JOIN messages m ON m.id=p.message_id WHERE p.channel_id=$1 AND ${messageSeesSql('m', '$2', '$3')} ORDER BY p.created_at DESC`, // clients
      [cid, t.workspace.id, t.userId],
    );
    return { messages: await hydrateMessages(rows, t.userId) };
  });

  // ---- saved for later
  app.post('/messages/:mid/save', async (req, reply) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    await loadMessage(t, mid);
    await q(`INSERT INTO saved_items (user_id, message_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [t.userId, mid, t.workspace.id]);
    reply.code(204);
  });
  app.delete('/messages/:mid/save', async (req, reply) => {
    const t = req.tenant;
    await q(`DELETE FROM saved_items WHERE user_id=$1 AND message_id=$2`, [t.userId, (req.params as any).mid]);
    reply.code(204);
  });
  app.get('/saved', async (req) => {
    const t = req.tenant;
    const pg = pageReq(req.query, 2); // scale (P1-2): ?limit=&cursor=; without limit the latest 200, as before
    if (pg.limit) return savedPage(t, pg);
    const rows = await q(
      `SELECT m.*, c.name AS channel_name FROM saved_items s
       JOIN messages m ON m.id=s.message_id JOIN channels c ON c.id=m.channel_id
       WHERE s.user_id=$2 AND s.workspace_id=$1 AND ${VISIBLE} AND ${messageSeesSql('m', '$1', '$2')} ORDER BY s.created_at DESC LIMIT 200`,
      [t.workspace.id, t.userId, t.role],
    );
    const msgs = await withRefs(t, await hydrateMessages(rows, t.userId)); // chan: shared quotes render
    return { items: msgs.map((m, i) => ({ message: m, channelName: rows[i].channel_name })) };
  });

  // ---- search: the legacy endpoint (still used by the /api/v1 search.messages method) is a thin shim
  // over the search engine behind /search/messages (scale, P1-3): trigram partial matches, sort, cursor.
  app.get('/search', async (req) => {
    const b = parse(
      z.object({
        q: z.string().trim().min(1).max(200),
        channelId: z.string().uuid().optional(),
        userId: z.string().uuid().optional(),
        sort: z.enum(['relevance', 'newest', 'oldest']).optional(),
      }),
      req.query,
    );
    await hit(`search:${req.tenant.userId}`, LIMITS.searchPerUser);
    const pg = pageReq(req.query, 3);
    const r = await searchMessagesFor(req.tenant, { q: b.q, channelId: b.channelId, userId: b.userId, sort: b.sort, limit: pg.limit ?? 50, cursor: pg.cursor });
    return { results: r.results, nextCursor: r.nextCursor };
  });

  /** "Activity": mentions of me + replies in threads I'm part of. */
  app.get('/activity', async (req) => {
    const t = req.tenant;
    const pg = pageReq(req.query, 2); // scale (P1-2): ?limit=&cursor=; without limit the latest 50, as before
    if (pg.limit) return activityPage(t, pg);
    const rows = await q(
      `SELECT m.*, c.name AS channel_name,
         CASE WHEN $2 = ANY(m.mentions) OR m.broadcast THEN 'mention' ELSE 'thread_reply' END AS activity_kind
       FROM messages m JOIN channels c ON c.id=m.channel_id
       JOIN channel_members cm ON cm.channel_id=c.id AND cm.user_id=$2
       WHERE m.workspace_id=$1 AND m.user_id <> $2 AND (
         $2 = ANY(m.mentions) OR m.broadcast OR
         (m.parent_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM messages p WHERE (p.id = m.parent_id AND p.user_id=$2)
              OR (p.parent_id = m.parent_id AND p.user_id=$2)))
       ) AND ${messageSeesSql('m', '$1', '$2')}
       ORDER BY m.created_at DESC LIMIT 50`,
      [t.workspace.id, t.userId],
    );
    const msgs = await withRefs(t, await hydrateMessages(rows, t.userId)); // chan: shared quotes render
    return { items: msgs.map((m, i) => ({ kind: rows[i].activity_kind, message: m, channelName: rows[i].channel_name })) };
  });

  // ---- files
  app.post('/files', async (req) => {
    const t = req.tenant;
    requireFeature(t, 'fileUploads');
    const maxMb = Math.min(t.settings.maxFileSizeMb, uploadCapMb()); // platform: install-wide cap
    // scale (P0-13): streamed to storage (never buffered), within the file limit and the workspace quota.
    return { attachment: toAttachment(await streamUpload(req, t, maxMb)) };
  });

  app.get('/files/:fid', async (req, reply) => {
    const t = req.tenant;
    const { fid } = req.params as { fid: string };
    const a = await one(`SELECT * FROM attachments WHERE id=$1 AND workspace_id=$2`, [fid, t.workspace.id]).catch(() => null);
    if (!a) throw notFound('File not found');
    if (a.message_id) await loadMessage(t, a.message_id);
    else if (a.uploader_id !== t.userId) throw notFound('File not found');
    // SVG/HTML could run script on our origin, so only known-safe types render inline (scale: sendStored).
    return sendStored(req, reply, { key: a.storage_key, mime: a.mime_type, filename: a.filename });
  });
}
