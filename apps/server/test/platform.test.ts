import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { pool, q } from '../src/db';
import { config } from '../src/config';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { mailbox, setup, signup, workspaceWith, Client } from './helpers';
import { sendMail, setMailer } from '../src/lib/mailer';
import { mailRuntime, reloadRuntimeConfig, saveSettings } from '../src/lib/runtimeConfig';
import { open, seal } from '../src/lib/secrets';
import { setClaudeClient, setClaudeClientFactory, type ClaudeClient } from '../src/lib/ai/claude';
import { resetSummaryCache } from '../src/lib/ai/summarize';
import { resetRateLimits } from '../src/lib/ratelimit';
import { totp } from '../src/lib/totp';

let app: FastifyInstance;
let url = '';
const sockets: Socket[] = [];

// A mock Brevo API that records the key each request used.
let brevo: http.Server;
let brevoUrl = '';
const brevoHits: { key: string | undefined; body: any }[] = [];
let brevoStatus = 201;

beforeAll(async () => {
  app = await setup();
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
  brevo = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      brevoHits.push({ key: req.headers['api-key'] as string | undefined, body: JSON.parse(data || '{}') });
      res.writeHead(brevoStatus, { 'content-type': 'application/json' });
      res.end(brevoStatus < 300 ? '{"messageId":"x"}' : '{"code":"unauthorized","message":"Key not found"}');
    });
  });
  await new Promise<void>((r) => brevo.listen(0, '127.0.0.1', r));
  brevoUrl = `http://127.0.0.1:${(brevo.address() as AddressInfo).port}/v3/smtp/email`;
});
afterAll(async () => {
  sockets.forEach((s) => s.close());
  closeRealtime();
  setClaudeClient(null);
  setClaudeClientFactory(null);
  brevo.close();
  await app.close();
  await pool.end();
});

function sock(token: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => resolve(s));
  });
}
const subscribe = (s: Socket, wid: string) => new Promise<{ ok: boolean }>((r) => s.emit('workspace.subscribe', { workspaceId: wid }, r));
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function admin(name = 'root') {
  const c = await signup(app, `${name}${++n}@platform.test`, name);
  await q(`UPDATE users SET is_platform_admin=true, email_verified_at=now() WHERE id=$1`, [c.userId]);
  return c;
}
const user = (name = 'user') => signup(app, `${name}${++n}@platform.test`, name);

const ROUTES: [string, string, unknown?][] = [
  ['GET', '/platform/session'],
  ['GET', '/platform/overview'],
  ['GET', '/platform/workspaces'],
  ['GET', '/platform/workspaces/00000000-0000-0000-0000-000000000000'],
  ['POST', '/platform/workspaces/00000000-0000-0000-0000-000000000000/suspend', { reason: 'x' }],
  ['POST', '/platform/workspaces/00000000-0000-0000-0000-000000000000/unsuspend', {}],
  ['POST', '/platform/workspaces/00000000-0000-0000-0000-000000000000/transfer-ownership', { userId: '00000000-0000-0000-0000-000000000000' }],
  ['POST', '/platform/workspaces/00000000-0000-0000-0000-000000000000/delete', { confirmName: 'x' }],
  ['GET', '/platform/users'],
  ['GET', '/platform/users/00000000-0000-0000-0000-000000000000'],
  ...(['disable', 'enable', 'sign-out', 'reset-2fa', 'verify-email', 'resend-verification'].map((a) => [
    'POST',
    `/platform/users/00000000-0000-0000-0000-000000000000/${a}`,
    {},
  ]) as [string, string, unknown][]),
  ['POST', '/platform/users/00000000-0000-0000-0000-000000000000/platform-admin', { admin: true }],
  ['POST', '/platform/users/00000000-0000-0000-0000-000000000000/delete', { confirmEmail: 'x' }],
  ['GET', '/platform/integrations'],
  ['PATCH', '/platform/integrations', { giphy: { enabled: false } }],
  ['POST', '/platform/integrations/email/test', { to: 'a@b.co' }],
  ['POST', '/platform/integrations/giphy/test', { q: 'hi' }],
  ['GET', '/platform/policies'],
  ['PATCH', '/platform/policies', { openSignup: false }],
  ['GET', '/platform/audit'],
  ['GET', '/platform/does-not-exist'],
];

