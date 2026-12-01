import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  ASK_MAX_QUESTION,
  askShareText,
  canUseMcp,
  isAdmin,
  MAX_REMOTE_MCP_SERVERS,
  mcpAccessOf,
  normalizeScopes,
  REMOTE_MCP_NAME_RE,
  SCOPES,
  type McpAuthorizeInfo,
  type McpConnection,
} from '@huddle/shared';
import { one, q } from '../db';
import { badRequest, forbidden, HttpError, notFound, unauthorized } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { requireUser } from '../lib/auth';
import { audit } from '../lib/audit';
import { hit } from '../lib/ratelimit';
import { callAs } from '../lib/internal';
import { loadChannel, requireAdmin } from '../lib/tenant';
import { toWorkspace } from '../lib/serialize';
import { ApiError } from '../lib/apps/api';
import { takeShared } from '../lib/apps/ratelimit';
import type { ApiCaller } from '../lib/apps/tokens';
import { registerCommandProvider, type CommandDef } from '../commands/registry';
import { setClaudeClient } from '../lib/ai/claude';
import { devFakeClaudeEnabled, fakeClaudeClient } from '../lib/ai/fakeClaude';
import { buildMcpServer } from '../lib/mcp/server';
import {
  authorizationServerMetadata,
  checkAuthorizeRequest,
  createGrantAndCode,
  exchangeToken,
  issuer,
  OAuthError,
  protectedResourceMetadata,
  registerClient,
  resourceMetadataUrl,
  resourceUrl,
  revokeByToken,
  revokeGrant,
} from '../lib/mcp/oauth';
import { checkRemoteUrl, listRemoteServers, RemoteUrlError, setRemoteToken, toRemoteServer, tokenKey } from '../lib/mcp/remote';
import { clearWorkspaceSecret } from '../lib/secrets';
import { assistantInfo, loadOwnRun, startAsk, toAskRun } from '../lib/mcp/ask';
import { callerFrom } from './apps';

/**
 * MCP, both directions (see docs/mcp.md):
 *   - mcpRoutes (registered at the root): OAuth metadata under /.well-known, the MCP endpoint
 *     /mcp (stateless Streamable HTTP, JSON responses) and the OAuth endpoints /api/mcp/oauth/*.
 *   - mcpTenantRoutes (/api/w/:wid): Connected apps, Admin → AI → Connected tools, Ask Broken AI.
 */

/** Requests per minute per token to /mcp (each tool call is also limited by its method's tier). */
export const MCP_REQUESTS_PER_MINUTE = 300;
const UUID = /^[0-9a-f-]{36}$/;

// ---------------------------------------------------------------- /ask slash command

const askCommand: CommandDef = {
  name: 'ask',
  usage: '/ask [question]',
  description: 'Ask Broken AI about your conversations (only you see the answer)',
  source: 'builtin',
  async handler(ctx) {
    const question = ctx.args.trim();
    if (!question) return { ok: false, reply: 'Ask a question, e.g. `/ask what did we decide about the launch date?`' };
    if (question.length > ASK_MAX_QUESTION) return { ok: false, reply: `Questions can be up to ${ASK_MAX_QUESTION} characters.` };
    const name = ctx.channel.kind === 'public' || ctx.channel.kind === 'private' ? `#${ctx.channel.name}` : 'a direct message';
    try {
      await startAsk(ctx.app, ctx.t, { question, channel: { id: ctx.channel.id, name }, parentId: ctx.parentId, ephemeral: true });
      return {}; // the answer arrives as an updating ephemeral (lib/mcp/ask.ts)
    } catch (e) {
      if (e instanceof HttpError) return { ok: e.status !== 400, reply: e.message };
      throw e;
    }
  },
};
let registered = false;
function registerAsk() {
  if (registered) return;
  registered = true;
  registerCommandProvider(async (t) => ((await assistantInfo(t)).available ? [askCommand] : []));
}

// =================================================================== root: /.well-known, /mcp, /api/mcp/oauth

