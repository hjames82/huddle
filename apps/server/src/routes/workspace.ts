import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { canChangeRole, canInvite, emailDomainAllowed, mergeSettings, ROLES } from '@huddle/shared';
import { one, q, tx } from '../db';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { hit, LIMITS } from '../lib/ratelimit';
import { parse, z } from '../lib/validate';
import { MEMBER_SELECT, toMember, toWorkspace } from '../lib/serialize';
import { requireAdmin } from '../lib/tenant';
import { audit } from '../lib/audit';
import { config } from '../config';
import { emit, kickFromWorkspace, onlineIn, rooms } from '../realtime';
import { auditSecurityPolicy, authSettingsShape, checkSecurityPolicyChange } from './auth';
import { sendInviteEmail } from '../lib/security';
import { controlSettingsShape, inviteGuestExpiry } from '../lib/control';
import { actionsSettingsShape } from './actions';
import { MAX_AI_PER_HOUR } from '@huddle/shared';
import { checkUploadCap } from '../lib/platform';
import { canActOnMember, ownerOnlyChanges, OWNER_ONLY_NOTE } from '@huddle/shared';
import { demoteToGuest, emitMemberUpdated, memberFor, offerableChannels, refreshRoleRooms, removeWorkspaceFiles, visibleMembers } from '../lib/harden';
import { appsSettingsShape } from '../lib/apps/settings';
import { mcpSettingsShape } from '../lib/mcp/settings';
import { workflowsSettingsShape } from '../lib/workflows/settings';
import { chanSettingsShape, checkGuestInvite } from '../lib/chan';
import { pageReq } from '../lib/scale/paginate';
import { auditPage, membersPage } from '../lib/scale/lists';
import { assertNoActiveHolds } from '../lib/scale/holds';
import { cancelWorkspaceBilling } from '../lib/billing';

const Aud = z.enum(['everyone', 'admins']);
const SettingsPatch = z
  .object({
    // whoCanCreatePublicChannels / whoCanCreatePrivateChannels / whoCanInvite: see controlSettingsShape
    allowedEmailDomains: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'invalid domain')).max(50),
    autoJoinAllowedDomains: z.boolean(),
    allowGuests: z.boolean(),
    allowDirectMessages: z.boolean(),
    messageEditWindowMinutes: z.number().int().min(0).max(525600).nullable(),
    whoCanDeleteMessages: z.enum(['author_and_admins', 'admins_only']),
    messageRetentionDays: z.number().int().min(1).max(36500).nullable(),
    features: z.object({ threads: z.boolean(), reactions: z.boolean(), fileUploads: z.boolean(), pins: z.boolean() }).partial(),
    maxFileSizeMb: z.number().int().min(1).max(1024),
    welcomeMessage: z.string().max(2000),
    whoCanManageUserGroups: Aud,
    whoCanAddEmoji: Aud,
    ...authSettingsShape,
    // ---- notify
    defaultNotifyLevel: z.enum(['all', 'mentions', 'none']),
    largeChannelSize: z.number().int().min(2).max(100000),
    whoCanBroadcastInLargeChannels: Aud,
    ...controlSettingsShape,
    ...actionsSettingsShape, // ---- actions
    // ---- giphy
    gifs: z.object({ enabled: z.boolean(), rating: z.enum(['g', 'pg', 'pg-13', 'r']) }).strict(),
    // ---- inbox
    aiSummaries: z.boolean(),
    // ---- platform
    aiSummariesPerHour: z.number().int().min(1).max(MAX_AI_PER_HOUR),
    // ---- harden
    showEmailTo: z.enum(['everyone', 'members', 'admins']),
    guestsCanMessageAnyone: z.boolean(),
    ...appsSettingsShape, // ---- apps
    // ---- dataio
    emailToChannels: z.boolean(),
    channelFeeds: z.boolean(),
    ...mcpSettingsShape, // ---- mcp
    ...workflowsSettingsShape, // ---- workflows
    ...chanSettingsShape, // ---- chan
    clientsSeeSameCompany: z.boolean(), // ---- clients
  })
  .partial()
  .strict();