describe('platform admin access', () => {
  it('answers 404 on every platform route to non-admins and signed-out callers, and changes nothing', async () => {
    const someone = await user();
    const anon = new Client(app);
    for (const [method, path, body] of ROUTES) {
      for (const c of [someone, anon]) {
        const r = await c.req(method, path, body);
        expect(r.status, `${method} ${path}`).toBe(404);
        expect(JSON.stringify(r.body)).not.toMatch(/platform/i);
      }
    }
    // Malformed JSON from a non-admin is still a 404 (the check runs before the body is parsed).
    const raw = await app.inject({ method: 'PATCH', url: '/api/platform/policies', payload: '{bad', headers: { authorization: `Bearer ${someone.token}`, 'content-type': 'application/json' } });
    expect(raw.statusCode).toBe(404);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM platform_audit_log`);
    expect(rows[0].n).toBe(0);
    expect((await someone.ok('GET', '/me')).user.isPlatformAdmin).toBeUndefined();
  });

  it('lets platform admins in, shows the flag on /me only, and bootstraps from PLATFORM_ADMIN_EMAILS', async () => {
    const a = await admin();
    expect((await a.ok('GET', '/me')).user.isPlatformAdmin).toBe(true);
    expect(await a.ok('GET', '/platform/session')).toEqual({ twoFactorEnabled: false, require2fa: false, blocked: false });

    process.env.PLATFORM_ADMIN_EMAILS = ' Boot@Platform.test , other@x.test';
    try {
      const b = await signup(app, 'boot@platform.test', 'Boot');
      // Not granted until the email is confirmed.
      expect((await b.req('GET', '/platform/session')).status).toBe(404);
      await q(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [b.userId]);
      const again = new Client(app);
      const r = await again.ok('POST', '/auth/login', { email: 'boot@platform.test', password: 'password123' });
      again.token = r.token;
      expect(r.user.isPlatformAdmin).toBe(true);
      expect((await again.req('GET', '/platform/session')).status).toBe(200);
      const log = await pool.query(`SELECT * FROM platform_audit_log WHERE action='platform_admin.granted_by_env' AND target_id=$1`, [b.userId]);
      expect(log.rows).toHaveLength(1);
      // Removing it from the env never revokes.
      process.env.PLATFORM_ADMIN_EMAILS = '';
      expect((await again.req('GET', '/platform/session')).status).toBe(200);
    } finally {
      delete process.env.PLATFORM_ADMIN_EMAILS;
    }
  });

  it('protects the last platform admin and your own access, and audits grants', async () => {
    await q(`UPDATE users SET is_platform_admin=false`);
    const a = await admin('solo');
    const b = await user('helper');
    expect((await a.req('POST', `/platform/users/${a.userId}/platform-admin`, { admin: false })).status).toBe(400);
    await a.ok('POST', `/platform/users/${b.userId}/platform-admin`, { admin: true });
    expect((await b.req('GET', '/platform/overview')).status).toBe(200);
    // b can remove a (two admins), but then b is the last one and can't remove itself.
    await b.ok('POST', `/platform/users/${a.userId}/platform-admin`, { admin: false });
    expect((await a.req('GET', '/platform/overview')).status).toBe(404);
    expect((await b.req('POST', `/platform/users/${b.userId}/platform-admin`, { admin: false })).status).toBe(400);
    const { entries } = await b.ok('GET', '/platform/audit');
    expect(entries.map((e: any) => e.action).slice(0, 2)).toEqual(['platform_admin.revoked', 'platform_admin.granted']);
    expect(entries[0]).toMatchObject({ actorId: b.userId, targetId: a.userId });
    const filtered = await b.ok('GET', '/platform/audit?action=platform_admin.granted');
    expect(filtered.entries.every((e: any) => e.action === 'platform_admin.granted')).toBe(true);
  });

  it('can require 2FA for platform admins, blocking the console until it is set up', async () => {
    const a = await admin('tfa');
    const b = await admin('tfb');
    // The admin turning it on must have 2FA, or they'd lock themselves out.
    expect((await a.req('PATCH', '/platform/policies', { require2faForAdmins: true })).status).toBe(400);
    const s = await a.ok('POST', '/auth/2fa/setup');
    await a.ok('POST', '/auth/2fa/enable', { code: totp(s.secret) });
    await a.ok('PATCH', '/platform/policies', { require2faForAdmins: true });
    expect((await b.ok('GET', '/platform/session')).blocked).toBe(true);
    const blocked = await b.req('GET', '/platform/overview');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('platform_2fa_required');
    expect((await a.req('GET', '/platform/overview')).status).toBe(200);
    await a.ok('PATCH', '/platform/policies', { require2faForAdmins: false });
  });
});

describe('secrets and runtime config', () => {
  afterEach(() => {
    setMailer({ async send(m) { mailbox.push(m); } });
    brevoStatus = 201;
  });

  it('encrypts secrets at rest and never returns them over the API', async () => {
    const a = await admin('sec');
    const brevoKey = 'xkeysib-THIS-IS-SECRET-abcdef1234567890-a1b2';
    const smtp = 'smtp://mailer:SMTP-PASSWORD-zz9@smtp.example.com:587';
    const giphyKey = 'GIPHY-SECRET-KEY-0123456789';
    const googleSecret = 'GOCSPX-google-secret-value-42';
    const responses: unknown[] = [];
    responses.push(
      await a.ok('PATCH', '/platform/integrations', {
        email: { provider: 'brevo', from: 'Acme Chat <chat@acme.test>', brevoApiKey: brevoKey, smtpUrl: smtp },
        giphy: { apiKey: giphyKey },
        google: { clientId: 'client-123.apps.googleusercontent.com', clientSecret: googleSecret },
      }),
    );
    const integ = await a.ok('GET', '/platform/integrations');
    responses.push(integ, await a.ok('GET', '/platform/overview'), await a.ok('GET', '/platform/audit'), await a.ok('GET', '/platform/policies'));
    const all = JSON.stringify(responses);
    for (const secret of [brevoKey, smtp, 'SMTP-PASSWORD-zz9', giphyKey, googleSecret]) expect(all).not.toContain(secret);
    expect(integ.email.brevoApiKey).toMatchObject({ set: true, last4: 'a1b2', source: 'db' });
    expect(integ.email.brevoApiKey.updatedBy).toBe('sec');
    expect(Object.keys(integ.email.brevoApiKey).sort()).toEqual(['last4', 'set', 'source', 'updatedAt', 'updatedBy']);
    expect(integ.email).toMatchObject({ active: 'brevo', provider: 'brevo', from: 'Acme Chat <chat@acme.test>', fromSource: 'db', configured: true });
    expect(integ.google).toMatchObject({ clientId: 'client-123.apps.googleusercontent.com', clientIdSource: 'db', configured: true });
    expect(integ.google.redirectUri).toMatch(/\/api\/auth\/google\/callback$/);

    // At rest: only ciphertext, bound to its key name.
    const dump = JSON.stringify((await pool.query(`SELECT * FROM platform_secrets`)).rows) + JSON.stringify((await pool.query(`SELECT * FROM platform_settings`)).rows) + JSON.stringify((await pool.query(`SELECT * FROM platform_audit_log`)).rows);
    for (const secret of [brevoKey, smtp, 'SMTP-PASSWORD-zz9', giphyKey, googleSecret]) expect(dump).not.toContain(secret);
    const row = (await pool.query(`SELECT ciphertext FROM platform_secrets WHERE key='email.brevoApiKey'`)).rows[0];
    expect(row.ciphertext).toMatch(/^s1\./);
    expect(open(row.ciphertext, 'platform:email.brevoApiKey')).toBe(brevoKey);
    expect(open(row.ciphertext, 'platform:giphy.apiKey')).toBeNull(); // can't be replayed under another key
    expect(open(seal('x', 'a'), 'a')).toBe('x');

    // Google sign-in picked up the new client id without a restart.
    expect((await new Client(app).ok('GET', '/auth/providers')).google).toBe(true);

    // Clearing.
    const cleared = await a.ok('PATCH', '/platform/integrations', { email: { brevoApiKey: null, smtpUrl: null, provider: null, from: null }, giphy: { apiKey: null }, google: { clientId: null, clientSecret: null } });
    expect(cleared.email.brevoApiKey).toMatchObject({ set: false, source: 'none' });
    expect((await pool.query(`SELECT count(*)::int AS n FROM platform_secrets`)).rows[0].n).toBe(0);

    // Bad input is rejected.
    expect((await a.req('PATCH', '/platform/integrations', { email: { from: 'not an address' } })).status).toBe(400);
    expect((await a.req('PATCH', '/platform/integrations', { email: { smtpUrl: 'http://x' } })).status).toBe(400);
    expect((await a.req('PATCH', '/platform/integrations', { email: { secret: 'x' } })).status).toBe(400);
  });

  it('prefers the database over .env and hot-reloads the mailer without a restart', async () => {
    const a = await admin('mail');
    const saved = { brevoApiKey: config.brevoApiKey, brevoApiUrl: config.brevoApiUrl, smtpUrl: config.smtpUrl };
    config.brevoApiKey = 'env-brevo-key-000000';
    config.brevoApiUrl = brevoUrl;
    config.smtpUrl = null;
    setMailer(null); // the real, configured mailer
    try {
      expect(mailRuntime()).toMatchObject({ active: 'brevo', brevoApiKey: { source: 'env' } });
      expect((await a.ok('GET', '/platform/integrations')).email.brevoApiKey).toMatchObject({ set: true, source: 'env', last4: null });
      await sendMail({ to: 'x@y.test', subject: 'one', text: 'hi' });
      expect(brevoHits.at(-1)!.key).toBe('env-brevo-key-000000');

      await a.ok('PATCH', '/platform/integrations', { email: { brevoApiKey: 'db-brevo-key-11111111', from: 'Ops <ops@acme.test>' } });
      await sendMail({ to: 'x@y.test', subject: 'two', text: 'hi' });
      expect(brevoHits.at(-1)!.key).toBe('db-brevo-key-11111111');
      expect(brevoHits.at(-1)!.body.sender).toEqual({ name: 'Ops', email: 'ops@acme.test' });

      // "Send test email" reports Brevo's own error text.
      brevoStatus = 401;
      const bad = await a.ok('POST', '/platform/integrations/email/test', { to: 'me@acme.test' });
      expect(bad.ok).toBe(false);
      expect(bad.message).toMatch(/HTTP 401.*Key not found/);
      expect(bad.message).not.toContain('db-brevo-key');
      brevoStatus = 201;
      expect((await a.ok('POST', '/platform/integrations/email/test', { to: 'me@acme.test' })).ok).toBe(true);

      // Off = log only, even with a key.
      await a.ok('PATCH', '/platform/integrations', { email: { provider: 'off' } });
      const before = brevoHits.length;
      await sendMail({ to: 'x@y.test', subject: 'three', text: 'hi' });
      expect(brevoHits.length).toBe(before);

      // Clearing the database values falls back to .env again.
      await a.ok('PATCH', '/platform/integrations', { email: { provider: null, brevoApiKey: null, from: null } });
      await sendMail({ to: 'x@y.test', subject: 'four', text: 'hi' });
      expect(brevoHits.at(-1)!.key).toBe('env-brevo-key-000000');

      // Another instance's change arrives through a reload (LISTEN/NOTIFY or the poll).
      await pool.query(`INSERT INTO platform_settings (key, value) VALUES ('email.provider', '"off"') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);
      expect(mailRuntime().active).toBe('brevo');
      await reloadRuntimeConfig();
      expect(mailRuntime().active).toBe('console');
      await saveSettings({ 'email.provider': null }, null);
      const audit = await a.ok('GET', '/platform/audit?action=integrations.updated');
      expect(JSON.stringify(audit)).not.toContain('db-brevo-key');
      expect(audit.entries[0].metadata.changed).toBeDefined();
    } finally {
      Object.assign(config, saved);
    }
  });

  it('switches GIFs on and off platform-wide and reports where values come from', async () => {
    const a = await admin('gif');
    const w = await workspaceWith(app, a);
    process.env.GIPHY_API_KEY = 'env-giphy';
    try {
      expect((await a.ok('GET', `/w/${w}/gifs/config`)).capability.available).toBe(true);
      const integ = await a.ok('GET', '/platform/integrations');
      expect(integ.giphy).toMatchObject({ configured: true, enabled: true, apiKey: { source: 'env', set: true } });
      await a.ok('PATCH', '/platform/integrations', { giphy: { enabled: false, defaultRating: 'g' } });
      expect((await a.ok('GET', '/platform/overview')).health.giphy).toEqual({ configured: true, enabled: false });
      expect((await a.ok('GET', `/w/${w}/gifs/config`)).capability.available).toBe(false);
      // New workspaces start with the platform's default rating.
      const { workspace } = await a.ok('POST', '/workspaces', { name: 'Rated' });
      expect(workspace.settings.gifs.rating).toBe('g');
      await a.ok('PATCH', '/platform/integrations', { giphy: { enabled: true, defaultRating: 'pg' } });
    } finally {
      delete process.env.GIPHY_API_KEY;
    }
  });
});

