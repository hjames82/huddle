import type { FastifyInstance, FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import {
  canManageSso,
  domainVerificationRecord,
  normalizeDomain,
  scimBaseUrl,
  SCIM_TOKEN_PREFIX,
  SSO_ENFORCEMENTS,
  ssoConnectionProblems,
  type SsoAdminState,
  type SsoAttributeMap,
  type SsoConnection,
  type SsoDiscovery,
  type SsoDomain,
  type SsoEnforcement,
  type SsoProfile,
  type SsoSettings,
  type SsoTestResult,
} from '@huddle/shared';
import { config } from '../config';
import { one, q, tx } from '../db';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { hit, type Limit } from '../lib/ratelimit';
import { randomToken, sha256 } from '../lib/totp';
import { clearWorkspaceSecret, getWorkspaceSecret, setWorkspaceSecret, workspaceSecretStatus } from '../lib/secrets';
import { signInMethodEnabled } from '../lib/runtimeConfig';
import { withParams } from './auth';
import {
  certificateInfo,
  normalizeCertificate,
  parseIdpMetadata,
  samlAuthnRequest,
  SamlError,
  samlErrorMessage,
  samlSpMetadata,
  spAcsUrl,
  spEntityId,
  validateSamlResponse,
  type SamlConnectionRow,
} from '../lib/sso/saml';
import { authorizeUrl, discover, exchangeCode, normalizeIssuer, oidcProfile, oidcRedirectUri, OidcError, type OidcDiscovery } from '../lib/sso/oidc';
import { SsoHttpError } from '../lib/sso/http';
import { checkDomainTxt } from '../lib/sso/domains';
import { ssoUserFor } from '../lib/sso/provision';
import { evictNonCompliant } from '../lib/sso/evict';

/**
 * sso routes.
 *
 * Public (/api/auth/sso/*): discovery for the email-first sign-in page, SP-initiated start
 * (SAML AuthnRequest / OIDC authorization request), the SAML SP metadata and ACS, and the OIDC
 * callback. A successful sign-in ends like Google's: a one-time login code (method 'sso') that
 * the web page or app trades at POST /auth/exchange, which runs finishSignIn (platform method
 * policy, disabled accounts, 2FA unless the workspace trusts its IdP's MFA, session, platform
 * admin bootstrap).
 *
 * Tenant (/api/w/:wid/sso/*): Admin → Security → Single sign-on. Admins can look; owners change.
 */

const UUID = /^[0-9a-f-]{36}$/;
const FLOW_TTL_MIN = 10;
const MAX_CONNECTIONS = 5;
const MAX_DOMAINS = 50;
const MAX_SCIM_TOKENS = 5;

const LIMITS = {
  discoverPerIp: { max: 60, windowMs: 15 * 60_000 },
  startPerIp: { max: 60, windowMs: 15 * 60_000 },
  callbackPerIp: { max: 120, windowMs: 15 * 60_000 },
  verifyPerWorkspace: { max: 30, windowMs: 15 * 60_000 },
} satisfies Record<string, Limit>;

const secretKey = (connectionId: string) => `sso.oidc.${connectionId}.clientSecret`;
const safeNext = (n: string | null | undefined) => (n && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n.slice(0, 500) : null);

// ---------------------------------------------------------------- serialization

async function toConnection(r: any, domains: SsoDomain[]): Promise<SsoConnection> {
  const base: SsoConnection = {
    id: r.id,
    protocol: r.protocol,
    name: r.name,
    enabled: r.enabled,
    attributeMap: r.attribute_map ?? {},
    domains: domains.filter((d) => d.connectionId === r.id && d.verifiedAt).map((d) => d.domain),
    lastLoginAt: r.last_login_at,
    lastTest: r.last_test_at ? { ok: !!r.last_test_ok, at: r.last_test_at } : null,
    lastError: r.last_error ? { message: r.last_error, at: r.last_error_at } : null,
    createdAt: r.created_at,
  };
  if (r.protocol === 'saml') {
    base.saml = {
      idpEntityId: r.idp_entity_id,
      idpSsoUrl: r.idp_sso_url,
      idpBinding: r.idp_binding,
      certificates: (r.idp_certs ?? []).map(certificateInfo),
      idpInitiated: r.idp_initiated,
      sp: { entityId: spEntityId(r.id), acsUrl: spAcsUrl(r.id), metadataUrl: spEntityId(r.id) },
    };
  } else {
    const d = r.discovery as OidcDiscovery | null;
    base.oidc = {
      issuer: r.issuer,
      clientId: r.client_id,
      clientSecret: await workspaceSecretStatus(r.workspace_id, secretKey(r.id)),
      scopes: r.scopes,
      discovered: d ? { authorizationEndpoint: d.authorization_endpoint, tokenEndpoint: d.token_endpoint, jwksUri: d.jwks_uri, at: r.discovered_at } : null,
      redirectUri: oidcRedirectUri(),
    };
  }
  return base;
}

const toDomain = (r: any): SsoDomain => ({
  id: r.id,
  domain: r.domain,
  record: domainVerificationRecord(r.token),
  verifiedAt: r.verified_at,
  lastCheckedAt: r.last_checked_at,
  lastCheckError: r.last_check_error,
  connectionId: r.connection_id,
});

async function loadSettings(wid: string): Promise<SsoSettings & { raw: any }> {
  const r = await one(`SELECT * FROM sso_settings WHERE workspace_id=$1`, [wid]);
  return {
    enforcement: (r?.enforcement ?? 'optional') as SsoEnforcement,
    jitProvisioning: !!r?.jit_enabled,
    jitRole: 'member',
    trustIdpMfa: !!r?.trust_idp_mfa,
    updatedAt: r?.updated_at ?? null,
    raw: r,
  };
}

async function adminState(wid: string): Promise<SsoAdminState> {
  const [settings, connRows, domainRows, tokens, users, groups] = await Promise.all([
    loadSettings(wid),
    q(`SELECT * FROM sso_connections WHERE workspace_id=$1 ORDER BY created_at`, [wid]),
    q(`SELECT * FROM sso_domains WHERE workspace_id=$1 ORDER BY domain`, [wid]),
    q(
      `SELECT t.*, u.display_name AS created_by_name FROM scim_tokens t LEFT JOIN users u ON u.id=t.created_by
       WHERE t.workspace_id=$1 AND t.revoked_at IS NULL ORDER BY t.created_at`,
      [wid],
    ),
    one(`SELECT count(*)::int AS n FROM scim_users WHERE workspace_id=$1`, [wid]),
    one(`SELECT count(*)::int AS n FROM scim_groups WHERE workspace_id=$1`, [wid]),
  ]);
  const domains = domainRows.map(toDomain);
  const { raw, ...s } = settings;
  return {
    settings: s,
    connections: await Promise.all(connRows.map((r) => toConnection(r, domains))),
    domains,
    scim: {
      baseUrl: scimBaseUrl(config.apiPublicUrl, wid),
      tokens: tokens.map((t) => ({ id: t.id, label: t.label, prefix: t.prefix, createdAt: t.created_at, createdBy: t.created_by_name ?? null, lastUsedAt: t.last_used_at })),
      lastRequestAt: raw?.scim_last_request_at ?? null,
      lastOperation: raw?.scim_last_operation ?? null,
      lastError: raw?.scim_last_error ? { message: raw.scim_last_error, at: raw.scim_last_error_at } : null,
      provisionedUsers: users.n,
      provisionedGroups: groups.n,
    },
  };
}

function requireOwner(t: Tenant) {
  requireAdmin(t);
  if (!canManageSso(t.role)) throw forbidden('Only workspace owners can change single sign-on');
}

async function loadConnection(t: Tenant, id: string) {
  if (!UUID.test(id)) throw notFound('Connection not found');
  const r = await one(`SELECT * FROM sso_connections WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
  if (!r) throw notFound('Connection not found');
  return r;
}

// ---------------------------------------------------------------- flows

interface FlowRow {
  state_hash: string;
  connection_id: string;
  workspace_id: string;
  kind: 'signin' | 'test';
  platform: 'web' | 'mobile';
  redirect: string;
  next: string | null;
  request_id: string | null;
  code_verifier: string | null;
  nonce: string | null;
  tested_by: string | null;
}

type Launch = { url: string } | { form: { action: string; fields: Record<string, string> } };

/** Start a sign-in (or test sign-in) with this connection: store the flow and build the IdP request. */
async function launch(conn: any, o: { kind: 'signin' | 'test'; platform: 'web' | 'mobile'; redirect: string; next: string | null; testedBy?: string; loginHint?: string | null }): Promise<Launch> {
  const state = randomToken();
  await q(`DELETE FROM sso_flows WHERE expires_at < now()`);
  const insert = (requestId: string | null, verifier: string | null, nonce: string | null) =>
    q(
      `INSERT INTO sso_flows (state_hash, connection_id, workspace_id, kind, platform, redirect, next, request_id, code_verifier, nonce, tested_by, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + make_interval(mins => $12))`,
      [sha256(state), conn.id, conn.workspace_id, o.kind, o.platform, o.redirect, o.next, requestId, verifier, nonce, o.testedBy ?? null, FLOW_TTL_MIN],
    );
  if (conn.protocol === 'saml') {
    const r = await samlAuthnRequest(conn as SamlConnectionRow, state, o.kind === 'test');
    await insert(r.requestId, null, null);
    return r.url ? { url: r.url } : { form: r.form! };
  }
  const d = conn.discovery as OidcDiscovery | null;
  if (!d) throw badRequest('Run discovery for this connection first');
  const verifier = randomToken(48);
  const nonce = randomToken();
  await insert(null, verifier, nonce);
  return { url: authorizeUrl(d, { clientId: conn.client_id, scopes: conn.scopes, state, nonce, codeVerifier: verifier, loginHint: o.loginHint, prompt: o.kind === 'test' ? 'login' : undefined }) };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** HTTP-POST binding: an auto-submitting form (with a button if scripts are off). */
function postForm(reply: FastifyReply, f: { action: string; fields: Record<string, string> }) {
  const inputs = Object.entries(f.fields)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join('');
  return reply
    .type('text/html; charset=utf-8')
    .header('Cache-Control', 'no-store')
    .send(
      `<!doctype html><html><head><meta charset="utf-8"><title>Signing in…</title></head><body onload="document.forms[0].submit()"><form method="post" action="${escapeHtml(f.action)}">${inputs}<noscript><button type="submit">Continue</button></noscript></form></body></html>`,
    );
}

/** Where a flow returns to: the web callback page, or an allowed app deep link. */
function flowReturn(platform: 'web' | 'mobile', redirect?: string | null) {
  if (platform === 'mobile') {
    const r = redirect || 'huddle://auth';
    if (!config.mobileRedirects.some((p) => r.startsWith(p))) throw badRequest('That app redirect is not allowed');
    return r;
  }
  return `${config.appUrl}/auth/sso`;
}

async function recordError(connectionId: string, message: string) {
  await q(`UPDATE sso_connections SET last_error=$2, last_error_at=now() WHERE id=$1`, [connectionId, message.slice(0, 500)]).catch(() => {});
}

/** The assertion / ID token checked out: finish a test (show what arrived) or a sign-in (login code). */
async function complete(reply: FastifyReply, conn: any, flow: Pick<FlowRow, 'kind' | 'platform' | 'redirect' | 'next' | 'tested_by'>, profile: SsoProfile, attributes: Record<string, string | string[]>) {
  if (flow.kind === 'test') {
    let outcome: string;
    let ok = true;
    try {
      outcome = (await ssoUserFor(conn, profile, { dryRun: true })).outcome;
    } catch (e: any) {
      ok = false;
      outcome = e instanceof HttpError ? e.message : 'This person couldn’t sign in';
    }
    const id = await storeTest(conn, flow.tested_by, { ok, error: ok ? null : outcome, profile, attributes, outcome });
    return reply.redirect(`${config.appUrl}/w/${conn.workspace_id}/admin/security?ssoTest=${id}`);
  }
  const back = (params: Record<string, string | null>) => reply.redirect(withParams(flow.redirect, { ...params, next: flow.next }));
  if (!conn.enabled) return back({ error: 'Single sign-on is turned off for this workspace.' });
  let user: any;
  try {
    user = (await ssoUserFor(conn, profile)).user;
  } catch (e: any) {
    if (e instanceof HttpError && e.status < 500) return back({ error: e.message });
    throw e;
  }
  const trust = await one(`SELECT trust_idp_mfa FROM sso_settings WHERE workspace_id=$1`, [conn.workspace_id]);
  const code = randomToken();
  await q(
    `INSERT INTO login_codes (code_hash, user_id, method, expires_at, sso_workspace_id, sso_mfa) VALUES ($1,$2,'sso', now() + interval '2 minutes', $3, $4)`,
    [sha256(code), user.id, conn.workspace_id, !!trust?.trust_idp_mfa],
  );
  await q(`UPDATE sso_connections SET last_error=NULL, last_error_at=NULL WHERE id=$1 AND last_error IS NOT NULL`, [conn.id]);
  return back({ code });
}

async function storeTest(conn: any, by: string | null, r: Omit<SsoTestResult, 'id' | 'connectionId' | 'createdAt'>) {
  await q(`DELETE FROM sso_test_results WHERE created_at < now() - interval '1 day'`);
  const row = await one(`INSERT INTO sso_test_results (connection_id, workspace_id, created_by, ok, result) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
    conn.id,
    conn.workspace_id,
    by,
    r.ok,
    r,
  ]);
  await q(`UPDATE sso_connections SET last_test_ok=$2, last_test_at=now() WHERE id=$1`, [conn.id, r.ok]);
  if (!r.ok && r.error) await recordError(conn.id, r.error);
  await audit(conn.workspace_id, by, 'sso.tested', { type: 'sso_connection', id: conn.id }, { ok: r.ok });
  return row.id as string;
}

