import { storageLocation } from './scale/quota';
import path from 'node:path';
import { emitMemberUpdated } from './harden/people';
import {
  daysFromNow,
  GUEST_EXPIRY_WARNING_DAYS,
  HEALTH_CHECK_COUNT,
  HEALTH_THRESHOLDS,
  retentionFromDb,
  type ApprovalRequest,
  type DataSummary,
  type HealthFinding,
  type HealthReport,
  type Role,
  type WorkspaceSettings,
} from '@huddle/shared';
import { one, q, tx, type Queryable } from '../db';
import { config } from '../config';
import { emailConfigured as runtimeEmailConfigured } from './runtimeConfig';
import { badRequest } from './errors';
import { z } from './validate';
import { audit } from './audit';
import { botSay } from './bots';
import { emit, kickFromWorkspace, rooms } from '../realtime';
import { MEMBER_SELECT, toMember } from './serialize';
import type { Tenant } from './tenant';

// ---------------------------------------------------------------- settings

const ApprovalAud = z.enum(['everyone', 'admins', 'everyone_with_approval']);

/** Settings validation added by control; spread into the workspace PATCH schema (overrides the 2-value audiences). */
export const controlSettingsShape = {
  whoCanCreatePublicChannels: ApprovalAud,
  whoCanCreatePrivateChannels: ApprovalAud,
  whoCanInvite: ApprovalAud,
  recommend2fa: z.boolean(),
  guestExpiryDays: z.number().int().min(1).max(3650).nullable(),
};

// ---------------------------------------------------------------- guest expiry

const MAX_GUEST_DAYS = 3650;

/** Validate a requested guest expiry (must be in the future, within 10 years). */
export function checkGuestExpiry(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw badRequest('Invalid expiry date');
  if (d.getTime() <= Date.now()) throw badRequest('Pick an expiry date in the future');
  if (d.getTime() > Date.now() + MAX_GUEST_DAYS * 86_400_000) throw badRequest('Guest access can last at most 10 years');
  return d.toISOString();
}

/** The guest expiry an invite gets: what the inviter picked, else the workspace default, else none. */
export function inviteGuestExpiry(s: WorkspaceSettings, role: string, input: string | null | undefined): string | null {
  if (role !== 'guest') return null;
  if (input !== undefined) return checkGuestExpiry(input);
  return s.guestExpiryDays ? daysFromNow(s.guestExpiryDays) : null;
}

/** On joining via an invite: remember who invited them, and carry a guest invite's expiry over. */
export async function recordInviteAccepted(db: Queryable, inv: { workspace_id: string; role: string; invited_by: string | null; guest_expires_at?: string | null; guest_kind?: string | null }, uid: string) {
  await q(
    `UPDATE workspace_members SET invited_by=$3, guest_expires_at=$4, guest_expiry_warned_at=NULL, guest_expired_at=NULL, guest_kind=$5
     WHERE workspace_id=$1 AND user_id=$2`,
    [inv.workspace_id, uid, inv.invited_by, inv.role === 'guest' ? inv.guest_expires_at ?? null : null, inv.role === 'guest' ? inv.guest_kind ?? 'multi' : 'multi'], // chan: guest_kind
    db,
  );
}

