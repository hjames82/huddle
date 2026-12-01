import { broadcastKind, extractMentions, INBOX_PRIORITY } from '@huddle/shared';
import { messageSeesRowSql } from '../clients/scope';
import { one, q } from '../../db';
import { emit, rooms } from '../../realtime';
import { pushReminder, toReminder } from '../reminders';
import { emitThreadUpdates } from '../../routes/threads';
import type { Tenant } from '../tenant';
import { registerInboxProvider, type InboxEntry } from './providers';

/**
 * Built-in Today providers: unread DMs, @mentions (people, user groups, @here/@channel),
 * new replies in followed threads, and reminders that went off.
 */

const MAX = 200;
/** Mentions older than this are history, not "today". */
const MENTION_DAYS = 14;

/** Other members' names for a DM ("Grace Hopper", "Ada, Grace"), alias `c`, viewer $2. */
const DM_LABEL = `(SELECT string_agg(u.display_name, ', ' ORDER BY u.display_name)
   FROM channel_members x JOIN users u ON u.id = x.user_id WHERE x.channel_id = c.id AND x.user_id <> $2)`;

const placeLabel = (kind: string, name: string, dmLabel: string | null) =>
  kind === 'public' || kind === 'private' ? `#${name}` : dmLabel || 'Direct message';

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

// ---------------------------------------------------------------- DMs

async function listDms(t: Tenant, userId: string): Promise<InboxEntry[]> {
  const rows = await q(
    `SELECT c.id, c.kind, ${DM_LABEL} AS label, x.unread, l.id AS mid, l.user_id AS author, l.body, l.created_at
     FROM channel_members cm
     JOIN channels c ON c.id = cm.channel_id AND c.workspace_id = $1
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS unread FROM messages m
       WHERE m.channel_id = c.id AND (m.parent_id IS NULL OR m.also_in_channel) AND m.created_at > cm.last_read_at AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')}
     ) x
     CROSS JOIN LATERAL (
       SELECT m.id, m.user_id, m.body, m.created_at FROM messages m
       WHERE m.channel_id = c.id AND (m.parent_id IS NULL OR m.also_in_channel) AND m.created_at > cm.last_read_at AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')}
       ORDER BY m.created_at DESC LIMIT 1
     ) l
     WHERE cm.workspace_id = $1 AND cm.user_id = $2 AND c.kind IN ('dm','group_dm') AND NOT cm.muted AND NOT c.is_archived
       -- Brokenbot's DM is covered by the reminder kind.
       AND NOT EXISTS (SELECT 1 FROM channel_members b JOIN users u ON u.id = b.user_id WHERE b.channel_id = c.id AND u.is_bot)
     ORDER BY l.created_at DESC LIMIT ${MAX}`,
    [t.workspace.id, userId],
  );
  return rows.map((r) => ({
    refId: r.id,
    priority: r.kind === 'dm' ? INBOX_PRIORITY.direct : INBOX_PRIORITY.groupDm,
    activityAt: iso(r.created_at),
    title: r.label || 'Direct message',
    subtitle: r.unread > 1 ? `${r.unread} new messages` : r.kind === 'dm' ? 'Direct message' : 'Group message',
    preview: r.body,
    actorId: r.author,
    channelId: r.id,
    count: r.unread,
    reason: r.kind,
    target: { type: 'channel', channelId: r.id, messageId: null },
    previewMessageId: r.mid, // chan: lets a shared message's quote fill the preview
  }));
}

/** Undo data for a read-line move: where it was, and where Done put it (exact SQL text). */
type ReadMove = { channelId?: string; prev: string; at: string };

