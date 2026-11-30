import jwt from 'jsonwebtoken';
import { messageSeesSql } from '../clients/scope';
import { emojiByName, isDndActive, messageToPlain, notificationPath, safeTz } from '@huddle/shared';
import { pool, q, one } from '../../db';
import { config } from '../../config';
import { sendMail } from '../mailer';
import { EMAIL_REASONS } from './decide';
import { isActiveSomewhere, userClients } from './presence';

/**
 * Missed-activity emails. When someone has unread DMs/mentions and hasn't used Huddle for
 * their chosen delay, send ONE email summarizing them (at most one per window). Runs every
 * tick on every instance: each person is claimed with FOR UPDATE SKIP LOCKED, so nobody is
 * emailed twice, and the email is sent before the transaction commits — a failed send is retried.
 */

/** How long you must have been away, and the minimum time between two emails. */
const IDLE_SQL = `CASE np.email_frequency WHEN '15m' THEN interval '15 minutes' ELSE interval '1 hour' END`;
const WINDOW_SQL = `CASE np.email_frequency WHEN '15m' THEN interval '15 minutes' WHEN '1h' THEN interval '1 hour' ELSE interval '24 hours' END`;

const DUE = `
  np.email_frequency <> 'off'
  AND (np.email_last_sent_at IS NULL OR np.email_last_sent_at <= now() - ${WINDOW_SQL})
  AND COALESCE((SELECT a.last_active_at FROM notify_activity a WHERE a.user_id = np.user_id), '-infinity') <= now() - ${IDLE_SQL}
  AND EXISTS (SELECT 1 FROM notify_events e WHERE e.workspace_id = np.workspace_id AND e.user_id = np.user_id
              AND e.emailed_at IS NULL AND e.created_at <= now() - ${IDLE_SQL})`;

// ---------------------------------------------------------------- unsubscribe tokens

const UNSUB = 'email-unsubscribe';

export function unsubscribeToken(userId: string, workspaceId: string): string {
  return jwt.sign({ sub: userId, wid: workspaceId, p: UNSUB }, config.jwtSecret, { expiresIn: '365d' });
}

export function verifyUnsubscribeToken(token: string): { userId: string; workspaceId: string } | null {
  try {
    const p = jwt.verify(token, config.jwtSecret) as { sub?: string; wid?: string; p?: string };
    if (p.p !== UNSUB || !p.sub || !p.wid) return null;
    return { userId: p.sub, workspaceId: p.wid };
  } catch {
    return null;
  }
}

export const unsubscribeUrl = (userId: string, workspaceId: string) =>
  `${config.appUrl.replace(/\/$/, '')}/unsubscribe?token=${encodeURIComponent(unsubscribeToken(userId, workspaceId))}`;

// ---------------------------------------------------------------- composing

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Item {
  messageId: string;
  channelId: string;
  channelName: string;
  channelKind: string;
  authorName: string;
  reason: string;
  body: string;
  createdAt: string;
}

function whereLabel(i: Item) {
  if (i.channelKind === 'dm') return `Direct message from ${i.authorName}`;
  if (i.channelKind === 'group_dm') return `Group message from ${i.authorName}`;
  const why = i.reason === 'keyword' ? 'used a keyword you follow' : i.reason === 'broadcast' ? 'notified the channel' : 'mentioned you';
  return `${i.authorName} ${why} in #${i.channelName}`;
}