/** Active admins and owners (not bots). */
export async function adminIds(workspaceId: string, db?: Queryable): Promise<string[]> {
  const rows = await q<{ user_id: string }>(
    `SELECT wm.user_id FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id=$1 AND wm.role IN ('owner','admin') AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
    [workspaceId],
    db,
  );
  return rows.map((r) => r.user_id);
}

/** Who hears about a guest's expiry: the person who invited them, else the admins. */
async function expiryRecipients(db: Queryable, workspaceId: string, inviterId: string | null): Promise<string[]> {
  if (inviterId) {
    const ok = await one(
      `SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND deactivated_at IS NULL AND role <> 'guest'`,
      [workspaceId, inviterId],
      db,
    );
    if (ok) return [inviterId];
  }
  return adminIds(workspaceId, db);
}

const dateLabel = (iso: string) => new Date(iso).toISOString().slice(0, 10);

/**
 * Warn inviters 3 days before a guest's access ends, and deactivate guests whose access ended.
 * Safe to run on several instances at once (rows are locked with SKIP LOCKED).
 */
export async function runGuestExpiry(): Promise<{ warned: number; expired: number }> {
  const warned = await tx(async (c) => {
    const rows = await q(
      `SELECT wm.workspace_id, wm.user_id, wm.invited_by, wm.guest_expires_at, u.display_name, w.name AS ws_name
       FROM workspace_members wm JOIN users u ON u.id = wm.user_id JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.role='guest' AND wm.deactivated_at IS NULL AND wm.guest_expiry_warned_at IS NULL
         AND wm.guest_expires_at > now() AND wm.guest_expires_at <= now() + make_interval(days => $1)
       ORDER BY wm.guest_expires_at LIMIT 200
       FOR UPDATE OF wm SKIP LOCKED`,
      [GUEST_EXPIRY_WARNING_DAYS],
      c,
    );
    const deliveries: (() => void)[] = [];
    for (const r of rows) {
      await q(`UPDATE workspace_members SET guest_expiry_warned_at=now() WHERE workspace_id=$1 AND user_id=$2`, [r.workspace_id, r.user_id], c);
      for (const to of await expiryRecipients(c, r.workspace_id, r.invited_by)) {
        const text = `Heads up: guest **${r.display_name}** loses access to ${r.ws_name} on ${dateLabel(r.guest_expires_at)}. An admin can extend it in Admin → Members.`;
        deliveries.push((await botSay(r.workspace_id, to, text, { db: c })).deliver);
      }
    }
    return { count: rows.length, deliveries };
  });
  warned.deliveries.forEach((d) => d());

  const expired = await tx(async (c) => {
    const rows = await q(
      `SELECT wm.workspace_id, wm.user_id, wm.invited_by, wm.guest_expires_at, u.display_name, w.name AS ws_name
       FROM workspace_members wm JOIN users u ON u.id = wm.user_id JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.role='guest' AND wm.deactivated_at IS NULL AND wm.guest_expires_at <= now()
       ORDER BY wm.guest_expires_at LIMIT 200
       FOR UPDATE OF wm SKIP LOCKED`,
      [],
      c,
    );
    const deliveries: (() => void)[] = [];
    for (const r of rows) {
      await q(
        `UPDATE workspace_members SET deactivated_at=now(), guest_expired_at=now() WHERE workspace_id=$1 AND user_id=$2`,
        [r.workspace_id, r.user_id],
        c,
      );
      await audit(r.workspace_id, null, 'member.guest_expired', { type: 'user', id: r.user_id }, { expiredAt: r.guest_expires_at }, c);
      for (const to of await expiryRecipients(c, r.workspace_id, r.invited_by)) {
        const text = `Guest **${r.display_name}**'s access to ${r.ws_name} ended today, so they've been deactivated. An admin can extend it in Admin → Members to let them back in.`;
        deliveries.push((await botSay(r.workspace_id, to, text, { db: c })).deliver);
      }
    }
    return { rows, deliveries };
  });
  expired.deliveries.forEach((d) => d());
  for (const r of expired.rows) await dropMember(r.workspace_id, r.user_id);
  return { warned: warned.count, expired: expired.rows.length };
}

/** After deactivating someone: drop their live connections and tell everyone's member lists. */
export async function dropMember(workspaceId: string, userId: string) {
  const chans = await q(`SELECT channel_id FROM channel_members WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, userId]);
  kickFromWorkspace(userId, workspaceId, chans.map((c) => c.channel_id));
  await emitMember(workspaceId, userId);
}

export async function emitMember(workspaceId: string, userId: string) {
  const row = await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [workspaceId, userId]);
  if (row) await emitMemberUpdated(workspaceId, toMember(row)); // harden: per-viewer visibility
  return row ? toMember(row) : null;
}