/** Tell your devices a channel's unread/mention counts after its read line moved. */
async function emitChannelCounts(t: Tenant, channelId: string) {
  const r = await one(
    `SELECT cm.last_read_at, c.kind,
       (SELECT count(*) FROM messages m WHERE m.channel_id=c.id AND (m.parent_id IS NULL OR m.also_in_channel)
          AND m.created_at > cm.last_read_at AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')})::int AS unread,
       (SELECT count(*) FROM messages m WHERE m.channel_id=c.id AND m.created_at > cm.last_read_at AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')}
          AND (c.kind IN ('dm','group_dm') OR $2 = ANY(m.mentions) OR m.broadcast))::int AS mentions
     FROM channel_members cm JOIN channels c ON c.id = cm.channel_id WHERE cm.channel_id=$1 AND cm.user_id=$2`,
    [channelId, t.userId],
  );
  if (!r) return;
  emit()?.to(rooms.user(t.userId)).emit('channel.unread', {
    workspaceId: t.workspace.id,
    channelId,
    lastReadAt: r.last_read_at,
    unreadCount: r.unread,
    mentionCount: r.mentions,
  });
}

/** Put read lines back where they were, unless they moved again since. */
async function undoReadMoves(t: Tenant, moves: ReadMove[]) {
  for (const m of moves) {
    if (!m.channelId) continue;
    const r = await one(
      `UPDATE channel_members SET last_read_at = $4::timestamptz
       WHERE workspace_id=$1 AND user_id=$2 AND channel_id=$3 AND last_read_at = $5::timestamptz RETURNING 1`,
      [t.workspace.id, t.userId, m.channelId, m.prev, m.at],
    );
    if (r) await emitChannelCounts(t, m.channelId);
  }
}

async function markChannelsRead(t: Tenant, channelIds: string[]): Promise<Record<string, ReadMove>> {
  if (!channelIds.length) return {};
  const rows = await q<{ channel_id: string; last_read_at: string; prev: string; at: string }>(
    `UPDATE channel_members cm SET last_read_at = now()
     FROM channel_members old
     WHERE old.channel_id = cm.channel_id AND old.user_id = cm.user_id
       AND cm.workspace_id = $1 AND cm.user_id = $2 AND cm.channel_id = ANY($3)
     RETURNING cm.channel_id, cm.last_read_at, old.last_read_at::text AS prev, cm.last_read_at::text AS at`,
    [t.workspace.id, t.userId, channelIds],
  );
  for (const r of rows) emit()?.to(rooms.user(t.userId)).emit('channel.read', { workspaceId: t.workspace.id, channelId: r.channel_id, lastReadAt: r.last_read_at });
  return Object.fromEntries(rows.map((r) => [r.channel_id, { channelId: r.channel_id, prev: r.prev, at: r.at }]));
}

// ---------------------------------------------------------------- mentions

async function listMentions(t: Tenant, userId: string): Promise<InboxEntry[]> {
  // Top-level messages (and replies also sent to the channel) in channels you're in, unread.
  // Mentions inside threads make you follow the thread, so they show up as thread items instead.
  const rows = await q(
    `SELECT m.id, m.channel_id, m.user_id, m.body, m.created_at, m.broadcast, $2 = ANY(m.mentions) AS in_mentions,
       c.kind, c.name, ${DM_LABEL} AS label, cm.muted,
       (SELECT g.handle FROM user_groups g JOIN user_group_members gm ON gm.group_id = g.id AND gm.user_id = $2
         WHERE g.workspace_id = $1 AND g.id = ANY(m.group_mentions) ORDER BY g.handle LIMIT 1) AS group_handle
     FROM channel_members cm
     JOIN channels c ON c.id = cm.channel_id AND c.workspace_id = $1 AND c.kind IN ('public','private') AND NOT c.is_archived
     JOIN messages m ON m.channel_id = c.id AND (m.parent_id IS NULL OR m.also_in_channel)
     WHERE cm.workspace_id = $1 AND cm.user_id = $2
       AND m.created_at > cm.last_read_at AND m.created_at > now() - interval '${MENTION_DAYS} days' AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')}
       AND ($2 = ANY(m.mentions) OR (m.broadcast AND NOT cm.muted))
     ORDER BY m.created_at DESC LIMIT ${MAX}`,
    [t.workspace.id, userId],
  );
  return rows.map((r) => {
    const place = placeLabel(r.kind, r.name, r.label);
    const direct = extractMentions(r.body).includes(userId);
    const group = !direct && r.in_mentions;
    const bc = !direct && !group ? (broadcastKind(r.body) ?? 'channel') : null;
    const reason = direct ? 'direct' : group ? 'group' : bc!;
    const subtitle = direct
      ? `Mentioned you in ${place}`
      : group
        ? `Mentioned ${r.group_handle ? `@${r.group_handle}` : 'your group'} in ${place}`
        : `@${bc} in ${place}`;
    return {
      refId: r.id,
      priority: direct ? INBOX_PRIORITY.direct : group ? INBOX_PRIORITY.group : INBOX_PRIORITY.broadcast,
      activityAt: iso(r.created_at),
      title: place,
      subtitle,
      preview: r.body,
      actorId: r.user_id,
      channelId: r.channel_id,
      count: 1,
      reason,
      target: { type: 'channel', channelId: r.channel_id, messageId: r.id },
    } satisfies InboxEntry;
  });
}