/** Failure before we have a profile: tests show it in Admin, sign-ins go back with an error. */
async function fail(reply: FastifyReply, conn: any | null, flow: FlowRow | null, message: string) {
  if (conn) await recordError(conn.id, message);
  if (flow?.kind === 'test' && conn) {
    const id = await storeTest(conn, flow.tested_by, { ok: false, error: message, profile: null, attributes: {}, outcome: null });
    return reply.redirect(`${config.appUrl}/w/${conn.workspace_id}/admin/security?ssoTest=${id}`);
  }
  if (flow) return reply.redirect(withParams(flow.redirect, { error: `Single sign-on didn’t finish: ${message}`, next: flow.next }));
  return reply.redirect(withParams(`${config.appUrl}/signin`, { error: `Single sign-on didn’t finish: ${message}` }));
}

const takeFlow = (state: string) => one<FlowRow>(`DELETE FROM sso_flows WHERE state_hash=$1 AND expires_at > now() RETURNING *`, [sha256(state)]);

/** The enabled connection for an email's verified domain (null when SSO isn't set up for it). */
async function connectionForEmail(email: string) {
  const domain = normalizeDomain(email.split('@')[1] ?? '');
  if (!domain) return null;
  return one(
    `SELECT c.*, w.name AS workspace_name, COALESCE(s.enforcement, 'optional') AS enforcement
     FROM sso_domains d
     JOIN sso_connections c ON c.id = d.connection_id AND c.enabled
     JOIN workspaces w ON w.id = d.workspace_id AND w.suspended_at IS NULL
     LEFT JOIN sso_settings s ON s.workspace_id = d.workspace_id
     WHERE d.domain=$1 AND d.verified_at IS NOT NULL`,
    [domain],
  );
}

