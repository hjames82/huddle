import type { FastifyInstance } from 'fastify';
import { messageVisible } from '../lib/clients/rules';
import { randomUUID } from 'node:crypto';
import {
  canPostInChannel,
  extractMentions,
  isValidSchedule,
  isValidTimeZone,
  parseWhen,
  safeTz,
  splitCommand,
  type Draft,
  type Ephemeral,
  type CommandResponse,
} from '@huddle/shared';
import { one, q } from '../db';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { hydrateMessages } from '../lib/serialize';
import { loadChannel, loadMessage, type Tenant } from '../lib/tenant';
import { callAs } from '../lib/internal';
import { loadMember, setAvailability, setStatus, userTimeZone } from '../lib/availability';
import { createReminder, listReminders, pushReminder, toReminder } from '../lib/reminders';
import { pushScheduled, sendScheduledNow, toScheduled } from '../lib/scheduled';
import { commandsFor, findCommand, toInfo } from '../commands/registry';
import '../commands/builtins';
import { emit, rooms } from '../realtime';
import { checkScheduledMeta, messageMetaShape, metaOf } from '../lib/actions';

const MAX_BODY = 40_000;
const Iso = z.string().datetime({ offset: true });
const Uuid = z.string().uuid();

const toDraft = (r: any): Draft => ({
  id: r.id,
  workspaceId: r.workspace_id,
  channelId: r.channel_id,
  parentId: r.parent_id,
  body: r.body,
  updatedAt: r.updated_at,
});

/** Channels the caller can currently see: a member of, or public (non-guests). */
const VISIBLE = `(EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2)
                  OR (c.kind='public' AND $3::text <> 'guest'))`;

/** Thread parent must be a top-level message in that channel. */
async function checkParent(t: Tenant, channelId: string, parentId: string | null | undefined) {
  if (!parentId) return;
  const p = await one(`SELECT parent_id, user_id FROM messages WHERE id=$1 AND channel_id=$2 AND workspace_id=$3`, [parentId, channelId, t.workspace.id]);
  if (!p || p.parent_id) throw notFound('Thread not found');
  if (t.role === 'guest' && !(await messageVisible(t.workspace.id, t.userId, p))) throw notFound('Thread not found'); // clients
}

function sendAtOk(iso: string) {
  const d = new Date(iso);
  if (d.getTime() < Date.now() - 60_000) throw badRequest('Pick a time in the future');
  if (d.getTime() > Date.now() + 366 * 86_400_000) throw badRequest('You can schedule up to a year ahead');
  return d;
}

