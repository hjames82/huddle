import {
  mergeUiPrefs,
  DELETED_USER_ID,
  DEFAULT_WORKSPACE_SETTINGS,
  mergeSettings,
  retentionFromDb,
  type Attachment,
  type Channel,
  type Member,
  type Message,
  type Reaction,
  type User,
  type Workspace,
} from '@huddle/shared';
import { q, type Queryable } from '../db';
import { previewsFor } from './previews';
import { attachActionMeta } from './actions/meta';
import { attachAppMeta } from './apps/messages';
import { attachPolls } from './collab/polls';
import { redactMessages } from './clients/scope';

export const toUser = (r: any): User => ({
  uiPrefs: mergeUiPrefs(r.ui_prefs),
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  avatarUrl: r.avatar_url,
  createdAt: r.created_at,
  pronouns: r.pronouns ?? '',
  phone: r.phone ?? '',
  timezone: r.timezone ?? null,
  autoplayGifs: r.gif_autoplay ?? true,
  ...(r.is_platform_admin ? { isPlatformAdmin: true } : {}), // platform
});

export const toWorkspace = (r: any): Workspace => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  iconUrl: r.icon_url,
  settings: mergeSettings(DEFAULT_WORKSPACE_SETTINGS, r.settings),
  createdAt: r.created_at,
  ...(r.suspended_at ? { suspended: true } : {}), // platform
});

export const MEMBER_SELECT = `
  SELECT wm.*, u.email, u.display_name, u.avatar_url, u.is_bot, u.pronouns, u.phone, u.timezone
  FROM workspace_members wm JOIN users u ON u.id = wm.user_id`;

export const toMember = (r: any): Member => ({
  userId: r.user_id,
  workspaceId: r.workspace_id,
  email: r.email,
  displayName: r.display_name,
  avatarUrl: r.avatar_url,
  role: r.role,
  title: r.title,
  statusText: r.status_text,
  statusEmoji: r.status_emoji,
  deactivated: !!r.deactivated_at,
  joinedAt: r.joined_at,
  // commands: availability
  isBot: !!r.is_bot,
  manualAway: !!r.manual_away,
  dndUntil: r.dnd_until ?? null,
  dndSchedule: r.dnd_schedule ?? null,
  statusExpiresAt: r.status_expires_at ?? null,
  pronouns: r.pronouns ?? '',
  phone: r.phone ?? '',
  timezone: r.timezone ?? null,
  // control
  guestExpiresAt: r.guest_expires_at ?? null,
  ...(r.role === 'guest' ? { guestKind: r.guest_kind ?? 'multi' } : {}), // chan
  ...(r.role === 'guest' && r.is_client ? { isClient: true, clientCompany: r.client_company ?? '' } : {}), // clients
});

export const toChannel = (r: any): Channel => {
  const c: Channel = {
    id: r.id,
    workspaceId: r.workspace_id,
    name: r.name,
    topic: r.topic,
    description: r.description,
    kind: r.kind,
    isArchived: r.is_archived,
    isDefault: r.is_default,
    postingPolicy: r.posting_policy,
    createdBy: r.created_by,
    createdAt: r.created_at,
    iconEmoji: r.icon_emoji ?? null,
    iconColor: r.icon_color ?? null,
  };
  if (r.member_ids) c.memberIds = r.member_ids;
  if (r.member_count !== undefined) c.memberCount = Number(r.member_count);
  if (r.is_member !== undefined) c.isMember = r.is_member;
  if (r.last_read_at !== undefined) c.lastReadAt = r.last_read_at;
  if (r.unread_count !== undefined) c.unreadCount = Number(r.unread_count ?? 0);
  if (r.mention_count !== undefined) c.mentionCount = Number(r.mention_count ?? 0);
  if (r.notify !== undefined && r.notify !== null) c.notify = r.notify;
  if (r.muted !== undefined && r.muted !== null) c.muted = r.muted;
  if (r.retention_days !== undefined) c.retentionDays = retentionFromDb(r.retention_days); // control
  if (r.manager_ids !== undefined && (r.kind === 'public' || r.kind === 'private')) c.managerIds = r.manager_ids ?? []; // chan
  if (r.client_channel) c.clientChannel = true; // clients
  return c;
};

export const toAttachment = (r: any): Attachment => ({
  id: r.id,
  filename: r.filename,
  mimeType: r.mime_type,
  size: r.size,
  url: `/api/w/${r.workspace_id}/files/${r.id}`,
});