export async function workspaceRoutes(app: FastifyInstance) {
  app.get('/', async (req) => {
    const t = req.tenant;
    const m = await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [t.workspace.id, t.userId]);
    return { workspace: { ...t.workspace, role: t.role }, member: toMember(m) };
  });

  app.patch('/', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const b = parse(
      z.object({ name: z.string().trim().min(1).max(80).optional(), iconUrl: z.string().url().nullable().optional(), settings: SettingsPatch.optional() }).strict(),
      req.body,
    );
    // harden: security, retention and contact-detail policies are owner-only (unchanged values may be sent along).
    if (t.role !== 'owner' && ownerOnlyChanges(t.settings, b.settings as any).length) throw forbidden(OWNER_ONLY_NOTE);
    checkSecurityPolicyChange(req, b.settings as any);
    // platform: the install-wide upload cap (only checked when the limit changes, so other edits always save).
    if (b.settings?.maxFileSizeMb !== t.settings.maxFileSizeMb) checkUploadCap(b.settings?.maxFileSizeMb);
    const settings = mergeSettings(t.settings, b.settings as any);
    const row = await one(
      `UPDATE workspaces SET name=COALESCE($2,name), icon_url=CASE WHEN $3::boolean THEN $4 ELSE icon_url END, settings=$5
       WHERE id=$1 RETURNING *`,
      [t.workspace.id, b.name ?? null, b.iconUrl !== undefined, b.iconUrl ?? null, settings],
    );
    const changed = Object.keys(b.settings ?? {});
    await audit(t.workspace.id, t.userId, 'workspace.updated', { type: 'workspace', id: t.workspace.id }, {
      name: b.name,
      settings: changed.length ? Object.fromEntries(changed.map((k) => [k, (settings as any)[k]])) : undefined,
    });
    await auditSecurityPolicy(t, t.settings, settings);
    emit()?.to(rooms.ws(t.workspace.id)).emit('workspace.updated', { workspaceId: t.workspace.id });
    return { workspace: toWorkspace(row) };
  });

  app.delete('/', async (req, reply) => {
    const t = req.tenant;
    if (t.role !== 'owner') throw forbidden('Only the workspace owner can delete it');
    await assertNoActiveHolds(t.workspace.id); // scale: content under legal hold can't be deleted
    await cancelWorkspaceBilling(t.workspace.id); // billing: a deleted workspace is never charged again
    await q(`DELETE FROM workspaces WHERE id=$1`, [t.workspace.id]);
    await removeWorkspaceFiles(t.workspace.id); // harden: rows' files are queued by triggers; drop the folder too
    reply.code(204);
  });

  // ---- members
  app.get('/members', async (req) => {
    const t = req.tenant;
    const isAdmin = t.role === 'owner' || t.role === 'admin';
    // scale (P1-2): ?limit=&cursor= (&q=) pages by name; without limit the whole list, as before.
    const pg = pageReq(req.query, 2);
    if (pg.limit) {
      const qText = String((req.query as any)?.q ?? '').trim().slice(0, 100);
      const page = await membersPage(t, pg, qText, isAdmin, String((req.query as any)?.bots ?? '') === '0');
      return { members: page.members, nextCursor: page.nextCursor };
    }
    const rows = await q(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 ORDER BY u.display_name`, [t.workspace.id]);
    const online = new Set(onlineIn(t.workspace.id));
    // harden: guests only see people they share a conversation with; email/phone per showEmailTo.
    const members = await visibleMembers(
      t,
      rows
        .map((r) => toMember(r))
        // Deactivated people are only listed for admins.
        .filter((m) => isAdmin || !m.deactivated),
    );
    return { members: members.map((m) => ({ ...m, online: online.has(m.userId) })) };
  });

  app.patch('/members/me', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({ title: z.string().max(80), statusText: z.string().max(100), statusEmoji: z.string().max(16) }).partial().strict(),
      req.body,
    );
    const row = await one(
      `UPDATE workspace_members SET title=COALESCE($3,title), status_text=COALESCE($4,status_text), status_emoji=COALESCE($5,status_emoji)
       WHERE workspace_id=$1 AND user_id=$2 RETURNING *`,
      [t.workspace.id, t.userId, b.title ?? null, b.statusText ?? null, b.statusEmoji ?? null],
    );
    const m = toMember({ ...(await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [t.workspace.id, t.userId])), ...row });
    await emitMemberUpdated(t.workspace.id, m);
    return { member: m };
  });

  app.delete('/members/me', async (req, reply) => {
    const t = req.tenant;
    if (t.role === 'owner') {
      const owners = await one(`SELECT count(*)::int AS n FROM workspace_members WHERE workspace_id=$1 AND role='owner' AND deactivated_at IS NULL`, [t.workspace.id]);
      if (owners.n <= 1) throw badRequest('Transfer ownership before leaving — every workspace needs an owner');
    }
    const chans = await q(`DELETE FROM channel_members WHERE workspace_id=$1 AND user_id=$2 RETURNING channel_id`, [t.workspace.id, t.userId]);
    await q(`DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, t.userId]);
    await audit(t.workspace.id, t.userId, 'member.left', { type: 'user', id: t.userId });
    kickFromWorkspace(t.userId, t.workspace.id, chans.map((c) => c.channel_id));
    reply.code(204);
  });

  /** Admin: change role or (de)activate a member. */
  app.patch('/members/:uid', async (req) => {
    const t = req.tenant;
    const { uid } = req.params as { uid: string };
    const b = parse(
      z
        .object({
          role: z.enum(ROLES as [string, ...string[]]).optional(),
          deactivated: z.boolean().optional(),
          // harden: demoting to guest — the public/private channels they keep (they leave the rest).
          channelIds: z.array(z.string().uuid()).max(500).optional(),
        })
        .strict(),
      req.body,
    );
    const target = await one(`SELECT * FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid]).catch(() => null);
    if (!target) throw notFound('Member not found');
    if (uid === t.userId) throw badRequest('You cannot change your own role or deactivate yourself');
    if (!canChangeRole(t.role, target.role, b.role as any) || !canActOnMember(t.role, target.role)) throw forbidden();
    if (b.role === 'guest' && !t.settings.allowGuests) throw badRequest('Guests are turned off in this workspace');
    const demoting = b.role === 'guest' && target.role !== 'guest';
    if (demoting && !b.channelIds?.length) throw badRequest('Pick the channels this person keeps as a guest', 'channels_required');
    if (demoting) await demoteToGuest(t.workspace.id, t.userId, uid, target.role, b.channelIds!);
    await tx(async (c) => {
      if (b.role && b.role !== target.role && !demoting) {
        await q(`UPDATE workspace_members SET role=$3 WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid, b.role], c);
        await audit(t.workspace.id, t.userId, 'member.role_changed', { type: 'user', id: uid }, { from: target.role, to: b.role }, c);
      }
      if (b.deactivated !== undefined && b.deactivated !== !!target.deactivated_at) {
        await q(
          `UPDATE workspace_members SET deactivated_at=${b.deactivated ? 'now()' : 'NULL'} WHERE workspace_id=$1 AND user_id=$2`,
          [t.workspace.id, uid],
          c,
        );
        await audit(t.workspace.id, t.userId, b.deactivated ? 'member.deactivated' : 'member.reactivated', { type: 'user', id: uid }, {}, c);
      }
    });
    if (b.deactivated) {
      const chans = await q(`SELECT channel_id FROM channel_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid]);
      kickFromWorkspace(uid, t.workspace.id, chans.map((c) => c.channel_id));
    } else if (b.role && b.role !== target.role && !demoting) {
      refreshRoleRooms(t.workspace.id, uid, b.role as any); // harden: members-only / admins-only rooms follow the role
      emit()?.to(rooms.member(t.workspace.id, uid)).emit('workspace.updated', { workspaceId: t.workspace.id });
    }
    const m = toMember(await one(`${MEMBER_SELECT} WHERE wm.workspace_id=$1 AND wm.user_id=$2`, [t.workspace.id, uid]));
    await emitMemberUpdated(t.workspace.id, m);
    return { member: memberFor(t)(m) };
  });

  // ---- invites
  app.post('/invites', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({
        email: z.string().trim().toLowerCase().email().optional(),
        role: z.enum(ROLES as [string, ...string[]]).default('member'),
        channelIds: z.array(z.string().uuid()).max(50).default([]),
        guestExpiresAt: z.string().datetime({ offset: true }).nullable().optional(),
        guestKind: z.enum(['multi', 'single']).default('multi'), // chan
      }),
      req.body,
    );
    await checkGuestInvite(t, b); // chan: single-channel guests get exactly one channel; who can add guests to channels
    if (!canInvite(t.role, t.settings, b.role as any)) throw forbidden('You cannot send this kind of invite');
    await hit(`invite:${t.workspace.id}:${t.userId}`, LIMITS.invitesPerUser);
    if (b.email) await hit(`invite-to:${t.workspace.id}:${b.email}`, LIMITS.invitesPerAddress);
    if (b.email && !emailDomainAllowed(b.email, t.settings)) throw badRequest('That email domain is not allowed in this workspace');
    if (b.role === 'guest' && b.channelIds.length === 0) throw badRequest('Pick at least one channel for a guest');
    // harden (P0-1): only channels the inviter can see — public ones, private ones they're in (admins: any).
    const offerable = await offerableChannels(t.workspace.id, t.userId, t.role, b.channelIds);
    if (offerable.length !== new Set(b.channelIds).size) throw badRequest('You can only add people to channels you can see', 'channel_not_offerable');
    const valid = offerable.map((id) => ({ id }));
    const token = randomBytes(18).toString('base64url');
    const row = await one(
      `INSERT INTO invites (workspace_id, email, token, role, channel_ids, invited_by, expires_at, guest_expires_at, guest_kind)
       VALUES ($1,$2,$3,$4,$5,$6, now() + interval '14 days', $7, $8) RETURNING *`,
      [t.workspace.id, b.email ?? null, token, b.role, valid.map((v) => v.id), t.userId, inviteGuestExpiry(t.settings, b.role, b.guestExpiresAt), b.role === 'guest' ? b.guestKind : 'multi'],
    );
    await audit(t.workspace.id, t.userId, 'invite.created', { type: 'invite', id: row.id }, { email: b.email, role: b.role });
    // The link is also returned so it can be shared anywhere; email-targeted invites are emailed too.
    await sendInviteEmail(t.workspace.id, t.userId, row, `${config.appUrl}/invite/${token}`);
    return { invite: toInvite(row), url: `${config.appUrl}/invite/${token}` };
  });

  app.get('/invites', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const rows = await q(
      `SELECT * FROM invites WHERE workspace_id=$1 AND revoked_at IS NULL AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC`,
      [t.workspace.id],
    );
    return { invites: rows.map(toInvite) };
  });

  app.delete('/invites/:id', async (req, reply) => {
    const t = req.tenant;
    requireAdmin(t);
    const { id } = req.params as { id: string };
    const r = await q(`UPDATE invites SET revoked_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING id`, [id, t.workspace.id]).catch(() => []);
    if (!r.length) throw notFound('Invite not found');
    await audit(t.workspace.id, t.userId, 'invite.revoked', { type: 'invite', id });
    reply.code(204);
  });

  // ---- admin insight
  app.get('/audit-log', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    // scale (P1-2): ?limit=&cursor= (&action=&from=&to=) pages; ?before= (100 at a time) as before.
    const pg = pageReq(req.query, 2);
    if (pg.limit) return auditPage(t.workspace.id, pg, req.query);
    // An unparseable ?before= used to reach Postgres as a timestamptz and fail with a 500.
    const { before } = parse(z.object({ before: z.string().datetime({ offset: true }).optional() }), req.query);
    const rows = await q(
      `SELECT a.*, u.display_name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.workspace_id=$1 AND ($2::timestamptz IS NULL OR a.created_at < $2)
       ORDER BY a.created_at DESC LIMIT 100`,
      [t.workspace.id, before ?? null],
    );
    return {
      entries: rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspace_id,
        actorId: r.actor_id,
        actorName: r.actor_name,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        metadata: r.metadata,
        createdAt: r.created_at,
      })),
    };
  });

  app.get('/stats', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const w = t.workspace.id;
    const [m, a, c, msg, byDay] = await Promise.all([
      one(`SELECT count(*)::int n FROM workspace_members WHERE workspace_id=$1 AND deactivated_at IS NULL`, [w]),
      one(`SELECT count(DISTINCT user_id)::int n FROM messages WHERE workspace_id=$1 AND created_at > now() - interval '7 days'`, [w]),
      one(`SELECT count(*)::int n FROM channels WHERE workspace_id=$1 AND kind IN ('public','private') AND NOT is_archived`, [w]),
      one(`SELECT count(*)::int n FROM messages WHERE workspace_id=$1 AND created_at > now() - interval '7 days'`, [w]),
      q(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day, count(m.id)::int AS count
         FROM generate_series(current_date - 13, current_date, interval '1 day') d
         LEFT JOIN messages m ON m.workspace_id=$1 AND m.created_at >= d AND m.created_at < d + interval '1 day'
         GROUP BY d ORDER BY d`,
        [w],
      ),
    ]);
    return { stats: { members: m.n, activeMembers7d: a.n, channels: c.n, messages7d: msg.n, messagesByDay: byDay } };
  });

  /** Full JSON export of public & private channel history. Owners can also export DMs. */
  app.get('/export', async (req, reply) => {
    const t = req.tenant;
    requireAdmin(t);
    if (t.role !== 'owner') throw forbidden('Only workspace owners can export workspace data'); // harden (P0-15)
    const kinds = t.role === 'owner' ? ['public', 'private', 'dm', 'group_dm'] : ['public', 'private'];
    const [members, channels, messages] = await Promise.all([
      q(`${MEMBER_SELECT} WHERE wm.workspace_id=$1`, [t.workspace.id]),
      q(`SELECT * FROM channels WHERE workspace_id=$1 AND kind = ANY($2)`, [t.workspace.id, kinds]),
      q(
        `SELECT m.id, m.channel_id, m.user_id, m.parent_id, m.body, m.created_at, m.edited_at FROM messages m
         JOIN channels c ON c.id = m.channel_id WHERE m.workspace_id=$1 AND c.kind = ANY($2) ORDER BY m.created_at`,
        [t.workspace.id, kinds],
      ),
    ]);
    await audit(t.workspace.id, t.userId, 'workspace.exported', { type: 'workspace', id: t.workspace.id }, { messages: messages.length });
    reply.header('Content-Disposition', `attachment; filename="${t.workspace.slug}-export.json"`);
    return {
      exportedAt: new Date().toISOString(),
      workspace: t.workspace,
      members: members.map(toMember),
      channels: channels.map((c) => ({ id: c.id, name: c.name, kind: c.kind, topic: c.topic, createdAt: c.created_at, isArchived: c.is_archived })),
      messages,
    };
  });
}

export function toInvite(r: any) {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    email: r.email,
    token: r.token,
    role: r.role,
    channelIds: r.channel_ids,
    invitedBy: r.invited_by,
    expiresAt: r.expires_at,
    usedAt: r.used_at,
    createdAt: r.created_at,
    guestExpiresAt: r.guest_expires_at ?? null,
    ...(r.role === 'guest' ? { guestKind: r.guest_kind ?? 'multi' } : {}), // chan
    ...(r.is_client ? { isClient: true, clientCompany: r.client_company ?? '' } : {}), // clients
  };
}