// ---------------------------------------------------------------- public routes (/api)

export async function ssoPublicRoutes(app: FastifyInstance) {
  // The SAML ACS receives an HTML form post.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 * 1024 }, (_req, body, done) => {
    try {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    } catch (e) {
      done(e as Error, undefined);
    }
  });

  /** Email-first sign-in: does this address's domain sign in with SSO? */
  app.post('/auth/sso/discover', async (req): Promise<{ sso: SsoDiscovery | null }> => {
    const b = parse(z.object({ email: z.string().trim().toLowerCase().max(200) }), req.body);
    await hit(`sso:discover:${req.ip}`, LIMITS.discoverPerIp);
    if (!signInMethodEnabled('sso')) return { sso: null };
    const c = await connectionForEmail(b.email);
    return { sso: c ? { workspaceId: c.workspace_id, workspaceName: c.workspace_name, enforcement: c.enforcement, protocol: c.protocol } : null };
  });

  /** Start an SP-initiated sign-in: by email (its verified domain) or by workspace. */
  app.get('/auth/sso/start', async (req, reply) => {
    const qy = parse(
      z.object({
        email: z.string().trim().toLowerCase().max(200).optional(),
        workspace: z.string().regex(UUID).optional(),
        platform: z.enum(['web', 'mobile']).default('web'),
        redirect: z.string().max(500).optional(),
        next: z.string().max(500).optional(),
      }),
      req.query,
    );
    await hit(`sso:start:${req.ip}`, LIMITS.startPerIp);
    const redirect = flowReturn(qy.platform, qy.redirect);
    const next = safeNext(qy.next);
    const back = (error: string) => reply.redirect(withParams(qy.platform === 'mobile' ? redirect : `${config.appUrl}/signin`, { error, next, email: qy.email }));
    if (!signInMethodEnabled('sso')) return back('Single sign-on is turned off on this server.');
    // A workspace (e.g. its "sign in with SSO" gate) wins; the email then only picks among its connections.
    let conn = qy.email ? await connectionForEmail(qy.email) : null;
    if (qy.workspace && conn?.workspace_id !== qy.workspace) conn = null;
    if (!conn && qy.workspace)
      conn = await one(
        `SELECT c.* FROM sso_connections c JOIN workspaces w ON w.id=c.workspace_id AND w.suspended_at IS NULL
         WHERE c.workspace_id=$1 AND c.enabled ORDER BY c.created_at LIMIT 1`,
        [qy.workspace],
      );
    if (!conn) return back(qy.email ? `Single sign-on isn’t set up for ${qy.email.split('@')[1] ?? 'that address'}.` : 'Single sign-on isn’t set up for this workspace.');
    try {
      const l = await launch(conn, { kind: 'signin', platform: qy.platform, redirect, next: next ?? `/w/${conn.workspace_id}`, loginHint: qy.email });
      return 'url' in l ? reply.redirect(l.url) : postForm(reply, l.form);
    } catch (e: any) {
      req.log?.warn?.({ err: e?.message }, 'sso start failed');
      return back('Single sign-on couldn’t start. Ask your workspace owner to check the SSO settings.');
    }
  });

  /** SP metadata for the identity provider (entity ID, ACS URL). */
  app.get('/auth/sso/saml/:cid/metadata', async (req, reply) => {
    const { cid } = req.params as { cid: string };
    if (!UUID.test(cid)) throw notFound();
    const c = await one(`SELECT id FROM sso_connections WHERE id=$1 AND protocol='saml'`, [cid]);
    if (!c) throw notFound();
    return reply.type('application/samlmetadata+xml; charset=utf-8').send(samlSpMetadata(c));
  });

  /** Assertion consumer service (HTTP-POST binding). */
  app.post('/auth/sso/saml/:cid/acs', async (req, reply) => {
    await hit(`sso:cb:${req.ip}`, LIMITS.callbackPerIp);
    const { cid } = req.params as { cid: string };
    const body = (req.body ?? {}) as Record<string, string>;
    const conn = UUID.test(cid) ? await one(`SELECT * FROM sso_connections WHERE id=$1 AND protocol='saml'`, [cid]) : null;
    if (!conn) return fail(reply, null, null, 'This SSO connection no longer exists.');
    const relay = typeof body.RelayState === 'string' ? body.RelayState : '';
    const flow = relay ? await takeFlow(relay) : null;
    if (flow && flow.connection_id !== conn.id) return fail(reply, conn, null, 'This response belongs to a different SSO connection.');
    if (typeof body.SAMLResponse !== 'string' || !body.SAMLResponse) return fail(reply, conn, flow, 'No SAML response was received.');
    let result;
    try {
      result = await validateSamlResponse(conn as SamlConnectionRow, body.SAMLResponse);
    } catch (e) {
      req.log?.warn?.({ err: (e as any)?.message }, 'saml response rejected');
      return fail(reply, conn, flow, samlErrorMessage(e));
    }
    if (flow) {
      if (result.inResponseTo !== flow.request_id) return fail(reply, conn, flow, 'This response doesn’t answer the sign-in that was started.');
      return complete(reply, conn, flow, result.profile, result.attributes);
    }
    // IdP-initiated (validateSamlResponse already refused it unless the connection allows it).
    if (result.inResponseTo) return fail(reply, conn, null, 'This sign-in expired. Please start again.');
    return complete(reply, conn, { kind: 'signin', platform: 'web', redirect: flowReturn('web'), next: safeNext(relay) ?? `/w/${conn.workspace_id}`, tested_by: null }, result.profile, result.attributes);
  });

  /** OpenID Connect redirect URI. */
  app.get('/auth/sso/oidc/callback', async (req, reply) => {
    await hit(`sso:cb:${req.ip}`, LIMITS.callbackPerIp);
    const qy = req.query as Record<string, string | undefined>;
    const flow = typeof qy.state === 'string' && qy.state ? await takeFlow(qy.state) : null;
    if (!flow) return fail(reply, null, null, 'This sign-in expired. Please start again.');
    const conn = await one(`SELECT * FROM sso_connections WHERE id=$1 AND protocol='oidc'`, [flow.connection_id]);
    if (!conn) return fail(reply, null, flow, 'This SSO connection no longer exists.');
    if (qy.error || !qy.code) return fail(reply, conn, flow, qy.error === 'access_denied' ? 'The sign-in was cancelled.' : `The identity provider returned an error (${String(qy.error_description ?? qy.error ?? 'no code').slice(0, 200)}).`);
    const secret = await getWorkspaceSecret(conn.workspace_id, secretKey(conn.id));
    if (!secret || !conn.discovery) return fail(reply, conn, flow, 'The connection isn’t fully set up (client secret or discovery missing).');
    try {
      const claims = await exchangeCode({
        discovery: conn.discovery,
        issuer: conn.issuer,
        clientId: conn.client_id,
        clientSecret: secret,
        code: String(qy.code),
        codeVerifier: flow.code_verifier!,
        nonce: flow.nonce!,
      });
      const { profile, attributes } = oidcProfile(claims, conn.attribute_map ?? {});
      return await complete(reply, conn, flow, profile, attributes);
    } catch (e: any) {
      req.log?.warn?.({ err: e?.message }, 'oidc sign-in failed');
      if (e instanceof OidcError || e instanceof SsoHttpError) return fail(reply, conn, flow, e.message);
      throw e;
    }
  });
}

