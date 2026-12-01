import { createHash } from 'node:crypto';
import { isScope, MCP_OPTIONAL_SCOPES, MCP_SCOPES, normalizeScopes, TOKEN_PREFIX, type Scope } from '@huddle/shared';
import { config } from '../../config';
import { one, q, tx } from '../../db';
import { hashSecret, newSecret, safeEqual, secretHint } from '../apps/crypto';

/**
 * OAuth 2.1 for MCP clients (MCP authorization spec):
 *   - Protected resource metadata (RFC 9728) and authorization server metadata (RFC 8414).
 *   - Dynamic client registration (RFC 7591): public clients only (token_endpoint_auth_method
 *     "none"), so PKCE (S256) is mandatory on every authorization request.
 *   - Authorization code grant: the code is hashed, single use, 10 minutes, bound to the client,
 *     the exact redirect URI and the PKCE challenge.
 *   - Refresh tokens rotate on every use; presenting an already-rotated one revokes the grant
 *     (refresh token replay detection).
 *
 * The tokens are ordinary personal tokens of the apps platform (`hdp_…` rows in api_tokens), bound
 * to one workspace and the scopes the person agreed to, so authenticateApiToken(), scopes, rate
 * tiers and "Connected apps" revocation all apply. They carry audience 'mcp': the public REST
 * API refuses them (callerFrom in routes/apps.ts), only /mcp accepts them.
 */

export const ACCESS_TOKEN_TTL_S = 8 * 3600;
export const REFRESH_TOKEN_TTL_DAYS = 90;
export const CODE_TTL_MIN = 10;
const REFRESH_PREFIX = 'hdmr_';
const CODE_PREFIX = 'hdmc_';

export const resourceUrl = () => `${config.apiPublicUrl}/mcp`;
export const issuer = () => config.apiPublicUrl;
export const resourceMetadataUrl = () => `${config.apiPublicUrl}/.well-known/oauth-protected-resource/mcp`;

export class OAuthError extends Error {
  constructor(public status: number, public error: string, description: string) {
    super(description);
  }
}

