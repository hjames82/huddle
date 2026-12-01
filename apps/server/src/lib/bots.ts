import type { Message } from '@huddle/shared';
import { one, pool, q, type Queryable } from '../db';
import { emit, joinChannelRoom, rooms } from '../realtime';
import { queueNotify } from './notify';

/**
 * Built-in bots. Each is a global user flagged `is_bot` that can't sign in (no password, no sessions),
 * added to a workspace the first time it needs to talk to someone there. Add entries here
 * for new bots; `botSay` takes care of the DM channel and realtime delivery.
 */
export const BOTS = {
  huddlebot: { email: 'huddlebot@bots.huddle.invalid', displayName: 'Brokenbot' },
  // ---- dataio: posts emails sent to a channel's address, and new RSS/Atom feed items
  email: { email: 'email@bots.huddle.invalid', displayName: 'Email' },
  feeds: { email: 'feeds@bots.huddle.invalid', displayName: 'Feeds' },
} as const;
export type BotKey = keyof typeof BOTS;

const ids = new Map<BotKey, string>();

export async function botUserId(key: BotKey, db: Queryable = pool): Promise<string> {
  const cached = ids.get(key);
  if (cached) {
    // The cache can go stale if the database is reset (tests); re-check cheaply.
    if (await one(`SELECT 1 FROM users WHERE id=$1`, [cached], db)) return cached;
    ids.delete(key);
  }
  const b = BOTS[key];
  let row = await one(`SELECT id FROM users WHERE email=$1 AND is_bot`, [b.email], db);
  if (!row) {
    // harden: migration 008 creates the bots. If one is missing (e.g. a reset database) create it,
    // but never take over an existing account: reserved addresses can't be registered, so a
    // non-bot row here means something is badly wrong.
    row = await one(
      `INSERT INTO users (email, password_hash, display_name, is_bot, email_verified_at) VALUES ($1,NULL,$2,true,now())
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [b.email, b.displayName],
      db,
    );
    if (!row) row = await one(`SELECT id FROM users WHERE email=$1 AND is_bot`, [b.email], db); // created concurrently
    if (!row) throw new Error(`bot account ${b.email} is held by a non-bot user; refusing to use it`);
  }
  ids.set(key, row.id);
  return row.id;
}

/** Find or create the 1:1 DM between a person and a bot in a workspace. */
export async function botDm(db: Queryable, workspaceId: string, userId: string, key: BotKey = 'huddlebot') {
  const botId = await botUserId(key, db);
  await q(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING`,
    [workspaceId, botId],
    db,
  );
  const members = [userId, botId].sort();
  const dmKey = members.join(',');
  const ch = await one(
    `INSERT INTO channels (workspace_id, name, kind, dm_key, created_by) VALUES ($1,$2,'dm',$2,$3)
     ON CONFLICT (workspace_id, dm_key) WHERE dm_key IS NOT NULL DO UPDATE SET dm_key=EXCLUDED.dm_key
     RETURNING id, (xmax = 0) AS created`,
    [workspaceId, dmKey, botId],
    db,
  );
  for (const u of members) {
    await q(
      // Joined "just before" so the first bot message counts as unread (now() is fixed within a transaction).
      `INSERT INTO channel_members (channel_id, user_id, workspace_id, last_read_at) VALUES ($1,$2,$3, now() - interval '1 second')
       ON CONFLICT DO NOTHING`,
      [ch.id, u, workspaceId],
      db,
    );
  }
  return { channelId: ch.id as string, botId, created: !!ch.created };
}

/**
 * Post a message from a bot into its DM with `userId`. Pass `db` to do it inside a
 * transaction; then call the returned `deliver()` after COMMIT to push it to devices.
 */
export async function botSay(
  workspaceId: string,
  userId: string,
  body: string,
  opts: { db?: Queryable; key?: BotKey; mention?: boolean } = {},
): Promise<{ message: Message; deliver: () => void }> {
  const db = opts.db ?? pool;
  const { channelId, botId } = await botDm(db, workspaceId, userId, opts.key);
  // Mentioning the person (without a visible @token) puts it in their Activity feed.
  const row = await one(
    `INSERT INTO messages (workspace_id, channel_id, user_id, body, mentions) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [workspaceId, channelId, botId, body, opts.mention === false ? [] : [userId]],
    db,
  );
  // A brand-new message has no reactions, files or pins; avoid extra queries inside a caller's transaction.
  const message: Message = {
    id: row.id,
    workspaceId: row.workspace_id,
    channelId: row.channel_id,
    userId: row.user_id,
    parentId: null,
    body: row.body,
    mentions: row.mentions ?? [],
    editedAt: null,
    createdAt: row.created_at,
    replyCount: 0,
    lastReplyAt: null,
    reactions: [],
    attachments: [],
    pinned: false,
  };
  const deliver = () => {
    joinChannelRoom([userId], channelId);
    emit()?.to(rooms.ch(channelId)).emit('message.created', { message: { ...message, saved: false } });
    queueNotify(workspaceId, message.id);
  };
  if (!opts.db) deliver();
  return { message, deliver };
}