/**
 * Done on a mention: move the channel's read line past it — and past later mentions you've also
 * marked Done — but never past a mention you haven't dealt with yet. (Runs after the Done state
 * is stored, so this batch counts as done.)
 */
async function mentionsDone(t: Tenant, messageIds: string[]): Promise<Record<string, ReadMove>> {
  const undo: Record<string, ReadMove> = {};
  if (!messageIds.length) return undo;
  const channels = await q<{ channel_id: string }>(
    `SELECT DISTINCT m.channel_id FROM messages m WHERE m.workspace_id = $1 AND m.id = ANY($2)`,
    [t.workspace.id, messageIds],
  );
  for (const ch of channels) {
    const pending = await q<{ id: string; done: boolean }>(
      `SELECT m.id, (s.done_at IS NOT NULL) AS done
       FROM messages m JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = $2
       LEFT JOIN inbox_state s ON s.workspace_id = $3 AND s.user_id = $2 AND s.item_key = 'mention:' || m.id::text
       WHERE m.channel_id = $1 AND m.created_at > cm.last_read_at AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')}
         AND (m.parent_id IS NULL OR m.also_in_channel) AND ($2 = ANY(m.mentions) OR m.broadcast)
       ORDER BY m.created_at`,
      [ch.channel_id, t.userId, t.workspace.id],
    );
    let upTo: string | null = null; // message id (its exact timestamp stays in SQL: µs precision)
    for (const p of pending) {
      if (!p.done) break;
      upTo = p.id;
    }
    if (!upTo) continue;
    const r = await one<{ prev: string; at: string }>(
      `UPDATE channel_members cm SET last_read_at = GREATEST(cm.last_read_at, (SELECT created_at FROM messages WHERE id = $3))
       FROM channel_members old
       WHERE old.channel_id = cm.channel_id AND old.user_id = cm.user_id AND cm.channel_id = $1 AND cm.user_id = $2
       RETURNING old.last_read_at::text AS prev, cm.last_read_at::text AS at`,
      [ch.channel_id, t.userId, upTo],
    );
    if (!r) continue;
    for (const id of messageIds) undo[id] = { channelId: ch.channel_id, prev: r.prev, at: r.at };
    await emitChannelCounts(t, ch.channel_id);
  }
  // Only keep entries whose message is in the channel we moved.
  const inChannel = await q<{ id: string; channel_id: string }>(`SELECT id, channel_id FROM messages WHERE id = ANY($1)`, [Object.keys(undo)]);
  const where = new Map(inChannel.map((m) => [m.id, m.channel_id]));
  for (const id of Object.keys(undo)) if (where.get(id) !== undo[id].channelId) delete undo[id];
  return undo;
}

// ---------------------------------------------------------------- threads

