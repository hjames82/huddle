import { one, q, type Queryable } from '../../db';
import { HttpError } from '../errors';
import { clientSees } from './scope';

/**
 * clients: membership and messaging rules for client guests (server-enforced).
 * What a client may *see* is lib/clients/scope.ts; this file is what they may *join or do*.
 */

/** Clients among `userIds` in this workspace. */
export async function clientsAmong(workspaceId: string, userIds: string[], db?: Queryable): Promise<{ user_id: string; client_company: string }[]> {
  if (!userIds.length) return [];
  return q(`SELECT user_id, client_company FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND role='guest' AND is_client`, [workspaceId, userIds], db);
}

/** Called by addChannelMembers: clients can only be added to client channels (DMs follow clientDmBlocked). */
export async function assertClientChannels(db: Queryable, workspaceId: string, channelId: string, userIds: string[]) {
  if (!userIds.length) return;
  const bad = await one(
    `SELECT 1 FROM workspace_members wm JOIN channels c ON c.id = $3 AND c.workspace_id = wm.workspace_id
     WHERE wm.workspace_id=$1 AND wm.user_id = ANY($2) AND wm.role='guest' AND wm.is_client
       AND c.kind IN ('public','private') AND NOT c.client_channel LIMIT 1`,
    [workspaceId, userIds, channelId],
    db,
  );
  if (bad) throw new HttpError(400, 'client_channel_required', 'Clients can only be added to client channels. Make this a client channel first.');
}

/** Is this message (row with user_id, parent_id) visible to `viewerId`? Also checks its thread's root. */
export async function messageVisible(workspaceId: string, viewerId: string, msg: { user_id: string | null; parent_id: string | null; on_behalf_of?: string | null }, db?: Queryable): Promise<boolean> {
  if (!(await clientSees(workspaceId, viewerId, msg.user_id, db))) return false;
  if (msg.on_behalf_of && !(await clientSees(workspaceId, viewerId, msg.on_behalf_of, db))) return false;
  if (!msg.parent_id) return true;
  const root = await one<{ user_id: string | null }>(`SELECT user_id FROM messages WHERE id=$1`, [msg.parent_id], db);
  return clientSees(workspaceId, viewerId, root?.user_id ?? null, db);
}

/**
 * DMs and group DMs with a client: everyone else (people, not bots) must be staff who share a
 * channel with that client; in a group DM, clients of the same company (while they may see each
 * other) are fine too. Never two clients of different companies, never a client and another guest
 * one-to-one. Applies whatever "Guests can message anyone" says.
 */
export async function clientDmBlocked(workspaceId: string, userIds: string[], db?: Queryable): Promise<boolean> {
  const ids = [...new Set(userIds)];
  if (ids.length < 2) return false;
  const people = await q<{ user_id: string; role: string; is_client: boolean; is_bot: boolean }>(
    `SELECT wm.user_id, wm.role, wm.is_client, u.is_bot FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id=$1 AND wm.user_id = ANY($2)`,
    [workspaceId, ids],
    db,
  );
  const clients = people.filter((p) => p.role === 'guest' && p.is_client);
  if (!clients.length) return false;
  const humans = people.filter((p) => !p.is_bot);
  for (const c of clients) {
    for (const o of humans) {
      if (o.user_id === c.user_id) continue;
      if (o.role === 'guest') {
        if (ids.length === 2 || !o.is_client) return true; // never 1:1 with another guest; never with a non-client guest
        if (!(await clientSees(workspaceId, c.user_id, o.user_id, db))) return true; // different company
        continue;
      }
      const shares = await one(
        `SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id JOIN channels ch ON ch.id = a.channel_id
         WHERE a.user_id=$2 AND b.user_id=$3 AND ch.workspace_id=$1 AND ch.kind IN ('public','private') LIMIT 1`,
        [workspaceId, c.user_id, o.user_id],
        db,
      );
      if (!shares) return true;
    }
  }
  return false;
}

/** Mentions a client may not make: people they can't see. Returns the cleaned mention list. */
export async function allowedMentions(workspaceId: string, authorId: string, mentions: string[], db?: Queryable): Promise<{ mentions: string[]; rejected: string[] }> {
  if (!mentions.length) return { mentions, rejected: [] };
  const r = await one<{ ids: string[] }>(`SELECT huddle_client_hidden($1::uuid, $2::uuid) AS ids`, [workspaceId, authorId], db);
  const hidden = new Set(r?.ids ?? []);
  if (!hidden.size) return { mentions, rejected: [] };
  return { mentions: mentions.filter((m) => !hidden.has(m)), rejected: mentions.filter((m) => hidden.has(m)) };
}
