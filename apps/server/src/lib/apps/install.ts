import { installRight, isAdmin, normalizeScopes, type Role, type Scope, type WorkspaceSettings } from '@huddle/shared';
import { one, pool, q, tx } from '../../db';
import { audit } from '../audit';
import { botSay } from '../bots';
import { forbidden, HttpError, notFound } from '../errors';
import { allowThirdPartyApps } from '../runtimeConfig';
import { kickFromWorkspace } from '../../realtime';
import { addBotToWorkspace, INSTALL_SELECT, toInstallation } from './model';
import { issueBotToken } from './tokens';
import { OWNER_ONLY_SCOPES } from '@huddle/shared';

/**
 * Installing an app in a workspace — one path for "Install to workspace" in the app's settings and
 * for the OAuth consent screen. The rules:
 *   - guests never install; admins always can;
 *   - members follow whoCanInstallApps, and with appInstallsRequireApproval their install becomes a
 *     request that an admin approves in Admin → Apps (then the person installs again);
 *   - apps built in another workspace must be distributed, and the platform must allow third-party apps.
 * Installing (again) issues a new bot token; any older one stops working.
 */

export interface Installer {
  workspaceId: string;
  userId: string;
  role: Role;
  settings: WorkspaceSettings;
}

export type InstallResult = { status: 'active'; installation: ReturnType<typeof toInstallation>; botToken: string; installationRow: any } | { status: 'pending'; installation: ReturnType<typeof toInstallation> };

/** scale: owner-only scopes (OWNER_ONLY_SCOPES) can't be granted — or requested for approval — by anyone else. */
export function assertOwnerOnlyScopes(role: string | null | undefined, scopes: readonly string[], right: string) {
  const owner = scopes.filter((s) => (OWNER_ONLY_SCOPES as readonly string[]).includes(s));
  if (owner.length && role !== 'owner' && right !== 'request') throw forbidden(`Only a workspace owner can grant ${owner.join(', ')}`);
}

export function assertInstallable(app: any, workspaceId: string) {
  if (app.workspace_id === workspaceId) return;
  if (!app.distributed) throw notFound('App not found');
  if (!allowThirdPartyApps()) throw new HttpError(403, 'third_party_apps_disabled', 'Apps from other workspaces are turned off on this server');
}