async function listThreads(t: Tenant, userId: string): Promise<InboxEntry[]> {
  if (!t.settings.features.threads) return [];
  const rows = await q(
    `SELECT r.id, r.channel_id, r.body AS root_body, c.kind, c.name, ${DM_LABEL} AS label, x.unread, x.mentions_me,
       l.id AS mid, l.user_id AS author, l.body, l.created_at
     FROM thread_follows f
     JOIN messages r ON r.id = f.thread_id AND r.workspace_id = $1
     JOIN channels c ON c.id = r.channel_id AND NOT c.is_archived
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS unread, bool_or($2 = ANY(m.mentions)) AS mentions_me FROM messages m
       WHERE m.parent_id = f.thread_id AND m.created_at > f.last_read_at AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')}
     ) x
     CROSS JOIN LATERAL (
       SELECT m.id, m.user_id, m.body, m.created_at FROM messages m
       WHERE m.parent_id = f.thread_id AND m.created_at > f.last_read_at AND m.user_id <> $2 AND ${messageSeesRowSql('m', '$2')}
       ORDER BY m.created_at DESC LIMIT 1
     ) l
     WHERE f.workspace_id = $1 AND f.user_id = $2 AND f.following
       AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $2)
            OR (c.kind = 'public' AND $3::text <> 'guest'))
     ORDER BY l.created_at DESC LIMIT ${MAX}`,
    [t.workspace.id, userId, t.role],
  );
  return rows.map((r) => {
    const place = placeLabel(r.kind, r.name, r.label);
    const n = r.unread as number;
    return {
      refId: r.id,
      priority: r.mentions_me ? INBOX_PRIORITY.threadMention : INBOX_PRIORITY.thread,
      activityAt: iso(r.created_at),
      title: place,
      subtitle: r.mentions_me ? `Mentioned you in a thread in ${place}` : n > 1 ? `${n} new replies in a thread in ${place}` : `Replied in a thread in ${place}`,
      preview: r.body,
      actorId: r.author,
      channelId: r.channel_id,
      count: n,
      reason: r.mentions_me ? 'mention' : 'reply',
      target: { type: 'thread', channelId: r.channel_id, threadId: r.id, messageId: r.mid },
    } satisfies InboxEntry;
  });
}

async function threadsDone(t: Tenant, threadIds: string[]): Promise<Record<string, ReadMove>> {
  if (!threadIds.length) return {};
  const rows = await q<{ thread_id: string; channel_id: string; prev: string; at: string }>(
    `UPDATE thread_follows f SET last_read_at = now(), updated_at = now()
     FROM messages r, thread_follows old
     WHERE r.id = f.thread_id AND old.thread_id = f.thread_id AND old.user_id = f.user_id
       AND f.workspace_id = $1 AND f.user_id = $2 AND f.thread_id = ANY($3)
     RETURNING f.thread_id, r.channel_id, old.last_read_at::text AS prev, f.last_read_at::text AS at`,
    [t.workspace.id, t.userId, threadIds],
  );
  for (const r of rows) await emitThreadUpdates(t.workspace.id, r.thread_id, r.channel_id, [t.userId]);
  return Object.fromEntries(rows.map((r) => [r.thread_id, { prev: r.prev, at: r.at }]));
}

async function threadsUndo(t: Tenant, items: { refId: string; data: unknown }[]) {
  for (const { refId, data } of items) {
    const m = data as ReadMove | null;
    if (!m?.prev) continue;
    const r = await one<{ channel_id: string }>(
      `UPDATE thread_follows f SET last_read_at = $4::timestamptz, updated_at = now() FROM messages r
       WHERE r.id = f.thread_id AND f.workspace_id=$1 AND f.user_id=$2 AND f.thread_id=$3 AND f.last_read_at = $5::timestamptz
       RETURNING r.channel_id`,
      [t.workspace.id, t.userId, refId, m.prev, m.at],
    );
    if (r) await emitThreadUpdates(t.workspace.id, refId, r.channel_id, [t.userId]);
  }
}

// ---------------------------------------------------------------- reminders