describe('workspace and account controls', () => {
  it('suspends a workspace: HTTP and socket access stop, with a clear message, and admins still see it', async () => {
    const a = await admin('susp');
    const owner = await user('owner');
    const member = await user('member');
    const w = await workspaceWith(app, owner, [member]);
    const s = await sock(member.token);
    expect((await subscribe(s, w)).ok).toBe(true);
    const got: any[] = [];
    s.on('workspace.suspended', (p) => got.push(p));

    expect((await a.req('POST', `/platform/workspaces/${w}/suspend`, {})).status).toBe(400); // reason required
    await a.ok('POST', `/platform/workspaces/${w}/suspend`, { reason: 'Unpaid invoice' });
    await wait();
    expect(got).toEqual([{ workspaceId: w }]);

    const r = await member.req('GET', `/w/${w}/channels`);
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ code: 'workspace_suspended', message: 'This workspace is suspended' });
    expect((await owner.req('GET', `/w/${w}`)).status).toBe(403);
    expect((await member.ok('GET', `/workspaces/${w}/access`)).problem.code).toBe('workspace_suspended');
    expect((await member.ok('GET', '/workspaces')).workspaces[0].suspended).toBe(true);
    expect((await subscribe(s, w)).ok).toBe(false);
    // Messages posted by others no longer reach the evicted socket (nobody can post anyway).
    const detail = (await a.ok('GET', `/platform/workspaces/${w}`)).workspace;
    expect(detail).toMatchObject({ suspended: true, suspendedReason: 'Unpaid invoice', members: 2 });
    expect(detail.people.map((p: any) => p.role).sort()).toEqual(['member', 'owner']);
    expect(JSON.stringify(detail)).not.toMatch(/body/);
    const list = await a.ok('GET', '/platform/workspaces?status=suspended');
    expect(list.items.map((x: any) => x.id)).toContain(w);

    await a.ok('POST', `/platform/workspaces/${w}/unsuspend`);
    expect((await member.req('GET', `/w/${w}/channels`)).status).toBe(200);
    expect((await subscribe(s, w)).ok).toBe(true);
    const actions = (await a.ok('GET', '/platform/audit')).entries.map((e: any) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['workspace.suspended', 'workspace.unsuspended']));
  });

  it('transfers ownership and deletes a workspace only with its exact name', async () => {
    const a = await admin('own');
    const owner = await user('o');
    const m = await user('m');
    const w = await workspaceWith(app, owner, [m]);
    await a.ok('POST', `/platform/workspaces/${w}/transfer-ownership`, { userId: m.userId });
    const roles = await pool.query(`SELECT user_id, role FROM workspace_members WHERE workspace_id=$1`, [w]);
    expect(Object.fromEntries(roles.rows.map((r) => [r.user_id, r.role]))).toEqual({ [m.userId]: 'owner', [owner.userId]: 'admin' });
    expect((await a.req('POST', `/platform/workspaces/${w}/transfer-ownership`, { userId: a.userId })).status).toBe(404);
    expect((await a.req('POST', `/platform/workspaces/${w}/delete`, { confirmName: 'acme' })).status).toBe(400);
    expect((await a.req('POST', `/platform/workspaces/${w}/delete`, { confirmName: 'Acme' })).status).toBe(204);
    expect((await m.req('GET', `/w/${w}`)).status).toBe(404);
  });

  it('disables an account: no sign-in, every session revoked, sockets dropped; re-enabling restores sign-in', async () => {
    const a = await admin('dis');
    const u = await user('victim');
    const w = await workspaceWith(app, u);
    const s = await sock(u.token);
    expect((await subscribe(s, w)).ok).toBe(true);
    let dropped = false;
    s.on('disconnect', () => (dropped = true));
    expect((await a.req('POST', `/platform/users/${a.userId}/disable`, {})).status).toBe(400); // not yourself
    await a.ok('POST', `/platform/users/${u.userId}/disable`, { reason: 'Left the company' });
    await wait();
    expect(dropped).toBe(true);
    expect((await u.req('GET', '/me')).status).toBe(401);
    const email = (await pool.query(`SELECT email FROM users WHERE id=$1`, [u.userId])).rows[0].email;
    const login = await new Client(app).req('POST', '/auth/login', { email, password: 'password123' });
    expect(login.status).toBe(403);
    expect(login.body.code).toBe('account_disabled');
    // A wrong password still looks like a wrong password.
    expect((await new Client(app).req('POST', '/auth/login', { email, password: 'nope-nope' })).status).toBe(401);
    expect((await pool.query(`SELECT count(*)::int AS n FROM sessions WHERE user_id=$1 AND revoked_at IS NULL`, [u.userId])).rows[0].n).toBe(0);
    const detail = (await a.ok('GET', `/platform/users/${u.userId}`)).user;
    expect(detail).toMatchObject({ disabled: true, disabledReason: 'Left the company', activeSessions: 0 });

    await a.ok('POST', `/platform/users/${u.userId}/enable`);
    expect((await new Client(app).req('POST', '/auth/login', { email, password: 'password123' })).status).toBe(200);
  });

  it('signs out everywhere, resets 2FA, confirms emails and blocks deleting a sole owner', async () => {
    const a = await admin('ops');
    const u = await user('acct');
    const w = await workspaceWith(app, u);
    const s = await u.ok('POST', '/auth/2fa/setup');
    await u.ok('POST', '/auth/2fa/enable', { code: totp(s.secret) });
    await a.ok('POST', `/platform/users/${u.userId}/reset-2fa`);
    expect((await pool.query(`SELECT totp_enabled_at FROM users WHERE id=$1`, [u.userId])).rows[0].totp_enabled_at).toBeNull();
    expect((await u.req('GET', '/me')).status).toBe(401); // sessions revoked with it

    await a.ok('POST', `/platform/users/${u.userId}/verify-email`);
    expect((await a.ok('GET', `/platform/users/${u.userId}`)).user.emailVerified).toBe(true);

    const email = (await pool.query(`SELECT email FROM users WHERE id=$1`, [u.userId])).rows[0].email;
    const del = await a.req('POST', `/platform/users/${u.userId}/delete`, { confirmEmail: email });
    expect(del.status).toBe(409);
    expect(del.body.code).toBe('sole_owner');
    expect((await a.ok('GET', `/platform/users/${u.userId}`)).user.soleOwnerOf).toEqual([{ id: w, name: 'Acme' }]);
    await a.ok('POST', `/platform/workspaces/${w}/delete`, { confirmName: 'Acme' });
    expect((await a.req('POST', `/platform/users/${u.userId}/delete`, { confirmEmail: 'wrong@x.test' })).status).toBe(400);
    expect((await a.req('POST', `/platform/users/${u.userId}/delete`, { confirmEmail: email })).status).toBe(204);
    const found = await a.ok('GET', `/platform/users?q=${encodeURIComponent(email)}`);
    expect(found.total).toBe(0);
    const log = await a.ok('GET', `/platform/audit?q=${encodeURIComponent(email)}`);
    expect(log.entries.map((e: any) => e.action)).toEqual(expect.arrayContaining(['user.deleted', 'user.2fa_reset', 'user.email_verified']));
  });
});

