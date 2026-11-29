import type { ImportedPlaceholder } from '@huddle/shared';
import { one, q, tx, type Queryable } from '../../db';

/**
 * Imported people without a Huddle account are deactivated placeholder members. Claiming moves their
 * history (messages, mentions, reactions, channel memberships, DMs, files, pins) to a real member
 * and retires the placeholder. It happens automatically when someone with that email joins the
 * workspace — only with a confirmed email address, so nobody can take over imported history by
 * signing up with someone else's address — or when an admin merges it by hand.
 */

export async function claimPlaceholder(db: Queryable, workspaceId: string, placeholderId: string, userId: string) {
  const p = await one(
    `SELECT * FROM dataio_placeholders WHERE workspace_id=$1 AND user_id=$2 AND claimed_at IS NULL FOR UPDATE`,
    [workspaceId, placeholderId],
    db,
  );
  if (!p || placeholderId === userId) return false;
  const args = [workspaceId, placeholderId, userId];
  await q(`UPDATE messages SET user_id=$3 WHERE workspace_id=$1 AND user_id=$2`, args, db);
  await q(
    `UPDATE messages SET body = replace(body, '<@' || $2::text || '>', '<@' || $3::text || '>'), mentions = array_replace(mentions, $2::uuid, $3::uuid)
     WHERE workspace_id=$1 AND $2::uuid = ANY(mentions)`,
    args,
    db,
  );
  await q(
    `INSERT INTO reactions (message_id, user_id, workspace_id, emoji, created_at)
     SELECT message_id, $3, workspace_id, emoji, created_at FROM reactions WHERE workspace_id=$1 AND user_id=$2 ON CONFLICT DO NOTHING`,
    args,
    db,
  );
  await q(`DELETE FROM reactions WHERE workspace_id=$1 AND user_id=$2`, args.slice(0, 2), db);
  // DMs are keyed by their sorted member ids: re-key them unless that conversation already exists.
  const dms = await q(`SELECT c.id, c.dm_key FROM channels c JOIN channel_members cm ON cm.channel_id=c.id WHERE c.workspace_id=$1 AND cm.user_id=$2 AND c.dm_key IS NOT NULL`, args.slice(0, 2), db);
  for (const d of dms) {
    const key = [...new Set(String(d.dm_key).split(',').map((x) => (x === placeholderId ? userId : x)))].sort().join(',');
    await q(
      `UPDATE channels SET dm_key=$3, name=$3 WHERE id=$2 AND workspace_id=$1 AND NOT EXISTS (SELECT 1 FROM channels WHERE workspace_id=$1 AND dm_key=$3)`,
      [workspaceId, d.id, key],
      db,
    );
  }
  await q(
    `INSERT INTO channel_members (channel_id, user_id, workspace_id, last_read_at)
     SELECT channel_id, $3, workspace_id, now() FROM channel_members WHERE workspace_id=$1 AND user_id=$2 ON CONFLICT DO NOTHING`,
    args,
    db,
  );
  await q(`DELETE FROM channel_members WHERE workspace_id=$1 AND user_id=$2`, args.slice(0, 2), db);
  await q(`UPDATE attachments SET uploader_id=$3 WHERE workspace_id=$1 AND uploader_id=$2`, args, db);
  await q(`UPDATE channels SET created_by=$3 WHERE workspace_id=$1 AND created_by=$2`, args, db);
  await q(`UPDATE dataio_slack_map SET huddle_id=$3 WHERE workspace_id=$1 AND huddle_id=$2`, args, db);
  await q(`UPDATE dataio_placeholders SET claimed_by=$3, claimed_at=now() WHERE workspace_id=$1 AND user_id=$2`, args, db);
  await q(`DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, args.slice(0, 2), db);
  return true;
}

/** Claim every placeholder in `workspaceId` whose Slack email is this member's confirmed email. */
export async function autoClaim(db: Queryable, workspaceId: string, userId: string) {
  const u = await one(`SELECT lower(email) AS email, email_verified_at FROM users WHERE id=$1`, [userId], db);
  if (!u?.email_verified_at) return 0;
  const rows = await q(
    `SELECT user_id FROM dataio_placeholders WHERE workspace_id=$1 AND lower(email)=$2 AND claimed_at IS NULL AND NOT is_bot`,
    [workspaceId, u.email],
    db,
  );
  let n = 0;
  for (const r of rows) if (await claimPlaceholder(db, workspaceId, r.user_id, userId)) n++;
  return n;
}

/** After an email is confirmed: claim in every workspace the person is an active member of. */
export async function claimImportedForUser(userId: string) {
  const ws = await q(
    `SELECT DISTINCT p.workspace_id FROM dataio_placeholders p JOIN users u ON lower(u.email) = lower(p.email) AND u.id=$1
     JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.user_id = u.id AND wm.deactivated_at IS NULL
     WHERE p.claimed_at IS NULL`,
    [userId],
  );
  for (const w of ws) await tx((c) => autoClaim(c, w.workspace_id, userId));
}

export async function listPlaceholders(workspaceId: string): Promise<ImportedPlaceholder[]> {
  const rows = await q(
    `SELECT p.*, (SELECT count(*)::int FROM messages m WHERE m.workspace_id=p.workspace_id AND m.user_id=p.user_id) AS messages
     FROM dataio_placeholders p WHERE p.workspace_id=$1 ORDER BY p.claimed_at IS NOT NULL, p.is_bot, p.name LIMIT 1000`,
    [workspaceId],
  );
  return rows.map((r) => ({
    userId: r.user_id,
    slackId: r.slack_id,
    name: r.name,
    email: r.email,
    isBot: r.is_bot,
    messages: r.messages,
    claimedBy: r.claimed_by,
    claimedAt: r.claimed_at,
  }));
}