async function listReminders(t: Tenant, userId: string): Promise<InboxEntry[]> {
  // One-off reminders that went off and weren't completed, and recurring ones that went off in
  // the last day and haven't been acknowledged since.
  const rows = await q(
    `SELECT r.*, c.name AS channel_name, c.kind AS channel_kind
     FROM reminders r LEFT JOIN channels c ON c.id = r.channel_id
     WHERE r.workspace_id = $1 AND r.user_id = $2 AND r.fired_at IS NOT NULL
       AND (r.status = 'fired'
            OR (r.status = 'pending' AND r.recurrence IS NOT NULL AND r.fired_at > now() - interval '1 day'
                AND (r.completed_at IS NULL OR r.completed_at < r.fired_at)))
     ORDER BY r.fired_at DESC LIMIT ${MAX}`,
    [t.workspace.id, userId],
  );
  return rows.map((r) => {
    const about = r.message_id && r.channel_id;
    return {
      refId: r.id,
      priority: INBOX_PRIORITY.reminder,
      activityAt: iso(r.fired_at),
      title: 'Reminder',
      subtitle: about
        ? r.channel_kind === 'public' || r.channel_kind === 'private'
          ? `About a message in #${r.channel_name}`
          : 'About a message in a direct conversation'
        : 'From Brokenbot',
      preview: r.text,
      actorId: null,
      channelId: r.channel_id ?? null,
      count: 1,
      reason: r.recurrence ? 'recurring' : 'once',
      target: about ? { type: 'channel', channelId: r.channel_id, messageId: r.message_id } : { type: 'reminders' },
    } satisfies InboxEntry;
  });
}

/** Done on a reminder completes it, like "Mark as complete" (recurring ones keep going). */
async function remindersDone(t: Tenant, ids: string[]): Promise<Record<string, unknown>> {
  if (!ids.length) return {};
  const rows = await q(
    `UPDATE reminders r SET status = CASE WHEN r.recurrence IS NULL THEN 'completed' ELSE r.status END, completed_at = now(), updated_at = now()
     FROM reminders old
     WHERE old.id = r.id AND r.workspace_id = $1 AND r.user_id = $2 AND r.id = ANY($3)
     RETURNING r.*, old.status AS prev_status, old.completed_at::text AS prev_completed, r.completed_at::text AS at`,
    [t.workspace.id, t.userId, ids],
  );
  for (const r of rows) pushReminder(t.userId, toReminder(r));
  // Brokenbot's "⏰ Reminder" message counts as read once the reminder is dealt with.
  const botMsgs = rows.map((r) => r.bot_message_id).filter(Boolean);
  if (botMsgs.length) {
    const moved = await q<{ channel_id: string }>(
      `UPDATE channel_members cm SET last_read_at = GREATEST(cm.last_read_at, m.created_at)
       FROM messages m WHERE m.id = ANY($3) AND m.workspace_id = $1 AND cm.channel_id = m.channel_id AND cm.user_id = $2
         AND cm.last_read_at < m.created_at
       RETURNING cm.channel_id`,
      [t.workspace.id, t.userId, botMsgs],
    );
    for (const c of new Set(moved.map((m) => m.channel_id))) await emitChannelCounts(t, c);
  }
  return Object.fromEntries(rows.map((r) => [r.id, { status: r.prev_status, completedAt: r.prev_completed, at: r.at }]));
}

async function remindersUndo(t: Tenant, items: { refId: string; data: unknown }[]) {
  for (const { refId, data } of items) {
    const d = data as { status: string; completedAt: string | null; at: string } | null;
    if (!d?.status) continue;
    const row = await one(
      `UPDATE reminders SET status = $4, completed_at = $5::timestamptz, updated_at = now()
       WHERE workspace_id=$1 AND user_id=$2 AND id=$3 AND completed_at = $6::timestamptz RETURNING *`,
      [t.workspace.id, t.userId, refId, d.status, d.completedAt, d.at],
    );
    if (row) pushReminder(t.userId, toReminder(row));
  }
}

// ---------------------------------------------------------------- registration

let registered = false;
export function registerBuiltinInboxProviders() {
  if (registered) return;
  registered = true;
  const undoReads = (t: Tenant, items: { data: unknown }[]) => undoReadMoves(t, items.map((i) => i.data as ReadMove).filter(Boolean));
  registerInboxProvider({ kind: 'dm', list: listDms, done: markChannelsRead, undo: undoReads });
  registerInboxProvider({ kind: 'mention', list: listMentions, done: mentionsDone, undo: undoReads });
  registerInboxProvider({ kind: 'thread', list: listThreads, done: threadsDone, undo: threadsUndo });
  registerInboxProvider({ kind: 'reminder', list: listReminders, done: remindersDone, undo: remindersUndo });
}
