import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { FastifyInstance } from 'fastify';
import { validateBlocks, findAction } from '@huddle/shared';
import { pool, q, one } from '../src/db';
import { setup, signup, workspaceWith, Client } from './helpers';
import { hashSecret, signRequest, verifyRequest, REPLAY_WINDOW_S } from '../src/lib/apps/crypto';
import { checkAppUrl } from '../src/lib/apps/http';
import { DELIVERY, retryDelayMs, runAppDeliveries, settleDeliveries } from '../src/lib/apps/deliveries';
import { settleTaps } from '../src/lib/apps/taps';
import { resetApiRateLimits, TIER_LIMITS } from '../src/lib/apps/ratelimit';
import { METHODS } from '../src/lib/apps/api';
import { onAppEvent } from '../src/lib/apps/events';

let app: FastifyInstance;

// ---------------------------------------------------------------- a local "third-party app" server
interface Hit {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: any;
}
let hits: Hit[] = [];
let respond: (h: Hit) => { status?: number; body?: unknown } = () => ({ status: 200 });
let appServer: http.Server;
let appUrl = '';

beforeAll(async () => {
  app = await setup();
  appServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let json: any = null;
      try {
        json = JSON.parse(body);
      } catch {
        /* not JSON */
      }
      const h: Hit = { path: req.url ?? '', headers: req.headers, body, json };
      hits.push(h);
      // URL verification is always answered correctly unless the test overrides it.
      if (json?.type === 'url_verification' && !(respond as any).breakVerification) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ challenge: json.challenge }));
      }
      const r = respond(h);
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
      res.end(r.body === undefined ? '' : JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => appServer.listen(0, '127.0.0.1', () => r()));
  appUrl = `http://127.0.0.1:${(appServer.address() as any).port}`;
});
afterAll(async () => {
  appServer.close();
  await app.close();
  await pool.end();
});
beforeEach(() => {
  hits = [];
  respond = () => ({ status: 200 });
  resetApiRateLimits();
  process.env.APP_URL_ALLOW_HOSTS = '127.0.0.1';
});

const settle = async () => {
  await settleTaps();
  await settleDeliveries();
};

async function api(token: string, method: string, body?: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: 'POST', url: `/api/v1/${method}`, payload: body ?? {}, headers: { authorization: `Bearer ${token}`, ...headers } });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
}

