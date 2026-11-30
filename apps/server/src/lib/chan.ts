import { canAddGuestsToChannel, type Channel, type InboxItem } from '@huddle/shared';
import { messageSeesSql } from './clients/scope';
import { one, q, type Queryable } from '../db';
import { badRequest, HttpError } from './errors';
import { z } from './validate';
import type { Tenant } from './tenant';
import type { ZipWriter } from './dataio/zip';

/**
 * chan: channel managers, guest rules (P1-7, P1-8), message edit history (P1-4) and the
 * small helpers other routes call into.
 */

/** Select-list entry: the channel's managers (use with `FROM channels c`). */
export const MANAGER_IDS_SQL = `(SELECT array_agg(x.user_id ORDER BY x.joined_at) FROM channel_members x WHERE x.channel_id = c.id AND x.role = 'manager') AS manager_ids`;

/** Workspace settings for chan (spread into the workspace SettingsPatch). */
export const chanSettingsShape = {
  whoCanViewEditHistory: z.enum(['everyone', 'author_and_admins', 'admins']),
  whoCanAddGuestsToChannels: z.enum(['admins', 'admins_and_managers']),
};

// ---------------------------------------------------------------- guests

/** The guests among `userIds` (active members of this workspace with the guest role). */
export async function guestsAmong(workspaceId: string, userIds: string[], db?: Queryable): Promise<{ user_id: string; guest_kind: string }[]> {
  if (!userIds.length) return [];
  return q(`SELECT user_id, guest_kind FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2) AND role='guest'`, [workspaceId, userIds], db);
}

/**
 * P1-8: a single-channel guest belongs to exactly one public/private channel. Called by
 * addChannelMembers, so every way of adding people (invites, the members tab, workflows,
 * SCIM, creating or converting a channel) is covered. DMs don't count.
 */
export async function assertGuestChannelSlots(db: Queryable, workspaceId: string, channelId: string, userIds: string[]) {
  if (!userIds.length) return;
  const blocked = await q<{ user_id: string }>(
    `SELECT wm.user_id FROM workspace_members wm
     JOIN channels target ON target.id = $3 AND target.workspace_id = wm.workspace_id AND target.kind IN ('public','private')
     WHERE wm.workspace_id = $1 AND wm.user_id = ANY($2) AND wm.role = 'guest' AND wm.guest_kind = 'single'
       AND EXISTS (SELECT 1 FROM channel_members cm JOIN channels ch ON ch.id = cm.channel_id
                   WHERE cm.workspace_id = $1 AND cm.user_id = wm.user_id AND ch.kind IN ('public','private') AND ch.id <> $3)`,
    [workspaceId, userIds, channelId],
    db,
  );
  if (blocked.length)
    throw new HttpError(400, 'single_channel_guest', 'Single-channel guests can only be in one channel. Make them a multi-channel guest first.');
}

/** P1-7: adding guests to a channel needs an admin (or a channel manager, when the workspace allows it). */
export async function assertCanAddGuests(t: Tenant, channel: Pick<Channel, 'createdBy' | 'managerIds'>, userIds: string[], db?: Queryable) {
  if (canAddGuestsToChannel(t.role, t.userId, channel, t.settings)) return;
  const guests = await guestsAmong(t.workspace.id, userIds, db);
  if (guests.length)
    throw new HttpError(
      403,
      'guest_needs_admin',
      t.settings.whoCanAddGuestsToChannels === 'admins_and_managers'
        ? 'Only workspace admins and channel managers can add guests to channels'
        : 'Only workspace admins can add guests to channels',
    );
}

/**
 * Guest invites: a single-channel guest gets exactly one channel. Who may invite guests at all
 * is the workspace's invite policy (whoCanInvite, with approval requests), and P0-1 limits the
 * channels to ones the inviter can see; adding an existing guest to more channels is P1-7.
 */
export async function checkGuestInvite(_t: Tenant, b: { role: string; channelIds: string[]; guestKind: 'multi' | 'single' }) {
  if (b.role !== 'guest') return;
  if (b.guestKind === 'single' && new Set(b.channelIds).size !== 1) throw badRequest('A single-channel guest gets exactly one channel', 'single_channel_guest');
}

// ---------------------------------------------------------------- edit history