export async function commandRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- drafts
  app.get('/drafts', async (req) => {
    const t = req.tenant;
    const rows = await q(
      `SELECT d.* FROM drafts d JOIN channels c ON c.id=d.channel_id
       WHERE d.workspace_id=$1 AND d.user_id=$2 AND ${VISIBLE} ORDER BY d.updated_at DESC LIMIT 200`,
      [t.workspace.id, t.userId, t.role],
    );
    return { drafts: rows.map(toDraft) };
  });

  app.put('/drafts', async (req) => {
    const t = req.tenant;
    const b = parse(z.object({ channelId: Uuid, parentId: Uuid.nullish(), body: z.string().max(MAX_BODY) }), req.body);
    await loadChannel(t, b.channelId);
    await checkParent(t, b.channelId, b.parentId);
    const parentId = b.parentId ?? null;
    let draft: Draft | null = null;
    if (b.body.trim()) {
      const row = await one(
        `INSERT INTO drafts (workspace_id, user_id, channel_id, parent_id, body) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (user_id, channel_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid))
         DO UPDATE SET body=EXCLUDED.body, updated_at=now() RETURNING *`,
        [t.workspace.id, t.userId, b.channelId, parentId, b.body],
      );
      draft = toDraft(row);
    } else {
      await q(`DELETE FROM drafts WHERE user_id=$1 AND channel_id=$2 AND parent_id IS NOT DISTINCT FROM $3`, [t.userId, b.channelId, parentId]);
    }
    emit()?.to(rooms.user(t.userId)).emit('draft.updated', { workspaceId: t.workspace.id, channelId: b.channelId, parentId, draft });
    return { draft };
  });

  app.delete('/drafts/:id', async (req, reply) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const row = await one(`DELETE FROM drafts WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING *`, [id, t.workspace.id, t.userId]);
    if (!row) throw notFound('Draft not found');
    emit()?.to(rooms.user(t.userId)).emit('draft.updated', { workspaceId: t.workspace.id, channelId: row.channel_id, parentId: row.parent_id, draft: null });
    reply.code(204);
  });

  /** Recently sent messages (for the "Sent" tab). */
  app.get('/sent', async (req) => {
    const t = req.tenant;
    const rows = await q(
      `SELECT m.*, c.name AS channel_name FROM messages m JOIN channels c ON c.id=m.channel_id
       WHERE m.workspace_id=$1 AND m.user_id=$2 AND ${VISIBLE} ORDER BY m.created_at DESC LIMIT 50`,
      [t.workspace.id, t.userId, t.role],
    );
    const msgs = await hydrateMessages(rows, t.userId);
    return { items: msgs.map((m, i) => ({ message: m, channelName: rows[i].channel_name })) };
  });

  // ---------------------------------------------------------------- scheduled messages
  app.get('/scheduled', async (req) => {
    const t = req.tenant;
    const rows = await q(
      `SELECT * FROM scheduled_messages WHERE workspace_id=$1 AND user_id=$2 AND status IN ('pending','sending','failed')
       ORDER BY send_at LIMIT 200`,
      [t.workspace.id, t.userId],
    );
    return { scheduled: rows.map(toScheduled) };
  });

  app.post('/scheduled', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({
        channelId: Uuid,
        parentId: Uuid.nullish(),
        body: z.string().max(MAX_BODY).default(''),
        attachmentIds: z.array(Uuid).max(10).default([]),
        sendAt: Iso,
        ...messageMetaShape, // actions: kept until delivery
      }),
      req.body,
    );
    const body = b.body.trim();
    if (!body && !b.attachmentIds.length) throw badRequest('Message is empty');
    const { channel } = await loadChannel(t, b.channelId);
    if (!channel.isMember && (channel.kind !== 'public' || t.role === 'guest')) throw forbidden('Join the channel first');
    if (!canPostInChannel(t.role, channel)) throw forbidden(channel.isArchived ? 'This channel is archived' : 'Only admins can post in this channel');
    await checkParent(t, b.channelId, b.parentId);
    if (b.attachmentIds.length) {
      const own = await q(`SELECT id FROM attachments WHERE id = ANY($1) AND workspace_id=$2 AND uploader_id=$3 AND message_id IS NULL`, [b.attachmentIds, t.workspace.id, t.userId]);
      if (own.length !== b.attachmentIds.length) throw badRequest('Some attachments are invalid');
    }
    const meta = await checkScheduledMeta(t, channel, metaOf(b), body);
    const row = await one(
      `INSERT INTO scheduled_messages (workspace_id, user_id, channel_id, parent_id, body, attachment_ids, send_at, meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [t.workspace.id, t.userId, b.channelId, b.parentId ?? null, body, b.attachmentIds, sendAtOk(b.sendAt), meta],
    );
    const scheduled = toScheduled(row);
    pushScheduled(t.userId, scheduled);
    return { scheduled };
  });

  app.patch('/scheduled/:id', async (req) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const b = parse(z.object({ body: z.string().trim().min(1).max(MAX_BODY), sendAt: Iso }).partial().strict(), req.body);
    const sendAt = b.sendAt ? sendAtOk(b.sendAt) : null;
    // Editing or rescheduling a failed message puts it back in the queue.
    const row = await one(
      `UPDATE scheduled_messages SET body=COALESCE($4, body), send_at=COALESCE($5, send_at), status='pending', error=NULL, updated_at=now()
       WHERE id=$1 AND workspace_id=$2 AND user_id=$3 AND status IN ('pending','failed') RETURNING *`,
      [id, t.workspace.id, t.userId, b.body ?? null, sendAt],
    ).catch(() => null);
    if (!row) throw notFound('Scheduled message not found (it may already have been sent)');
    const scheduled = toScheduled(row);
    pushScheduled(t.userId, scheduled);
    return { scheduled };
  });

  app.post('/scheduled/:id/send', async (req) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound('Scheduled message not found');
    const s = await sendScheduledNow(app, t.workspace.id, t.userId, id);
    if (!s) throw notFound('Scheduled message not found (it may already have been sent)');
    return { scheduled: s };
  });

  app.delete('/scheduled/:id', async (req, reply) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const row = await one(
      `DELETE FROM scheduled_messages WHERE id=$1 AND workspace_id=$2 AND user_id=$3 AND status IN ('pending','failed') RETURNING id`,
      [id, t.workspace.id, t.userId],
    ).catch(() => null);
    if (!row) throw notFound('Scheduled message not found (it may already have been sent)');
    emit()?.to(rooms.user(t.userId)).emit('scheduled.removed', { workspaceId: t.workspace.id, id });
    reply.code(204);
  });

  // ---------------------------------------------------------------- reminders
  app.get('/reminders', async (req) => ({ reminders: await listReminders(req.tenant.workspace.id, req.tenant.userId) }));

  app.post('/reminders', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({ text: z.string().trim().max(1000).optional(), messageId: Uuid.optional(), remindAt: Iso.optional(), when: z.string().max(200).optional() }),
      req.body,
    );
    let text = b.text ?? '';
    let channelId: string | null = null;
    if (b.messageId) {
      const { msg } = await loadMessage(t, b.messageId);
      channelId = msg.channel_id;
      if (!text) {
        const ids = extractMentions(msg.body);
        const names = new Map(
          (ids.length ? await q(`SELECT u.id, u.display_name FROM users u JOIN workspace_members wm ON wm.user_id=u.id AND wm.workspace_id=$2 WHERE u.id = ANY($1)`, [ids, t.workspace.id]) : []).map(
            (r) => [r.id, r.display_name],
          ),
        );
        const groups = new Map(
          (msg.group_mentions?.length ? await q(`SELECT id, handle FROM user_groups WHERE id = ANY($1) AND workspace_id=$2`, [msg.group_mentions, t.workspace.id]) : []).map(
            (r) => [r.id, r.handle],
          ),
        );
        const plain = String(msg.body)
          .replace(/<@&([0-9a-f-]{36})>/g, (_, id) => `@${groups.get(id) ?? 'group'}`)
          .replace(/<@([0-9a-f-]{36})>/g, (_, id) => `@${names.get(id) ?? 'someone'}`)
          .replace(/\*\*([^*]+)\*\*|`([^`]+)`/g, '$1$2')
          .replace(/\s+/g, ' ')
          .trim();
        text = plain ? `“${plain.length > 140 ? plain.slice(0, 140) + '…' : plain}”` : 'a message';
      }
    }
    if (!text) throw badRequest('What should we remind you about?');
    let at: Date;
    let recurrence = null;
    if (b.remindAt) at = sendAtOk(b.remindAt);
    else if (b.when) {
      const p = parseWhen(b.when, new Date(), safeTz(await userTimeZone(t.userId)));
      if (!p) throw badRequest("Couldn't understand that time — try “in 2 hours” or “tomorrow at 9am”");
      at = p.at;
      recurrence = p.recurrence;
    } else throw badRequest('Pick a time');
    const reminder = await createReminder(t.workspace.id, t.userId, { text, remindAt: at, recurrence, messageId: b.messageId ?? null, channelId });
    return { reminder };
  });

  /** Edit or snooze (a new time puts a fired reminder back in the queue). */
  app.patch('/reminders/:id', async (req) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const b = parse(z.object({ text: z.string().trim().min(1).max(1000), remindAt: Iso }).partial().strict(), req.body);
    const at = b.remindAt ? sendAtOk(b.remindAt) : null;
    const row = await one(
      `UPDATE reminders SET text=COALESCE($4,text), remind_at=COALESCE($5,remind_at),
         status=CASE WHEN $5::timestamptz IS NULL THEN status ELSE 'pending' END,
         completed_at=CASE WHEN $5::timestamptz IS NULL THEN completed_at ELSE NULL END, updated_at=now()
       WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING *`,
      [id, t.workspace.id, t.userId, b.text ?? null, at],
    ).catch(() => null);
    if (!row) throw notFound('Reminder not found');
    const reminder = toReminder(row);
    pushReminder(t.userId, reminder);
    return { reminder };
  });

  app.post('/reminders/:id/complete', async (req) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    // Recurring reminders keep going; completing just acknowledges this time.
    const row = await one(
      `UPDATE reminders SET status=CASE WHEN recurrence IS NULL THEN 'completed' ELSE status END, completed_at=now(), updated_at=now()
       WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING *`,
      [id, t.workspace.id, t.userId],
    ).catch(() => null);
    if (!row) throw notFound('Reminder not found');
    const reminder = toReminder(row);
    pushReminder(t.userId, reminder);
    return { reminder };
  });

  app.delete('/reminders/:id', async (req, reply) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const row = await one(`DELETE FROM reminders WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING id`, [id, t.workspace.id, t.userId]).catch(() => null);
    if (!row) throw notFound('Reminder not found');
    emit()?.to(rooms.user(t.userId)).emit('reminder.removed', { workspaceId: t.workspace.id, id });
    reply.code(204);
  });

  // ---------------------------------------------------------------- slash commands
  app.get('/commands', async (req) => ({ commands: (await commandsFor(req.tenant)).map(toInfo) }));

  app.post('/commands', async (req): Promise<CommandResponse> => {
    const t = req.tenant;
    const b = parse(z.object({ channelId: Uuid, parentId: Uuid.nullish(), text: z.string().trim().min(1).max(MAX_BODY) }), req.body);
    const { channel } = await loadChannel(t, b.channelId);
    await checkParent(t, b.channelId, b.parentId);
    const parentId = b.parentId ?? null;
    const reply = (text: string, gif?: Ephemeral['gif']): Ephemeral => {
      const e: Ephemeral = { id: randomUUID(), workspaceId: t.workspace.id, channelId: b.channelId, parentId, text, createdAt: new Date().toISOString(), ...(gif ? { gif } : {}) };
      emit()?.to(rooms.user(t.userId)).emit('command.ephemeral', { ephemeral: e });
      return e;
    };
    const cmd = splitCommand(b.text);
    if (!cmd) return { ok: false, ephemeral: reply('That isn’t a command. Type `/help` to see what you can do.') };
    const def = await findCommand(t, cmd.name);
    if (!def) return { ok: false, ephemeral: reply(`\`/${cmd.name}\` isn’t a command. Type \`/help\` to see what you can do.`) };
    const tz = safeTz(await userTimeZone(t.userId));
    const res = await def.handler({
      app,
      t,
      channel,
      parentId,
      name: cmd.name,
      args: cmd.args,
      tz,
      call: (method, path, body) => callAs(app, t.userId, method, `/w/${t.workspace.id}${path}`, body),
    });
    return {
      ok: res.ok !== false,
      ephemeral: res.reply ? reply(res.reply, res.gif) : undefined,
      messageId: res.messageId,
      left: res.left,
    };
  });

  // ---------------------------------------------------------------- availability & status
  app.patch('/me/availability', async (req) => {
    const t = req.tenant;
    const DndScheduleZ = z.object({
      days: z.array(z.number().int().min(0).max(6)).max(7),
      start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      tz: z.string().max(64),
    });
    const b = parse(
      z.object({ manualAway: z.boolean(), dndUntil: Iso.nullable(), dndSchedule: DndScheduleZ.nullable(), timezone: z.string().max(64) }).partial().strict(),
      req.body,
    );
    if (b.timezone !== undefined) {
      if (!isValidTimeZone(b.timezone)) throw badRequest('Unknown time zone');
      await q(`UPDATE users SET timezone=$2 WHERE id=$1`, [t.userId, b.timezone]);
    }
    if (b.dndSchedule && !isValidSchedule({ ...b.dndSchedule, days: [...new Set(b.dndSchedule.days)] })) throw badRequest('Invalid notification schedule');
    let dndUntil: Date | null | undefined = undefined;
    if (b.dndUntil !== undefined) {
      dndUntil = b.dndUntil ? new Date(b.dndUntil) : null;
      if (dndUntil && dndUntil.getTime() > Date.now() + 31 * 86_400_000) throw badRequest('You can pause notifications for up to 30 days');
      if (dndUntil && dndUntil.getTime() <= Date.now()) dndUntil = null;
    }
    if (b.manualAway === undefined && dndUntil === undefined && b.dndSchedule === undefined) {
      return { member: await loadMember(t.workspace.id, t.userId) };
    }
    const member = await setAvailability(t.workspace.id, t.userId, {
      manualAway: b.manualAway,
      dndUntil,
      dndSchedule: b.dndSchedule === undefined ? undefined : b.dndSchedule && { ...b.dndSchedule, days: [...new Set(b.dndSchedule.days)].sort() },
    });
    return { member };
  });

  app.put('/me/status', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({ statusEmoji: z.string().max(16), statusText: z.string().max(100), expiresAt: Iso.nullable().default(null) }).strict(),
      req.body,
    );
    const expires = b.expiresAt ? new Date(b.expiresAt) : null;
    if (expires && expires.getTime() <= Date.now()) throw badRequest('Pick a time in the future');
    return { member: await setStatus(t.workspace.id, t.userId, b.statusEmoji.trim(), b.statusText.trim(), expires) };
  });
}