describe('platform policies', () => {
  it('closes open sign-up except for invited emails and invite links', async () => {
    const a = await admin('pol');
    const owner = await user('inv');
    const w = await workspaceWith(app, owner);
    await a.ok('PATCH', '/platform/policies', { openSignup: false });
    try {
      const anon = new Client(app);
      const r = await anon.req('POST', '/auth/register', { email: 'stranger@x.test', password: 'password123', displayName: 'S' });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('signup_closed');
      await owner.ok('POST', `/w/${w}/invites`, { email: 'invited@x.test' });
      expect((await anon.req('POST', '/auth/register', { email: 'invited@x.test', password: 'password123', displayName: 'I' })).status).toBe(200);
      const { invite } = await owner.ok('POST', `/w/${w}/invites`, {});
      expect((await anon.req('POST', '/auth/register', { email: 'link@x.test', password: 'password123', displayName: 'L', inviteToken: invite.token })).status).toBe(200);
      expect((await anon.req('POST', '/auth/register', { email: 'link2@x.test', password: 'password123', displayName: 'L', inviteToken: 'bogus-token' })).status).toBe(403);
    } finally {
      await a.ok('PATCH', '/platform/policies', { openSignup: true });
    }
  });

  it('limits workspace creation and caps upload sizes', async () => {
    const a = await admin('cap');
    const u = await user('creator');
    await a.ok('PATCH', '/platform/policies', { workspaceCreation: 'platform_admins', maxUploadMb: 10 });
    try {
      const r = await u.req('POST', '/workspaces', { name: 'Nope' });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('workspace_creation_restricted');
      expect((await u.ok('GET', '/platform-info')).canCreateWorkspaces).toBe(false);
      const { workspace } = await a.ok('POST', '/workspaces', { name: 'Mine' });
      expect(workspace.settings.maxFileSizeMb).toBe(10);
      expect((await a.req('PATCH', `/w/${workspace.id}`, { settings: { maxFileSizeMb: 50 } })).status).toBe(400);
      await a.ok('PATCH', `/w/${workspace.id}`, { settings: { maxFileSizeMb: 5 } });
      expect((await a.req('PATCH', '/platform/policies', { maxUploadMb: 5000 })).status).toBe(400);
    } finally {
      await a.ok('PATCH', '/platform/policies', { workspaceCreation: 'anyone', maxUploadMb: null });
    }
  });

  it('shows the announcement to everyone signed in, dismissible per person until it changes', async () => {
    const a = await admin('ann');
    const u = await user('reader');
    const other = await user('other');
    const s = await sock(u.token);
    const pings: unknown[] = [];
    s.on('platform.announcement', (p) => pings.push(p));
    expect((await u.ok('GET', '/announcement')).announcement).toBeNull();
    expect((await new Client(app).req('GET', '/announcement')).status).toBe(401);
    await a.ok('PATCH', '/platform/policies', { announcement: { text: 'Maintenance tonight at 22:00', level: 'warning' } });
    await wait();
    expect(pings).toHaveLength(1);
    const { announcement } = await u.ok('GET', '/announcement');
    expect(announcement).toMatchObject({ text: 'Maintenance tonight at 22:00', level: 'warning' });
    await u.ok('POST', '/announcement/dismiss', { id: announcement.id });
    expect((await u.ok('GET', '/announcement')).announcement).toBeNull();
    expect((await other.ok('GET', '/announcement')).announcement).not.toBeNull();
    // Saving the same text again keeps it dismissed; changing it shows it again.
    await a.ok('PATCH', '/platform/policies', { announcement: { text: 'Maintenance tonight at 22:00', level: 'warning' } });
    expect((await u.ok('GET', '/announcement')).announcement).toBeNull();
    await a.ok('PATCH', '/platform/policies', { announcement: { text: 'Maintenance moved to 23:00', level: 'info' } });
    expect((await u.ok('GET', '/announcement')).announcement.text).toBe('Maintenance moved to 23:00');
    await a.ok('PATCH', '/platform/policies', { announcement: null });
    expect((await other.ok('GET', '/announcement')).announcement).toBeNull();
  });

  it('reports overview totals and health', async () => {
    const a = await admin('ov');
    const o = await a.ok('GET', '/platform/overview');
    expect(o.totals.users).toBeGreaterThan(0);
    expect(o.health.db.ok).toBe(true);
    expect(o.health.migrations.map((m: any) => m.name)).toContain('006_platform.sql');
    expect(o.health.jobs.length).toBeGreaterThan(3);
    expect(typeof o.health.realtime.connections).toBe('number');
    expect(o.version.version).toMatch(/\d/);
  });
});