export async function installApp(who: Installer, app: any, requested: Scope[], opts: { issueToken?: boolean } = {}): Promise<InstallResult> {
  assertInstallable(app, who.workspaceId);
  const scopes = normalizeScopes(requested);
  const right = installRight(who.role, who.settings);
  if (right === 'no') throw forbidden('Only admins can install apps in this workspace');
  assertOwnerOnlyScopes(who.role, scopes, right); // scale: auditlogs:read needs an owner
  const existing = await one(`SELECT * FROM app_installations WHERE app_id=$1 AND workspace_id=$2`, [app.id, who.workspaceId]);
  if (existing?.status === 'disabled' && !isAdmin(who.role)) throw forbidden('An admin turned this app off in this workspace');
  const covered = existing?.status === 'active' && scopes.every((s) => existing.scopes.includes(s));

  if (right === 'request' && !covered) {
    if (existing?.status === 'active') throw forbidden('This app is asking for more permissions. Ask an admin to install it.');
    const row = await one(
      `INSERT INTO app_installations (app_id, workspace_id, status, scopes, requested_by) VALUES ($1,$2,'pending',$3,$4)
       ON CONFLICT (app_id, workspace_id) DO UPDATE SET scopes=EXCLUDED.scopes, requested_by=EXCLUDED.requested_by, updated_at=now()
       RETURNING *`,
      [app.id, who.workspaceId, scopes, who.userId],
    );
    await audit(who.workspaceId, who.userId, 'app.install_requested', { type: 'app', id: app.id }, { name: app.name, scopes });
    const admins = await q<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND role IN ('owner','admin') AND deactivated_at IS NULL LIMIT 20`, [who.workspaceId]);
    const by = await one(`SELECT display_name FROM users WHERE id=$1`, [who.userId]);
    for (const a of admins)
      await botSay(who.workspaceId, a.user_id, `**${by?.display_name ?? 'Someone'}** asked to install the app **${app.name}**. Review the request in Admin → Apps.`, { mention: false }).catch(() => {});
    return { status: 'pending', installation: toInstallation(row) };
  }

  const out = await tx(async (c) => {
    const row = await one(
      `INSERT INTO app_installations (app_id, workspace_id, status, scopes, installed_by, approved_by) VALUES ($1,$2,'active',$3,$4,$4)
       ON CONFLICT (app_id, workspace_id) DO UPDATE SET status='active', scopes=EXCLUDED.scopes, installed_by=EXCLUDED.installed_by,
         approved_by=EXCLUDED.approved_by, updated_at=now()
       RETURNING *`,
      [app.id, who.workspaceId, scopes, who.userId],
      c,
    );
    await addBotToWorkspace(c, who.workspaceId, app.bot_user_id);
    const token = opts.issueToken === false ? '' : await issueBotToken(c, row, app.bot_user_id);
    await audit(who.workspaceId, who.userId, existing?.status === 'active' ? 'app.reinstalled' : 'app.installed', { type: 'app', id: app.id }, { name: app.name, scopes: row.scopes }, c);
    return { row, token };
  });
  const inst = await one(`${INSTALL_SELECT} WHERE i.id=$1`, [out.row.id]);
  return { status: 'active', installation: toInstallation(inst), botToken: out.token, installationRow: out.row };
}

/** Admin approves a pending request: the app becomes active (the requester then installs it to get a token). */
export async function approveInstall(workspaceId: string, adminId: string, installationId: string) {
  // scale: only an owner may approve an app asking for owner-only scopes (auditlogs:read).
  const pending = await one(`SELECT i.scopes, wm.role FROM app_installations i LEFT JOIN workspace_members wm ON wm.workspace_id=i.workspace_id AND wm.user_id=$3 WHERE i.id=$1 AND i.workspace_id=$2`, [installationId, workspaceId, adminId]);
  if (pending) assertOwnerOnlyScopes(pending.role, pending.scopes ?? [], 'yes');
  const row = await one(`UPDATE app_installations SET status='active', approved_by=$3, updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status IN ('pending','disabled') RETURNING *`, [installationId, workspaceId, adminId]);
  if (!row) throw notFound('Request not found');
  const app = await one(`SELECT * FROM apps WHERE id=$1`, [row.app_id]);
  await addBotToWorkspace(pool, workspaceId, app.bot_user_id);
  return { row, app };
}

/** Remove an app from a workspace: tokens, webhooks and pending deliveries go; its bot leaves. */
export async function uninstallApp(workspaceId: string, actorId: string | null, installationId: string) {
  const row = await one(`DELETE FROM app_installations WHERE id=$1 AND workspace_id=$2 RETURNING *`, [installationId, workspaceId]);
  if (!row) throw notFound('App not found');
  const app = await one(`SELECT * FROM apps WHERE id=$1`, [row.app_id]);
  if (app) {
    await q(`UPDATE workspace_members SET deactivated_at=now() WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, app.bot_user_id]);
    const chans = await q(`DELETE FROM channel_members WHERE workspace_id=$1 AND user_id=$2 RETURNING channel_id`, [workspaceId, app.bot_user_id]);
    kickFromWorkspace(app.bot_user_id, workspaceId, chans.map((c) => c.channel_id));
    await q(`UPDATE app_deliveries SET status='failed', last_error='App was uninstalled' WHERE app_id=$1 AND workspace_id=$2 AND status IN ('pending','retrying')`, [app.id, workspaceId]);
    await audit(workspaceId, actorId, 'app.uninstalled', { type: 'app', id: app.id }, { name: app.name });
  }
  return { row, app };
}
