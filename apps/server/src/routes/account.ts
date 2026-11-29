import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { emailDomainAllowed, slugify, DEFAULT_WORKSPACE_SETTINGS, mergeSettings } from '@huddle/shared';
import { one, q, tx } from '../db';
import { checkPassword, hashPassword, requireUser, signToken } from '../lib/auth';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { toUser, toWorkspace } from '../lib/serialize';
import { addWorkspaceMember } from '../lib/tenant';
import { audit } from '../lib/audit';

const Email = z.string().trim().toLowerCase().email().max(200);

/** Routes that aren't scoped to a single workspace: auth, profile, workspace list/create, invites. */
export async function accountRoutes(app: FastifyInstance) {
  app.post('/auth/register', async (req) => {
    const b = parse(
      z.object({ email: Email, password: z.string().min(8).max(200), displayName: z.string().trim().min(1).max(80) }),
      req.body,
    );
    if (await one(`SELECT 1 FROM users WHERE email=$1`, [b.email])) throw conflict('An account with that email already exists');
    const row = await one(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3) RETURNING *`,
      [b.email, await hashPassword(b.password), b.displayName],
    );
    return { token: signToken(row.id), user: toUser(row) };
  });

  app.post('/auth/login', async (req) => {
    const b = parse(z.object({ email: Email, password: z.string() }), req.body);
    const row = await one(`SELECT * FROM users WHERE email=$1`, [b.email]);
    if (!row || !(await checkPassword(b.password, row.password_hash))) throw unauthorized('Wrong email or password');
    return { token: signToken(row.id), user: toUser(row) };
  });

  app.get('/me', async (req) => {
    const row = await one(`SELECT * FROM users WHERE id=$1`, [requireUser(req)]);
    if (!row) throw unauthorized();
    return { user: toUser(row) };
  });

  app.patch('/me', async (req) => {
    const uid = requireUser(req);
    const b = parse(
      z.object({ displayName: z.string().trim().min(1).max(80).optional(), avatarUrl: z.string().url().max(500).nullable().optional() }),
      req.body,
    );
    const row = await one(
      `UPDATE users SET display_name = COALESCE($2, display_name),
         avatar_url = CASE WHEN $3::boolean THEN $4 ELSE avatar_url END
       WHERE id=$1 RETURNING *`,
      [uid, b.displayName ?? null, b.avatarUrl !== undefined, b.avatarUrl ?? null],
    );
    return { user: toUser(row) };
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
    let slug = slugify(b.slug || b.name) || 'workspace';
    if (await one(`SELECT 1 FROM workspaces WHERE slug=$1`, [slug])) slug = `${slug}-${randomBytes(3).toString('hex')}`;
    const ws = await tx(async (c) => {
      const w = await one(
        `INSERT INTO workspaces (slug, name, created_by, settings) VALUES ($1,$2,$3,$4) RETURNING *`,
        [slug, b.name, uid, DEFAULT_WORKSPACE_SETTINGS],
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
    const user = await one(`SELECT email FROM users WHERE id=$1`, [uid]);
    const domain = String(user?.email ?? '').split('@')[1] ?? '';
    const rows = await q(
      `SELECT w.* FROM workspaces w
       WHERE (w.settings->>'autoJoinAllowedDomains')::boolean IS TRUE
         AND w.settings->'allowedEmailDomains' ? $1
         AND NOT EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=w.id AND wm.user_id=$2)`,
      [domain, uid],
    );
    return { workspaces: rows.map(toWorkspace) };
  });

  app.post('/workspaces/:wid/join', async (req) => {
    const uid = requireUser(req);
    const { wid } = req.params as { wid: string };
    const w = await one(`SELECT * FROM workspaces WHERE id=$1`, [wid]).catch(() => null);
    if (!w) throw notFound('Workspace not found');
    const ws = toWorkspace(w);
    const user = await one(`SELECT email FROM users WHERE id=$1`, [uid]);
    const existing = await one(`SELECT deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [wid, uid]);
    if (existing?.deactivated_at) throw forbidden('Your account in this workspace was deactivated');
    if (!ws.settings.autoJoinAllowedDomains || ws.settings.allowedEmailDomains.length === 0 || !emailDomainAllowed(user.email, ws.settings))
      throw notFound('Workspace not found');
    await tx(async (c) => {
      await addWorkspaceMember(c, wid, uid, 'member');
      await audit(wid, uid, 'member.joined', { type: 'user', id: uid }, { via: 'domain' }, c);
    });
    return { workspace: { ...ws, role: 'member' } };
  });

  // ---- invites (public preview + accept)
  async function liveInvite(token: string) {
    const inv = await one(
      `SELECT i.*, w.name AS ws_name, w.icon_url AS ws_icon, w.settings AS ws_settings
       FROM invites i JOIN workspaces w ON w.id = i.workspace_id
       WHERE i.token=$1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()`,
      [token],
    );
    if (!inv) throw notFound('This invite link is invalid or has expired');
    return inv;
  }

  app.get('/invites/:token', async (req) => {
    const inv = await liveInvite((req.params as any).token);
    return { workspace: { id: inv.workspace_id, name: inv.ws_name, iconUrl: inv.ws_icon }, role: inv.role, email: inv.email };
  });

  app.post('/invites/:token/accept', async (req) => {
    const uid = requireUser(req);
    const inv = await liveInvite((req.params as any).token);
    const user = await one(`SELECT email FROM users WHERE id=$1`, [uid]);
    const settings = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, inv.ws_settings);
    if (inv.email && inv.email !== user.email) throw forbidden(`This invite was sent to ${inv.email}`);
    if (!emailDomainAllowed(user.email, settings)) throw forbidden('Your email domain is not allowed in this workspace');
    if (inv.role === 'guest' && !settings.allowGuests) throw forbidden('Guests are not allowed in this workspace');
    const existing = await one(`SELECT role, deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [inv.workspace_id, uid]);
    if (existing && !existing.deactivated_at) throw badRequest('You are already a member of this workspace', 'already_member');
    if (existing?.deactivated_at) throw forbidden('Your account in this workspace was deactivated');
    await tx(async (c) => {
      await addWorkspaceMember(c, inv.workspace_id, uid, inv.role, inv.channel_ids);
      // Email-targeted invites are single-use; open links stay valid until expiry/revoke.
      if (inv.email) await q(`UPDATE invites SET used_at=now() WHERE id=$1`, [inv.id], c);
      await audit(inv.workspace_id, uid, 'member.joined', { type: 'user', id: uid }, { via: 'invite', role: inv.role }, c);
    });
    const w = await one(`SELECT * FROM workspaces WHERE id=$1`, [inv.workspace_id]);
    return { workspace: { ...toWorkspace(w), role: inv.role } };
  });
}