// ---------------------------------------------------------------- tenant routes (/api/w/:wid)

const AttributeMap = z
  .object({
    email: z.string().trim().max(200).optional(),
    firstName: z.string().trim().max(200).optional(),
    lastName: z.string().trim().max(200).optional(),
    displayName: z.string().trim().max(200).optional(),
  })
  .strict()
  .transform((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v)) as SsoAttributeMap);

const ConnectionInput = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    enabled: z.boolean().optional(),
    attributeMap: AttributeMap.optional(),
    metadataXml: z.string().max(256 * 1024).optional(),
    idpEntityId: z.string().trim().max(500).optional(),
    idpSsoUrl: z.string().trim().max(2000).optional(),
    idpBinding: z.enum(['redirect', 'post']).optional(),
    idpCertificates: z.array(z.string().max(20_000)).max(4).optional(),
    idpInitiated: z.boolean().optional(),
    issuer: z.string().trim().max(500).optional(),
    clientId: z.string().trim().max(500).optional(),
    clientSecret: z.string().max(2000).nullable().optional(),
    scopes: z.string().trim().max(500).regex(/^[\w:./ -]*$/, 'use space-separated scope names').optional(),
  })
  .strict();

function httpsUrl(raw: string, what: string) {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && (process.env.SSO_URL_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim()).includes(u.hostname))) return u.toString();
  } catch {
    /* fall through */
  }
  throw badRequest(`${what} must be an https:// URL`);
}

