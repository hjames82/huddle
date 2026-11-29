import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import {
  canCreateChannel,
  canInvite,
  canRequestChannel,
  canRequestInvite,
  DEFAULT_WORKSPACE_SETTINGS,
  daysFromNow,
  describeRequest,
  emailDomainAllowed,
  findPreset,
  isAdmin,
  MAX_PENDING_REQUESTS_PER_PERSON,
  mergeSettings,
  normalizeChannelName,
  presetChanges,
  presetPatch,
  retentionFromDb,
  retentionToDb,
  settingValueLabel,
  type ChannelRequestDetails,
  type HealthFixAction,
  type InviteRequestDetails,
} from '@huddle/shared';
import { one, q, tx } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { requireAdmin, addChannelMembers, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { botSay } from '../lib/bots';
import { config } from '../config';
import { emit, rooms } from '../realtime';
import { toChannel, toWorkspace } from '../lib/serialize';
import { sendInviteEmail } from '../lib/security';
import { auditSecurityPolicy, checkSecurityPolicyChange } from './auth';
import { broadcastChannel } from './channels';
import {
  adminIds,
  checkGuestExpiry,
  computeHealth,
  dataSummary,
  dropMember,
  emitMember,
  emitRequest,
  REQUEST_SELECT,
  toRequest,
} from '../lib/control';
import { offerableChannels } from '../lib/harden';
import { OWNER_ONLY_NOTE, ownerOnlyChanges } from '@huddle/shared';

const UUID = /^[0-9a-f-]{36}$/;
const Reason = z.string().trim().max(1000).default('');
const Note = z.object({ note: z.string().trim().max(1000).default('') }).strict();

const ChannelRequest = z.object({
  kind: z.literal('channel'),
  details: z
    .object({ name: z.string().min(1).max(80), purpose: z.string().trim().max(1000).default(''), kind: z.enum(['public', 'private']) })
    .strict(),
  reason: Reason,
});
const InviteRequest = z.object({
  kind: z.literal('invite'),
  details: z
    .object({
      email: z.string().trim().toLowerCase().email(),
      role: z.enum(['member', 'guest']),
      channelIds: z.array(z.string().uuid()).max(50).default([]),
      guestExpiresAt: z.string().datetime({ offset: true }).nullable().optional(),
    })
    .strict(),
  reason: Reason,
});
const NewRequest = z.discriminatedUnion('kind', [ChannelRequest, InviteRequest]);

const link = (wid: string, p: string) => `${config.appUrl}/w/${wid}/${p}`;

async function displayName(uid: string) {
  return (await one(`SELECT display_name FROM users WHERE id=$1`, [uid]))?.display_name ?? 'Someone';
}

/** Public channels, plus private ones the person is in: the only channels they may offer a guest. */
async function channelsOfferable(t: Tenant, userId: string, ids: string[]) {
  // harden: one rule for direct invites, requests and invite acceptance (lib/harden/channels.ts).
  // Requests are made by members, so the person is judged as a member even if they were promoted since.
  return offerableChannels(t.workspace.id, userId, 'member', ids);
}

async function loadRequest(t: Tenant, id: string, db?: any, lock = false) {
  if (!UUID.test(id)) throw notFound('Request not found');
  const row = await one(`SELECT * FROM approval_requests WHERE id=$1 AND workspace_id=$2${lock ? ' FOR UPDATE' : ''}`, [id, t.workspace.id], db);
  if (!row) throw notFound('Request not found');
  return row;
}

async function requestResponse(t: Tenant, id: string) {
  const row = await one(`${REQUEST_SELECT} WHERE r.id=$1 AND r.workspace_id=$2`, [id, t.workspace.id]);
  return toRequest(row, t);
}

export async function controlRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- presets
  app.get('/control/presets/:id', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const preset = findPreset((req.params as { id: string }).id);
    if (!preset) throw notFound('Preset not found');
    return { changes: presetChanges(preset, t.settings) };
  });

  /** Apply a preset atomically: one settings update and one audit entry. */
  app.post('/control/presets/:id/apply', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const preset = findPreset((req.params as { id: string }).id);
    if (!preset) throw notFound('Preset not found');
    const { row, before, after, changes } = await tx(async (c) => {
      const cur = await one(`SELECT settings FROM workspaces WHERE id=$1 FOR UPDATE`, [t.workspace.id], c);
      const before = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, cur.settings);
      const changes = presetChanges(preset, before);
      const patch = presetPatch(preset, before);
      // harden: presets that touch owner-only policies (security, retention…) need an owner.
      if (t.role !== 'owner' && ownerOnlyChanges(before, patch).length) throw forbidden(`${OWNER_ONLY_NOTE} This preset changes security or retention policies.`);
      checkSecurityPolicyChange(req, patch);
      const after = mergeSettings(before, patch);
      const row = await one(`UPDATE workspaces SET settings=$2 WHERE id=$1 RETURNING *`, [t.workspace.id, after], c);
      await audit(t.workspace.id, t.userId, 'workspace.preset_applied', { type: 'workspace', id: t.workspace.id }, { preset: preset.name, settings: patch }, c);
      return { row, before, after, changes };
    });
    await auditSecurityPolicy(t, before, after);
    emit()?.to(rooms.ws(t.workspace.id)).emit('workspace.updated', { workspaceId: t.workspace.id });
    return { workspace: toWorkspace(row), changes };
  });

  // ---------------------------------------------------------------- requests & approvals
  app.post('/requests', async (req) => {
    const t = req.tenant;
    const b = parse(NewRequest, req.body);
    const s = t.settings;
    let details: ChannelRequestDetails | InviteRequestDetails;
    if (b.kind === 'channel') {
      const d = b.details;
      if (canCreateChannel(t.role, d.kind, s)) throw badRequest('You can create this channel yourself', 'not_needed');
      if (!canRequestChannel(t.role, d.kind, s)) throw forbidden(`Only admins can create ${d.kind} channels here`);
      const name = normalizeChannelName(d.name);
      if (!name) throw badRequest('Channel names can use letters, numbers, - and _');
      if (await one(`SELECT 1 FROM channels WHERE workspace_id=$1 AND name=$2 AND kind IN ('public','private')`, [t.workspace.id, name]))
        throw conflict(`#${name} already exists`);
      if (await one(`SELECT 1 FROM approval_requests WHERE workspace_id=$1 AND kind='channel' AND status='pending' AND details->>'name' = $2`, [t.workspace.id, name]))
        throw conflict(`Someone already asked for #${name}`);
      details = { name, purpose: d.purpose, kind: d.kind };
    } else {
      const d = b.details;
      if (canInvite(t.role, s, d.role)) throw badRequest('You can send this invite yourself', 'not_needed');
      if (!canRequestInvite(t.role, s, d.role)) throw forbidden('You cannot request this kind of invite');
      if (!emailDomainAllowed(d.email, s)) throw badRequest('That email domain is not allowed in this workspace');
      if (await one(`SELECT 1 FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id=$1 AND lower(u.email)=$2`, [t.workspace.id, d.email]))
        throw badRequest(`${d.email} is already in this workspace`);
      if (await one(`SELECT 1 FROM approval_requests WHERE workspace_id=$1 AND kind='invite' AND status='pending' AND details->>'email' = $2`, [t.workspace.id, d.email]))
        throw conflict(`Someone already asked to invite ${d.email}`);
      let channelIds: string[] = [];
      let guestExpiresAt: string | null = null;
      if (d.role === 'guest') {
        if (!d.channelIds.length) throw badRequest('Pick at least one channel for a guest');
        channelIds = await channelsOfferable(t, t.userId, d.channelIds);
        if (channelIds.length !== new Set(d.channelIds).size) throw badRequest('You can only offer guests channels you can see');
        guestExpiresAt = d.guestExpiresAt !== undefined ? checkGuestExpiry(d.guestExpiresAt) : s.guestExpiryDays ? daysFromNow(s.guestExpiryDays) : null;
      }
      details = { email: d.email, role: d.role, channelIds, guestExpiresAt };
    }
    const pending = await one(`SELECT count(*)::int AS n FROM approval_requests WHERE workspace_id=$1 AND requester_id=$2 AND status='pending'`, [t.workspace.id, t.userId]);
    if (pending.n >= MAX_PENDING_REQUESTS_PER_PERSON) throw badRequest('You have too many requests waiting already');

    const requester = await displayName(t.userId);
    const { id, deliveries } = await tx(async (c) => {
      const row = await one(
        `INSERT INTO approval_requests (workspace_id, kind, requester_id, details, reason) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [t.workspace.id, b.kind, t.userId, details, b.reason],
        c,
      );
      await audit(t.workspace.id, t.userId, 'request.created', { type: 'request', id: row.id }, { kind: b.kind, summary: describeRequest({ kind: b.kind, details }) }, c);
      const deliveries: (() => void)[] = [];
      const what = describeRequest({ kind: b.kind, details }).replace(/^./, (ch) => ch.toLowerCase());
      const why = b.reason ? `\n> ${b.reason.replace(/\n/g, ' ')}` : '';
      for (const a of await adminIds(t.workspace.id, c)) {
        const text = `**${requester}** asked to ${what}.${why}\nReview it in Admin → Requests: ${link(t.workspace.id, 'admin/requests')}`;
        deliveries.push((await botSay(t.workspace.id, a, text, { db: c })).deliver);
      }
      return { id: row.id as string, deliveries };
    });
    deliveries.forEach((d) => d());
    await emitRequest(t.workspace.id, id);
    return { request: await requestResponse(t, id) };
  });

  app.get('/requests', async (req) => {
    const t = req.tenant;
    const { status, mine } = req.query as { status?: string; mine?: string };
    const onlyMine = !isAdmin(t.role) || mine === '1';
    const rows = await q(
      `${REQUEST_SELECT}
       WHERE r.workspace_id=$1 AND ($2::uuid IS NULL OR r.requester_id=$2) AND ($3::text IS NULL OR r.status=$3)
       ORDER BY (r.status='pending') DESC, r.created_at DESC LIMIT 200`,
      [t.workspace.id, onlyMine ? t.userId : null, status === 'pending' ? 'pending' : null],
    );
    return { requests: rows.map((r) => toRequest(r, t)) };
  });

  app.get('/requests/count', async (req) => {
    const t = req.tenant;
    const r = await one(
      `SELECT count(*)::int AS n FROM approval_requests WHERE workspace_id=$1 AND status='pending' AND ($2::uuid IS NULL OR requester_id=$2)`,
      [t.workspace.id, isAdmin(t.role) ? null : t.userId],
    );
    return { pending: r.n };
  });

  app.post('/requests/:id/approve', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { id } = req.params as { id: string };
    const b = parse(Note, req.body);
    const approver = await displayName(t.userId);
    const out = await tx(async (c) => {
      const r = await loadRequest(t, id, c, true);
      if (r.status !== 'pending') throw conflict(`This request was already ${r.status}`);
      const requester = await one(
        `SELECT wm.role, u.email FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL`,
        [t.workspace.id, r.requester_id],
        c,
      );
      if (!requester) throw badRequest('The person who asked is no longer in this workspace — deny the request instead');
      let result: Record<string, string>;
      let dm: string;
      let channelId: string | null = null;
      let invite: any = null;
      if (r.kind === 'channel') {
        const d = r.details as ChannelRequestDetails;
        if (await one(`SELECT 1 FROM channels WHERE workspace_id=$1 AND name=$2 AND kind IN ('public','private')`, [t.workspace.id, d.name], c))
          throw conflict(`#${d.name} already exists — deny the request with a note instead`);
        // Created as the requester, so they can manage it like any channel they made.
        const ch = await one(
          `INSERT INTO channels (workspace_id, name, kind, description, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [t.workspace.id, d.name, d.kind, d.purpose, r.requester_id],
          c,
        );
        channelId = ch.id;
        await addChannelMembers(c, t.workspace.id, ch.id, [r.requester_id]);
        await audit(t.workspace.id, t.userId, 'channel.created', { type: 'channel', id: ch.id }, { name: d.name, kind: d.kind, onBehalfOf: r.requester_id, request: id }, c);
        result = { channelId: ch.id };
        dm = `Your request for ${d.kind === 'private' ? 'the private channel ' : ''}**#${d.name}** was approved by ${approver}. It's ready: ${link(t.workspace.id, `c/${ch.id}`)}`;
      } else {
        const d = r.details as InviteRequestDetails;
        if (!emailDomainAllowed(d.email, t.settings)) throw badRequest('That email domain is no longer allowed in this workspace');
        if (d.role === 'guest' && !t.settings.allowGuests) throw badRequest('Guests are turned off in this workspace');
        const channelIds = d.role === 'guest' ? await channelsOfferable(t, r.requester_id, d.channelIds) : [];
        if (d.role === 'guest' && !channelIds.length) throw badRequest('None of the requested channels are available any more');
        const expires = d.role === 'guest' && d.guestExpiresAt && new Date(d.guestExpiresAt) > new Date() ? d.guestExpiresAt : null;
        const token = randomBytes(18).toString('base64url');
        // invited_by is the requester: they asked, so they get the guest's expiry reminders.
        invite = await one(
          `INSERT INTO invites (workspace_id, email, token, role, channel_ids, invited_by, expires_at, guest_expires_at)
           VALUES ($1,$2,$3,$4,$5,$6, now() + interval '14 days', $7) RETURNING *`,
          [t.workspace.id, d.email, token, d.role, channelIds, r.requester_id, expires],
          c,
        );
        await audit(t.workspace.id, t.userId, 'invite.created', { type: 'invite', id: invite.id }, { email: d.email, role: d.role, onBehalfOf: r.requester_id, request: id }, c);
        const url = `${config.appUrl}/invite/${token}`;
        result = { inviteId: invite.id, inviteUrl: url };
        dm = `Your request to invite **${d.email}** was approved by ${approver}. We've emailed them an invite; you can also share this link: ${url}`;
      }
      if (b.note) dm += `\n> ${b.note.replace(/\n/g, ' ')}`;
      await q(
        `UPDATE approval_requests SET status='approved', decided_by=$3, decided_at=now(), decision_note=$4, result=$5 WHERE id=$1 AND workspace_id=$2`,
        [id, t.workspace.id, t.userId, b.note, result],
        c,
      );
      await audit(t.workspace.id, t.userId, 'request.approved', { type: 'request', id }, { kind: r.kind, summary: describeRequest(r), requesterId: r.requester_id }, c);
      const { deliver } = await botSay(t.workspace.id, r.requester_id, dm, { db: c });
      return { deliver, channelId, invite, requesterId: r.requester_id as string };
    });
    out.deliver();
    if (out.channelId) {
      const row = await one(`SELECT c.*, (SELECT count(*) FROM channel_members x WHERE x.channel_id=c.id) AS member_count FROM channels c WHERE c.id=$1`, [out.channelId]);
      const channel = toChannel(row);
      broadcastChannel(channel);
      emit()?.to(rooms.user(out.requesterId)).emit('channel.upserted', { channel });
    }
    if (out.invite) await sendInviteEmail(t.workspace.id, out.requesterId, out.invite, `${config.appUrl}/invite/${out.invite.token}`);
    await emitRequest(t.workspace.id, id);
    return { request: await requestResponse(t, id) };
  });

  app.post('/requests/:id/deny', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { id } = req.params as { id: string };
    const b = parse(Note, req.body);
    const approver = await displayName(t.userId);
    const deliver = await tx(async (c) => {
      const r = await loadRequest(t, id, c, true);
      if (r.status !== 'pending') throw conflict(`This request was already ${r.status}`);
      await q(
        `UPDATE approval_requests SET status='denied', decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1 AND workspace_id=$2`,
        [id, t.workspace.id, t.userId, b.note],
        c,
      );
      await audit(t.workspace.id, t.userId, 'request.denied', { type: 'request', id }, { kind: r.kind, summary: describeRequest(r), requesterId: r.requester_id }, c);
      const what = describeRequest(r).replace(/^./, (ch) => ch.toLowerCase());
      const text = `${approver} didn't approve your request to ${what}.${b.note ? `\n> ${b.note.replace(/\n/g, ' ')}` : ''}`;
      return (await botSay(t.workspace.id, r.requester_id, text, { db: c })).deliver;
    });
    deliver();
    await emitRequest(t.workspace.id, id);
    return { request: await requestResponse(t, id) };
  });

  /** The requester withdraws their own pending request. */
  app.delete('/requests/:id', async (req, reply) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const r = await loadRequest(t, id);
    if (r.requester_id !== t.userId) throw notFound('Request not found');
    const done = await q(
      `UPDATE approval_requests SET status='cancelled', decided_at=now() WHERE id=$1 AND workspace_id=$2 AND status='pending' RETURNING id`,
      [id, t.workspace.id],
    );
    if (!done.length) throw conflict(`This request was already ${r.status}`);
    await audit(t.workspace.id, t.userId, 'request.cancelled', { type: 'request', id }, { kind: r.kind, summary: describeRequest(r) });
    await emitRequest(t.workspace.id, id);
    reply.code(204);
  });

  // ---------------------------------------------------------------- guest expiry
  app.put('/members/:uid/guest-expiry', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { uid } = req.params as { uid: string };
    if (!UUID.test(uid)) throw notFound('Member not found');
    const b = parse(z.object({ guestExpiresAt: z.string().datetime({ offset: true }).nullable() }).strict(), req.body);
    const target = await one(`SELECT * FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid]);
    if (!target) throw notFound('Member not found');
    if (target.role !== 'guest') throw badRequest('Only guests have an expiry date');
    const next = checkGuestExpiry(b.guestExpiresAt);
    // People deactivated because their access expired come back when it's extended; people deactivated by hand don't.
    const reactivate = !!target.deactivated_at && !!target.guest_expired_at;
    if (reactivate && !t.settings.allowGuests) throw badRequest('Guests are turned off in this workspace');
    await tx(async (c) => {
      await q(
        `UPDATE workspace_members SET guest_expires_at=$3, guest_expiry_warned_at=NULL,
           deactivated_at = CASE WHEN $4::boolean THEN NULL ELSE deactivated_at END,
           guest_expired_at = CASE WHEN $4::boolean THEN NULL ELSE guest_expired_at END
         WHERE workspace_id=$1 AND user_id=$2`,
        [t.workspace.id, uid, next, reactivate],
        c,
      );
      await audit(t.workspace.id, t.userId, 'member.guest_expiry_changed', { type: 'user', id: uid }, { from: target.guest_expires_at ?? 'none', to: next ?? 'none', reactivated: reactivate || undefined }, c);
    });
    const member = await emitMember(t.workspace.id, uid);
    return { member };
  });

  // ---------------------------------------------------------------- per-channel retention
  app.put('/channels/:cid/retention', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    if (t.role !== 'owner') throw forbidden(`${OWNER_ONLY_NOTE} (message retention)`); // harden (P0-15)
    const { cid } = req.params as { cid: string };
    if (!UUID.test(cid)) throw notFound('Channel not found');
    const b = parse(z.object({ retentionDays: z.union([z.literal('forever'), z.number().int().min(1).max(36500), z.null()]) }).strict(), req.body);
    // Admins manage retention for every channel, including private ones they aren't in (no messages are revealed).
    const ch = await one(`SELECT * FROM channels WHERE id=$1 AND workspace_id=$2 AND kind IN ('public','private')`, [cid, t.workspace.id]);
    if (!ch) throw notFound('Channel not found');
    const row = await one(
      `UPDATE channels SET retention_days=$3 WHERE id=$1 AND workspace_id=$2
       RETURNING *, (SELECT count(*) FROM channel_members x WHERE x.channel_id=channels.id) AS member_count`,
      [cid, t.workspace.id, retentionToDb(b.retentionDays)],
    );
    const label = (v: unknown) => (v === null ? 'workspace default' : v === 'forever' ? 'forever' : settingValueLabel('retentionDays', v));
    await audit(t.workspace.id, t.userId, 'channel.retention_changed', { type: 'channel', id: cid }, {
      name: ch.name,
      from: label(retentionFromDb(ch.retention_days)),
      to: label(b.retentionDays),
    });
    const channel = toChannel(row);
    broadcastChannel(channel);
    return { channel };
  });

  // ---------------------------------------------------------------- health check
  app.get('/control/health', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    return { report: await computeHealth(t) };
  });

  app.post('/control/health/fix', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const b = parse(
      z.object({ action: z.enum(['deactivate_inactive_guests', 'set_guest_expiry', 'archive_empty_channels', 'archive_stale_channels', 'revoke_stale_invites']) }).strict(),
      req.body,
    );
    const action = b.action as HealthFixAction;
    // Targets are always recomputed here, never taken from the client.
    const full = await computeHealth(t, Infinity);
    const finding = full.findings.find((f) => f.fix?.action === action);
    const ids = finding?.items.map((i) => i.id) ?? [];
    const w = t.workspace.id;
    if (ids.length) {
      const archived = await tx(async (c) => {
        const out: string[] = [];
        for (const id of ids) {
          if (action === 'deactivate_inactive_guests') {
            await q(`UPDATE workspace_members SET deactivated_at=now() WHERE workspace_id=$1 AND user_id=$2 AND role='guest' AND deactivated_at IS NULL`, [w, id], c);
            await audit(w, t.userId, 'member.deactivated', { type: 'user', id }, { via: 'health check' }, c);
          } else if (action === 'set_guest_expiry') {
            const to = daysFromNow(t.settings.guestExpiryDays ?? 30);
            await q(`UPDATE workspace_members SET guest_expires_at=$3, guest_expiry_warned_at=NULL WHERE workspace_id=$1 AND user_id=$2 AND role='guest'`, [w, id, to], c);
            await audit(w, t.userId, 'member.guest_expiry_changed', { type: 'user', id }, { from: 'none', to, via: 'health check' }, c);
          } else if (action === 'archive_empty_channels' || action === 'archive_stale_channels') {
            const r = await one(`UPDATE channels SET is_archived=true, is_default=false WHERE id=$1 AND workspace_id=$2 AND NOT is_archived RETURNING name`, [id, w], c);
            if (r) {
              await audit(w, t.userId, 'channel.archived', { type: 'channel', id }, { name: r.name, via: 'health check' }, c);
              out.push(id);
            }
          } else if (action === 'revoke_stale_invites') {
            await q(`UPDATE invites SET revoked_at=now() WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL`, [id, w], c);
            await audit(w, t.userId, 'invite.revoked', { type: 'invite', id }, { via: 'health check' }, c);
          }
        }
        await audit(w, t.userId, 'health.fixed', { type: 'workspace', id: w }, { action, count: ids.length }, c);
        return out;
      });
      for (const id of archived) {
        const row = await one(`SELECT c.*, (SELECT count(*) FROM channel_members x WHERE x.channel_id=c.id) AS member_count FROM channels c WHERE c.id=$1`, [id]);
        if (row) broadcastChannel(toChannel(row));
      }
      if (action === 'deactivate_inactive_guests') for (const id of ids) await dropMember(w, id);
      if (action === 'set_guest_expiry') for (const id of ids) await emitMember(w, id);
    }
    return { fixed: ids.length, report: await computeHealth(t) };
  });

  // ---------------------------------------------------------------- your data
  app.get('/control/data', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    return { summary: await dataSummary(t) };
  });
}