const connectedAudits = new Map<string, number>();

function oauthError(reply: FastifyReply, e: unknown) {
  // OAuth's error shape, plus code/message for Broken's own clients (the consent page).
  if (e instanceof OAuthError) return reply.code(e.status).header('Cache-Control', 'no-store').send({ error: e.error, error_description: e.message, code: e.error, message: e.message });
  if (e instanceof HttpError) return reply.code(e.status).send({ error: e.status === 429 ? 'slow_down' : 'invalid_request', error_description: e.message, code: e.code, message: e.message });
  throw e;
}

const AuthorizeQ = z.object({
  clientId: z.string().min(1).max(100),
  redirectUri: z.string().min(1).max(2000),
  responseType: z.string().max(40).default(''),
  codeChallenge: z.string().max(200).default(''),
  codeChallengeMethod: z.string().max(20).default(''),
  scope: z.string().max(2000).optional(),
  state: z.string().max(1000).optional(),
  resource: z.string().max(2000).optional(),
});

export async function mcpRoutes(app: FastifyInstance) {
  registerAsk();
  if (devFakeClaudeEnabled()) {
    console.warn('[ai] HUDDLE_FAKE_CLAUDE=1: using the development stand-in for Claude (no API calls)');
    setClaudeClient(fakeClaudeClient());
  }

  // OAuth clients post forms to the token and revocation endpoints.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => {
    try {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    } catch (e) {
      done(e as Error, undefined);
    }
  });

  // ---- metadata (RFC 9728, RFC 8414)
  const prm = async () => protectedResourceMetadata();
  app.get('/.well-known/oauth-protected-resource', prm);
  app.get('/.well-known/oauth-protected-resource/mcp', prm);
  app.get('/.well-known/oauth-authorization-server', async () => authorizationServerMetadata());

  // ---- the MCP endpoint
  app.route({ method: ['GET', 'POST', 'DELETE'], url: '/mcp', handler: (req, reply) => handleMcp(app, req, reply) });

  // ---- dynamic client registration (RFC 7591)
  app.post('/api/mcp/oauth/register', async (req, reply) => {
    try {
      await hit(`mcp-dcr:${req.ip}`, { max: 30, windowMs: 3600_000 });
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      return reply.code(201).header('Cache-Control', 'no-store').send(await registerClient(body, req.ip ?? ''));
    } catch (e) {
      return oauthError(reply, e);
    }
  });

  // ---- consent page data (web app: /oauth/mcp)
  app.get('/api/mcp/oauth/authorize/info', async (req, reply): Promise<McpAuthorizeInfo | void> => {
    const uid = requireUser(req);
    const b = parse(AuthorizeQ, req.query);
    try {
      const { client, scopes } = await checkAuthorizeRequest(b);
      const rows = await q(
        `SELECT w.*, wm.role FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id
         WHERE wm.user_id=$1 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL ORDER BY w.name`,
        [uid],
      );
      return {
        client: { id: client.client_id, name: client.name, clientUri: client.client_uri, redirectHost: redirectHost(b.redirectUri) },
        scopes: scopes.map((s) => ({ scope: s, description: SCOPES[s], write: /:write/.test(s) })),
        workspaces: rows.map((r) => {
          const s = toWorkspace(r).settings;
          const allowed = canUseMcp(r.role, s);
          return { id: r.id, name: r.name, allowed, ...(allowed ? {} : { reason: mcpAccessOf(s) === 'off' ? 'An admin turned MCP off here' : 'Guests can’t connect MCP clients here' }) };
        }),
      };
    } catch (e) {
      return oauthError(reply, e);
    }
  });

  /** Allow or deny. Returns where to send the browser next. */
  app.post('/api/mcp/oauth/authorize', async (req, reply) => {
    const uid = requireUser(req);
    if (!req.auth?.sessionId) throw unauthorized();
    const b = parse(AuthorizeQ.extend({ workspaceId: z.string().uuid(), decision: z.enum(['allow', 'deny']), scopes: z.array(z.string()).max(40).optional() }), req.body);
    try {
      const { client, scopes } = await checkAuthorizeRequest(b);
      const back = (p: Record<string, string>) => {
        const u = new URL(b.redirectUri);
        for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
        if (b.state) u.searchParams.set('state', b.state);
        u.searchParams.set('iss', issuer()); // RFC 9207
        return u.toString();
      };
      if (b.decision === 'deny') return { redirect: back({ error: 'access_denied' }) };
      const m = await one(
        `SELECT w.*, wm.role FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL`,
        [b.workspaceId, uid],
      );
      if (!m) throw notFound('Workspace not found');
      if (!canUseMcp(m.role, toWorkspace(m).settings)) throw forbidden('MCP clients can’t be connected to this workspace');
      // The person may untick permissions; they can never add ones the client didn't ask for.
      const chosen = b.scopes ? normalizeScopes(b.scopes).filter((s) => scopes.includes(s)) : scopes;
      if (!chosen.length) throw badRequest('Allow at least one permission');
      const code = await createGrantAndCode({ client, workspaceId: m.id, userId: uid, scopes: chosen, redirectUri: b.redirectUri, codeChallenge: b.codeChallenge, resource: b.resource });
      await audit(m.id, uid, 'mcp.authorized', { type: 'mcp_client', id: client.id }, { client: client.name, scopes: chosen });
      return { redirect: back({ code }) };
    } catch (e) {
      return oauthError(reply, e);
    }
  });

  app.post('/api/mcp/oauth/token', async (req, reply) => {
    try {
      await hit(`mcp-token:${req.ip}`, { max: 120, windowMs: 60_000 });
      const raw = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const r = await exchangeToken(raw);
      return reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache').send(r);
    } catch (e) {
      return oauthError(reply, e);
    }
  });

  app.post('/api/mcp/oauth/revoke', async (req, reply) => {
    const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, string>;
    const g = await revokeByToken(String(raw.token ?? ''), String(raw.client_id ?? ''));
    if (g) await audit(g.workspace_id, g.user_id, 'mcp.disconnected', { type: 'mcp_grant', id: g.id }, { by: 'client' });
    return reply.code(200).send({});
  });
}