/** Column updates for a connection from the admin's input (validated). */
async function connectionColumns(protocol: 'saml' | 'oidc', b: z.infer<typeof ConnectionInput>) {
  const cols: Record<string, unknown> = {};
  if (b.name !== undefined) cols.name = b.name;
  if (b.attributeMap !== undefined) cols.attribute_map = b.attributeMap;
  if (protocol === 'saml') {
    try {
      if (b.metadataXml?.trim()) {
        const m = parseIdpMetadata(b.metadataXml);
        Object.assign(cols, { idp_entity_id: m.entityId, idp_sso_url: httpsUrl(m.ssoUrl, 'The sign-in URL'), idp_binding: m.binding, idp_certs: m.certificates });
      }
      if (b.idpEntityId !== undefined) cols.idp_entity_id = b.idpEntityId;
      if (b.idpSsoUrl !== undefined) cols.idp_sso_url = b.idpSsoUrl ? httpsUrl(b.idpSsoUrl, 'The sign-in URL') : '';
      if (b.idpBinding !== undefined) cols.idp_binding = b.idpBinding;
      if (b.idpCertificates !== undefined) cols.idp_certs = [...new Set(b.idpCertificates.filter((c) => c.trim()).map(normalizeCertificate))];
    } catch (e) {
      if (e instanceof SamlError) throw badRequest(e.message);
      throw e;
    }
    if (b.idpInitiated !== undefined) cols.idp_initiated = b.idpInitiated;
  } else {
    if (b.issuer !== undefined) {
      try {
        cols.issuer = b.issuer ? normalizeIssuer(b.issuer) : '';
      } catch (e) {
        throw badRequest(e instanceof SsoHttpError ? `Issuer: ${e.message}` : 'That issuer URL isn’t valid');
      }
      cols.discovery = null;
      cols.discovered_at = null;
    }
    if (b.clientId !== undefined) cols.client_id = b.clientId;
    if (b.scopes !== undefined) cols.scopes = b.scopes || 'openid email profile';
  }
  return cols;
}

async function runDiscovery(conn: any): Promise<string | null> {
  if (conn.protocol !== 'oidc' || !conn.issuer) return null;
  try {
    const d = await discover(conn.issuer);
    await q(`UPDATE sso_connections SET discovery=$2, discovered_at=now() WHERE id=$1`, [conn.id, d]);
    return null;
  } catch (e: any) {
    const msg = e instanceof OidcError || e instanceof SsoHttpError ? e.message : 'Discovery failed';
    await recordError(conn.id, msg);
    return msg;
  }
}

async function connectionReady(t: Tenant, id: string) {
  const state = await adminState(t.workspace.id);
  const c = state.connections.find((x) => x.id === id)!;
  return { connection: c, problems: ssoConnectionProblems(c) };
}

