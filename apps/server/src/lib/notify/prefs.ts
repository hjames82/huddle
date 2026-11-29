import { DEFAULT_NOTIFICATION_PREFS, type NotificationPrefs, type NotifyLevel } from '@huddle/shared';
import { one, type Queryable } from '../../db';

export const toPrefs = (r: any): NotificationPrefs => ({
  level: r.level,
  threadReplies: r.thread_replies,
  keywords: r.keywords ?? [],
  sounds: r.sounds,
  mobilePush: r.mobile_push,
  webPush: r.web_push,
  email: r.email_frequency,
});

/** Prefs for someone without a row yet (e.g. members who joined before notifications existed). */
export const fallbackPrefs = (defaultLevel?: NotifyLevel): NotificationPrefs => ({
  ...DEFAULT_NOTIFICATION_PREFS,
  level: defaultLevel ?? DEFAULT_NOTIFICATION_PREFS.level,
});

export async function loadPrefs(workspaceId: string, userId: string, db?: Queryable): Promise<NotificationPrefs> {
  const r = await one(`SELECT * FROM notification_prefs WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, userId], db);
  if (r) return toPrefs(r);
  const w = await one(`SELECT settings->>'defaultNotifyLevel' AS lvl FROM workspaces WHERE id=$1`, [workspaceId], db);
  return fallbackPrefs(['all', 'mentions', 'none'].includes(w?.lvl) ? w.lvl : undefined);
}

export async function savePrefs(workspaceId: string, userId: string, p: NotificationPrefs, db?: Queryable): Promise<NotificationPrefs> {
  const r = await one(
    `INSERT INTO notification_prefs (workspace_id, user_id, level, thread_replies, keywords, sounds, mobile_push, web_push, email_frequency, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET level=$3, thread_replies=$4, keywords=$5, sounds=$6, mobile_push=$7,
       web_push=$8, email_frequency=$9, updated_at=now()
     RETURNING *`,
    [workspaceId, userId, p.level, p.threadReplies, p.keywords, p.sounds, p.mobilePush, p.webPush, p.email],
    db,
  );
  return toPrefs(r);
}

/** App-icon badge: unread DMs + mentions across all of a person's workspaces (muted conversations excluded). */
export async function badgeCount(userId: string, db?: Queryable): Promise<number> {
  const r = await one<{ n: string }>(
    `SELECT count(*) AS n FROM channel_members cm
     JOIN channels c ON c.id = cm.channel_id AND NOT c.is_archived
     JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id AND wm.deactivated_at IS NULL
     JOIN messages m ON m.channel_id = cm.channel_id AND m.created_at > cm.last_read_at AND m.user_id <> cm.user_id
     WHERE cm.user_id = $1 AND NOT cm.muted
       AND (c.kind IN ('dm','group_dm') OR cm.user_id = ANY(m.mentions) OR m.broadcast)`,
    [userId],
    db,
  );
  return Math.min(Number(r?.n ?? 0), 9999);
}
