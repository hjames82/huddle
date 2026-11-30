import { hiddenFor, redactMentions, whoSees } from '../clients/scope';
import {
  broadcastKind,
  emojiByName,
  extractMentions,
  isDndActive,
  messageToPlain,
  notificationPath,
  type NotificationPayload,
  type NotificationPrefs,
} from '@huddle/shared';
import { one, q } from '../../db';
import { emit, onlineIn, rooms } from '../../realtime';
import { decide, EMAIL_REASONS, type Decision, type MessageFacts, type RecipientFacts } from './decide';
import { fallbackPrefs, toPrefs, badgeCount } from './prefs';
import { hasForegroundMobile, hasOpenWebTab, isViewing, userClients } from './presence';
import { mobileDevices, sendMobilePush } from './mobile';
import { sendWebPush } from './webpush';

// ---------------------------------------------------------------- queue

const pending = new Set<Promise<unknown>>();

/**
 * Work out and deliver notifications for a new message, in the background (the poster's
 * request doesn't wait for push services). Safe to call for any message, bots' included.
 */
export function queueNotify(workspaceId: string, messageId: string, opts: NotifyOpts = {}) {
  const p = notifyMessage(workspaceId, messageId, opts)
    .catch((e) => console.error('notify failed', e))
    .finally(() => pending.delete(p));
  pending.add(p);
}

/** Wait for queued notifications (tests, graceful shutdown). */
export async function flushNotifications() {
  while (pending.size) await Promise.all([...pending]);
}

// ---------------------------------------------------------------- facts

const LEVELS = ['all', 'mentions', 'none'];

/** Plain text of a message body, with people's names and group handles instead of tokens. */
async function plainBody(workspaceId: string, body: string): Promise<string> {
  const ids = extractMentions(body);
  const names = new Map<string, string>();
  if (ids.length) {
    for (const r of await q(`SELECT u.id, u.display_name FROM users u JOIN workspace_members wm ON wm.user_id=u.id AND wm.workspace_id=$1 WHERE u.id = ANY($2)`, [workspaceId, ids]))
      names.set(r.id, r.display_name);
  }
  const groups = new Map<string, string>();
  if (body.includes('<@&')) {
    for (const r of await q(`SELECT id, handle FROM user_groups WHERE workspace_id=$1`, [workspaceId])) groups.set(r.id, r.handle);
  }
  const channels = new Map<string, string>();
  if (body.includes('<#')) {
    for (const r of await q(`SELECT id, name FROM channels WHERE workspace_id=$1 AND kind='public'`, [workspaceId])) channels.set(r.id, r.name);
  }
  return messageToPlain(body, {
    userName: (id) => names.get(id) ?? 'someone',
    groupName: (id) => groups.get(id),
    channelName: (id) => channels.get(id) ?? 'private-channel',
    emoji: emojiByName,
  });
}

export interface Recipient extends RecipientFacts {
  displayName: string;
}

async function loadRecipients(workspaceId: string, channelId: string, parentId: string | null, settingsLevel: string | undefined): Promise<Recipient[]> {
  const online = new Set(onlineIn(workspaceId));
  const rows = await q(
    `SELECT cm.user_id, cm.notify, cm.muted, u.is_bot, u.display_name, wm.deactivated_at, wm.manual_away, wm.dnd_until, wm.dnd_schedule,
       np.workspace_id IS NOT NULL AS has_prefs, np.level, np.thread_replies, np.keywords, np.sounds, np.mobile_push, np.web_push, np.email_frequency,
       COALESCE(tf.following, false) AS follows
     FROM channel_members cm
     JOIN users u ON u.id = cm.user_id
     JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
     LEFT JOIN notification_prefs np ON np.workspace_id = cm.workspace_id AND np.user_id = cm.user_id
     LEFT JOIN thread_follows tf ON tf.thread_id = $3 AND tf.user_id = cm.user_id
     WHERE cm.channel_id = $1 AND cm.workspace_id = $2`,
    [channelId, workspaceId, parentId],
  );
  const now = new Date();
  return rows.map((r) => ({
    userId: r.user_id,
    displayName: r.display_name,
    isMember: true,
    deactivated: !!r.deactivated_at,
    isBot: !!r.is_bot,
    channelNotify: r.notify,
    muted: !!r.muted,
    prefs: r.has_prefs ? toPrefs(r) : fallbackPrefs(LEVELS.includes(settingsLevel ?? '') ? (settingsLevel as any) : undefined),
    followsThread: !!r.follows,
    activeNow: online.has(r.user_id) && !r.manual_away,
    dnd: isDndActive({ dndUntil: r.dnd_until, dndSchedule: r.dnd_schedule }, now),
  }));
}