async function enforcedCheck(t: Tenant) {
  const s = await loadSettings(t.workspace.id);
  if (s.enforcement === 'optional') return;
  const live = await one(
    `SELECT 1 FROM sso_connections c JOIN sso_domains d ON d.connection_id=c.id AND d.verified_at IS NOT NULL WHERE c.workspace_id=$1 AND c.enabled LIMIT 1`,
    [t.workspace.id],
  );
  if (!live) throw badRequest('SSO is required in this workspace. Set it to optional first, or keep a working connection with a verified domain.', 'sso_required_in_use');
}

export async function ssoTenantRoutes(app: FastifyInstance) {
  app.get('/sso', async (req): Promise<SsoAdminState> => {
    requireAdmin(req.tenant);
    return adminState(req.tenant.workspace.id);
  });

  app.patch('/sso/settings', async (req): Promise<SsoAdminState> => {
    const t = req.tenant;
    requireOwner(t);
    const b = parse(
      z.object({ enforcement: z.enum(SSO_ENFORCEMENTS as [SsoEnforcement, ...SsoEnforcement[]]).optional(), jitProvisioning: z.boolean().optional(), trustIdpMfa: z.boolean().optional() }).strict(),
      req.body,
    );
    const before = await loadSettings(t.workspace.id);
    const enforcement = b.enforcement ?? before.enforcement;
    if (enforcement !== 'optional') {
      const live = await one(
        `SELECT 1 FROM sso_connections c JOIN sso_domains d ON d.connection_id=c.id AND d.verified_at IS NOT NULL WHERE c.workspace_id=$1 AND c.enabled LIMIT 1`,
        [t.workspace.id],
      );
      if (!live) throw badRequest('Turn on a connection with a verified domain before requiring SSO');
      if (enforcement === 'everyone' && b.enforcement === 'everyone' && !(req.auth?.method === 'sso' && req.auth.ssoWorkspaceId === t.workspace.id))
        throw badRequest('Sign in with this workspace’s SSO yourself first, so requiring it for owners can’t lock you out', 'sso_sign_in_first');
    }
    await q(
      `INSERT INTO sso_settings (workspace_id, enforcement, jit_enabled, trust_idp_mfa, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (workspace_id) DO UPDATE SET enforcement=EXCLUDED.enforcement, jit_enabled=EXCLUDED.jit_enabled, trust_idp_mfa=EXCLUDED.trust_idp_mfa,
         updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [t.workspace.id, enforcement, b.jitProvisioning ?? before.jitProvisioning, b.trustIdpMfa ?? before.trustIdpMfa, t.userId],
    );
    const after = await loadSettings(t.workspace.id);
    if (after.enforcement !== before.enforcement && after.enforcement !== 'optional') await evictNonCompliant(t.workspace.id).catch(() => {});
    const changed = (['enforcement', 'jitProvisioning', 'trustIdpMfa'] as const).filter((k) => before[k] !== after[k]);
    if (changed.length)
      await audit(t.workspace.id, t.userId, 'security.policy_changed', { type: 'workspace', id: t.workspace.id }, { sso: Object.fromEntries(changed.map((k) => [k, after[k]])) });
    return adminState(t.workspace.id);
  });

  // ---- connections
  app.post('/sso/connections', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const b = parse(ConnectionInput.extend({ protocol: z.enum(['saml', 'oidc']) }), req.body);
    const n = await one(`SELECT count(*)::int AS n FROM sso_connections WHERE workspace_id=$1`, [t.workspace.id]);
    if (n.n >= MAX_CONNECTIONS) throw badRequest(`A workspace can have up to ${MAX_CONNECTIONS} SSO connections`);
    const { protocol, ...input } = b;
    const cols = await connectionColumns(protocol, { ...input, enabled: undefined });
    const keys = Object.keys(cols);
    const row = await tx(async (c) => {
      const r = await one(
        `INSERT INTO sso_connections (workspace_id, protocol, name, created_by${keys.filter((k) => k !== 'name').map((k) => `, ${k}`).join('')})
         VALUES ($1,$2,$3,$4${keys.filter((k) => k !== 'name').map((_, i) => `, $${i + 5}`).join('')}) RETURNING *`,
        [t.workspace.id, protocol, (cols.name as string) ?? (protocol === 'saml' ? 'SAML' : 'OpenID Connect'), t.userId, ...keys.filter((k) => k !== 'name').map((k) => cols[k])],
        c,
      );
      // The first connection gets the workspace's verified domains.
      if (!n.n) await q(`UPDATE sso_domains SET connection_id=$2 WHERE workspace_id=$1 AND verified_at IS NOT NULL AND connection_id IS NULL`, [t.workspace.id, r.id], c);
      await audit(t.workspace.id, t.userId, 'sso.connection_created', { type: 'sso_connection', id: r.id }, { protocol }, c);
      return r;
    });
    if (protocol === 'oidc' && input.clientSecret) await setWorkspaceSecret(t.workspace.id, secretKey(row.id), input.clientSecret.trim(), t.userId);
    const discoveryError = await runDiscovery(row);
    return { ...(await connectionReady(t, row.id)), discoveryError };
  });

  app.patch('/sso/connections/:id', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const before = await loadConnection(t, (req.params as any).id);
    const b = parse(ConnectionInput, req.body);
    const cols = await connectionColumns(before.protocol, b);
    const keys = Object.keys(cols);
    if (keys.length)
      await q(`UPDATE sso_connections SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1`, [before.id, ...keys.map((k) => cols[k])]);
    if (before.protocol === 'oidc' && b.clientSecret !== undefined) {
      if (b.clientSecret) await setWorkspaceSecret(t.workspace.id, secretKey(before.id), b.clientSecret.trim(), t.userId);
      else await clearWorkspaceSecret(t.workspace.id, secretKey(before.id));
    }
    let discoveryError: string | null = null;
    if (before.protocol === 'oidc' && 'issuer' in cols) discoveryError = await runDiscovery({ ...before, ...cols });
    if (b.enabled !== undefined && b.enabled !== before.enabled) {
      if (b.enabled) {
        const { problems } = await connectionReady(t, before.id);
        if (problems.length) throw badRequest(`Before turning this connection on, add ${problems.join(', ')}.`, 'sso_incomplete');
        await q(`UPDATE sso_connections SET enabled=true WHERE id=$1`, [before.id]);
      } else {
        await q(`UPDATE sso_connections SET enabled=false WHERE id=$1`, [before.id]);
        try {
          await enforcedCheck(t);
        } catch (e) {
          await q(`UPDATE sso_connections SET enabled=true WHERE id=$1`, [before.id]);
          throw e;
        }
      }
    }
    await audit(t.workspace.id, t.userId, 'sso.connection_updated', { type: 'sso_connection', id: before.id }, {
      changed: [...keys, ...(b.clientSecret !== undefined ? ['client_secret'] : []), ...(b.enabled !== undefined ? ['enabled'] : [])],
      ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
    });
    return { ...(await connectionReady(t, before.id)), discoveryError };
  });

  app.post('/sso/connections/:id/discover', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const c = await loadConnection(t, (req.params as any).id);
    if (c.protocol !== 'oidc') throw badRequest('Discovery is for OpenID Connect connections');
    if (!c.issuer) throw badRequest('Enter the issuer URL first');
    const discoveryError = await runDiscovery(c);
    return { ...(await connectionReady(t, c.id)), discoveryError };
  });

  app.delete('/sso/connections/:id', async (req, reply) => {
    const t = req.tenant;
    requireOwner(t);
    const c = await loadConnection(t, (req.params as any).id);
    await tx(async (db) => {
      await q(`DELETE FROM sso_connections WHERE id=$1`, [c.id], db);
      const s = await one(`SELECT enforcement FROM sso_settings WHERE workspace_id=$1`, [t.workspace.id], db);
      if (s && s.enforcement !== 'optional') {
        const live = await one(
          `SELECT 1 FROM sso_connections c JOIN sso_domains d ON d.connection_id=c.id AND d.verified_at IS NOT NULL WHERE c.workspace_id=$1 AND c.enabled LIMIT 1`,
          [t.workspace.id],
          db,
        );
        if (!live) throw badRequest('SSO is required in this workspace. Set it to optional before removing its last connection.', 'sso_required_in_use');
      }
      await audit(t.workspace.id, t.userId, 'sso.connection_deleted', { type: 'sso_connection', id: c.id }, { protocol: c.protocol, name: c.name }, db);
    });
    await clearWorkspaceSecret(t.workspace.id, secretKey(c.id));
    reply.code(204);
  });

  /** Test sign-in: runs the real flow, then shows the owner what arrived (nobody is signed in). */
  app.post('/sso/connections/:id/test', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const c = await loadConnection(t, (req.params as any).id);
    const { problems } = await connectionReady(t, c.id);
    if (problems.length) throw badRequest(`Add ${problems.join(', ')} first.`, 'sso_incomplete');
    try {
      return await launch(c, { kind: 'test', platform: 'web', redirect: `${config.appUrl}/w/${t.workspace.id}/admin/security`, next: null, testedBy: t.userId });
    } catch (e: any) {
      if (e instanceof HttpError) throw e;
      throw badRequest(`The test couldn’t start: ${e?.message ?? 'unknown error'}`);
    }
  });

  app.get('/sso/tests/:id', async (req): Promise<{ result: SsoTestResult }> => {
    const t = req.tenant;
    requireOwner(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Test not found');
    const r = await one(`SELECT * FROM sso_test_results WHERE id=$1 AND workspace_id=$2 AND created_by=$3`, [id, t.workspace.id, t.userId]);
    if (!r) throw notFound('Test not found');
    return { result: { ...r.result, id: r.id, connectionId: r.connection_id, createdAt: r.created_at } };
  });

  // ---- domains
  app.post('/sso/domains', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const b = parse(z.object({ domain: z.string().max(260) }), req.body);
    const domain = normalizeDomain(b.domain);
    if (!domain) throw badRequest('Enter a domain like example.com');
    const n = await one(`SELECT count(*)::int AS n FROM sso_domains WHERE workspace_id=$1`, [t.workspace.id]);
    if (n.n >= MAX_DOMAINS) throw badRequest(`A workspace can claim up to ${MAX_DOMAINS} domains`);
    if (await one(`SELECT 1 FROM sso_domains WHERE domain=$1 AND verified_at IS NOT NULL AND workspace_id<>$2`, [domain, t.workspace.id]))
      throw conflict(`${domain} is already verified by another workspace on this server`);
    const row = await one(
      `INSERT INTO sso_domains (workspace_id, domain, token, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id, domain) DO NOTHING RETURNING *`,
      [t.workspace.id, domain, randomBytes(16).toString('hex'), t.userId],
    );
    if (!row) throw conflict(`${domain} is already on the list`);
    await audit(t.workspace.id, t.userId, 'sso.domain_added', { type: 'sso_domain', id: row.id }, { domain });
    return { domain: toDomain(row) };
  });

  app.post('/sso/domains/:id/verify', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Domain not found');
    const d = await one(`SELECT * FROM sso_domains WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
    if (!d) throw notFound('Domain not found');
    if (d.verified_at) return { domain: toDomain(d) };
    await hit(`sso:verify:${t.workspace.id}`, LIMITS.verifyPerWorkspace);
    const check = await checkDomainTxt(d.domain, d.token);
    if (!check.ok) {
      const row = await one(`UPDATE sso_domains SET last_checked_at=now(), last_check_error=$2 WHERE id=$1 RETURNING *`, [d.id, check.error]);
      return { domain: toDomain(row) };
    }
    let row;
    try {
      row = await tx(async (c) => {
        const r = await one(`UPDATE sso_domains SET verified_at=now(), last_checked_at=now(), last_check_error=NULL WHERE id=$1 RETURNING *`, [d.id], c);
        // With a single connection, verified domains sign in through it.
        const conns = await q(`SELECT id FROM sso_connections WHERE workspace_id=$1`, [t.workspace.id], c);
        if (conns.length === 1) return one(`UPDATE sso_domains SET connection_id=$2 WHERE id=$1 RETURNING *`, [d.id, conns[0].id], c);
        return r;
      });
    } catch (e: any) {
      if (e?.code === '23505') throw conflict(`${d.domain} was just verified by another workspace on this server`);
      throw e;
    }
    await audit(t.workspace.id, t.userId, 'sso.domain_verified', { type: 'sso_domain', id: d.id }, { domain: d.domain });
    return { domain: toDomain(row) };
  });

  app.patch('/sso/domains/:id', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Domain not found');
    const b = parse(z.object({ connectionId: z.string().regex(UUID).nullable() }).strict(), req.body);
    const d = await one(`SELECT * FROM sso_domains WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
    if (!d) throw notFound('Domain not found');
    if (b.connectionId) {
      if (!d.verified_at) throw badRequest('Verify the domain before using it for single sign-on');
      await loadConnection(t, b.connectionId);
    }
    const row = await one(`UPDATE sso_domains SET connection_id=$2 WHERE id=$1 RETURNING *`, [d.id, b.connectionId]);
    if (!b.connectionId) {
      try {
        await enforcedCheck(t);
      } catch (e) {
        await q(`UPDATE sso_domains SET connection_id=$2 WHERE id=$1`, [d.id, d.connection_id]);
        throw e;
      }
    }
    await audit(t.workspace.id, t.userId, 'sso.domain_updated', { type: 'sso_domain', id: d.id }, { domain: d.domain, connectionId: b.connectionId });
    return { domain: toDomain(row) };
  });

  app.delete('/sso/domains/:id', async (req, reply) => {
    const t = req.tenant;
    requireOwner(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Domain not found');
    await tx(async (c) => {
      const d = await one(`DELETE FROM sso_domains WHERE id=$1 AND workspace_id=$2 RETURNING *`, [id, t.workspace.id], c);
      if (!d) throw notFound('Domain not found');
      const s = await one(`SELECT enforcement FROM sso_settings WHERE workspace_id=$1`, [t.workspace.id], c);
      if (s && s.enforcement !== 'optional') {
        const live = await one(
          `SELECT 1 FROM sso_connections c JOIN sso_domains d ON d.connection_id=c.id AND d.verified_at IS NOT NULL WHERE c.workspace_id=$1 AND c.enabled LIMIT 1`,
          [t.workspace.id],
          c,
        );
        if (!live) throw badRequest('SSO is required in this workspace. Set it to optional before removing its last verified domain.', 'sso_required_in_use');
      }
      await audit(t.workspace.id, t.userId, 'sso.domain_removed', { type: 'sso_domain', id: d.id }, { domain: d.domain }, c);
    });
    reply.code(204);
  });

  // ---- SCIM tokens
  app.post('/sso/scim-tokens', async (req) => {
    const t = req.tenant;
    requireOwner(t);
    const b = parse(z.object({ label: z.string().trim().max(80).default('') }), req.body);
    const n = await one(`SELECT count(*)::int AS n FROM scim_tokens WHERE workspace_id=$1 AND revoked_at IS NULL`, [t.workspace.id]);
    if (n.n >= MAX_SCIM_TOKENS) throw badRequest(`Up to ${MAX_SCIM_TOKENS} SCIM tokens at a time. Revoke one first.`);
    const token = `${SCIM_TOKEN_PREFIX}${randomToken(32)}`;
    const row = await one(`INSERT INTO scim_tokens (workspace_id, token_hash, prefix, label, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
      t.workspace.id,
      sha256(token),
      token.slice(0, 10),
      b.label || 'SCIM token',
      t.userId,
    ]);
    await audit(t.workspace.id, t.userId, 'sso.scim_token_created', { type: 'scim_token', id: row.id }, { label: b.label });
    return { token, id: row.id, baseUrl: scimBaseUrl(config.apiPublicUrl, t.workspace.id) };
  });

  app.delete('/sso/scim-tokens/:id', async (req, reply) => {
    const t = req.tenant;
    requireOwner(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Token not found');
    const r = await one(`UPDATE scim_tokens SET revoked_at=now() WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL RETURNING id`, [id, t.workspace.id]);
    if (!r) throw notFound('Token not found');
    await audit(t.workspace.id, t.userId, 'sso.scim_token_revoked', { type: 'scim_token', id });
    reply.code(204);
  });
}