/**
 * Load reactions/attachments/pins/saved for a batch of message rows in 4 queries.
 * clients: the result is the viewer's view (people a client may not see are redacted) unless
 * `opts.raw` — for channel broadcasts, which are filtered per recipient in realtime.ts.
 */
export async function hydrateMessages(rows: any[], viewerId: string, db?: Queryable, opts: { raw?: boolean } = {}): Promise<Message[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const threaded = rows.filter((r) => r.reply_count > 0).map((r) => r.id);
  const [reacts, atts, pins, saved, previews, repliers] = await Promise.all([
    q(
      `SELECT message_id, emoji, array_agg(user_id ORDER BY created_at) AS user_ids, min(created_at) AS first
       FROM reactions WHERE message_id = ANY($1) GROUP BY message_id, emoji ORDER BY first`,
      [ids],
      db,
    ),
    q(`SELECT * FROM attachments WHERE message_id = ANY($1) ORDER BY created_at`, [ids], db),
    q(`SELECT message_id FROM pins WHERE message_id = ANY($1)`, [ids], db),
    q(`SELECT message_id FROM saved_items WHERE message_id = ANY($1) AND user_id = $2`, [ids, viewerId], db),
    previewsFor(ids, db),
    threaded.length
      ? q(
          `SELECT parent_id, user_id, max(created_at) AS last FROM messages WHERE parent_id = ANY($1) AND user_id IS NOT NULL
           GROUP BY parent_id, user_id ORDER BY last DESC`,
          [threaded],
          db,
        )
      : Promise.resolve([] as any[]),
  ]);
  const replyUsers = new Map<string, string[]>();
  for (const r of repliers) {
    const l = replyUsers.get(r.parent_id) ?? [];
    if (l.length < 5) l.push(r.user_id);
    replyUsers.set(r.parent_id, l);
  }
  const rmap = new Map<string, Reaction[]>();
  for (const r of reacts) {
    if (!rmap.has(r.message_id)) rmap.set(r.message_id, []);
    rmap.get(r.message_id)!.push({ emoji: r.emoji, userIds: r.user_ids });
  }
  const amap = new Map<string, Attachment[]>();
  for (const a of atts) {
    if (!amap.has(a.message_id)) amap.set(a.message_id, []);
    amap.get(a.message_id)!.push(toAttachment(a));
  }
  const pinned = new Set(pins.map((p) => p.message_id));
  const savedSet = new Set(saved.map((s) => s.message_id));
  const out: Message[] = rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    channelId: r.channel_id,
    userId: r.user_id ?? DELETED_USER_ID, // harden: the author's account was deleted
    parentId: r.parent_id,
    body: r.body,
    mentions: r.mentions ?? [],
    editedAt: r.edited_at,
    createdAt: r.created_at,
    replyCount: r.reply_count,
    lastReplyAt: r.last_reply_at,
    replyUserIds: replyUsers.get(r.id) ?? [],
    reactions: rmap.get(r.id) ?? [],
    attachments: amap.get(r.id) ?? [],
    pinned: pinned.has(r.id),
    saved: savedSet.has(r.id),
    sharedMessageId: r.shared_message_id ?? null,
    alsoInChannel: !!r.also_in_channel,
    gif: r.gif ?? null,
    previews: previews.get(r.id) ?? [],
    ...(r.huddle_id ? { huddleId: r.huddle_id } : {}), // huddles
    ...(r.on_behalf_of ? { onBehalfOf: r.on_behalf_of } : {}), // clients: posted by a bot for this person
    ...(r.client_msg_id ? { clientMsgId: r.client_msg_id } : {}), // polish: matches the sender's optimistic copy
    // harden (P0-9): placeholders and deleted authors
    ...(r.deleted_at ? { deleted: true, body: '', mentions: [], gif: null, sharedMessageId: null } : {}),
    ...(r.user_id ? {} : { authorDeleted: true }),
  }));
  await attachAppMeta(out, rows, db); // apps: blocks + which app posted it
  const full = await attachPolls(await attachActionMeta(out, db), db); // actions: intent tags + read-receipt flag; collab: polls
  return opts.raw ? full : redactMessages(full, viewerId, db); // clients: the viewer's view
}

export async function reactionsFor(messageId: string, db?: Queryable): Promise<Reaction[]> {
  const rows = await q(
    `SELECT emoji, array_agg(user_id ORDER BY created_at) AS user_ids, min(created_at) AS first
     FROM reactions WHERE message_id = $1 GROUP BY emoji ORDER BY first`,
    [messageId],
    db,
  );
  return rows.map((r) => ({ emoji: r.emoji, userIds: r.user_ids }));
}