const redirectHost = (u: string) => {
  try {
    const x = new URL(u);
    return x.host || `${x.protocol}//`;
  } catch {
    return '';
  }
};

async function handleMcp(app: FastifyInstance, req: FastifyRequest, reply: FastifyReply) {
  reply.header('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version');
  const challenge = (extra = '') => `Bearer resource_metadata="${resourceMetadataUrl()}"${extra}`;
  const deny = (status: number, error: string, description: string) => {
    if (status === 401) reply.header('WWW-Authenticate', challenge(error === 'invalid_token' ? `, error="invalid_token", error_description="${description.replace(/"/g, "'")}"` : ''));
    return reply.code(status).send({ error, error_description: description });
  };

  if (!(req.headers.authorization ?? '').startsWith('Bearer ')) return deny(401, 'unauthorized', 'Sign in: this MCP server uses OAuth (or a personal access token as a Bearer token)');
  let caller: ApiCaller;
  try {
    caller = await callerFrom(req, 'mcp');
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) return deny(403, e.error, e.message);
    return deny(401, 'invalid_token', e instanceof ApiError ? e.message : 'Invalid token');
  }
  if (caller.kind !== 'user') return deny(403, 'invalid_token', 'Bot tokens can’t be used with MCP. Connect with OAuth or use a personal access token.');
  const m = await one(`SELECT w.*, wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id=w.id WHERE w.id=$1 AND wm.user_id=$2`, [caller.workspaceId, caller.userId]);
  if (!m) return deny(401, 'invalid_token', 'The account behind this token is no longer in the workspace');
  if (!canUseMcp(m.role, toWorkspace(m).settings))
    return deny(403, 'mcp_disabled', mcpAccessOf(toWorkspace(m).settings) === 'off' ? 'MCP is turned off in this workspace' : 'Guests can’t use MCP in this workspace');
  const wait = await takeShared(`mcp:${caller.tokenId}`, MCP_REQUESTS_PER_MINUTE); // scale: shared with Redis
  if (wait) {
    reply.header('Retry-After', String(wait));
    return reply.code(429).send({ error: 'ratelimited', error_description: `Too many requests. Try again in ${wait} seconds.` });
  }
  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream and no sessions to delete.
    reply.header('Allow', 'POST');
    return reply.code(405).send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this server is stateless, use POST' }, id: null });
  }

  if (caller.mcpGrantId) q(`UPDATE mcp_grants SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`, [caller.mcpGrantId]).catch(() => {});
  const msgs = Array.isArray(req.body) ? req.body : [req.body];
  const init = msgs.find((x: any) => x && typeof x === 'object' && x.method === 'initialize') as any;
  if (init) {
    const last = connectedAudits.get(caller.tokenId) ?? 0;
    if (Date.now() - last > 3600_000) {
      connectedAudits.set(caller.tokenId, Date.now());
      if (connectedAudits.size > 10_000) connectedAudits.clear();
      const info = init.params?.clientInfo ?? {};
      audit(caller.workspaceId, caller.userId, 'mcp.connected', { type: 'api_token', id: caller.tokenId }, {
        client: String(info.name ?? 'unknown').slice(0, 100),
        version: String(info.version ?? '').slice(0, 40),
        via: caller.mcpGrantId ? 'oauth' : 'personal_token',
        ip: req.ip,
      }).catch(() => {});
    }
  }

  const server = buildMcpServer({ app, caller, rateLimit: true });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || ['host', 'connection', 'content-length', 'transfer-encoding'].includes(k)) continue;
      headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    }
    const res = await transport.handleRequest(new Request(resourceUrl(), { method: 'POST', headers }), {
      parsedBody: req.body,
      authInfo: { token: 'redacted', clientId: caller.mcpGrantId ?? 'personal-token', scopes: caller.scopes, extra: { userId: caller.userId, workspaceId: caller.workspaceId } },
    });
    reply.code(res.status);
    res.headers.forEach((v, k) => reply.header(k, v));
    return reply.send(res.status === 202 ? '' : await res.text());
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