// ---------------------------------------------------------------- delivery

function titleFor(author: string, channel: { kind: string; name: string }, isReply: boolean) {
  if (channel.kind === 'dm') return isReply ? `${author} replied in a thread` : author;
  if (channel.kind === 'group_dm') return `${author} in a group message`;
  return `${author} ${isReply ? 'replied in' : 'in'} #${channel.name}`;
}

/** Deliver one notification to a person's devices, honouring where they're looking right now. */
export async function deliver(
  userId: string,
  payload: NotificationPayload,
  prefs: NotificationPrefs,
  opts: { force?: boolean } = {},
): Promise<{ inApp: boolean; mobile: number; web: number }> {
  const clients = await userClients(userId);
  // Looking at that conversation on any device: nothing to tell them.
  if (!opts.force && isViewing(clients, payload.channelId)) return { inApp: false, mobile: 0, web: 0 };
  const io = emit();
  // Only to sockets subscribed to this workspace, i.e. sessions its access policy (auth) allows.
  io?.to(rooms.member(payload.workspaceId, userId)).emit('notification', payload);
  let mobile = 0;
  let web = 0;
  // Phones only get a push while the app isn't open in the foreground (it shows its own banner then).
  if (prefs.mobilePush && (opts.force || !hasForegroundMobile(clients))) {
    const devices = await mobileDevices(userId);
    if (devices.length) {
      const badge = await badgeCount(userId);
      mobile = await sendMobilePush(devices, {
        title: payload.title,
        body: payload.body,
        sound: payload.sound ? 'default' : null,
        badge,
        channelId: 'messages',
        priority: 'high',
        threadId: payload.channelId,
        data: {
          url: `huddle:/${payload.path}`,
          workspaceId: payload.workspaceId,
          channelId: payload.channelId,
          messageId: payload.messageId,
          parentId: payload.parentId,
          id: payload.id,
        },
      });
    }
  }
  // Browsers get a push only when no Huddle tab is open (an open tab shows the in-tab notification).
  if (prefs.webPush && (opts.force || !hasOpenWebTab(clients))) web = await sendWebPush(userId, payload);
  return { inApp: !!io, mobile, web };
}

export interface NotifyOpts {
  /** chan: an edit added mentions — only these people, and only for a mention (not "all new messages"). */
  onlyMentioned?: string[];
}

