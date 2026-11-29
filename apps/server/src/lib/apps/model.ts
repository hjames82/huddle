import { randomBytes } from 'node:crypto';
import {
  APP_EVENT_LIST,
  isAdmin,
  normalizeScopes,
  TOKEN_PREFIX,
  type AppCommandDef,
  type AppDetail,
  type AppEventType,
  type AppInstallation,
  type AppSummary,
} from '@huddle/shared';
import { one, q, type Queryable } from '../../db';
import { hashPassword } from '../auth';
import { notFound } from '../errors';
import type { Tenant } from '../tenant';
import { seal, open } from '../secrets';
import { hashSecret, newSecret, secretHint } from './crypto';

/** Can this person change the app's settings? Its creator, or an admin of the workspace it was built in. */
export const canManageApp = (t: Tenant, a: { workspace_id: string; created_by: string | null; system_kind?: string | null }) =>
  !a.system_kind && a.workspace_id === t.workspace.id && t.role !== 'guest' && (isAdmin(t.role) || a.created_by === t.userId); // workflows: system apps aren't managed here

export const toAppSummary = (r: any, canManage = false): AppSummary => ({
  id: r.id,
  workspaceId: r.workspace_id,
  name: r.name,
  description: r.description,
  iconEmoji: r.icon_emoji,
  iconColor: r.icon_color,
  botUserId: r.bot_user_id,
  createdBy: r.created_by,
  createdAt: r.created_at,
  distributed: r.distributed,
  canManage,
});

export const toInstallation = (r: any): AppInstallation => ({
  id: r.id,
  appId: r.app_id,
  workspaceId: r.workspace_id,
  status: r.status,
  scopes: normalizeScopes(r.scopes),
  installedBy: r.installed_by ?? r.requested_by ?? null,
  installedByName: r.installed_by_name ?? null,
  createdAt: r.created_at,
  lastActivityAt: r.last_activity_at,
  botTokenHint: r.bot_token_hint ?? null,
});

export const toCommand = (r: any): AppCommandDef => ({ id: r.id, command: r.command, url: r.url, description: r.description, usageHint: r.usage_hint });

export const INSTALL_SELECT = `
  SELECT i.*, u.display_name AS installed_by_name,
    (SELECT token_hint FROM api_tokens x WHERE x.installation_id=i.id AND x.kind='bot' AND x.revoked_at IS NULL ORDER BY created_at DESC LIMIT 1) AS bot_token_hint
  FROM app_installations i LEFT JOIN users u ON u.id = COALESCE(i.installed_by, i.requested_by)`;

export async function appDetail(t: Tenant, r: any): Promise<AppDetail> {
  const [cmds, inst] = await Promise.all([
    q(`SELECT * FROM app_commands WHERE app_id=$1 ORDER BY command`, [r.id]),
    one(`${INSTALL_SELECT} WHERE i.app_id=$1 AND i.workspace_id=$2`, [r.id, t.workspace.id]),
  ]);
  return {
    ...toAppSummary(r, canManageApp(t, r)),
    clientId: r.client_id,
    botScopes: normalizeScopes(r.bot_scopes),
    redirectUrls: r.redirect_urls ?? [],
    eventRequestUrl: r.event_request_url,
    eventUrlVerifiedAt: r.event_url_verified_at,
    eventTypes: (r.event_types ?? []).filter((e: string) => (APP_EVENT_LIST as string[]).includes(e)) as AppEventType[],
    eventsDisabledAt: r.events_disabled_at,
    interactivityUrl: r.interactivity_url,
    commands: cmds.map(toCommand),
    installation: inst ? toInstallation(inst) : null,
    clientSecretHint: r.client_secret_hint,
    signingSecretHint: r.signing_secret_hint,
  };
}

/** An app this person manages (404 otherwise — app ids aren't probeable). */
export async function loadManagedApp(t: Tenant, appId: string) {
  if (!/^[0-9a-f-]{36}$/.test(appId)) throw notFound('App not found');
  const r = await one(`SELECT * FROM apps WHERE id=$1 AND workspace_id=$2`, [appId, t.workspace.id]);
  if (!r || !canManageApp(t, r)) throw notFound('App not found');
  return r;
}

const signingContext = (appId: string) => `app:${appId}:signing`;

export function signingSecretOf(app: { id: string; signing_secret: string }): string | null {
  return open(app.signing_secret, signingContext(app.id));
}

export function newSigningSecret(appId: string) {
  const s = newSecret(TOKEN_PREFIX.signingSecret);
  return { secret: s, sealed: seal(s, signingContext(appId)), hint: secretHint(s) };
}

export function newClientSecret() {
  const s = newSecret(TOKEN_PREFIX.clientSecret);
  return { secret: s, hash: hashSecret(s), hint: secretHint(s) };
}

/** Each app has one bot user (users.is_bot, like Huddlebot); it can't sign in. */
export async function createBotUser(db: Queryable, name: string): Promise<string> {
  const email = `app-${randomBytes(9).toString('hex')}@bots.huddle.invalid`;
  const row = await one(
    `INSERT INTO users (email, password_hash, display_name, is_bot) VALUES ($1,$2,$3,true) RETURNING id`,
    [email, await hashPassword(randomBytes(32).toString('hex')), name],
    db,
  );
  return row.id;
}

/** Put the bot in the workspace (no default channels: people add it where they want it). */
export async function addBotToWorkspace(db: Queryable, workspaceId: string, botUserId: string) {
  await q(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'member')
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET deactivated_at = NULL`,
    [workspaceId, botUserId],
    db,
  );
}