// =================================================================== /api/w/:wid

const ToolName = z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,64}$/, 'tool names use letters, numbers, _ . : -');
const ServerBody = z.object({
  name: z.string().trim().toLowerCase().regex(REMOTE_MCP_NAME_RE, 'use 1–32 lowercase letters, numbers, - and _'),
  url: z.string().trim().min(1).max(2000),
  description: z.string().trim().max(300).default(''),
  token: z.string().trim().min(1).max(4000).nullable().optional(),
  allowedTools: z.array(ToolName).max(100).nullable().optional(),
  enabled: z.boolean().optional(),
});

async function vetUrl(url: string) {
  try {
    return (await checkRemoteUrl(url)).toString();
  } catch (e) {
    if (e instanceof RemoteUrlError) throw badRequest(e.message, 'invalid_url');
    throw e;
  }
}

const toConnection = (r: any): McpConnection => ({
  id: r.id,
  clientName: r.client_name,
  clientUri: r.client_uri,
  scopes: normalizeScopes(r.scopes),
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
});
const CONNECTION_SELECT = `SELECT g.*, c.name AS client_name, c.client_uri, u.display_name AS user_name FROM mcp_grants g JOIN mcp_oauth_clients c ON c.id=g.client_id JOIN users u ON u.id=g.user_id`;
const LIVE = `g.revoked_at IS NULL AND g.activated_at IS NOT NULL AND g.refresh_expires_at > now()`;