export function protectedResourceMetadata() {
  return {
    resource: resourceUrl(),
    authorization_servers: [issuer()],
    scopes_supported: [...MCP_SCOPES, ...MCP_OPTIONAL_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Broken',
    resource_documentation: `${config.appUrl}/developers`,
  };
}

export function authorizationServerMetadata() {
  const api = config.apiPublicUrl;
  return {
    issuer: issuer(),
    authorization_endpoint: `${config.appUrl}/oauth/mcp`,
    token_endpoint: `${api}/api/mcp/oauth/token`,
    registration_endpoint: `${api}/api/mcp/oauth/register`,
    revocation_endpoint: `${api}/api/mcp/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...MCP_SCOPES, ...MCP_OPTIONAL_SCOPES],
    service_documentation: `${config.appUrl}/developers`,
  };
}

// ---------------------------------------------------------------- redirect URIs

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const BAD_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:']);

/**
 * Allowed redirect URIs: https, http on a loopback address (native apps, RFC 8252), or a private-use
 * scheme like `cursor://…` (native apps). Never a #fragment. Matched exactly at authorize time.
 */
export function redirectUriProblem(raw: string): string | null {
  if (raw.length > 2000) return 'too long';
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (u.hash || raw.includes('#')) return 'must not contain a #fragment';
  if (u.username || u.password) return 'must not contain credentials';
  if (u.protocol === 'https:') return u.hostname ? null : 'needs a host';
  if (u.protocol === 'http:') return LOOPBACK.has(u.hostname) ? null : 'http:// is only allowed for localhost';
  if (BAD_SCHEMES.has(u.protocol)) return 'this scheme is not allowed';
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) ? null : 'this scheme is not allowed';
}

// ---------------------------------------------------------------- dynamic client registration

export interface RegisteredClient {
  id: string;
  client_id: string;
  name: string;
  redirect_uris: string[];
  client_uri: string | null;
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max) : '');

export async function registerClient(body: Record<string, unknown>, ip: string) {
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string'))
    throw new OAuthError(400, 'invalid_redirect_uri', 'redirect_uris must list 1–10 URLs');
  for (const u of uris as string[]) {
    const p = redirectUriProblem(u);
    if (p) throw new OAuthError(400, 'invalid_redirect_uri', `${u}: ${p}`);
  }
  const grants = Array.isArray(body.grant_types) ? (body.grant_types as unknown[]) : ['authorization_code'];
  if (grants.some((g) => g !== 'authorization_code' && g !== 'refresh_token'))
    throw new OAuthError(400, 'invalid_client_metadata', 'Only the authorization_code and refresh_token grants are supported');
  const types = Array.isArray(body.response_types) ? (body.response_types as unknown[]) : ['code'];
  if (types.some((t) => t !== 'code')) throw new OAuthError(400, 'invalid_client_metadata', 'Only response_type "code" is supported');
  let clientUri: string | null = clean(body.client_uri, 500) || null;
  if (clientUri) {
    try {
      if (new URL(clientUri).protocol !== 'https:') clientUri = null;
    } catch {
      clientUri = null;
    }
  }
  const name = clean(body.client_name, 100) || 'MCP client';
  const clientId = `mcp_${newSecret('').slice(0, 32)}`;
  const row = await one(
    `INSERT INTO mcp_oauth_clients (client_id, name, redirect_uris, client_uri, software_id, software_version, created_ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [clientId, name, uris, clientUri, clean(body.software_id, 200) || null, clean(body.software_version, 100) || null, ip.slice(0, 64)],
  );
  return {
    client_id: row.client_id,
    client_id_issued_at: Math.floor(new Date(row.created_at).getTime() / 1000),
    client_name: row.name,
    redirect_uris: row.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    ...(row.client_uri ? { client_uri: row.client_uri } : {}),
  };
}

export async function findClient(clientId: string): Promise<RegisteredClient | null> {
  if (!clientId || clientId.length > 100) return null;
  return one(`SELECT * FROM mcp_oauth_clients WHERE client_id=$1`, [clientId]);
}

// ---------------------------------------------------------------- authorization requests

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  responseType: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope?: string;
  state?: string;
  resource?: string;
}

/**
 * Validate an authorization request. Client and redirect URI problems are shown on the page (never
 * redirected to an unverified URI); everything else is too, for simplicity.
 */
export async function checkAuthorizeRequest(p: AuthorizeParams) {
  const client = await findClient(p.clientId);
  if (!client) throw new OAuthError(400, 'invalid_client', 'Unknown client. Ask the app to connect again.');
  if (!client.redirect_uris.includes(p.redirectUri)) throw new OAuthError(400, 'invalid_redirect_uri', 'redirect_uri does not exactly match one the client registered');
  if (p.responseType !== 'code') throw new OAuthError(400, 'unsupported_response_type', 'Only response_type=code is supported');
  if (p.codeChallengeMethod !== 'S256') throw new OAuthError(400, 'invalid_request', 'PKCE with code_challenge_method=S256 is required');
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(p.codeChallenge)) throw new OAuthError(400, 'invalid_request', 'code_challenge is missing or malformed');
  if (p.resource && !sameResource(p.resource)) throw new OAuthError(400, 'invalid_target', `This server only issues tokens for ${resourceUrl()}`);
  const scopes = requestedScopes(p.scope);
  return { client, scopes };
}

/** Requested scopes, limited to what MCP clients may get; nothing asked = the MCP defaults. */
export function requestedScopes(scope: string | undefined): Scope[] {
  const asked = (scope ?? '').split(/[\s,]+/).filter(Boolean);
  if (!asked.length) return [...MCP_SCOPES];
  const unknown = asked.filter((s) => !isScope(s) || ![...MCP_SCOPES, ...MCP_OPTIONAL_SCOPES].includes(s as Scope));
  if (unknown.length) throw new OAuthError(400, 'invalid_scope', `Unknown or unavailable scope: ${unknown.join(', ')}`);
  return normalizeScopes(asked);
}

function sameResource(r: string) {
  const norm = (v: string) => v.replace(/\/+$/, '');
  return norm(r) === norm(resourceUrl()) || norm(r) === norm(config.apiPublicUrl);
}

/** The person agreed: a grant (not yet active) and a single-use code. */
export async function createGrantAndCode(o: { client: RegisteredClient; workspaceId: string; userId: string; scopes: Scope[]; redirectUri: string; codeChallenge: string; resource?: string }) {
  const code = newSecret(CODE_PREFIX);
  await tx(async (c) => {
    const g = await one(`INSERT INTO mcp_grants (client_id, workspace_id, user_id, scopes) VALUES ($1,$2,$3,$4) RETURNING id`, [o.client.id, o.workspaceId, o.userId, o.scopes], c);
    await q(
      `INSERT INTO mcp_oauth_codes (code_hash, client_id, grant_id, redirect_uri, code_challenge, resource, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(mins => $7))`,
      [hashSecret(code), o.client.id, g.id, o.redirectUri, o.codeChallenge, o.resource ?? null, CODE_TTL_MIN],
      c,
    );
  });
  return code;
}

// ---------------------------------------------------------------- token endpoint

export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier, 'ascii').digest('base64url');

interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function issueTokens(grant: { id: string; workspace_id: string; user_id: string; scopes: string[] }, clientName: string): Promise<TokenResponse> {
  const access = newSecret(TOKEN_PREFIX.user);
  const refresh = newSecret(REFRESH_PREFIX);
  await tx(async (c) => {
    // One live access token per grant.
    await q(`UPDATE api_tokens SET revoked_at=now() WHERE mcp_grant_id=$1 AND revoked_at IS NULL`, [grant.id], c);
    await q(
      `INSERT INTO api_tokens (kind, workspace_id, user_id, name, token_hash, token_hint, scopes, expires_at, mcp_grant_id, audience)
       VALUES ('user',$1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7), $8, 'mcp')`,
      [grant.workspace_id, grant.user_id, `${clientName} (MCP)`.slice(0, 80), hashSecret(access), secretHint(access), grant.scopes, ACCESS_TOKEN_TTL_S, grant.id],
      c,
    );
    await q(
      `UPDATE mcp_grants SET prev_refresh_hash=refresh_hash, refresh_hash=$2, refresh_expires_at=now() + make_interval(days => $3), activated_at=COALESCE(activated_at, now()), last_used_at=now() WHERE id=$1`,
      [grant.id, hashSecret(refresh), REFRESH_TOKEN_TTL_DAYS],
      c,
    );
  });
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_S, refresh_token: refresh, scope: normalizeScopes(grant.scopes).join(' ') };
}

/** The grant behind a code or refresh token must still be usable by its person. */
async function assertGrantUsable(g: any) {
  const m = await one(
    `SELECT 1 FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id JOIN users u ON u.id=wm.user_id
     WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL AND u.disabled_at IS NULL`,
    [g.workspace_id, g.user_id],
  );
  if (!m) throw new OAuthError(400, 'invalid_grant', 'The account behind this grant can no longer use the workspace');
}

export async function exchangeToken(raw: Record<string, unknown>): Promise<TokenResponse> {
  const get = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : '');
  const grantType = get('grant_type');
  const client = await findClient(get('client_id'));
  if (!client) throw new OAuthError(401, 'invalid_client', 'Unknown client_id');
  if (get('resource') && !sameResource(get('resource'))) throw new OAuthError(400, 'invalid_target', `This server only issues tokens for ${resourceUrl()}`);

  if (grantType === 'authorization_code') {
    const code = get('code');
    const verifier = get('code_verifier');
    if (!code) throw new OAuthError(400, 'invalid_request', 'code is required');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError(400, 'invalid_request', 'code_verifier is missing or malformed');
    // Single use: the first exchange marks the code used, whatever happens next.
    const c = await one(
      `UPDATE mcp_oauth_codes SET used_at=now() WHERE code_hash=$1 AND used_at IS NULL AND expires_at > now() AND client_id=$2 RETURNING *`,
      [hashSecret(code), client.id],
    );
    if (!c) {
      // A code used twice: revoke whatever the first exchange produced (RFC 6749 §4.1.2).
      const reused = await one(`SELECT grant_id FROM mcp_oauth_codes WHERE code_hash=$1 AND used_at IS NOT NULL`, [hashSecret(code)]);
      if (reused) await revokeGrant(reused.grant_id);
      throw new OAuthError(400, 'invalid_grant', 'The code is invalid, expired or already used');
    }
    if (c.redirect_uri !== get('redirect_uri')) throw new OAuthError(400, 'invalid_grant', 'redirect_uri must match the one used to get the code');
    if (!safeEqual(pkceChallenge(verifier), c.code_challenge)) throw new OAuthError(400, 'invalid_grant', 'code_verifier does not match the code_challenge');
    const g = await one(`SELECT * FROM mcp_grants WHERE id=$1 AND revoked_at IS NULL`, [c.grant_id]);
    if (!g) throw new OAuthError(400, 'invalid_grant', 'This authorization was revoked');
    await assertGrantUsable(g);
    q(`UPDATE mcp_oauth_clients SET last_used_at=now() WHERE id=$1`, [client.id]).catch(() => {});
    return issueTokens(g, client.name);
  }

  if (grantType === 'refresh_token') {
    const rt = get('refresh_token');
    if (!rt.startsWith(REFRESH_PREFIX)) throw new OAuthError(400, 'invalid_grant', 'refresh_token is invalid');
    const h = hashSecret(rt);
    const g = await one(`SELECT * FROM mcp_grants WHERE refresh_hash=$1 AND client_id=$2 AND revoked_at IS NULL AND refresh_expires_at > now()`, [h, client.id]);
    if (!g) {
      const replay = await one(`SELECT id FROM mcp_grants WHERE prev_refresh_hash=$1 AND client_id=$2 AND revoked_at IS NULL`, [h, client.id]);
      if (replay) await revokeGrant(replay.id);
      throw new OAuthError(400, 'invalid_grant', 'refresh_token is invalid, expired or revoked');
    }
    await assertGrantUsable(g);
    return issueTokens(g, client.name);
  }
  throw new OAuthError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
}

export async function revokeGrant(grantId: string) {
  await tx(async (c) => {
    await q(`UPDATE mcp_grants SET revoked_at=now(), refresh_hash=NULL WHERE id=$1 AND revoked_at IS NULL`, [grantId], c);
    await q(`UPDATE api_tokens SET revoked_at=now() WHERE mcp_grant_id=$1 AND revoked_at IS NULL`, [grantId], c);
  });
}

/** RFC 7009: revoke by access or refresh token. Unknown tokens are not an error. */
export async function revokeByToken(token: string, clientId: string) {
  const client = await findClient(clientId);
  if (!client || !token) return null;
  const h = hashSecret(token);
  const g =
    (await one(`SELECT id, workspace_id, user_id FROM mcp_grants WHERE (refresh_hash=$1 OR prev_refresh_hash=$1) AND client_id=$2`, [h, client.id])) ??
    (await one(`SELECT g.id, g.workspace_id, g.user_id FROM api_tokens t JOIN mcp_grants g ON g.id=t.mcp_grant_id WHERE t.token_hash=$1 AND g.client_id=$2`, [h, client.id]));
  if (g) await revokeGrant(g.id);
  return g;
}