export function composeDigest(o: {
  name: string;
  workspaceId: string;
  workspaceName: string;
  items: Item[];
  total: number;
  tz: string;
  unsubscribe: string;
}) {
  const base = config.appUrl.replace(/\/$/, '');
  const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: o.tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const subject =
    o.total === 1 ? `[${o.workspaceName}] ${whereLabel(o.items[0])}` : `[${o.workspaceName}] You have ${o.total} unread messages`;
  const prefsUrl = `${base}/w/${o.workspaceId}?preferences=notifications`;
  const lines = [`Hi ${o.name},`, '', `You have ${o.total} unread ${o.total === 1 ? 'message' : 'messages'} in ${o.workspaceName}:`, ''];
  for (const i of o.items) {
    lines.push(`${whereLabel(i)} · ${when(i.createdAt)}`, `  ${i.body.replace(/\n+/g, ' ').slice(0, 300)}`, `  ${base}${notificationPath(o.workspaceId, i.channelId, i.messageId)}`, '');
  }
  if (o.total > o.items.length) lines.push(`…and ${o.total - o.items.length} more.`, '');
  lines.push(`Open ${o.workspaceName}: ${base}/w/${o.workspaceId}`, '', '—', `Change how often you get these emails: ${prefsUrl}`, `Turn these emails off: ${o.unsubscribe}`);

  const rows = o.items
    .map(
      (i) => `<tr><td style="padding:12px 0;border-bottom:1px solid #e5e7eb">
        <div style="font-size:13px;color:#6b7280">${esc(whereLabel(i))} · ${esc(when(i.createdAt))}</div>
        <div style="font-size:15px;color:#111827;margin:4px 0 6px;white-space:pre-wrap">${esc(i.body.slice(0, 300))}</div>
        <a href="${esc(`${base}${notificationPath(o.workspaceId, i.channelId, i.messageId)}`)}" style="font-size:13px;color:#4f46e5">View message</a>
      </td></tr>`,
    )
    .join('');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f9fafb;font-family:-apple-system,Segoe UI,Roboto,sans-serif">
  <table role="presentation" style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px" width="100%">
    <tr><td><p style="font-size:15px;color:#111827">Hi ${esc(o.name)},</p>
    <p style="font-size:15px;color:#111827">You have ${o.total} unread ${o.total === 1 ? 'message' : 'messages'} in <b>${esc(o.workspaceName)}</b>:</p></td></tr>
    ${rows}
    ${o.total > o.items.length ? `<tr><td style="padding-top:12px;color:#6b7280;font-size:13px">…and ${o.total - o.items.length} more.</td></tr>` : ''}
    <tr><td style="padding-top:20px"><a href="${esc(`${base}/w/${o.workspaceId}`)}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-size:14px">Open ${esc(o.workspaceName)}</a></td></tr>
    <tr><td style="padding-top:24px;font-size:12px;color:#9ca3af">You're getting this because you were away when these arrived.
      <a href="${esc(prefsUrl)}" style="color:#6b7280">Change how often</a> · <a href="${esc(o.unsubscribe)}" style="color:#6b7280">Turn these emails off</a></td></tr>
  </table></body></html>`;
  return { subject, text: lines.join('\n'), html };
}

// ---------------------------------------------------------------- job

const MAX_ITEMS = 20;

async function processOne(workspaceId: string, userId: string): Promise<boolean> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const np = await one(
      `SELECT np.*, u.email, u.display_name, u.timezone, w.name AS workspace_name, wm.dnd_until, wm.dnd_schedule
       FROM notification_prefs np
       JOIN users u ON u.id = np.user_id AND NOT u.is_bot
       JOIN workspaces w ON w.id = np.workspace_id
       JOIN workspace_members wm ON wm.workspace_id = np.workspace_id AND wm.user_id = np.user_id AND wm.deactivated_at IS NULL
       WHERE np.workspace_id = $1 AND np.user_id = $2 AND ${DUE}
       FOR UPDATE OF np SKIP LOCKED`,
      [workspaceId, userId],
      c,
    );
    // Paused (Do Not Disturb / outside their schedule) or back in the app: try again later.
    if (!np || isDndActive({ dndUntil: np.dnd_until, dndSchedule: np.dnd_schedule }) || isActiveSomewhere(await userClients(userId))) {
      await c.query('COMMIT');
      return false;
    }
    // Still unread (channel read marker, or the thread's for thread replies) and still visible to them.
    const items = await q(
      `SELECT e.reason, m.id, m.body, m.created_at, m.channel_id, c.name AS channel_name, c.kind AS channel_kind, au.display_name AS author_name
       FROM notify_events e
       JOIN messages m ON m.id = e.message_id
       JOIN channels c ON c.id = m.channel_id
       JOIN users au ON au.id = m.user_id
       JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = e.user_id
       LEFT JOIN thread_follows tf ON tf.thread_id = m.parent_id AND tf.user_id = e.user_id
       WHERE e.workspace_id = $1 AND e.user_id = $2 AND e.emailed_at IS NULL AND e.reason = ANY($3)
         AND m.created_at > CASE WHEN m.parent_id IS NOT NULL AND NOT m.also_in_channel
                                 THEN GREATEST(cm.last_read_at, COALESCE(tf.last_read_at, cm.last_read_at)) ELSE cm.last_read_at END
         AND ${messageSeesSql('m', '$1', '$2')} -- clients: only what they may see
       ORDER BY m.created_at`,
      [workspaceId, userId, EMAIL_REASONS],
      c,
    );
    if (items.length) {
      const names = new Map<string, string>();
      const ids = [...new Set(items.flatMap((i) => [...i.body.matchAll(/<@([0-9a-f-]{36})>/g)].map((x) => x[1])))];
      // clients: people the reader may not see are "a guest".
      if (ids.length)
        for (const r of await q(`SELECT id, display_name, huddle_client_sees($2, $3, id) AS ok FROM users WHERE id = ANY($1)`, [ids, workspaceId, userId], c))
          names.set(r.id, r.ok ? r.display_name : 'a guest');
      const shown: Item[] = items.slice(-MAX_ITEMS).map((i) => ({
        messageId: i.id,
        channelId: i.channel_id,
        channelName: i.channel_name,
        channelKind: i.channel_kind,
        authorName: i.author_name,
        reason: i.reason,
        createdAt: i.created_at,
        body: messageToPlain(i.body, { userName: (id) => names.get(id) ?? 'someone', emoji: emojiByName }) || 'Sent a file',
      }));
      const mail = composeDigest({
        name: np.display_name,
        workspaceId,
        workspaceName: np.workspace_name,
        items: shown,
        total: items.length,
        tz: safeTz(np.timezone),
        unsubscribe: unsubscribeUrl(userId, workspaceId),
      });
      await sendMail({ to: np.email, ...mail });
      await q(`UPDATE notification_prefs SET email_last_sent_at = now() WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, userId], c);
    }
    // Everything pending is now either emailed or already read.
    await q(`UPDATE notify_events SET emailed_at = now() WHERE workspace_id=$1 AND user_id=$2 AND emailed_at IS NULL`, [workspaceId, userId], c);
    await c.query('COMMIT');
    return items.length > 0;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Send due missed-activity emails. Returns how many were sent. */
export async function runEmailDigests(limit = 100): Promise<number> {
  const due = await q<{ workspace_id: string; user_id: string }>(
    `SELECT np.workspace_id, np.user_id FROM notification_prefs np WHERE ${DUE} LIMIT $1`,
    [limit],
  );
  let sent = 0;
  for (const d of due) {
    try {
      if (await processOne(d.workspace_id, d.user_id)) sent++;
    } catch (e) {
      console.error('notification email failed', e);
    }
  }
  return sent;
}

/** Drop old notification bookkeeping. */
export async function pruneNotifyEvents() {
  await q(`DELETE FROM notify_events WHERE created_at < now() - interval '30 days'`);
}