export async function mcpTenantRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- Broken as an MCP server
  app.get('/mcp/info', async (req) => {
    const t = req.tenant;
    return { url: resourceUrl(), access: mcpAccessOf(t.settings), allowed: canUseMcp(t.role, t.settings) };
  });

  /** Account & security → Connected apps (your own OAuth grants in this workspace). */
  app.get('/mcp/connections', async (req) => {
    const t = req.tenant;
    const rows = await q(`${CONNECTION_SELECT} WHERE g.workspace_id=$1 AND g.user_id=$2 AND ${LIVE} ORDER BY g.created_at DESC`, [t.workspace.id, t.userId]);
    return { connections: rows.map(toConnection) };
  });

  app.delete('/mcp/connections/:id', async (req, reply) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Connection not found');
    // Your own; admins can disconnect anyone's in this workspace.
    const g = await one(`SELECT g.id, g.user_id, c.name FROM mcp_grants g JOIN mcp_oauth_clients c ON c.id=g.client_id WHERE g.id=$1 AND g.workspace_id=$2 AND g.revoked_at IS NULL AND (g.user_id=$3 OR $4)`, [
      id,
      t.workspace.id,
      t.userId,
      isAdmin(t.role),
    ]);
    if (!g) throw notFound('Connection not found');
    await revokeGrant(g.id);
    await audit(t.workspace.id, t.userId, 'mcp.disconnected', { type: 'mcp_grant', id: g.id }, { client: g.name, userId: g.user_id });
    reply.code(204);
  });

  /** Admin → AI: everyone's MCP connections in this workspace. */
  app.get('/admin/mcp/connections', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const rows = await q(`${CONNECTION_SELECT} WHERE g.workspace_id=$1 AND ${LIVE} ORDER BY g.created_at DESC LIMIT 200`, [t.workspace.id]);
    return { connections: rows.map((r) => ({ ...toConnection(r), userId: r.user_id, userName: r.user_name })) };
  });

  // ---------------------------------------------------------------- Admin → AI → Connected tools
  app.get('/admin/mcp/servers', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    return { servers: await listRemoteServers(t.workspace.id) };
  });

  app.post('/admin/mcp/servers', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const b = parse(ServerBody.strict(), req.body);
    const n = await one(`SELECT count(*)::int AS n FROM ai_mcp_servers WHERE workspace_id=$1`, [t.workspace.id]);
    if (n.n >= MAX_REMOTE_MCP_SERVERS) throw badRequest(`You can connect up to ${MAX_REMOTE_MCP_SERVERS} tool servers`);
    const url = await vetUrl(b.url);
    const row = await one(
      `INSERT INTO ai_mcp_servers (workspace_id, name, url, description, allowed_tools, enabled, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (workspace_id, name) DO NOTHING RETURNING *`,
      [t.workspace.id, b.name, url, b.description, b.allowedTools ? [...new Set(b.allowedTools)] : null, b.enabled ?? true, t.userId],
    );
    if (!row) throw badRequest(`A tool server named “${b.name}” already exists`, 'name_taken');
    if (b.token) await setRemoteToken(t.workspace.id, row.id, b.token, t.userId);
    await audit(t.workspace.id, t.userId, 'ai.mcp_server_added', { type: 'mcp_server', id: row.id }, { name: b.name, url, token: !!b.token });
    return { server: await toRemoteServer(row) };
  });

  app.patch('/admin/mcp/servers/:id', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Tool server not found');
    const cur = await one(`SELECT * FROM ai_mcp_servers WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
    if (!cur) throw notFound('Tool server not found');
    const b = parse(ServerBody.partial().strict(), req.body);
    const url = b.url !== undefined ? await vetUrl(b.url) : null;
    const row = await one(
      `UPDATE ai_mcp_servers SET name=COALESCE($3,name), url=COALESCE($4,url), description=COALESCE($5,description),
         allowed_tools=CASE WHEN $6 THEN $7 ELSE allowed_tools END, enabled=COALESCE($8,enabled), updated_at=now()
       WHERE id=$1 AND workspace_id=$2 RETURNING *`,
      [id, t.workspace.id, b.name ?? null, url, b.description ?? null, b.allowedTools !== undefined, b.allowedTools ? [...new Set(b.allowedTools)] : null, b.enabled ?? null],
    ).catch((e) => {
      if (e?.code === '23505') throw badRequest(`A tool server named “${b.name}” already exists`, 'name_taken');
      throw e;
    });
    if (b.token !== undefined) await setRemoteToken(t.workspace.id, id, b.token, t.userId);
    await audit(t.workspace.id, t.userId, 'ai.mcp_server_updated', { type: 'mcp_server', id }, { name: row.name, fields: Object.keys(b).map((k) => (k === 'token' ? (b.token ? 'token_set' : 'token_cleared') : k)) });
    return { server: await toRemoteServer(row) };
  });

  app.delete('/admin/mcp/servers/:id', async (req, reply) => {
    const t = req.tenant;
    requireAdmin(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Tool server not found');
    const row = await one(`DELETE FROM ai_mcp_servers WHERE id=$1 AND workspace_id=$2 RETURNING name`, [id, t.workspace.id]);
    if (!row) throw notFound('Tool server not found');
    await clearWorkspaceSecret(t.workspace.id, tokenKey(id));
    await audit(t.workspace.id, t.userId, 'ai.mcp_server_removed', { type: 'mcp_server', id }, { name: row.name });
    reply.code(204);
  });

  // ---------------------------------------------------------------- Ask Broken AI
  app.get('/ask/info', async (req) => assistantInfo(req.tenant));

  app.get('/ask', async (req) => {
    const t = req.tenant;
    const rows = await q(`SELECT * FROM ai_ask_runs WHERE workspace_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 20`, [t.workspace.id, t.userId]);
    return { runs: rows.map(toAskRun) };
  });

  app.post('/ask', async (req) => {
    const t = req.tenant;
    const b = parse(z.object({ question: z.string().trim().min(1).max(ASK_MAX_QUESTION), channelId: z.string().uuid().nullish(), parentId: z.string().uuid().nullish() }).strict(), req.body);
    let channel: { id: string; name: string } | null = null;
    if (b.channelId) {
      const { channel: c } = await loadChannel(t, b.channelId);
      channel = { id: c.id, name: c.kind === 'public' || c.kind === 'private' ? `#${c.name}` : 'a direct message' };
    }
    return { run: await startAsk(app, t, { question: b.question, channel, parentId: b.parentId ?? null }) };
  });

  app.get('/ask/:id', async (req) => {
    const run = await loadOwnRun(req.tenant, (req.params as { id: string }).id);
    if (!run) throw notFound('Answer not found');
    return { run };
  });

  app.delete('/ask/:id', async (req, reply) => {
    const t = req.tenant;
    const run = await loadOwnRun(t, (req.params as { id: string }).id);
    if (!run) throw notFound('Answer not found');
    await q(`DELETE FROM ai_ask_runs WHERE id=$1 AND user_id=$2`, [run.id, t.userId]);
    reply.code(204);
  });

  /** "Share to channel": the asker posts the answer, as themselves, through the normal message route. */
  app.post('/ask/:id/share', async (req) => {
    const t = req.tenant;
    const run = await loadOwnRun(t, (req.params as { id: string }).id);
    if (!run) throw notFound('Answer not found');
    if (run.status !== 'done' || !run.answer.trim()) throw badRequest('Only finished answers can be shared');
    const b = parse(z.object({ channelId: z.string().uuid().optional(), parentId: z.string().uuid().nullish() }).strict(), req.body);
    const channelId = b.channelId ?? run.channelId;
    if (!channelId) throw badRequest('Pick a conversation to share to');
    const parentId = b.channelId ? (b.parentId ?? null) : (b.parentId ?? run.parentId);
    const res = await callAs(app, t.userId, 'POST', `/w/${t.workspace.id}/channels/${channelId}/messages`, { body: askShareText(run), ...(parentId ? { parentId } : {}) });
    if (!res.ok) throw new HttpError(res.status, res.body?.code ?? 'error', res.error);
    return { messageId: res.body.message.id, channelId };
  });

}
