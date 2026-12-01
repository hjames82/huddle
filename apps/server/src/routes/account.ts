import { publishWorkspaceJoin } from '../lib/apps/taps';
import { applyClientInvite, clientInviteChannels } from './clients';
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { emailDomainAllowed, slugify, DEFAULT_WORKSPACE_SETTINGS, mergeSettings } from '@huddle/shared';
import { one, q, tx } from '../db';
import { requireUser } from '../lib/auth';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { toUser, toWorkspace } from '../lib/serialize';
import { addWorkspaceMember } from '../lib/tenant';
import { audit } from '../lib/audit';
import { assertCanJoin } from '../lib/security';
import { recordInviteAccepted } from '../lib/control';
import { assertCanCreateWorkspace, newWorkspaceSettings } from '../lib/platform';
import { activeRole, offerableChannels } from '../lib/harden';
import { HttpError } from '../lib/errors';
import { DELETE_ACCOUNT_CONFIRM, type AccountDeletionPreview, type AccountDeletionResult } from '@huddle/shared';
import { requireSession } from '../lib/auth';
import { hit, LIMITS } from '../lib/ratelimit';
import { guardAccount } from '../lib/harden';
import { assertCanDelete, checkDeletionCode, deleteAccount, deletionPreview, deletionRequirements, sendDeletionCode } from '../lib/accountDeletion';
import { checkSecondFactor, confirmPassword, loadUser } from './auth';

/** harden (P0-5): domain auto-join and domain allowlists only trust confirmed addresses. */
const unverifiedDomain = () => new HttpError(403, 'email_unverified', 'Confirm your email address first: this workspace only lets in people from its email domains.');

const Email = z.string().trim().toLowerCase().email().max(200);