// ---------------------------------------------------------------- requests

export const REQUEST_SELECT = `
  SELECT r.*, ru.display_name AS requester_name, du.display_name AS decided_by_name
  FROM approval_requests r
  LEFT JOIN users ru ON ru.id = r.requester_id
  LEFT JOIN users du ON du.id = r.decided_by`;

export function toRequest(r: any, viewer?: { userId: string; role: Role }): ApprovalRequest {
  const result = r.result ?? null;
  // The invite link is a credential: only admins and the requester see it.
  const showLink = !viewer || viewer.role === 'owner' || viewer.role === 'admin' || viewer.userId === r.requester_id;
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    kind: r.kind,
    status: r.status,
    requesterId: r.requester_id,
    requesterName: r.requester_name ?? null,
    details: r.details,
    reason: r.reason,
    decidedBy: r.decided_by,
    decidedByName: r.decided_by_name ?? null,
    decisionNote: r.decision_note,
    result: result && !showLink ? { ...result, inviteUrl: undefined } : result,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
  };
}

/** Push a request change to every admin's devices and to the requester's. */
export async function emitRequest(workspaceId: string, requestId: string) {
  const io = emit();
  if (!io) return;
  const row = await one(`${REQUEST_SELECT} WHERE r.id=$1 AND r.workspace_id=$2`, [requestId, workspaceId]);
  if (!row) return;
  const request = toRequest(row);
  const targets = new Set([...(await adminIds(workspaceId)), row.requester_id as string]);
  io.to([...targets].map((u) => rooms.member(workspaceId, u))).emit('request.updated', { workspaceId, request });
}

// ---------------------------------------------------------------- health check

function emailConfigured() {
  return runtimeEmailConfigured();
}

const LIMIT = 20;