describe('workspace Anthropic keys', () => {
  afterEach(() => {
    setClaudeClientFactory(null);
    resetSummaryCache();
    resetRateLimits();
  });

  /** A fake SDK per key: records which key every request used. */
  function fakeFactory() {
    const used: { key: string; kind: 'messages' | 'models' }[] = [];
    const factory = (apiKey: string): ClaudeClient => ({
      beta: {
        messages: {
          async create(params: any) {
            used.push({ key: apiKey, kind: 'messages' });
            return { id: 'm', type: 'message', role: 'assistant', model: params.model, usage: {}, stop_sequence: null, stop_reason: 'end_turn', content: [{ type: 'text', text: '- summary' }] } as any;
          },
        },
      },
      models: {
        async list() {
          used.push({ key: apiKey, kind: 'models' });
          if (apiKey.includes('bad')) {
            const Anthropic = (await import('@anthropic-ai/sdk')).default;
            throw new Anthropic.AuthenticationError(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'invalid x-api-key', new Headers());
          }
          return { data: [{ id: 'claude-opus-5-5' }] };
        },
      },
    });
    return { used, factory };
  }

  it('uses each workspace’s own key, never another’s, and reports capability per workspace', async () => {
    const { used, factory } = fakeFactory();
    setClaudeClientFactory(factory);
    const ownerA = await user('aiA');
    const memberA = await user('aiAm');
    const ownerB = await user('aiB');
    const wa = await workspaceWith(app, ownerA, [memberA]);
    const wb = await workspaceWith(app, ownerB);
    expect(await memberA.ok('GET', `/w/${wa}/ai`)).toEqual({ configured: false, enabled: false });

    const keyA = 'sk-ant-api03-WORKSPACE-A-key-0000-aaaa';
    const keyB = 'sk-ant-api03-WORKSPACE-B-key-1111-bbbb';
    expect((await memberA.req('PUT', `/w/${wa}/ai/key`, { apiKey: keyA })).status).toBe(403);
    expect((await memberA.req('GET', `/w/${wa}/ai/settings`)).status).toBe(403);
    const saved = await ownerA.ok('PUT', `/w/${wa}/ai/key`, { apiKey: keyA });
    expect(saved).toMatchObject({ key: { set: true, last4: 'aaaa' }, keySource: 'workspace', configured: true });
    expect(JSON.stringify(saved)).not.toContain(keyA);
    expect(JSON.stringify(await ownerA.ok('GET', `/w/${wa}/ai/settings`))).not.toContain(keyA);
    const stored = (await pool.query(`SELECT * FROM workspace_secrets`)).rows;
    expect(JSON.stringify(stored)).not.toContain(keyA);

    expect(await memberA.ok('GET', `/w/${wa}/ai`)).toEqual({ configured: true, enabled: true });
    expect(await ownerB.ok('GET', `/w/${wb}/ai`)).toEqual({ configured: false, enabled: false });
    expect((await ownerB.req('POST', `/w/${wb}/ai/summarize`, { scope: 'today' })).status).toBe(404);

    const general = async (c: Client, w: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
    const ga = await general(ownerA, wa);
    await ownerA.ok('POST', `/w/${wa}/channels/${ga.id}/messages`, { body: 'hello from A' });
    await memberA.ok('POST', `/w/${wa}/ai/summarize`, { scope: 'channel', channelId: ga.id });
    expect(used.filter((u) => u.kind === 'messages').map((u) => u.key)).toEqual([keyA]);

    await ownerB.ok('PUT', `/w/${wb}/ai/key`, { apiKey: keyB });
    const gb = await general(ownerB, wb);
    await ownerB.ok('POST', `/w/${wb}/channels/${gb.id}/messages`, { body: 'hello from B' });
    await ownerB.ok('POST', `/w/${wb}/ai/summarize`, { scope: 'channel', channelId: gb.id });
    expect(used.filter((u) => u.kind === 'messages').map((u) => u.key)).toEqual([keyA, keyB]);

    // A copied ciphertext doesn't decrypt in another workspace.
    await pool.query(`UPDATE workspace_secrets SET ciphertext=(SELECT ciphertext FROM workspace_secrets WHERE workspace_id=$1) WHERE workspace_id=$2`, [wa, wb]);
    await ownerB.ok('PUT', `/w/${wb}/ai/key`, { apiKey: null });
    expect(await ownerB.ok('GET', `/w/${wb}/ai`)).toEqual({ configured: false, enabled: false });
    expect(await memberA.ok('GET', `/w/${wa}/ai`)).toEqual({ configured: true, enabled: true });
  });

  it('verifies keys with a Models API call, applies the per-person limit, and can fall back to the server key only when allowed', async () => {
    const { used, factory } = fakeFactory();
    setClaudeClientFactory(factory);
    const a = await admin('aiv');
    const o = await user('aivo');
    const w = await workspaceWith(app, o);
    expect(await o.ok('POST', `/w/${w}/ai/verify`, {})).toEqual({ ok: false, message: 'No API key is saved for this workspace yet.' });
    expect((await o.ok('POST', `/w/${w}/ai/verify`, { apiKey: 'sk-ant-api03-this-is-bad-key-000' })).ok).toBe(false);
    expect(used.at(-1)).toEqual({ key: 'sk-ant-api03-this-is-bad-key-000', kind: 'models' });
    await o.ok('PUT', `/w/${w}/ai/key`, { apiKey: 'sk-ant-api03-good-key-0123456789' });
    expect(await o.ok('POST', `/w/${w}/ai/verify`, {})).toEqual({ ok: true, message: 'The key works.' });
    expect((await o.req('PUT', `/w/${w}/ai/key`, { apiKey: 'short' })).status).toBe(400);

    await o.ok('PATCH', `/w/${w}`, { settings: { aiSummariesPerHour: 1 } });
    expect((await o.ok('GET', `/w/${w}/ai/settings`)).perHour).toBe(1);
    const gen = (await o.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
    await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'one' });
    await o.ok('POST', `/w/${w}/ai/summarize`, { scope: 'channel', channelId: gen.id });
    await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'two' });
    expect((await o.req('POST', `/w/${w}/ai/summarize`, { scope: 'channel', channelId: gen.id })).status).toBe(429);

    // Legacy server key: only when a platform admin allows it.
    await o.ok('PUT', `/w/${w}/ai/key`, { apiKey: null });
    process.env.ANTHROPIC_API_KEY = 'sk-ant-server-legacy-key-000000';
    try {
      expect((await o.ok('GET', `/w/${w}/ai`)).configured).toBe(false);
      await a.ok('PATCH', '/platform/integrations', { ai: { allowServerKey: true } });
      expect((await o.ok('GET', `/w/${w}/ai/settings`)).keySource).toBe('server');
      expect((await o.ok('GET', `/w/${w}/ai`)).configured).toBe(true);
      await a.ok('PATCH', '/platform/integrations', { ai: { allowServerKey: false } });
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });
});