/** Decide and deliver notifications for one message. Returns each member's decision (for tests). */
export async function notifyMessage(workspaceId: string, messageId: string, opts: NotifyOpts = {}): Promise<Map<string, Decision>> {
  const decisions = new Map<string, Decision>();
  const m = await one(
    `SELECT m.*, c.kind AS channel_kind, c.name AS channel_name, w.name AS workspace_name, w.settings->>'defaultNotifyLevel' AS default_level,
       au.display_name AS author_name, au.is_bot AS author_is_bot
     FROM messages m JOIN channels c ON c.id = m.channel_id JOIN workspaces w ON w.id = m.workspace_id JOIN users au ON au.id = m.user_id
     WHERE m.id = $1 AND m.workspace_id = $2`,
    [messageId, workspaceId],
  );
  if (!m) return decisions;
  const text = await plainBody(workspaceId, m.body);
  const facts: MessageFacts = {
    authorId: m.user_id,
    channelKind: m.channel_kind,
    parentId: m.parent_id,
    alsoInChannel: !!m.also_in_channel,
    mentions: m.mentions ?? [],
    directMentions: extractMentions(m.body),
    broadcast: m.broadcast ? broadcastKind(m.body) : null,
    text,
  };
  const only = opts.onlyMentioned ? new Set(opts.onlyMentioned) : null;
  if (only && !only.size) return decisions;
  // clients: nobody hears about a message they may not see (author, or thread root author).
  const seers = await whoSees(workspaceId, m, await q<{ user_id: string }>(`SELECT user_id FROM channel_members WHERE channel_id=$1`, [m.channel_id]).then((r) => r.map((x) => x.user_id)));
  const recipients = (await loadRecipients(workspaceId, m.channel_id, m.parent_id, m.default_level)).filter((r) => (!only || only.has(r.userId)) && seers.has(r.userId));
  const attachments = text.trim() ? 0 : Number((await one(`SELECT count(*) AS n FROM attachments WHERE message_id=$1`, [messageId]))?.n ?? 0);
  const preview = (text.trim() || (attachments ? `Sent ${attachments === 1 ? 'a file' : `${attachments} files`}` : m.shared_message_id ? 'Shared a message' : '')).slice(0, 240);

  // clients: a reader who may not see someone mentioned gets "a guest" instead of the name.
  const previewFor = async (uid: string): Promise<string | null> => {
    if (!extractMentions(m.body).length) return null;
    const hidden = await hiddenFor(workspaceId, uid);
    if (!hidden.size) return null;
    const t2 = await plainBody(workspaceId, redactMentions(m.body, hidden));
    return (t2.trim() || preview).slice(0, 240);
  };
  const events: { userId: string; reason: string }[] = [];
  const sends: Promise<unknown>[] = [];
  for (const r of recipients) {
    let d = decide(facts, r);
    // chan: an edit only notifies the newly mentioned, and only because they were mentioned.
    if (only && ((d.notify && d.reason !== 'mention' && d.reason !== 'group') || (!d.notify && d.wouldBe !== 'mention' && d.wouldBe !== 'group')))
      d = { notify: false, skip: 'no_trigger' };
    decisions.set(r.userId, d);
    const reason = d.notify ? d.reason : d.wouldBe;
    // Missed-activity emails summarize what you were (or, during DND, would have been) notified about.
    if (reason && (d.notify || d.skip === 'dnd') && EMAIL_REASONS.includes(reason) && r.prefs.email !== 'off') events.push({ userId: r.userId, reason });
    if (!d.notify) continue;
    const payload: NotificationPayload = {
      id: messageId,
      workspaceId,
      workspaceName: m.workspace_name,
      channelId: m.channel_id,
      messageId,
      parentId: m.parent_id,
      reason: d.reason,
      title: titleFor(m.author_name, { kind: m.channel_kind, name: m.channel_name }, !!m.parent_id),
      body: (await previewFor(r.userId)) ?? preview,
      path: notificationPath(workspaceId, m.channel_id, messageId),
      sound: r.prefs.sounds,
    };
    sends.push(deliver(r.userId, payload, r.prefs).catch((e) => console.error('notification delivery failed', e)));
  }
  if (events.length) {
    await q(
      `INSERT INTO notify_events (workspace_id, user_id, message_id, channel_id, reason)
       SELECT $1, u, $2, $3, r FROM unnest($4::uuid[], $5::text[]) AS x(u, r) ON CONFLICT DO NOTHING`,
      [workspaceId, messageId, m.channel_id, events.map((e) => e.userId), events.map((e) => e.reason)],
    );
  }
  await Promise.all(sends);
  return decisions;
}