/** `limit` caps the listed items per finding (pass Infinity to get every one, e.g. to apply a fix). */
export async function computeHealth(t: Tenant, limit = LIMIT): Promise<HealthReport> {
  const w = t.workspace.id;
  const s = t.settings;
  const H = HEALTH_THRESHOLDS;
  const [inactiveGuests, noExpiry, empty, stale, privNoAdmin, no2fa, invites, owners] = await Promise.all([
    q(
      `SELECT wm.user_id AS id, u.display_name AS label FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id=$1 AND wm.role='guest' AND wm.deactivated_at IS NULL AND NOT u.is_bot
         AND COALESCE(wm.last_seen_at, wm.joined_at) < now() - make_interval(days => $2)
       ORDER BY u.display_name`,
      [w, H.inactiveGuestDays],
    ),
    q(
      `SELECT wm.user_id AS id, u.display_name AS label FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id=$1 AND wm.role='guest' AND wm.deactivated_at IS NULL AND NOT u.is_bot AND wm.guest_expires_at IS NULL
       ORDER BY u.display_name`,
      [w],
    ),
    q(
      `SELECT c.id, c.name AS label FROM channels c
       WHERE c.workspace_id=$1 AND c.kind IN ('public','private') AND NOT c.is_archived
         AND NOT EXISTS (SELECT 1 FROM channel_members cm JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
                         WHERE cm.channel_id = c.id AND wm.deactivated_at IS NULL)
       ORDER BY c.name`,
      [w],
    ),
    q(
      `SELECT c.id, c.name AS label FROM channels c
       WHERE c.workspace_id=$1 AND c.kind IN ('public','private') AND NOT c.is_archived AND NOT c.is_default
         AND c.created_at < now() - make_interval(days => $2)
         AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.channel_id = c.id AND m.parent_id IS NULL AND m.created_at > now() - make_interval(days => $2))
       ORDER BY c.name`,
      [w, H.staleChannelDays],
    ),
    q(
      `SELECT c.id, c.name AS label FROM channels c
       WHERE c.workspace_id=$1 AND c.kind='private' AND NOT c.is_archived
         AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM channel_members cm JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
                         WHERE cm.channel_id = c.id AND wm.role IN ('owner','admin') AND wm.deactivated_at IS NULL)
       ORDER BY c.name`,
      [w],
    ),
    s.recommend2fa || s.require2fa
      ? q(
          `SELECT wm.user_id AS id, u.display_name AS label FROM workspace_members wm JOIN users u ON u.id = wm.user_id
           WHERE wm.workspace_id=$1 AND wm.deactivated_at IS NULL AND NOT u.is_bot AND u.totp_enabled_at IS NULL
           ORDER BY u.display_name`,
          [w],
        )
      : Promise.resolve([]),
    q(
      `SELECT id, COALESCE(email, 'Shareable link') AS label FROM invites
       WHERE workspace_id=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
         AND created_at < now() - make_interval(days => $2)
       ORDER BY created_at`,
      [w, H.staleInviteDays],
    ),
    q(
      `SELECT wm.user_id AS id, u.display_name AS label FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id=$1 AND wm.role='owner' AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
      [w],
    ),
  ]);

  const findings: HealthFinding[] = [];
  const add = (f: Omit<HealthFinding, 'count' | 'items'>, rows: { id: string; label: string }[]) =>
    findings.push({ ...f, count: rows.length, items: rows.slice(0, limit).map((r) => ({ id: r.id, label: r.label })) });
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

  if (inactiveGuests.length)
    add(
      {
        id: 'inactive_guests',
        severity: 'warning',
        title: `${n(inactiveGuests.length, 'guest hasn’t', 'guests haven’t')} been here in ${H.inactiveGuestDays}+ days`,
        detail: 'Guests who no longer need access are a common way old projects leak. Deactivate them; you can reactivate anyone later.',
        fix: { action: 'deactivate_inactive_guests', label: 'Deactivate them', confirm: 'They are signed out of this workspace immediately. Their messages stay.' },
      },
      inactiveGuests,
    );
  if (noExpiry.length) {
    const days = s.guestExpiryDays ?? 30;
    add(
      {
        id: 'guests_without_expiry',
        severity: 'info',
        title: `${n(noExpiry.length, 'guest has', 'guests have')} no expiry date`,
        detail: 'Guest access that ends by itself means nobody has to remember to remove it.',
        fix: { action: 'set_guest_expiry', label: `Expire in ${days} days`, confirm: `Their access will end in ${days} days unless an admin extends it. Whoever invited them gets a reminder first.` },
      },
      noExpiry,
    );
  }
  if (empty.length)
    add(
      {
        id: 'empty_channels',
        severity: 'info',
        title: `${n(empty.length, 'channel has', 'channels have')} no members`,
        detail: 'Nobody can see these. Archiving keeps their history but takes them out of the way.',
        fix: { action: 'archive_empty_channels', label: 'Archive them', confirm: 'They become read-only. You can unarchive them in Admin → Channels.' },
        link: { tab: 'channels', label: 'Review channels' },
      },
      empty,
    );
  if (stale.length)
    add(
      {
        id: 'stale_channels',
        severity: 'info',
        title: `${n(stale.length, 'channel has', 'channels have')} been quiet for ${H.staleChannelDays}+ days`,
        detail: 'Archive channels that have done their job, so the sidebar stays short. History is kept.',
        fix: { action: 'archive_stale_channels', label: 'Archive them', confirm: 'They become read-only and leave everyone’s sidebar. You can unarchive them later.' },
        link: { tab: 'channels', label: 'Review channels' },
      },
      stale,
    );
  if (privNoAdmin.length)
    add(
      {
        id: 'private_channels_without_admin',
        severity: 'info',
        title: `${n(privNoAdmin.length, 'private channel has', 'private channels have')} no admin or owner in it`,
        detail: 'That’s fine if intended — but if the people in it leave, nobody can manage it. Ask a member to add an admin.',
        link: { tab: 'channels', label: 'Open Channels' },
      },
      privNoAdmin,
    );
  if (no2fa.length)
    add(
      {
        id: 'members_without_2fa',
        severity: 'warning',
        title: s.require2fa
          ? `${n(no2fa.length, 'person needs', 'people need')} to set up two-factor authentication before they can get in`
          : `${n(no2fa.length, 'person hasn’t', 'people haven’t')} turned on two-factor authentication`,
        detail: s.require2fa
          ? 'Two-factor authentication is required here. They’re asked to set it up when they next open the workspace.'
          : 'Two-factor authentication is recommended in this workspace. Remind them, or require it.',
        link: { tab: 'security', label: 'Security settings' },
      },
      no2fa,
    );
  if (!emailConfigured())
    add(
      {
        id: 'email_not_configured',
        severity: 'warning',
        title: 'Email sending isn’t set up',
        detail: 'Invites, password resets and notification emails are only written to the server log. Set SMTP_URL or BREVO_API_KEY on the server (see DEPLOY.md).',
      },
      [],
    );
  if (invites.length)
    add(
      {
        id: 'stale_invites',
        severity: 'info',
        title: `${n(invites.length, 'invite has', 'invites have')} been pending for ${H.staleInviteDays}+ days`,
        detail: 'Unused invite links can still be used by anyone who has them. Revoke the ones nobody needs.',
        fix: { action: 'revoke_stale_invites', label: 'Revoke them', confirm: 'Those links stop working immediately.' },
        link: { tab: 'members', label: 'See invites' },
      },
      invites,
    );
  if (owners.length === 1)
    add(
      {
        id: 'single_owner',
        severity: 'warning',
        title: 'Only one person owns this workspace',
        detail: 'If they lose access, nobody can add owners, transfer ownership or delete the workspace. Make a second owner.',
        link: { tab: 'members', label: 'Open Members' },
      },
      owners,
    );

  return { checkedAt: new Date().toISOString(), findings, passed: HEALTH_CHECK_COUNT - findings.length, total: HEALTH_CHECK_COUNT };
}

// ---------------------------------------------------------------- your data

function databaseLocation(): { host: string; name: string } {
  try {
    const u = new URL(config.databaseUrl);
    return { host: u.port ? `${u.hostname}:${u.port}` : u.hostname || 'localhost', name: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres' };
  } catch {
    return { host: 'unknown', name: 'unknown' };
  }
}

export async function dataSummary(t: Tenant): Promise<DataSummary> {
  const w = t.workspace.id;
  const [files, members, channels, messages, overrides] = await Promise.all([
    one(`SELECT count(*)::int AS n, COALESCE(sum(size), 0)::bigint AS bytes FROM attachments WHERE workspace_id=$1`, [w]),
    one(
      `SELECT count(*)::int AS n FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id=$1 AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
      [w],
    ),
    one(`SELECT count(*)::int AS n FROM channels WHERE workspace_id=$1 AND kind IN ('public','private') AND NOT is_archived`, [w]),
    one(`SELECT count(*)::int AS n, min(created_at) AS oldest FROM messages WHERE workspace_id=$1`, [w]),
    q(`SELECT id, name, kind, retention_days FROM channels WHERE workspace_id=$1 AND kind IN ('public','private') AND retention_days IS NOT NULL ORDER BY name`, [w]),
  ]);
  return {
    selfHosted: true,
    database: { engine: 'PostgreSQL', ...databaseLocation() },
    files: storageLocation(files.n, Number(files.bytes)), // scale: disk or S3-compatible bucket
    counts: { members: members.n, channels: channels.n, messages: messages.n },
    oldestMessageAt: messages.oldest ?? null,
    retention: {
      workspaceDays: t.settings.messageRetentionDays,
      overrides: overrides.map((c) => ({ channelId: c.id, name: c.name, kind: c.kind, retentionDays: retentionFromDb(c.retention_days) })),
    },
    exportIncludesDms: t.role === 'owner',
    canDeleteWorkspace: t.role === 'owner',
  };
}
