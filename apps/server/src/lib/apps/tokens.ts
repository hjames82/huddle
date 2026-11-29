import { normalizeScopes, TOKEN_PREFIX, type ApiTokenInfo, type Scope } from '@huddle/shared';
import { one, q, type Queryable } from '../../db';
import type { AppActor } from '../auth';
import { allowThirdPartyApps } from '../runtimeConfig';
import { hashSecret, newSecret, secretHint } from './crypto';

/**
 * API tokens. Two kinds, one table (api_tokens), one check:
 *   hdb_…  bot token: acts as the app's bot user in one workspace, with the installation's scopes.
 *   hdp_…  personal access token: acts as the person, limited to the scopes picked when it was made.
 *
 * Only SHA-256 hashes are stored. A token works while it isn't revoked or expired, its
 * installation is active (bot), the platform allows third-party apps (bots of apps built in
 * another workspace) and — checked by the tenant hook on every call — its user is still an
 * active member of the workspace.
 *
 * Extension point: anything that accepts tokens (an MCP server, Workflow Builder steps) should call
 * authenticateApiToken() and then go through the same /api/v1 method table (lib/apps/api.ts),
 * so scope checks and bot visibility stay in one place.
 */

export interface ApiCaller {
  tokenId: string;
  kind: 'bot' | 'user';
  userId: string;
  workspaceId: string;
  appId: string | null;
  installationId: string | null;
  scopes: Scope[];
  actor: AppActor;
  /** mcp: 'mcp' = issued to an MCP client over OAuth, only valid at /mcp (see lib/mcp/oauth.ts). */
  audience?: 'api' | 'mcp';
  mcpGrantId?: string | null;
}

const TOKEN_RE = /^hd[bp]_[A-Za-z0-9_-]{30,64}$/;
const TOUCH_SQL = `last_used_at IS NULL OR last_used_at < now() - interval '1 minute'`;

export async function authenticateApiToken(raw: string, ip?: string | null): Promise<ApiCaller | null> {
  if (!TOKEN_RE.test(raw)) return null;
  const row = await one(
    `SELECT t.*, i.status AS inst_status, i.scopes AS inst_scopes, a.workspace_id AS app_workspace_id
     FROM api_tokens t
     LEFT JOIN app_installations i ON i.id = t.installation_id
     LEFT JOIN apps a ON a.id = t.app_id
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())
       AND u.disabled_at IS NULL`, // platform: a disabled account's tokens (API and MCP) stop at once
    [hashSecret(raw)],
  );
  if (!row) return null;
  const bot = row.kind === 'bot';
  if (bot) {
    if (row.inst_status !== 'active') return null;
    if (row.app_workspace_id !== row.workspace_id && !allowThirdPartyApps()) return null;
  }
  // last-used tracking, at most once a minute per token.
  q(`UPDATE api_tokens SET last_used_at=now(), last_used_ip=$2 WHERE id=$1 AND (${TOUCH_SQL})`, [row.id, (ip ?? '').slice(0, 64)]).catch(() => {});
  if (row.installation_id)
    q(`UPDATE app_installations SET last_activity_at=now() WHERE id=$1 AND (last_activity_at IS NULL OR last_activity_at < now() - interval '1 minute')`, [row.installation_id]).catch(() => {});
  const scopes = normalizeScopes(bot ? row.inst_scopes : row.scopes);
  return {
    tokenId: row.id,
    kind: row.kind,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    appId: row.app_id,
    installationId: row.installation_id,
    scopes,
    actor: { tokenId: row.id, appId: row.app_id, installationId: row.installation_id, bot },
    audience: row.audience === 'mcp' ? 'mcp' : 'api', // mcp
    mcpGrantId: row.mcp_grant_id ?? null,
  };
}

/** New bot token for an installation; any older one stops working. Returns the token (shown once). */
export async function issueBotToken(db: Queryable, inst: { id: string; app_id: string; workspace_id: string }, botUserId: string): Promise<string> {
  await q(`UPDATE api_tokens SET revoked_at=now() WHERE installation_id=$1 AND kind='bot' AND revoked_at IS NULL`, [inst.id], db);
  const token = newSecret(TOKEN_PREFIX.bot);
  await q(
    `INSERT INTO api_tokens (kind, workspace_id, user_id, app_id, installation_id, name, token_hash, token_hint)
     VALUES ('bot',$1,$2,$3,$4,'Bot token',$5,$6)`,
    [inst.workspace_id, botUserId, inst.app_id, inst.id, hashSecret(token), secretHint(token)],
    db,
  );
  return token;
}

export const toTokenInfo = (r: any): ApiTokenInfo => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  hint: r.token_hint,
  scopes: normalizeScopes(r.scopes),
  expiresAt: r.expires_at,
  lastUsedAt: r.last_used_at,
  createdAt: r.created_at,
  revokedAt: r.revoked_at,
});

export async function createPersonalToken(workspaceId: string, userId: string, name: string, scopes: Scope[], expiresInDays: number) {
  const token = newSecret(TOKEN_PREFIX.user);
  const row = await one(
    `INSERT INTO api_tokens (kind, workspace_id, user_id, name, token_hash, token_hint, scopes, expires_at)
     VALUES ('user',$1,$2,$3,$4,$5,$6, now() + make_interval(days => $7)) RETURNING *`,
    [workspaceId, userId, name, hashSecret(token), secretHint(token), scopes, expiresInDays],
  );
  return { token, info: toTokenInfo(row) };
}