async function general(c: Client, w: string) {
  return (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
}

/** Owner creates + installs an app with the given scopes; returns ids and the bot token. */
async function makeApp(owner: Client, w: string, scopes: string[], extra: Record<string, unknown> = {}) {
  const created = await owner.ok('POST', `/w/${w}/apps`, { name: 'Deploybot', description: 'Ships things', iconEmoji: '🚀' });
  await owner.ok('PATCH', `/w/${w}/apps/${created.app.id}`, { botScopes: scopes, ...extra });
  const inst = await owner.ok('POST', `/w/${w}/apps/${created.app.id}/install`);
  return { appId: created.app.id as string, botUserId: created.app.botUserId as string, token: inst.botToken as string, signingSecret: created.signingSecret as string, clientSecret: created.clientSecret as string, clientId: created.app.clientId as string };
}

// =================================================================== tokens & scopes

describe('tokens', () => {
  it('bot tokens are prefixed, stored hashed, tracked, rotated and revoked', async () => {
    const owner = await signup(app, 'own@tok.test');
    const w = await workspaceWith(app, owner);
    const a = await makeApp(owner, w, ['chat:write', 'channels:read']);
    expect(a.token).toMatch(/^hdb_[A-Za-z0-9_-]{43}$/);
    expect(a.signingSecret).toMatch(/^hdss_/);
    expect(a.clientSecret).toMatch(/^hdcs_/);
    const row = await one(`SELECT token_hash, token_hint, last_used_at FROM api_tokens WHERE kind='bot' AND workspace_id=$1`, [w]);
    expect(row.token_hash).toBe(hashSecret(a.token));
    expect(row.token_hash).not.toContain(a.token);
    expect(row.token_hint).toBe(`hdb_…${a.token.slice(-4)}`);
    expect(row.last_used_at).toBeNull();
    // Nothing in the database holds the token itself.
    const leaked = await q(`SELECT 1 FROM api_tokens WHERE token_hash=$1 OR token_hint=$1`, [a.token]);
    expect(leaked).toHaveLength(0);

    const t = await api(a.token, 'auth.test');
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ ok: true, kind: 'bot', workspaceId: w, userId: a.botUserId, appId: a.appId });
    await new Promise((r) => setTimeout(r, 50));
    expect((await one(`SELECT last_used_at FROM api_tokens WHERE token_hash=$1`, [hashSecret(a.token)])).last_used_at).not.toBeNull();

    // Regenerating replaces the token.
    const { botToken } = await owner.ok('POST', `/w/${w}/apps/${a.appId}/token`);
    expect((await api(a.token, 'auth.test')).body).toMatchObject({ ok: false, error: 'invalid_auth' });
    expect((await api(botToken, 'auth.test')).status).toBe(200);
    // Garbage and missing tokens.
    expect((await api('hdb_nope', 'auth.test')).status).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth.test' })).json()).toMatchObject({ ok: false, error: 'not_authed' });
    // A session JWT is not an API token.
    expect((await api(owner.token, 'auth.test')).status).toBe(401);
  });

  it('personal tokens act as the person, limited to their scopes, and expire', async () => {
    const owner = await signup(app, 'own@pat.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const { token, info } = await owner.ok('POST', `/w/${w}/tokens`, { name: 'script', scopes: ['channels:read', 'channels:history', 'commands'], expiresInDays: 7 });
    expect(token).toMatch(/^hdp_/);
    expect(info.scopes).toEqual(['channels:read', 'channels:history']); // bot-only scopes are dropped
    expect(new Date(info.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 86400_000);
    expect((await owner.ok('GET', `/w/${w}/tokens`)).tokens[0]).not.toHaveProperty('token');

    expect((await api(token, 'auth.test')).body).toMatchObject({ kind: 'user', userId: owner.userId });
    expect((await api(token, 'conversations.history', { channel: gen.id })).status).toBe(200);
    const post = await api(token, 'chat.postMessage', { channel: gen.id, text: 'hi' });
    expect(post.status).toBe(403);
    expect(post.body).toMatchObject({ ok: false, error: 'missing_scope', needed: ['chat:write'] });

    await q(`UPDATE api_tokens SET expires_at = now() - interval '1 second' WHERE token_hash=$1`, [hashSecret(token)]);
    expect((await api(token, 'auth.test')).body.error).toBe('invalid_auth');

    const t2 = await owner.ok('POST', `/w/${w}/tokens`, { name: 'two', scopes: ['channels:read'], expiresInDays: 30 });
    await owner.ok('DELETE', `/w/${w}/tokens/${t2.info.id}`);
    expect((await api(t2.token, 'auth.test')).status).toBe(401);
    expect((await owner.req('POST', `/w/${w}/tokens`, { name: 'x', scopes: ['chat:write'], expiresInDays: 5 })).status).toBe(400);
  });

  it('a deactivated member’s personal token stops working', async () => {
    const owner = await signup(app, 'own@deact.test');
    const bob = await signup(app, 'bob@deact.test');
    const w = await workspaceWith(app, owner, [bob]);
    const { token } = await bob.ok('POST', `/w/${w}/tokens`, { name: 's', scopes: ['channels:read'], expiresInDays: 7 });
    expect((await api(token, 'auth.test')).status).toBe(200);
    await q(`UPDATE workspace_members SET deactivated_at=now() WHERE workspace_id=$1 AND user_id=$2`, [w, bob.userId]);
    expect((await api(token, 'auth.test')).body.error).toBe('account_inactive');
  });

  it('enforces scopes on every method', async () => {
    const owner = await signup(app, 'own@scopes.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const { message } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'hello' });
    // Only team:read: every other method that needs a scope must refuse with missing_scope.
    const { token } = await owner.ok('POST', `/w/${w}/tokens`, { name: 'tiny', scopes: ['team:read'], expiresInDays: 7 });
    const args: Record<string, Record<string, unknown>> = {
      'conversations.list': {},
      'conversations.info': { channel: gen.id },
      'conversations.history': { channel: gen.id },
      'conversations.replies': { channel: gen.id, messageId: message.id },
      'conversations.create': { name: 'nope' },
      'conversations.join': { channel: gen.id },
      'conversations.invite': { channel: gen.id, users: [owner.userId] },
      'conversations.archive': { channel: gen.id },
      'conversations.members': { channel: gen.id },
      'conversations.open': { users: [owner.userId] },
      'chat.postMessage': { channel: gen.id, text: 'x' },
      'chat.update': { messageId: message.id, text: 'x' },
      'chat.delete': { messageId: message.id },
      'chat.postEphemeral': { channel: gen.id, user: owner.userId, text: 'x' },
      'reactions.add': { messageId: message.id, name: '👍' },
      'reactions.remove': { messageId: message.id, name: '👍' },
      'reactions.get': { messageId: message.id },
      'users.list': {},
      'users.info': { user: owner.userId },
      'users.lookupByEmail': { email: 'own@scopes.test' },
      'users.profile.get': {},
      'files.upload': { filename: 'a.txt', content: 'x' },
      'files.list': {},
      'files.info': { file: message.id },
      'search.messages': { query: 'hello' },
      'pins.add': { messageId: message.id },
      'pins.remove': { messageId: message.id },
      'pins.list': { channel: gen.id },
      'audit.logs': {}, // scale
    };
    const scoped = METHODS.filter((m) => m.scopes.length && m.name !== 'team.info');
    expect(scoped.map((m) => m.name).sort()).toEqual(Object.keys(args).sort());
    for (const m of scoped) {
      const r = await api(token, m.name, args[m.name]);
      expect(r.status, `${m.name} ${JSON.stringify(r.body)}`).toBe(403);
      expect(r.body.error, m.name).toBe('missing_scope');
    }
    expect((await api(token, 'team.info')).body).toMatchObject({ ok: true, team: { id: w, name: 'Acme' } });
    // The message was not touched.
    expect((await one(`SELECT body FROM messages WHERE id=$1`, [message.id])).body).toBe('hello');
    // Unknown methods, GET on writes, bad args.
    expect((await api(token, 'chat.nope')).body.error).toBe('unknown_method');
    const get = await app.inject({ method: 'GET', url: '/api/v1/chat.postMessage', headers: { authorization: `Bearer ${token}` } });
    expect(get.statusCode).toBe(405);
    expect((await api(token, 'conversations.info', { channel: 'nope' })).body.error).toBe('invalid_arguments');
  });
});

// =================================================================== bot visibility & tenancy

describe('bot visibility and tenant isolation', () => {
  it('bots only see conversations they are members of', async () => {
    const owner = await signup(app, 'own@vis.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'secret plans for launch' });
    const a = await makeApp(owner, w, ['channels:read', 'channels:history', 'chat:write', 'search:read', 'files:read', 'users:read']);

    expect((await api(a.token, 'conversations.history', { channel: gen.id })).body.error).toBe('channel_not_found');
    expect((await api(a.token, 'chat.postMessage', { channel: gen.id, text: 'hi' })).body.error).toBe('channel_not_found');
    expect((await api(a.token, 'conversations.list')).body.channels).toEqual([]);
    expect((await api(a.token, 'search.messages', { query: 'secret' })).body.matches).toEqual([]);
    expect((await api(a.token, 'conversations.join', { channel: gen.id })).body.error).toBe('not_allowed_token_type');

    // A person adds the app to #general.
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/members`, { userIds: [a.botUserId] });
    const h = await api(a.token, 'conversations.history', { channel: gen.id });
    expect(h.body.messages.map((m: any) => m.text)).toContain('secret plans for launch');
    expect((await api(a.token, 'conversations.list')).body.channels.map((c: any) => c.name)).toEqual(['general']);
    expect((await api(a.token, 'search.messages', { query: 'secret' })).body.matches).toHaveLength(1);
    // users.list hides emails without users:read.email.
    const users = (await api(a.token, 'users.list')).body.members;
    expect(users.find((u: any) => u.id === owner.userId)).not.toHaveProperty('email');

    // A personal token sees what the person sees, including public channels they're not in.
    const { channel: other } = await owner.ok('POST', `/w/${w}/channels`, { name: 'random-stuff', kind: 'public' });
    await owner.ok('POST', `/w/${w}/channels/${other.id}/leave`);
    const { token } = await owner.ok('POST', `/w/${w}/tokens`, { name: 'p', scopes: ['channels:read'], expiresInDays: 7 });
    expect((await api(token, 'conversations.list')).body.channels.map((c: any) => c.name)).toContain('random-stuff');
  });

  it('never crosses workspaces', async () => {
    const a1 = await signup(app, 'a@iso.test');
    const b1 = await signup(app, 'b@iso.test');
    const wa = await workspaceWith(app, a1);
    const wb = await workspaceWith(app, b1);
    const genB = await general(b1, wb);
    const { message } = await b1.ok('POST', `/w/${wb}/channels/${genB.id}/messages`, { body: 'workspace B only' });
    const x = await makeApp(a1, wa, ['channels:read', 'channels:history', 'chat:write', 'reactions:read', 'users:read', 'files:read']);
    const { token } = await a1.ok('POST', `/w/${wa}/tokens`, { name: 'p', scopes: ['channels:read', 'channels:history', 'chat:write', 'reactions:read'], expiresInDays: 7 });
    for (const t of [x.token, token]) {
      expect((await api(t, 'conversations.history', { channel: genB.id })).body.error).toBe('channel_not_found');
      expect((await api(t, 'chat.postMessage', { channel: genB.id, text: 'x' })).body.error).toBe('channel_not_found');
      expect((await api(t, 'reactions.get', { messageId: message.id })).body.error).toBe('message_not_found');
    }
    expect((await api(x.token, 'users.info', { user: b1.userId })).body.error).toBe('user_not_found');
    // Workspace B can't see or manage workspace A's app.
    expect((await b1.req('GET', `/w/${wb}/apps/${x.appId}`)).status).toBe(404);
    expect((await b1.req('GET', `/w/${wa}/apps/${x.appId}`)).status).toBe(404);
    expect((await b1.ok('GET', `/w/${wb}/admin/apps`)).apps).toEqual([]);
    expect((await b1.req('POST', `/w/${wb}/webhooks`, { appId: x.appId, channelId: genB.id })).status).toBe(404);
    // A member of A who isn't the creator or an admin can't manage it either.
    const m = await signup(app, 'm@iso.test');
    const { invite } = await a1.ok('POST', `/w/${wa}/invites`, { role: 'member' });
    await m.ok('POST', `/invites/${invite.token}/accept`);
    expect((await m.req('GET', `/w/${wa}/apps/${x.appId}`)).status).toBe(404);
    expect((await m.req('GET', `/w/${wa}/admin/apps`)).status).toBe(403);
  });
});

// =================================================================== OAuth

describe('OAuth install flow', () => {
  it('state, exact redirect URI, single-use code, client auth, approval', async () => {
    const dev = await signup(app, 'dev@oauth.test');
    const wd = await workspaceWith(app, dev);
    const created = await dev.ok('POST', `/w/${wd}/apps`, { name: 'Tracker' });
    const id = created.app.id;
    const redirect = 'https://tracker.example.com/oauth/callback';
    await dev.ok('PATCH', `/w/${wd}/apps/${id}`, { redirectUrls: [redirect], distributed: true, botScopes: ['chat:write'] });
    expect((await dev.req('PATCH', `/w/${wd}/apps/${id}`, { redirectUrls: ['http://evil.example.com/cb'] })).status).toBe(400);

    const admin = await signup(app, 'admin@oauth.test');
    const member = await signup(app, 'member@oauth.test');
    const w = await workspaceWith(app, admin, [member]);
    const qs = (o: Record<string, string>) => new URLSearchParams({ clientId: created.app.clientId, scope: 'chat:write channels:read', state: 'xyz123', ...o }).toString();

    // redirect URI must match exactly
    expect((await admin.req('GET', `/oauth/authorize/info?${qs({ redirectUri: redirect + '/' })}`)).body.code).toBe('bad_redirect_uri');
    expect((await admin.req('GET', `/oauth/authorize/info?${qs({ redirectUri: 'https://tracker.example.com/oauth/callback?x=1' })}`)).status).toBe(400);
    expect((await admin.req('GET', `/oauth/authorize/info?${qs({ scope: 'chat:write admin:everything' })}`)).body.code).toBe('invalid_scope');
    const info = await admin.ok('GET', `/oauth/authorize/info?${qs({ redirectUri: redirect })}`);
    expect(info.app.name).toBe('Tracker');
    expect(info.scopes.map((s: any) => s.scope)).toEqual(['channels:read', 'chat:write']);
    expect(info.workspaces.find((x: any) => x.id === w).right).toBe('install');

    const allow = await admin.ok('POST', '/oauth/authorize', { clientId: created.app.clientId, scope: 'chat:write channels:read', redirectUri: redirect, state: 'xyz123', workspaceId: w });
    const back = new URL(allow.redirect);
    expect(back.origin + back.pathname).toBe(redirect);
    expect(back.searchParams.get('state')).toBe('xyz123');
    const code = back.searchParams.get('code')!;
    expect(code).toMatch(/^hdc_/);

    const exchange = (body: Record<string, string>) => app.inject({ method: 'POST', url: '/api/oauth/token', payload: body });
    const base = { client_id: created.app.clientId, client_secret: created.clientSecret, code, redirect_uri: redirect };
    expect((await exchange({ ...base, client_secret: 'hdcs_wrong' })).json().error).toBe('invalid_client');
    expect((await exchange({ ...base, redirect_uri: 'https://tracker.example.com/other' })).json().error).toBe('invalid_grant');
    // The failed redirect check above already used the code: single use means a fresh one is needed.
    const allow2 = await admin.ok('POST', '/oauth/authorize', { clientId: created.app.clientId, scope: 'chat:write channels:read', redirectUri: redirect, state: 's2', workspaceId: w });
    const code2 = new URL(allow2.redirect).searchParams.get('code')!;
    // Form-encoded with HTTP Basic client auth.
    const ok = await app.inject({
      method: 'POST',
      url: '/api/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${created.app.clientId}:${created.clientSecret}`).toString('base64')}` },
      payload: new URLSearchParams({ grant_type: 'authorization_code', code: code2, redirect_uri: redirect }).toString(),
    });
    expect(ok.statusCode).toBe(200);
    const tok = ok.json();
    expect(tok).toMatchObject({ ok: true, tokenType: 'bot', workspace: { id: w } });
    expect(tok.accessToken).toMatch(/^hdb_/);
    expect((await exchange({ ...base, code: code2 })).json().error).toBe('invalid_grant'); // reused
    expect((await api(tok.accessToken, 'auth.test')).body).toMatchObject({ workspaceId: w, kind: 'bot' });
    // Denying sends access_denied back.
    const deny = await admin.ok('POST', '/oauth/authorize', { clientId: created.app.clientId, scope: 'chat:write', redirectUri: redirect, state: 'd', workspaceId: w, decision: 'deny' });
    expect(new URL(deny.redirect).searchParams.get('error')).toBe('access_denied');

    // Approval: members' installs wait for an admin.
    const w2 = await workspaceWith(app, admin, [member]);
    await admin.ok('PATCH', `/w/${w2}`, { settings: { appInstallsRequireApproval: true } });
    const req = await member.ok('POST', '/oauth/authorize', { clientId: created.app.clientId, scope: 'chat:write', redirectUri: redirect, state: 'm', workspaceId: w2 });
    expect(req).toEqual({ pending: true });
    const { apps } = await admin.ok('GET', `/w/${w2}/admin/apps`);
    expect(apps[0]).toMatchObject({ external: true, installation: { status: 'pending' } });
    await admin.ok('PATCH', `/w/${w2}/admin/apps/${apps[0].installation.id}`, { status: 'active' });
    const after = await member.ok('POST', '/oauth/authorize', { clientId: created.app.clientId, scope: 'chat:write', redirectUri: redirect, state: 'm2', workspaceId: w2 });
    expect(new URL(after.redirect).searchParams.get('code')).toBeTruthy();
    const audits = (await q(`SELECT action FROM audit_log WHERE workspace_id=$1 ORDER BY created_at`, [w2])).map((r) => r.action);
    expect(audits).toEqual(expect.arrayContaining(['app.install_requested', 'app.install_approved']));

    // Platform switch: third-party apps off → install refused and tokens stop working.
    const pa = await signup(app, 'pa@oauth.test');
    await q(`UPDATE users SET is_platform_admin=true WHERE id=$1`, [pa.userId]);
    expect((await admin.req('GET', '/platform/apps')).status).toBe(404);
    expect((await pa.ok('GET', '/platform/apps')).allowThirdPartyApps).toBe(true);
    await pa.ok('PATCH', '/platform/apps', { allowThirdPartyApps: false });
    expect((await api(tok.accessToken, 'auth.test')).status).toBe(401);
    expect((await admin.req('POST', '/oauth/authorize', { clientId: created.app.clientId, scope: 'chat:write', redirectUri: redirect, workspaceId: w })).body.code).toBe('third_party_apps_disabled');
    await pa.ok('PATCH', '/platform/apps', { allowThirdPartyApps: true });
    expect((await api(tok.accessToken, 'auth.test')).status).toBe(200);
  });

  it('non-distributed apps cannot be installed elsewhere; whoCanCreateApps is enforced', async () => {
    const dev = await signup(app, 'dev@nd.test');
    const wd = await workspaceWith(app, dev);
    const created = await dev.ok('POST', `/w/${wd}/apps`, { name: 'Private' });
    await dev.ok('PATCH', `/w/${wd}/apps/${created.app.id}`, { redirectUrls: ['https://x.example.com/cb'] });
    const other = await signup(app, 'o@nd.test');
    const w = await workspaceWith(app, other);
    expect((await other.ok('GET', `/oauth/authorize/info?clientId=${created.app.clientId}&scope=chat:write`)).workspaces.map((x: any) => x.id)).not.toContain(w);
    expect((await other.req('POST', '/oauth/authorize', { clientId: created.app.clientId, scope: 'chat:write', workspaceId: w })).status).toBe(404);

    const mem = await signup(app, 'mem@nd.test');
    const w3 = await workspaceWith(app, other, [mem]);
    await other.ok('PATCH', `/w/${w3}`, { settings: { whoCanCreateApps: 'admins' } });
    expect((await mem.req('POST', `/w/${w3}/apps`, { name: 'Nope' })).status).toBe(403);
    expect((await mem.ok('GET', `/w/${w3}/apps`)).canCreate).toBe(false);
  });
});

// =================================================================== signing, SSRF

describe('request signing', () => {
  it('signs with HMAC-SHA256 and enforces a 5 minute replay window', () => {
    const secret = 'hdss_test';
    const body = '{"a":1}';
    const now = 1_800_000_000;
    const h = signRequest(secret, body, now);
    expect(h['X-Huddle-Signature']).toMatch(/^v0=[0-9a-f]{64}$/);
    const hdr = { timestamp: h['X-Huddle-Request-Timestamp'], signature: h['X-Huddle-Signature'] };
    expect(verifyRequest(secret, hdr, body, now)).toBe(true);
    expect(verifyRequest(secret, hdr, body, now + REPLAY_WINDOW_S)).toBe(true);
    expect(verifyRequest(secret, hdr, body, now + REPLAY_WINDOW_S + 1)).toBe(false);
    expect(verifyRequest(secret, hdr, body, now - REPLAY_WINDOW_S - 1)).toBe(false);
    expect(verifyRequest(secret, hdr, '{"a":2}', now)).toBe(false);
    expect(verifyRequest('hdss_other', hdr, body, now)).toBe(false);
    expect(verifyRequest(secret, { ...hdr, timestamp: String(now + 1) }, body, now)).toBe(false);
  });
});

describe('SSRF protection for app URLs', () => {
  it('refuses private, loopback, link-local and metadata addresses unless allow-listed', async () => {
    delete process.env.APP_URL_ALLOW_HOSTS;
    for (const u of ['http://127.0.0.1:8080/x', 'http://localhost/x', 'http://169.254.169.254/latest', 'http://10.0.0.5/', 'http://[::1]/', 'http://192.168.1.1/', 'ftp://example.com/', 'http://user:pw@example.com/', 'http://example.com:22/'])
      expect(() => checkAppUrl(u), u).toThrow();
    expect(() => checkAppUrl('https://hooks.example.com/huddle')).not.toThrow();

    const owner = await signup(app, 'own@ssrf.test');
    const w = await workspaceWith(app, owner);
    const created = await owner.ok('POST', `/w/${w}/apps`, { name: 'Probe' });
    const r = await owner.req('PUT', `/w/${w}/apps/${created.app.id}/events/url`, { url: `${appUrl}/events` });
    expect(r.status).toBe(400);
    expect((await owner.req('PATCH', `/w/${w}/apps/${created.app.id}`, { interactivityUrl: 'http://169.254.169.254/' })).status).toBe(400);
    expect((await owner.req('POST', `/w/${w}/apps/${created.app.id}/commands`, { command: 'probe', url: 'http://127.0.0.1:5432/' })).status).toBe(400);
    expect(hits).toHaveLength(0);
    // A host name that resolves to a private address is refused at connect time (DNS re-check).
    process.env.APP_URL_ALLOW_HOSTS = '';
    const r2 = await owner.req('PUT', `/w/${w}/apps/${created.app.id}/events/url`, { url: 'http://localhost.localdomain.test/events' });
    expect(r2.status).toBe(400);

    process.env.APP_URL_ALLOW_HOSTS = '127.0.0.1';
    await owner.ok('PUT', `/w/${w}/apps/${created.app.id}/events/url`, { url: `${appUrl}/events` });
    expect(hits[0].json).toMatchObject({ type: 'url_verification' });
  });
});

// =================================================================== Events API

describe('Events API', () => {
  async function eventApp() {
    const owner = await signup(app, `own${Math.random().toString(36).slice(2, 7)}@events.test`);
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const a = await makeApp(owner, w, ['channels:read', 'channels:history', 'reactions:read', 'chat:write'], { eventTypes: ['message.channels', 'reaction_added', 'member_joined_channel', 'app_mention', 'channel_created'] });
    await owner.ok('PUT', `/w/${w}/apps/${a.appId}/events/url`, { url: `${appUrl}/events` });
    hits = [];
    return { owner, w, gen, a };
  }

  it('verifies the Request URL, delivers signed events only for channels the bot is in', async () => {
    const { owner, w, gen, a } = await eventApp();
    const seen: string[] = [];
    const off = onAppEvent((e) => void seen.push(e.type));
    // Not a member yet: nothing for messages.
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'before' });
    await settle();
    expect(hits.filter((h) => h.json?.event?.type === 'message')).toHaveLength(0);
    expect(seen).toContain('message'); // in-process listeners see everything (they filter themselves)

    await owner.ok('POST', `/w/${w}/channels/${gen.id}/members`, { userIds: [a.botUserId] });
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `hello <@${a.botUserId}>` });
    await settle();
    const types = hits.map((h) => h.json.event.type).sort();
    expect(types).toEqual(['app_mention', 'member_joined_channel', 'message']);
    const msg = hits.find((h) => h.json.event.type === 'message')!;
    expect(msg.json).toMatchObject({ type: 'event_callback', appId: a.appId, workspaceId: w, event: { channel: gen.id, user: owner.userId, channelType: 'public' } });
    expect(verifyRequest(a.signingSecret, { timestamp: msg.headers['x-huddle-request-timestamp'] as string, signature: msg.headers['x-huddle-signature'] as string }, msg.body)).toBe(true);

    // The bot's own messages aren't sent back to it.
    hits = [];
    await api(a.token, 'chat.postMessage', { channel: gen.id, text: 'from the bot' });
    await settle();
    expect(hits).toHaveLength(0);
    // Reactions on visible messages.
    const { message } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'react to me' });
    await owner.ok('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: '🎉' });
    await settle();
    expect(hits.map((h) => h.json.event.type)).toEqual(expect.arrayContaining(['message', 'reaction_added']));
    expect(hits.find((h) => h.json.event.type === 'reaction_added')!.json.event).toMatchObject({ reaction: '🎉', messageId: message.id, user: owner.userId });
    // Private channels the bot isn't in: nothing; public channel creation: yes.
    hits = [];
    await owner.ok('POST', `/w/${w}/channels`, { name: 'secret-room', kind: 'private' });
    await owner.ok('POST', `/w/${w}/channels`, { name: 'open-room', kind: 'public' });
    await settle();
    expect(hits.map((h) => h.json.event)).toEqual([expect.objectContaining({ type: 'channel_created', name: 'open-room' })]);
    off();
    const log = await owner.ok('GET', `/w/${w}/apps/${a.appId}/deliveries`);
    expect(log.deliveries.length).toBeGreaterThan(4);
    expect(log.deliveries.some((d: any) => d.kind === 'url_verification' && d.status === 'succeeded')).toBe(true);
  });

  it('retries with exponential backoff, gives up after 3 attempts, and turns events off after repeated failures', async () => {
    const { owner, w, gen, a } = await eventApp();
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/members`, { userIds: [a.botUserId] });
    await settle();
    respond = () => ({ status: 500 });
    hits = [];
    const prevDisable = DELIVERY.disableAfter;
    DELIVERY.disableAfter = 1;
    try {
      await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'will fail' });
      await settle();
      let d = await one(`SELECT * FROM app_deliveries WHERE app_id=$1 AND event_type='message.channels' ORDER BY created_at DESC LIMIT 1`, [a.appId]);
      expect(d).toMatchObject({ status: 'retrying', attempts: 1, last_status: 500 });
      const t1 = new Date(d.next_attempt_at).getTime();
      expect(t1 - Date.now()).toBeGreaterThan(retryDelayMs(1) - 5000);
      expect(retryDelayMs(1)).toBe(60_000);
      expect(retryDelayMs(2)).toBe(240_000);

      // Not due yet.
      expect(await runAppDeliveries(new Date(t1 - 1000))).toBe(0);
      expect(await runAppDeliveries(new Date(t1 + 1000))).toBe(1);
      d = await one(`SELECT * FROM app_deliveries WHERE id=$1`, [d.id]);
      expect(d).toMatchObject({ status: 'retrying', attempts: 2 });
      const t2 = new Date(d.next_attempt_at).getTime();
      expect(t2 - (t1 + 1000)).toBe(retryDelayMs(2));
      const retry = hits[hits.length - 1];
      expect(retry.headers['x-huddle-retry-num']).toBe('1');

      expect(await runAppDeliveries(new Date(t2 + 1000))).toBe(1);
      d = await one(`SELECT * FROM app_deliveries WHERE id=$1`, [d.id]);
      expect(d).toMatchObject({ status: 'failed', attempts: 3 });
      expect(await runAppDeliveries(new Date(t2 + 3600_000))).toBe(0);
      expect(hits.filter((h) => h.json?.event?.text === 'will fail')).toHaveLength(3);

      // disableAfter reached: events off, an audit entry, and a Brokenbot DM to the developer.
      const appRow = await one(`SELECT events_disabled_at FROM apps WHERE id=$1`, [a.appId]);
      expect(appRow.events_disabled_at).not.toBeNull();
      expect((await q(`SELECT 1 FROM audit_log WHERE workspace_id=$1 AND action='app.events_disabled'`, [w])).length).toBe(1);
      const dm = await one(`SELECT body FROM messages m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND u.email='huddlebot@bots.huddle.invalid' ORDER BY m.created_at DESC LIMIT 1`, [w]);
      expect(dm.body).toContain('Events for the app **Deploybot** were turned off');
      hits = [];
      await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'ignored' });
      await settle();
      expect(hits).toHaveLength(0);

      // Fix the endpoint, save the URL again (re-verifies) → back on; redeliver the failed one.
      respond = () => ({ status: 200 });
      await owner.ok('PUT', `/w/${w}/apps/${a.appId}/events/url`, { url: `${appUrl}/events` });
      hits = [];
      const { delivery } = await owner.ok('POST', `/w/${w}/apps/${a.appId}/deliveries/${d.id}/redeliver`);
      expect(delivery.status).toBe('pending');
      await settle();
      expect(hits.map((h) => h.json?.event?.text)).toEqual(['will fail']);
      const again = await one(`SELECT status FROM app_deliveries WHERE id=$1`, [delivery.id]);
      expect(again.status).toBe('succeeded');
    } finally {
      DELIVERY.disableAfter = prevDisable;
    }
  });

  it('refuses a Request URL that does not echo the challenge', async () => {
    const owner = await signup(app, 'own@chal.test');
    const w = await workspaceWith(app, owner);
    const created = await owner.ok('POST', `/w/${w}/apps`, { name: 'Bad' });
    (respond as any).breakVerification = true;
    respond = Object.assign(() => ({ status: 200, body: { challenge: 'wrong' } }), { breakVerification: true });
    const r = await owner.req('PUT', `/w/${w}/apps/${created.app.id}/events/url`, { url: `${appUrl}/events` });
    expect(r.body.code).toBe('url_verification_failed');
  });
});