/** Keep the text a message had before this edit (P1-4). */
export async function recordEdit(db: Queryable, msg: { id: string; workspace_id: string; channel_id: string; body: string; created_at: string; edited_at: string | null }, editorId: string, nextBody: string) {
  if (msg.body === nextBody) return;
  await q(
    `INSERT INTO message_edits (message_id, workspace_id, channel_id, body, version_at, edited_by) VALUES ($1,$2,$3,$4,$5,$6)`,
    [msg.id, msg.workspace_id, msg.channel_id, msg.body, msg.edited_at ?? msg.created_at, editorId],
    db,
  );
}

/** Retention applies to old versions too: drop versions replaced before the channel's retention window. */
export async function pruneEditHistory(): Promise<number> {
  const rows = await q(
    `DELETE FROM message_edits e
     USING channels c JOIN workspaces w ON w.id = c.workspace_id,
       LATERAL (SELECT CASE WHEN c.retention_days IS NULL THEN (w.settings->>'messageRetentionDays')::int
                            WHEN c.retention_days = 0 THEN NULL
                            ELSE c.retention_days END AS days) r
     WHERE e.channel_id = c.id AND e.workspace_id = w.id AND r.days IS NOT NULL
       AND e.replaced_at < now() - make_interval(days => r.days)
       -- scale: content under an active legal hold keeps its edit history
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = e.message_id AND huddle_held(m.workspace_id, m.channel_id, m.user_id, m.created_at))
     RETURNING e.id`,
  );
  return rows.length;
}

/** Owner exports: every message's previous versions, as `edit_history.json`. */
export async function addEditHistoryToZip(zip: ZipWriter, workspaceId: string, channelIds: string[]) {
  if (!channelIds.length) return;
  const rows = await q(
    `SELECT e.message_id, e.channel_id, e.body, e.version_at, e.replaced_at, e.edited_by, m.user_id AS author_id
     FROM message_edits e JOIN messages m ON m.id = e.message_id
     WHERE e.workspace_id=$1 AND e.channel_id = ANY($2) ORDER BY e.message_id, e.replaced_at`,
    [workspaceId, channelIds],
  );
  if (!rows.length) return;
  const out = rows.map((r) => ({
    message_id: r.message_id,
    channel: r.channel_id,
    author: r.author_id,
    edited_by: r.edited_by,
    text: r.body,
    written_at: r.version_at,
    replaced_at: r.replaced_at,
  }));
  await zip.addBuffer('edit_history.json', JSON.stringify(out, null, 2));
}

// ---------------------------------------------------------------- shared messages in Today

const VISIBLE_TO = `(EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $2)
                     OR (c.kind = 'public' AND $3::text <> 'guest'))`;

/**
 * A shared/forwarded message has no text of its own: show the original's text in Today
 * (only when the viewer can see the original).
 */
export async function fillSharedPreviews(t: Tenant, items: InboxItem[]): Promise<InboxItem[]> {
  const idOf = (i: InboxItem) => i.previewMessageId ?? ('messageId' in i.target ? i.target.messageId : null) ?? null;
  const want = [...new Set(items.filter((i) => !i.preview?.trim() && idOf(i)).map((i) => idOf(i)!))];
  if (!want.length) return items;
  const rows = await q(
    `SELECT m.id, o.body FROM messages m
     JOIN messages o ON o.id = m.shared_message_id AND o.workspace_id = m.workspace_id AND o.deleted_at IS NULL
     JOIN channels c ON c.id = o.channel_id
     WHERE m.workspace_id = $1 AND m.id = ANY($4) AND ${VISIBLE_TO} AND ${messageSeesSql('o', '$1', '$2')}`, // clients
    [t.workspace.id, t.userId, t.role, want],
  );
  const shared = new Map(rows.map((r) => [r.id as string, r.body as string]));
  return items.map((i) => {
    const id = idOf(i);
    const body = id ? shared.get(id) : undefined;
    return body ? { ...i, preview: body } : i;
  });
}

/** The channel's role for one person ('manager' | 'member'), or null when they aren't in it. */
export async function channelRole(channelId: string, userId: string, db?: Queryable): Promise<string | null> {
  const r = await one(`SELECT role FROM channel_members WHERE channel_id=$1 AND user_id=$2`, [channelId, userId], db);
  return r?.role ?? null;
}
