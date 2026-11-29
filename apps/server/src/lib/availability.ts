import type { DndSchedule, Member } from '@huddle/shared';
import { one, q } from '../db';
import { MEMBER_SELECT, toMember } from './serialize';
import { onlineIn } from '../realtime';
import { emitMemberUpdated } from './harden/people';

export async function loadMember(workspaceId: string, userId: string): Promise<Member> {
  const m = toMember(await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [workspaceId, userId]));
  return { ...m, online: onlineIn(workspaceId).includes(userId) };
}

/** Tell everyone in the workspace (including the person's other devices) about a change. */
export async function broadcastMember(workspaceId: string, userId: string): Promise<Member> {
  const m = await loadMember(workspaceId, userId);
  await emitMemberUpdated(workspaceId, m); // harden: per-viewer visibility
  return m;
}

export async function setStatus(workspaceId: string, userId: string, emoji: string, text: string, expiresAt: Date | null) {
  await q(
    `UPDATE workspace_members SET status_emoji=$3, status_text=$4, status_expires_at=$5 WHERE workspace_id=$1 AND user_id=$2`,
    [workspaceId, userId, emoji, text, emoji || text ? expiresAt : null],
  );
  return broadcastMember(workspaceId, userId);
}

export interface AvailabilityPatch {
  manualAway?: boolean;
  dndUntil?: Date | null;
  dndSchedule?: DndSchedule | null;
}

export async function setAvailability(workspaceId: string, userId: string, p: AvailabilityPatch) {
  await q(
    `UPDATE workspace_members SET
       manual_away = COALESCE($3, manual_away),
       dnd_until = CASE WHEN $4::boolean THEN $5::timestamptz ELSE dnd_until END,
       dnd_schedule = CASE WHEN $6::boolean THEN $7::jsonb ELSE dnd_schedule END
     WHERE workspace_id=$1 AND user_id=$2`,
    [
      workspaceId,
      userId,
      p.manualAway ?? null,
      p.dndUntil !== undefined,
      p.dndUntil ?? null,
      p.dndSchedule !== undefined,
      p.dndSchedule ? JSON.stringify(p.dndSchedule) : null,
    ],
  );
  return broadcastMember(workspaceId, userId);
}

export async function userTimeZone(userId: string): Promise<string | null> {
  const r = await one(`SELECT timezone FROM users WHERE id=$1`, [userId]);
  return r?.timezone ?? null;
}

/** Clear statuses and DND snoozes that have run out, and tell everyone. Safe to run on many instances. */
export async function expireAvailability(): Promise<number> {
  // Two statements: one data-modifying CTE can't touch the same row twice.
  const a = await q<{ workspace_id: string; user_id: string }>(
    `UPDATE workspace_members SET status_text='', status_emoji='', status_expires_at=NULL
     WHERE status_expires_at IS NOT NULL AND status_expires_at <= now() RETURNING workspace_id, user_id`,
  );
  const b = await q<{ workspace_id: string; user_id: string }>(
    `UPDATE workspace_members SET dnd_until=NULL WHERE dnd_until IS NOT NULL AND dnd_until <= now() RETURNING workspace_id, user_id`,
  );
  const rows = [...new Map([...a, ...b].map((r) => [`${r.workspace_id}|${r.user_id}`, r])).values()];
  for (const r of rows) await broadcastMember(r.workspace_id, r.user_id).catch(() => {});
  return rows.length;
}