// =================================================================== incoming webhooks

describe('incoming webhooks', () => {
  it('posts to the channel as the app, can be revoked, and is rate-limited', async () => {
    const owner = await signup(app, 'own@hook.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const a = await makeApp(owner, w, ['incoming-webhook', 'chat:write']);
    const { webhook, url } = await owner.ok('POST', `/w/${w}/webhooks`, { appId: a.appId, channelId: gen.id });
    expect(url).toMatch(/\/api\/v1\/webhooks\/hdw_/);
    expect(webhook.channelName).toBe('general');
    const path = new URL(url).pathname;
    const post = (body: unknown) => app.inject({ method: 'POST', url: path, payload: body as any });
    const r = await post({ text: 'Build *green*', username: 'CI', icon_emoji: '✅', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Build *green*' } }] });
    expect(r.statusCode).toBe(200);
    const m = await one(`SELECT * FROM messages WHERE id=$1`, [r.json().messageId]);
    expect(m).toMatchObject({ user_id: a.botUserId, app_id: a.appId, channel_id: gen.id, body: 'Build *green*' });
    expect(m.app_profile).toEqual({ username: 'CI', iconEmoji: '✅' });
    const { messages } = await owner.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    const last = messages[messages.length - 1];
    expect(last.app).toMatchObject({ id: a.appId, name: 'Deploybot', username: 'CI', iconOverride: '✅' });
    expect(last.blocks[0]).toMatchObject({ type: 'section' });

    expect((await post({ blocks: [] })).statusCode).toBe(400); // text is required
    expect((await post({ text: 'x', blocks: [{ type: 'bogus' }] })).json().error).toBe('invalid_blocks');
    expect((await owner.ok('GET', `/w/${w}/channels/${gen.id}/webhooks`)).webhooks).toHaveLength(1);

    for (let i = 0; i < TIER_LIMITS.webhook - 3; i++) await post({ text: `n${i}` });
    const limited = await post({ text: 'one too many' });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

    await owner.ok('DELETE', `/w/${w}/webhooks/${webhook.id}`);
    resetApiRateLimits();
    expect((await post({ text: 'after revoke' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/v1/webhooks/hdw_' + 'x'.repeat(43), payload: { text: 'x' } })).statusCode).toBe(404);
  });
});

// =================================================================== slash commands & interactivity

describe('slash commands', () => {
  it('round-trips through a local app server, with in_channel and response_url answers', async () => {
    const owner = await signup(app, 'own@cmd.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const a = await makeApp(owner, w, ['commands', 'chat:write']);
    await owner.ok('POST', `/w/${w}/apps/${a.appId}/commands`, { command: 'deploy', url: `${appUrl}/commands`, description: 'Deploy a service', usageHint: '[service]' });
    expect((await owner.req('POST', `/w/${w}/apps/${a.appId}/commands`, { command: 'remind', url: `${appUrl}/c` })).status).toBe(400);
    const { commands } = await owner.ok('GET', `/w/${w}/commands`);
    expect(commands.find((c: any) => c.name === 'deploy')).toMatchObject({ source: 'app', usage: '/deploy [service]', app: { id: a.appId, name: 'Deploybot', iconEmoji: '🚀' } });

    respond = (h) => ({ status: 200, body: { responseType: 'in_channel', text: `Deploying ${h.json.text}…` } });
    const r = await owner.ok('POST', `/w/${w}/commands`, { channelId: gen.id, text: '/deploy api' });
    expect(r.ok).toBe(true);
    const hit = hits.find((h) => h.path === '/commands')!;
    expect(hit.json).toMatchObject({ type: 'slash_command', command: '/deploy', text: 'api', channelId: gen.id, userId: owner.userId, appId: a.appId });
    expect(verifyRequest(a.signingSecret, { timestamp: hit.headers['x-huddle-request-timestamp'] as string, signature: hit.headers['x-huddle-signature'] as string }, hit.body)).toBe(true);
    const posted = await one(`SELECT * FROM messages WHERE channel_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 1`, [gen.id, a.botUserId]);
    expect(posted.body).toBe('Deploying api…');
    expect(r.messageId).toBe(posted.id);

    // Later answer through response_url (ephemeral by default), up to 5 uses.
    const ru = new URL(hit.json.responseUrl).pathname;
    const later = await app.inject({ method: 'POST', url: ru, payload: { text: 'Done ✅' } });
    expect(later.json()).toMatchObject({ ok: true });
    expect(later.json().ephemeralId).toBeTruthy();
    for (let i = 0; i < 4; i++) await app.inject({ method: 'POST', url: ru, payload: { text: `again ${i}` } });
    expect((await app.inject({ method: 'POST', url: ru, payload: { text: 'sixth' } })).json().error).toBe('expired_url');

    // App down → a clear reply only for the person.
    respond = () => ({ status: 500 });
    const fail = await owner.ok('POST', `/w/${w}/commands`, { channelId: gen.id, text: '/deploy web' });
    expect(fail.ephemeral.text).toContain('Deploybot');
    const log = await owner.ok('GET', `/w/${w}/apps/${a.appId}/deliveries`);
    expect(log.deliveries.filter((d: any) => d.kind === 'command').map((d: any) => d.status)).toEqual(['failed', 'succeeded']);
    // Without the commands scope, the command disappears.
    await owner.ok('PATCH', `/w/${w}/apps/${a.appId}`, { botScopes: ['chat:write'] });
    await owner.ok('POST', `/w/${w}/apps/${a.appId}/install`);
    expect((await owner.ok('GET', `/w/${w}/commands`)).commands.some((c: any) => c.name === 'deploy')).toBe(false);
  });
});

describe('blocks and interactivity', () => {
  it('validates blocks with limits (text fallback always required)', () => {
    expect(validateBlocks([{ type: 'divider' }])).toEqual({ ok: true, value: [{ type: 'divider' }] });
    const slack = validateBlocks([{ type: 'actions', block_id: 'b1', elements: [{ type: 'button', action_id: 'go', text: { type: 'plain_text', text: 'Go' }, style: 'primary', value: 'v' }] }]);
    expect(slack).toEqual({ ok: true, value: [{ type: 'actions', blockId: 'b1', elements: [{ type: 'button', actionId: 'go', text: 'Go', style: 'primary', value: 'v' }] }] });
    const bad = (b: unknown) => (validateBlocks(b) as any).error as string;
    expect(bad({})).toContain('array');
    expect(bad([{ type: 'script' }])).toContain('not supported');
    expect(bad([{ type: 'header', text: 'x'.repeat(151) }])).toContain('150');
    expect(bad([{ type: 'image', imageUrl: 'http://x.example.com/a.png', altText: 'a' }])).toContain('https');
    expect(bad([{ type: 'image', imageUrl: 'javascript:alert(1)', altText: 'a' }])).toBeTruthy();
    expect(bad(Array.from({ length: 51 }, () => ({ type: 'divider' })))).toContain('50');
    expect(bad([{ type: 'actions', elements: [{ type: 'button', actionId: 'a', text: 'A' }, { type: 'button', actionId: 'a', text: 'B' }] }])).toContain('twice');
    expect(bad([{ type: 'actions', elements: [{ type: 'static_select', actionId: 's', options: [] }] }])).toContain('option');
    expect(bad([{ type: 'section', text: { type: 'html', text: '<b>' } }])).toContain('mrkdwn');
    expect(bad([{ type: 'section', text: 'x', accessory: { type: 'button', actionId: 'u', text: 'Open', url: 'http://plain.example.com' } }])).toContain('https');
    const ok = validateBlocks([{ type: 'section', text: 'Pick', accessory: { type: 'button', actionId: 'pick', text: 'Pick' } }]);
    expect(ok.ok && findAction(ok.value, 'pick')).toMatchObject({ type: 'button' });
  });

  it('sends signed block_actions with a response URL; the app updates the message', async () => {
    const owner = await signup(app, 'own@blocks.test');
    const bob = await signup(app, 'bob@blocks.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await general(owner, w);
    const a = await makeApp(owner, w, ['chat:write', 'channels:history'], { interactivityUrl: `${appUrl}/interact` });
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/members`, { userIds: [a.botUserId] });
    const blocks = [
      { type: 'header', text: 'Deploy api to production?' },
      { type: 'section', text: { type: 'mrkdwn', text: 'Requested by *ada*' } },
      { type: 'actions', blockId: 'decide', elements: [
        { type: 'button', actionId: 'approve', text: 'Approve', style: 'primary', value: 'yes' },
        { type: 'static_select', actionId: 'env', placeholder: 'Environment', options: [{ text: 'Staging', value: 'stg' }, { text: 'Prod', value: 'prod' }] },
      ] },
    ];
    // Blocks without text are refused; text + blocks works; people can't send blocks.
    expect((await api(a.token, 'chat.postMessage', { channel: gen.id, blocks })).body.error).toBe('invalid_arguments');
    expect((await owner.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'x', blocks })).body.code).toBe('not_allowed');
    const posted = await api(a.token, 'chat.postMessage', { channel: gen.id, text: 'Deploy api to production?', blocks }, { 'Idempotency-Key': 'deploy-42' });
    expect(posted.status).toBe(200);
    const mid = posted.body.message.id;
    // Same key → same answer, no second message.
    const replay = await api(a.token, 'chat.postMessage', { channel: gen.id, text: 'Deploy api to production?', blocks }, { 'Idempotency-Key': 'deploy-42' });
    expect(replay.body.message.id).toBe(mid);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect((await q(`SELECT 1 FROM messages WHERE app_id=$1`, [a.appId])).length).toBe(1);

    respond = (h) => (h.path === '/interact' ? { status: 200, body: { replaceOriginal: true, text: `Approved by ${h.json.user.name}`, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: `✅ Approved by *${h.json.user.name}*` } }] } } : { status: 200 });
    expect((await bob.req('POST', `/w/${w}/apps/actions`, { messageId: mid, actionId: 'nope' })).status).toBe(404);
    expect((await bob.req('POST', `/w/${w}/apps/actions`, { messageId: mid, actionId: 'env', value: 'mars' })).status).toBe(400);
    const click = await bob.ok('POST', `/w/${w}/apps/actions`, { messageId: mid, actionId: 'approve', blockId: 'decide' });
    expect(click).toEqual({ ok: true });
    const hit = hits.find((h) => h.path === '/interact')!;
    expect(hit.json).toMatchObject({
      type: 'block_actions',
      appId: a.appId,
      user: { id: bob.userId, name: 'bob' },
      channel: { id: gen.id, name: 'general' },
      container: { type: 'message', messageId: mid },
      actions: [{ actionId: 'approve', blockId: 'decide', type: 'button', value: 'yes' }],
    });
    expect(hit.json.responseUrl).toMatch(/\/api\/v1\/respond\/hdr_/);
    expect(verifyRequest(a.signingSecret, { timestamp: hit.headers['x-huddle-request-timestamp'] as string, signature: hit.headers['x-huddle-signature'] as string }, hit.body)).toBe(true);
    const m = await one(`SELECT body, blocks FROM messages WHERE id=$1`, [mid]);
    expect(m.body).toBe('Approved by bob');
    expect(m.blocks[0].text.text).toContain('Approved by');

    // A select sends the chosen option; chat.update edits the bot's own message.
    hits = [];
    respond = () => ({ status: 200 });
    await api(a.token, 'chat.update', { messageId: mid, text: 'Pick env', blocks });
    await bob.ok('POST', `/w/${w}/apps/actions`, { messageId: mid, actionId: 'env', value: 'prod' });
    expect(hits[0].json.actions[0]).toMatchObject({ type: 'static_select', value: 'prod', selectedOption: { text: 'Prod', value: 'prod' } });
    // Bots can't edit other people's messages.
    const { message: human } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'mine' });
    expect((await api(a.token, 'chat.update', { messageId: human.id, text: 'hacked' })).status).toBe(403);

    // Ephemeral with buttons: only its recipient can click.
    const eph = await api(a.token, 'chat.postEphemeral', { channel: gen.id, user: bob.userId, text: 'Only you', blocks: [{ type: 'actions', elements: [{ type: 'button', actionId: 'ok', text: 'OK' }] }] });
    expect(eph.body.ephemeralId).toBeTruthy();
    expect((await owner.req('POST', `/w/${w}/apps/actions`, { ephemeralId: eph.body.ephemeralId, actionId: 'ok' })).status).toBe(404);
    hits = [];
    await bob.ok('POST', `/w/${w}/apps/actions`, { ephemeralId: eph.body.ephemeralId, actionId: 'ok' });
    expect(hits[0].json.container).toMatchObject({ type: 'ephemeral', ephemeralId: eph.body.ephemeralId });
  });
});

// =================================================================== API surface

describe('API v1', () => {
  it('rate limits per token with Retry-After', async () => {
    const owner = await signup(app, 'own@rl.test');
    const w = await workspaceWith(app, owner);
    const { token } = await owner.ok('POST', `/w/${w}/tokens`, { name: 'p', scopes: ['users:read'], expiresInDays: 7 });
    for (let i = 0; i < TIER_LIMITS[2]; i++) expect((await api(token, 'users.list')).status).toBe(200);
    const r = await api(token, 'users.list');
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ ok: false, error: 'ratelimited' });
    expect(Number(r.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // Other methods (tier 4) still work.
    expect((await api(token, 'users.info', { user: owner.userId })).status).toBe(200);
  });

  it('pages with cursors, supports form posts, file upload and the OpenAPI document', async () => {
    const owner = await signup(app, 'own@page.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    for (let i = 0; i < 5; i++) await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `m${i}` });
    const { token } = await owner.ok('POST', `/w/${w}/tokens`, { name: 'p', scopes: ['channels:history', 'channels:read', 'files:write', 'files:read', 'chat:write', 'reactions:write', 'pins:write', 'pins:read'], expiresInDays: 7 });
    const p1 = await api(token, 'conversations.history', { channel: gen.id, limit: 2 });
    expect(p1.body.messages.map((m: any) => m.text)).toEqual(['m4', 'm3']);
    const p2 = await api(token, 'conversations.history', { channel: gen.id, limit: 2, cursor: p1.body.responseMetadata.nextCursor });
    expect(p2.body.messages.map((m: any) => m.text)).toEqual(['m2', 'm1']);
    expect((await api(token, 'conversations.history', { channel: gen.id, cursor: '%%%' })).body.error).toBe('invalid_cursor');

    const form = await app.inject({
      method: 'POST',
      url: '/api/v1/chat.postMessage',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
      payload: `channel=${gen.id}&text=${encodeURIComponent('from curl -d')}`,
    });
    expect(form.json()).toMatchObject({ ok: true, message: { text: 'from curl -d', userId: owner.userId } });
    const mid = form.json().message.id;
    expect((await api(token, 'reactions.add', { messageId: mid, name: '👍' })).body.ok).toBe(true);
    expect((await api(token, 'reactions.add', { messageId: mid, name: '👍' })).body.error).toBe('already_reacted');
    expect((await api(token, 'pins.add', { messageId: mid })).body.ok).toBe(true);
    expect((await api(token, 'pins.list', { channel: gen.id })).body.messages.map((m: any) => m.id)).toEqual([mid]);

    const up = await api(token, 'files.upload', { filename: 'notes.txt', content: 'hello file', channel: gen.id, initialComment: 'see attached' });
    expect(up.body).toMatchObject({ ok: true, file: { filename: 'notes.txt', mimeType: 'text/plain', size: 10 } });
    const info = await api(token, 'files.info', { file: up.body.file.id });
    const dl = await app.inject({ method: 'GET', url: new URL(info.body.file.download).pathname + new URL(info.body.file.download).search, headers: { authorization: `Bearer ${token}` } });
    expect(dl.body).toBe('hello file');
    expect((await api(token, 'files.list', { channel: gen.id })).body.files.map((f: any) => f.filename)).toEqual(['notes.txt']);

    const doc = (await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).json();
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/chat.postMessage', '/conversations.history', '/auth.test']));
    expect(doc.paths['/chat.postMessage'].post.requestBody.content['application/json'].schema.required).toEqual(['channel', 'text']);
  });

  it('admin can disable and uninstall; tokens and webhooks stop working', async () => {
    const owner = await signup(app, 'own@admin.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const a = await makeApp(owner, w, ['chat:write', 'incoming-webhook']);
    const { url } = await owner.ok('POST', `/w/${w}/webhooks`, { appId: a.appId, channelId: gen.id });
    const { apps } = await owner.ok('GET', `/w/${w}/admin/apps`);
    expect(apps[0]).toMatchObject({ app: { name: 'Deploybot' }, installation: { status: 'active', installedBy: owner.userId, installedByName: 'own' }, external: false });
    const instId = apps[0].installation.id;
    await owner.ok('PATCH', `/w/${w}/admin/apps/${instId}`, { status: 'disabled' });
    expect((await api(a.token, 'auth.test')).status).toBe(401);
    expect((await app.inject({ method: 'POST', url: new URL(url).pathname, payload: { text: 'x' } })).statusCode).toBe(404);
    await owner.ok('PATCH', `/w/${w}/admin/apps/${instId}`, { status: 'active' });
    expect((await api(a.token, 'auth.test')).status).toBe(200);
    await owner.ok('DELETE', `/w/${w}/admin/apps/${instId}`);
    expect((await api(a.token, 'auth.test')).status).toBe(401);
    expect((await one(`SELECT deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [w, a.botUserId])).deactivated_at).not.toBeNull();
    const actions = (await q(`SELECT action FROM audit_log WHERE workspace_id=$1`, [w])).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['app.created', 'app.installed', 'app.disabled', 'app.enabled', 'app.uninstalled', 'app.webhook_created']));
  });
});