/** Routes that aren't scoped to a single workspace: auth, profile, workspace list/create, invites. */
export async function accountRoutes(app: FastifyInstance) {
  // Sign-up and sign-in live in routes/auth.ts (sessions, 2FA, Google).

  app.get('/me', async (req) => {
    const row = await one(`SELECT * FROM users WHERE id=$1`, [requireUser(req)]);
    if (!row) throw unauthorized();
    return { user: toUser(row) };
  });

  app.patch('/me', async (req) => {
    const uid = requireUser(req);
    const b = parse(
      z.object({
        displayName: z.string().trim().min(1).max(80).optional(),
        avatarUrl: z.string().url().max(500).nullable().optional(),
        uiPrefs: z
          .object({
            theme: z.enum(['calm', 'sand', 'ocean', 'mono', 'indigo', 'forest', 'graphite']),
            colorMode: z.enum(['system', 'light', 'dark']),
            density: z.enum(['comfortable', 'compact']),
          })
          .partial()
          .strict()
          .optional(),
      }),
      req.body,
    );
    const row = await one(
      `UPDATE users SET display_name = COALESCE($2, display_name),
         avatar_url = CASE WHEN $3::boolean THEN $4 ELSE avatar_url END,
         ui_prefs = ui_prefs || $5::jsonb
       WHERE id=$1 RETURNING *`,
      [uid, b.displayName ?? null, b.avatarUrl !== undefined, b.avatarUrl ?? null, JSON.stringify(b.uiPrefs ?? {})],
    );
    return { user: toUser(row) };
  });

  // ---- delete my account (lib/accountDeletion.ts has the policy)
  app.get('/me/delete', async (req): Promise<{ preview: AccountDeletionPreview }> => {
    const s = requireSession(req);
    return { preview: await deletionPreview(await loadUser(s.userId)) };
  });

  app.post('/me/delete/code', async (req) => {
    const s = requireSession(req);
    const u = await loadUser(s.userId);
    if (!deletionRequirements(u).emailCode) throw badRequest('Confirm with your password or two-factor code instead', 'code_not_needed');
    await hit(`delete-code:${u.id}`, LIMITS.emailPerAccount);
    await sendDeletionCode(u);
    return { ok: true as const, email: u.email as string };
  });

  app.post('/me/delete', async (req): Promise<AccountDeletionResult> => {
    const s = requireSession(req);
    const b = parse(
      z
        .object({
          confirm: z.literal(DELETE_ACCOUNT_CONFIRM, { errorMap: () => ({ message: `type ${DELETE_ACCOUNT_CONFIRM} to confirm` }) }),
          password: z.string().max(200).optional(),
          code: z.string().max(40).optional(),
          emailCode: z.string().max(20).optional(),
          deleteWorkspaceIds: z.array(z.string().uuid()).max(100).default([]),
        })
        .strict(),
      req.body,
    );
    const u = await loadUser(s.userId);
    const needs = deletionRequirements(u);
    await guardAccount('two_factor', { userId: u.id }); // harden: failed confirmations count against the account
    if (needs.password) await confirmPassword(u, b.password);
    // Blockers before any one-time code is used up, so a refused request doesn't burn a recovery code.
    const sole = await assertCanDelete(u, [...new Set(b.deleteWorkspaceIds)]);
    if (needs.twoFactor && !(b.code && (await checkSecondFactor(u.id, b.code))))
      throw new HttpError(403, 'invalid_code', 'That two-factor code didn’t work');
    if (needs.emailCode && !(await checkDeletionCode(u.id, b.emailCode)))
      throw new HttpError(403, 'invalid_code', 'That confirmation code didn’t work. Ask for a new one if it has expired.');
    return deleteAccount(u, sole);
  });

  // ---- workspaces I belong to
  app.get('/workspaces', async (req) => {
    const uid = requireUser(req);
    const rows = await q(
      `SELECT w.*, wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = $1 AND wm.deactivated_at IS NULL ORDER BY w.name`,
      [uid],
    );
    return { workspaces: rows.map((r) => ({ ...toWorkspace(r), role: r.role })) };
  });

  app.post('/workspaces', async (req) => {
    const uid = requireUser(req);
    const b = parse(
      z.object({ name: z.string().trim().min(1).max(80), slug: z.string().trim().max(40).optional() }),
      req.body,
    );
    await assertCanCreateWorkspace(uid); // platform: who can create workspaces
    await hit(`workspace-create:${uid}`, LIMITS.workspacesPerUser);
    let slug = slugify(b.slug || b.name) || 'workspace';
    if (await one(`SELECT 1 FROM workspaces WHERE slug=$1`, [slug])) slug = `${slug}-${randomBytes(3).toString('hex')}`;
    const ws = await tx(async (c) => {
      const w = await one(
        `INSERT INTO workspaces (slug, name, created_by, settings) VALUES ($1,$2,$3,$4) RETURNING *`,
        [slug, b.name, uid, newWorkspaceSettings()],
        c,
      );
      await q(
        `INSERT INTO channels (workspace_id, name, kind, is_default, created_by, description) VALUES
         ($1,'general','public',true,$2,'Announcements and work for the whole team'),
         ($1,'random','public',true,$2,'Non-work banter and water cooler chat')`,
        [w.id, uid],
        c,
      );
      await addWorkspaceMember(c, w.id, uid, 'owner');
      await audit(w.id, uid, 'workspace.created', { type: 'workspace', id: w.id }, {}, c);
      return w;
    });
    return { workspace: { ...toWorkspace(ws), role: 'owner' } };
  });

  /** Workspaces the user can join without an invite (their email domain is allow-listed). */
  app.get('/workspaces/joinable', async (req) => {
    const uid = requireUser(req);
    const user = await one(`SELECT email, email_verified_at FROM users WHERE id=$1`, [uid]);
    // harden: an unconfirmed address proves nothing about the domain.
    if (!user?.email_verified_at) return { workspaces: [] };
    const domain = String(user?.email ?? '').split('@')[1] ?? '';
    const rows = await q(
      `SELECT w.* FROM workspaces w
       WHERE (w.settings->>'autoJoinAllowedDomains')::boolean IS TRUE AND w.suspended_at IS NULL
         AND w.settings->'allowedEmailDomains' ? $1
         AND NOT EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=w.id AND wm.user_id=$2)`,
      [domain, uid],
    );
    return { workspaces: rows.map(toWorkspace) };
  });

  app.post('/workspaces/:wid/join', async (req) => {
    const uid = requireUser(req);
    const { wid } = req.params as { wid: string };
    const w = await one(`SELECT * FROM workspaces WHERE id=$1 AND suspended_at IS NULL`, [wid]).catch(() => null);
    if (!w) throw notFound('Workspace not found');
    const ws = toWorkspace(w);
    const user = await one(`SELECT email, email_verified_at FROM users WHERE id=$1`, [uid]);
    const existing = await one(`SELECT deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [wid, uid]);
    if (existing?.deactivated_at) throw forbidden('Your account in this workspace was deactivated');
    if (!ws.settings.autoJoinAllowedDomains || ws.settings.allowedEmailDomains.length === 0 || !emailDomainAllowed(user.email, ws.settings))
      throw notFound('Workspace not found');
    if (!user.email_verified_at) throw unverifiedDomain();
    await assertCanJoin(uid, ws.settings);
    const joined = await tx(async (c) => {
      const chans = await addWorkspaceMember(c, wid, uid, 'member');
      await audit(wid, uid, 'member.joined', { type: 'user', id: uid }, { via: 'domain' }, c);
      return chans;
    });
    publishWorkspaceJoin(wid, uid, joined); // apps/workflows: member_joined_channel for the default channels
    return { workspace: { ...ws, role: 'member' } };
  });

  // ---- invites (public preview + accept)
  async function liveInvite(token: string, ip: string) {
    const inv = await one(
      `SELECT i.*, w.name AS ws_name, w.icon_url AS ws_icon, w.settings AS ws_settings
       FROM invites i JOIN workspaces w ON w.id = i.workspace_id
       WHERE i.token=$1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() AND w.suspended_at IS NULL`,
      [token],
    );
    if (!inv) {
      // Only misses count: guessing tokens is the abuse, opening real invites isn't.
      await hit(`invite-miss:ip:${ip}`, LIMITS.inviteMissPerIp);
      throw notFound('This invite link is invalid or has expired');
    }
    return inv;
  }

  app.get('/invites/:token', async (req) => {
    const inv = await liveInvite((req.params as any).token, req.ip);
    return { workspace: { id: inv.workspace_id, name: inv.ws_name, iconUrl: inv.ws_icon }, role: inv.role, email: inv.email };
  });

  app.post('/invites/:token/accept', async (req) => {
    const uid = requireUser(req);
    const inv = await liveInvite((req.params as any).token, req.ip);
    const user = await one(`SELECT email, email_verified_at FROM users WHERE id=$1`, [uid]);
    const settings = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, inv.ws_settings);
    if (inv.email && inv.email !== user.email) throw forbidden(`This invite was sent to ${inv.email}`);
    if (!emailDomainAllowed(user.email, settings)) throw forbidden('Your email domain is not allowed in this workspace');
    if (settings.allowedEmailDomains.length > 0 && !user.email_verified_at) throw unverifiedDomain();
    if (inv.role === 'guest' && !settings.allowGuests) throw forbidden('Guests are not allowed in this workspace');
    const existing = await one(`SELECT role, deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [inv.workspace_id, uid]);
    if (existing && !existing.deactivated_at) throw badRequest('You are already a member of this workspace', 'already_member');
    if (existing?.deactivated_at) throw forbidden('Your account in this workspace was deactivated');
    await assertCanJoin(uid, settings);
    if (inv.role === 'guest' && inv.guest_expires_at && new Date(inv.guest_expires_at) <= new Date())
      throw forbidden('The access period for this guest invite has already ended');
    // harden (P0-1): re-check the invite's channels against what the inviter can see now.
    const channelIds = await clientInviteChannels(inv, await offerableChannels(inv.workspace_id, inv.invited_by, await activeRole(inv.workspace_id, inv.invited_by), inv.channel_ids ?? [])); // clients: client channels only
    if (inv.role === 'guest' && !channelIds.length) throw forbidden('The channels in this guest invite are no longer available. Ask for a new invite.');
    const joined = await tx(async (c) => {
      const chans = await addWorkspaceMember(c, inv.workspace_id, uid, inv.role, channelIds);
      await recordInviteAccepted(c, inv, uid); // control: inviter + guest expiry
      await applyClientInvite(c, inv, uid, chans); // clients: client + company
      // Email-targeted invites are single-use; open links stay valid until expiry/revoke.
      if (inv.email) await q(`UPDATE invites SET used_at=now() WHERE id=$1`, [inv.id], c);
      await audit(inv.workspace_id, uid, 'member.joined', { type: 'user', id: uid }, { via: 'invite', role: inv.role }, c);
      return chans;
    });
    publishWorkspaceJoin(inv.workspace_id, uid, joined, inv.invited_by ?? null); // apps/workflows: member_joined_channel
    const w = await one(`SELECT * FROM workspaces WHERE id=$1`, [inv.workspace_id]);
    return { workspace: { ...toWorkspace(w), role: inv.role } };
  });
}
