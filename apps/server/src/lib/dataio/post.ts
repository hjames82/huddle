import { one, q, tx } from '../../db';
import { botUserId, type BotKey } from '../bots';
import { queueStorageRemoval } from '../harden/storage';
import { hydrateMessages } from '../serialize';
import { emit, rooms } from '../../realtime';
import { scheduleUnfurl } from '../unfurl';
import { queueNotify } from '../notify';

export interface BotAttachment {
  filename: string;
  mimeType: string;
  size: number;
  storageKey: string;
}

/**
 * Post a message into a channel as one of the built-in bots (Email, Feeds). Bodies come from outside
 * the workspace, so callers pass text that was already defused (see `defuseTokens`): no mentions,
 * no @channel. Link previews and notifications run as for any message.
 */
export async function botPost(workspaceId: string, channelId: string, key: BotKey, body: string, files: BotAttachment[] = []) {
  const botId = await botUserId(key);
  const id = await tx(async (c) => {
    await q(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING`, [workspaceId, botId], c);
    const row = await one(
      `INSERT INTO messages (workspace_id, channel_id, user_id, body) VALUES ($1,$2,$3,$4) RETURNING id`,
      [workspaceId, channelId, botId, body],
      c,
    );
    for (const f of files) {
      await q(
        `INSERT INTO attachments (workspace_id, message_id, uploader_id, filename, mime_type, size, storage_key) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [workspaceId, row.id, botId, f.filename.slice(0, 255), f.mimeType.slice(0, 120), f.size, f.storageKey],
        c,
      );
    }
    return row.id as string;
  }).catch(async (e) => {
    // harden (P0-8): the bytes were stored before this; no row owns them now.
    await queueStorageRemoval(files.map((f) => f.storageKey), 'bot_post_failed').catch(() => {});
    throw e;
  });
  const row = await one(`SELECT * FROM messages WHERE id=$1`, [id]);
  const [message] = await hydrateMessages([row], botId, undefined, { raw: true });
  emit()?.to(rooms.ch(channelId)).emit('message.created', { message: { ...message, saved: false } });
  scheduleUnfurl(workspaceId, id, body);
  queueNotify(workspaceId, id);
  return message;
}

/**
 * Make outside text inert in Huddle markup: "<@…>", "<#…>" and "<!…>" tokens can't form, and
 * @here/@channel/@everyone don't ping anyone (a zero-width space after the "@").
 */
export function defuseTokens(s: string): string {
  return s.replace(/<([@#!])/g, '<​$1').replace(/@(here|channel|everyone)\b/gi, '@​$1');
}
