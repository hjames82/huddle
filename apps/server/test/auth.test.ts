import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { io as connect, type Socket } from 'socket.io-client';
import { pool } from '../src/db';
import { config } from '../src/config';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { resetRateLimits } from '../src/lib/ratelimit';
import { totp } from '../src/lib/totp';
import { Client, mailbox, setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
let url = '';
const sockets: Socket[] = [];

beforeAll(async () => {
  app = await setup();
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
});
afterAll(async () => {
  sockets.forEach((s) => s.close());
  closeRealtime();
  await app.close();
  await pool.end();
});
beforeEach(() => resetRateLimits());

/** Sign in again as an existing user (a second device). */
async function login(email: string, password = 'password123', device?: string) {
  const c = new Client(app);
  const r = await c.ok('POST', '/auth/login', { email, password, device });
  if (r.twoFactorRequired) throw new Error('2FA required');
  c.token = r.token;
  c.userId = r.user.id;
  return c;
}

const lastMailTo = (to: string) => [...mailbox].reverse().find((m) => m.to === to);
const tokenIn = (text: string, path: string) => new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`).exec(text)?.[1] ?? '';

function sock(token: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => resolve(s));
  });
}

async function enable2fa(c: Client) {
  const setupRes = await c.ok('POST', '/auth/2fa/setup');
  expect(setupRes.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
  const { recoveryCodes } = await c.ok('POST', '/auth/2fa/enable', { code: totp(setupRes.secret) });
  expect(recoveryCodes).toHaveLength(10);
  return { secret: setupRes.secret as string, recoveryCodes: recoveryCodes as string[] };
}

describe('sessions', () => {
  it('lists devices, revokes one or all others, and sign out really revokes', async () => {
    const a = await signup(app, 'sess@a.test');
    const phone = await login('sess@a.test', 'password123', 'Huddle for iOS');
    const laptop = await login('sess@a.test');
    const { sessions } = await a.ok('GET', '/auth/sessions');
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((s: any) => s.current)).toHaveLength(1);
    expect(sessions.map((s: any) => s.label)).toContain('Huddle for iOS');

    // Revoke the phone from the first device.
    const phoneId = (await phone.ok('GET', '/auth/sessions')).sessions.find((s: any) => s.current).id;
    expect((await a.req('DELETE', `/auth/sessions/${phoneId}`)).status).toBe(204);
    expect((await phone.req('GET', '/me')).status).toBe(401);

    // Someone else's session id is not found.
    const other = await signup(app, 'sess@b.test');
    const otherId = (await other.ok('GET', '/auth/sessions')).sessions[0].id;
    expect((await a.req('DELETE', `/auth/sessions/${otherId}`)).status).toBe(404);
    expect((await other.req('GET', '/me')).status).toBe(200);

    // Sign out everywhere else.
    expect((await a.ok('POST', '/auth/sessions/revoke-others')).revoked).toBe(1);
    expect((await laptop.req('GET', '/me')).status).toBe(401);
    expect((await a.req('GET', '/me')).status).toBe(200);

    // Sign out revokes the token itself.
    expect((await a.req('POST', '/auth/logout')).status).toBe(204);
    expect((await a.req('GET', '/me')).status).toBe(401);
  });

  it('rejects old-style tokens and disconnects sockets when a session is revoked', async () => {
    const jwt = (await import('jsonwebtoken')).default;
    const a = await signup(app, 'sock@a.test');
    const legacy = new Client(app);
    legacy.token = jwt.sign({ sub: a.userId }, config.jwtSecret, { expiresIn: '30d' });
    expect((await legacy.req('GET', '/me')).status).toBe(401);
    await expect(sock(legacy.token)).rejects.toThrow();

    const b = await login('sock@a.test');
    const s = await sock(b.token);
    const gone = new Promise<string>((r) => s.on('disconnect', (reason) => r(reason)));
    await a.ok('POST', '/auth/sessions/revoke-others');
    expect(await gone).toBeTruthy();
    await expect(sock(b.token)).rejects.toThrow();
  });

  it('admins can sign a member out everywhere (audited); members cannot', async () => {
    const owner = await signup(app, 'own@rev.test');
    const m = await signup(app, 'mem@rev.test');
    const w = await workspaceWith(app, owner, [m]);
    expect((await m.req('POST', `/w/${w}/members/${owner.userId}/sessions/revoke`)).status).toBe(403);
    expect((await owner.ok('POST', `/w/${w}/members/${m.userId}/sessions/revoke`)).revoked).toBe(1);
    // harden: only this workspace is signed out; the account (and its other workspaces) keep working.
    expect((await m.req('GET', '/me')).status).toBe(200);
    expect((await m.req('GET', `/w/${w}`)).body.code).toBe('session_ended');
    const { entries } = await owner.ok('GET', `/w/${w}/audit-log`);
    expect(entries.some((e: any) => e.action === 'member.sessions_revoked' && e.targetId === m.userId)).toBe(true);
    // Outsiders can't use the endpoint against this workspace.
    const eve = await signup(app, 'eve@rev.test');
    expect((await eve.req('POST', `/w/${w}/members/${m.userId}/sessions/revoke`)).status).toBe(404);
  });
});

describe('passwords', () => {
  it('changing the password needs the current one and signs out other devices', async () => {
    const a = await signup(app, 'pw@a.test');
    const other = await login('pw@a.test');
    expect((await a.req('POST', '/auth/password', { currentPassword: 'wrong', newPassword: 'newpassword1' })).status).toBe(403);
    await a.ok('POST', '/auth/password', { currentPassword: 'password123', newPassword: 'newpassword1' });
    expect((await other.req('GET', '/me')).status).toBe(401);
    expect((await a.req('GET', '/me')).status).toBe(200);
    expect((await new Client(app).req('POST', '/auth/login', { email: 'pw@a.test', password: 'password123' })).status).toBe(401);
    await login('pw@a.test', 'newpassword1');
    expect(lastMailTo('pw@a.test')?.subject).toMatch(/password was changed/);
  });

  it('reset: same answer for unknown emails, single-use hashed token, revokes sessions', async () => {
    const a = await signup(app, 'reset@a.test');
    const anon = new Client(app);
    const before = mailbox.length;
    const unknown = await anon.req('POST', '/auth/password/forgot', { email: 'nobody@a.test' });
    const known = await anon.req('POST', '/auth/password/forgot', { email: 'reset@a.test' });
    expect(unknown).toEqual(known);
    expect(mailbox.length).toBe(before + 1);
    const mail = lastMailTo('reset@a.test')!;
    expect(mail.html).toContain('Reset your password');
    const token = tokenIn(mail.text, 'reset-password');
    expect(token).toBeTruthy();
    // Only a hash is stored.
    const stored = await pool.query(`SELECT token_hash FROM email_tokens WHERE kind='password_reset'`);
    expect(stored.rows.map((r) => r.token_hash)).toContain(createHash('sha256').update(token).digest('hex'));
    expect(stored.rows.map((r) => r.token_hash)).not.toContain(token);

    expect((await anon.req('POST', '/auth/password/reset', { token, password: 'short' })).status).toBe(400);
    await anon.ok('POST', '/auth/password/reset', { token, password: 'resetpassword1' });
    expect((await anon.req('POST', '/auth/password/reset', { token, password: 'again12345' })).status).toBe(400);
    expect((await a.req('GET', '/me')).status).toBe(401);
    await login('reset@a.test', 'resetpassword1');

    // A newer request invalidates older links; expired links don't work.
    await anon.ok('POST', '/auth/password/forgot', { email: 'reset@a.test' });
    const t1 = tokenIn(lastMailTo('reset@a.test')!.text, 'reset-password');
    await anon.ok('POST', '/auth/password/forgot', { email: 'reset@a.test' });
    const t2 = tokenIn(lastMailTo('reset@a.test')!.text, 'reset-password');
    expect((await anon.req('POST', '/auth/password/reset', { token: t1, password: 'x'.repeat(10) })).status).toBe(400);
    await pool.query(`UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE kind='password_reset' AND used_at IS NULL`);
    expect((await anon.req('POST', '/auth/password/reset', { token: t2, password: 'x'.repeat(10) })).status).toBe(400);
  });

  it('rate-limits reset requests and sign-in attempts', async () => {
    const anon = new Client(app);
    for (let i = 0; i < 3; i++) await anon.ok('POST', '/auth/password/forgot', { email: 'limit@a.test' });
    const r = await anon.req('POST', '/auth/password/forgot', { email: 'limit@a.test' });
    expect(r.status).toBe(429);
    expect(r.body.code).toBe('rate_limited');

    await signup(app, 'brute@a.test');
    for (let i = 0; i < 10; i++) expect((await anon.req('POST', '/auth/login', { email: 'brute@a.test', password: `guess${i}` })).status).toBe(401);
    expect((await anon.req('POST', '/auth/login', { email: 'brute@a.test', password: 'password123' })).status).toBe(429);
    // harden: the account itself is locked, so another IP doesn't get fresh guesses (it used to).
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'brute@a.test', password: 'password123' }, remoteAddress: '10.0.0.9' });
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe('account_locked');
  });
});

describe('email verification', () => {
  it('sends a link on sign-up, verifies, resends, and gates joining when required', async () => {
    const owner = await signup(app, 'owner@ver.test');
    await owner.ok('POST', '/auth/email/verify', { token: tokenIn(lastMailTo('owner@ver.test')!.text, 'verify-email') });
    expect((await owner.ok('GET', '/auth/account')).security.emailVerified).toBe(true);

    const w = await workspaceWith(app, owner);
    await owner.ok('PATCH', `/w/${w}`, { settings: { requireVerifiedEmail: true } });
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member' });

    const joiner = await signup(app, 'joiner@ver.test');
    const first = tokenIn(lastMailTo('joiner@ver.test')!.text, 'verify-email');
    expect((await joiner.ok('GET', '/auth/account')).security.emailVerified).toBe(false);
    const denied = await joiner.req('POST', `/invites/${invite.token}/accept`);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('email_unverified');

    await joiner.ok('POST', '/auth/email/verify/send');
    const second = tokenIn(lastMailTo('joiner@ver.test')!.text, 'verify-email');
    expect(second).not.toBe(first);
    await new Client(app).ok('POST', '/auth/email/verify', { token: second });
    expect((await new Client(app).req('POST', '/auth/email/verify', { token: second })).status).toBe(400);
    await joiner.ok('POST', `/invites/${invite.token}/accept`);

    const { entries } = await owner.ok('GET', `/w/${w}/audit-log`);
    expect(entries.some((e: any) => e.action === 'security.policy_changed' && e.metadata.settings.requireVerifiedEmail === true)).toBe(true);
  });

  it('changing email needs the password and only applies once the new address is confirmed', async () => {
    const a = await signup(app, 'old@chg.test');
    await signup(app, 'taken@chg.test');
    expect((await a.req('POST', '/auth/email/change', { email: 'new@chg.test', password: 'wrong' })).status).toBe(403);
    expect((await a.req('POST', '/auth/email/change', { email: 'taken@chg.test', password: 'password123' })).status).toBe(409);
    await a.ok('POST', '/auth/email/change', { email: 'new@chg.test', password: 'password123' });
    let sec = (await a.ok('GET', '/auth/account')).security;
    expect(sec.email).toBe('old@chg.test');
    expect(sec.pendingEmail).toBe('new@chg.test');
    const mail = lastMailTo('new@chg.test')!;
    expect(mail.subject).toMatch(/new email/);
    expect((await new Client(app).ok('POST', '/auth/email/verify', { token: tokenIn(mail.text, 'verify-email') })).email).toBe('new@chg.test');
    sec = (await a.ok('GET', '/auth/account')).security;
    expect(sec).toMatchObject({ email: 'new@chg.test', emailVerified: true, pendingEmail: null });
    expect(lastMailTo('old@chg.test')?.subject).toMatch(/email address was changed/);
    await login('new@chg.test');
  });
});

describe('two-factor authentication', () => {
  it('enables with a QR secret, makes sign-in two-step, accepts recovery codes once, and disables', async () => {
    const owner = await signup(app, 'tfa@a.test');
    const w = await workspaceWith(app, owner);
    expect((await owner.req('POST', '/auth/2fa/enable', { code: '123456' })).status).toBe(400); // no setup yet
    const { secret, recoveryCodes } = await enable2fa(owner);
    expect((await owner.ok('GET', '/auth/account')).security).toMatchObject({ twoFactorEnabled: true, recoveryCodesLeft: 10 });
    const stored = await pool.query(`SELECT totp_secret FROM users WHERE id=$1`, [owner.userId]);
    expect(stored.rows[0].totp_secret).not.toContain(secret); // encrypted at rest

    // Password alone no longer signs in.
    const anon = new Client(app);
    const step1 = await anon.ok('POST', '/auth/login', { email: 'tfa@a.test', password: 'password123' });
    expect(step1).toMatchObject({ twoFactorRequired: true });
    expect(step1.token).toBeUndefined();
    expect((await anon.req('POST', '/auth/2fa/verify', { pendingToken: step1.pendingToken, code: '000000' })).status).toBe(401);
    expect((await anon.req('POST', '/auth/2fa/verify', { pendingToken: 'garbage', code: totp(secret) })).status).toBe(401);
    // The code used to enable is not accepted again (replay); the next one is.
    expect((await anon.req('POST', '/auth/2fa/verify', { pendingToken: step1.pendingToken, code: totp(secret) })).status).toBe(401);
    const ok = await anon.ok('POST', '/auth/2fa/verify', { pendingToken: step1.pendingToken, code: totp(secret, Date.now() + 30_000) });
    expect(ok.token).toBeTruthy();

    // Recovery codes work once.
    const step2 = await anon.ok('POST', '/auth/login', { email: 'tfa@a.test', password: 'password123' });
    await anon.ok('POST', '/auth/2fa/verify', { pendingToken: step2.pendingToken, code: recoveryCodes[0].toUpperCase() });
    const step3 = await anon.ok('POST', '/auth/login', { email: 'tfa@a.test', password: 'password123' });
    expect((await anon.req('POST', '/auth/2fa/verify', { pendingToken: step3.pendingToken, code: recoveryCodes[0] })).status).toBe(401);
    expect((await owner.ok('GET', '/auth/account')).security.recoveryCodesLeft).toBe(9);

    // Disable needs password + code.
    expect((await owner.req('POST', '/auth/2fa/disable', { password: 'wrong', code: recoveryCodes[1] })).status).toBe(403);
    expect((await owner.req('POST', '/auth/2fa/disable', { password: 'password123', code: '111111' })).status).toBe(403);
    await owner.ok('POST', '/auth/2fa/disable', { password: 'password123', code: recoveryCodes[1] });
    expect((await owner.ok('GET', '/auth/account')).security.twoFactorEnabled).toBe(false);
    await login('tfa@a.test');

    const { entries } = await owner.ok('GET', `/w/${w}/audit-log`);
    const actions = entries.map((e: any) => e.action);
    expect(actions).toContain('security.2fa_enabled');
    expect(actions).toContain('security.2fa_disabled');
  });

  it('rate-limits 2FA codes', async () => {
    const a = await signup(app, 'tfalimit@a.test');
    await enable2fa(a);
    const anon = new Client(app);
    const { pendingToken } = await anon.ok('POST', '/auth/login', { email: 'tfalimit@a.test', password: 'password123' });
    for (let i = 0; i < 10; i++) expect((await anon.req('POST', '/auth/2fa/verify', { pendingToken, code: '000000' })).status).toBe(401);
    expect((await anon.req('POST', '/auth/2fa/verify', { pendingToken, code: '000000' })).status).toBe(429);
  });

  it('require2fa: admins need 2FA themselves; members without it are sent to set it up', async () => {
    const owner = await signup(app, 'own@req.test');
    const m = await signup(app, 'mem@req.test');
    const w = await workspaceWith(app, owner, [m]);
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { require2fa: true } })).status).toBe(400);
    await enable2fa(owner);
    await owner.ok('PATCH', `/w/${w}`, { settings: { require2fa: true } });

    const blocked = await m.req('GET', `/w/${w}/channels`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('two_factor_setup_required');
    expect((await m.ok('GET', `/workspaces/${w}/access`)).problem.code).toBe('two_factor_setup_required');
    expect((await owner.ok('GET', `/workspaces/${w}/access`)).problem).toBeNull();
    // The workspace's realtime is gated too.
    const s = await sock(m.token);
    expect(await new Promise((r) => s.emit('workspace.subscribe', { workspaceId: w }, (x: any) => r(x.ok)))).toBe(false);

    const overview = (await owner.ok('GET', `/w/${w}/security`)).overview;
    expect(overview).toMatchObject({ members: 2, twoFactorEnabled: 1 });
    expect(overview.withoutTwoFactor).toEqual([m.userId]);
    expect((await m.req('GET', `/w/${w}/security`)).status).toBe(403);

    await enable2fa(m);
    expect((await m.req('GET', `/w/${w}/channels`)).status).toBe(200);
    // Outsiders still get 404 for the access check.
    const eve = await signup(app, 'eve@req.test');
    expect((await eve.req('GET', `/workspaces/${w}/access`)).status).toBe(404);
  });
});

describe('invite emails', () => {
  it('emails the invite link with the workspace and inviter names', async () => {
    const owner = await signup(app, 'inviter@inv.test', 'Ada <Admin>');
    const w = await workspaceWith(app, owner);
    const { url: link } = await owner.ok('POST', `/w/${w}/invites`, { email: 'friend@inv.test' });
    const mail = lastMailTo('friend@inv.test')!;
    expect(mail.subject).toBe('Ada <Admin> invited you to Acme on Huddle');
    expect(mail.text).toContain(link);
    expect(mail.html).toContain('Ada &lt;Admin&gt;');
    expect(mail.html).not.toContain('Ada <Admin>');
    const before = mailbox.length;
    await owner.ok('POST', `/w/${w}/invites`, {});
    expect(mailbox.length).toBe(before);
  });
});

describe('Google sign-in', () => {
  let mock: Server;
  let lastVerifier = '';
  let claims: Record<string, unknown> = {};
  const saved = { ...config.google };

  beforeAll(async () => {
    mock = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const p = new URLSearchParams(body);
        lastVerifier = p.get('code_verifier') ?? '';
        if (p.get('code') !== 'good-code' || p.get('client_secret') !== 'test-secret' || p.get('grant_type') !== 'authorization_code') {
          res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const idToken = `${enc({ alg: 'RS256' })}.${enc({ iss: 'https://accounts.google.com', aud: 'test-client', exp: Math.floor(Date.now() / 1000) + 300, ...claims })}.sig`;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'x', id_token: idToken }));
      });
    });
    await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
    Object.assign(config.google, {
      clientId: 'test-client',
      clientSecret: 'test-secret',
      authUrl: 'https://accounts.example.test/auth',
      tokenUrl: `http://127.0.0.1:${(mock.address() as any).port}/token`,
    });
  });
  afterAll(async () => {
    Object.assign(config.google, saved);
    await new Promise((r) => mock.close(r));
  });

  async function googleSignIn(params = 'platform=web&next=/w/x', code = 'good-code') {
    const start = await app.inject({ url: `/api/auth/google/start?${params}` });
    expect(start.statusCode).toBe(302);
    const auth = new URL(start.headers.location as string);
    expect(auth.origin).toBe('https://accounts.example.test');
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    const cb = await app.inject({ url: `/api/auth/google/callback?code=${code}&state=${auth.searchParams.get('state')}` });
    expect(cb.statusCode).toBe(302);
    // PKCE: the verifier sent to the token endpoint matches the challenge from the start.
    if (code === 'good-code')
      expect(createHash('sha256').update(lastVerifier).digest('base64url')).toBe(auth.searchParams.get('code_challenge'));
    return new URL(cb.headers.location as string);
  }

  it('advertises the provider only when configured', async () => {
    expect((await new Client(app).ok('GET', '/auth/providers')).google).toBe(true);
    const id = config.google.clientId;
    config.google.clientId = '';
    expect((await new Client(app).ok('GET', '/auth/providers')).google).toBe(false);
    expect((await app.inject({ url: '/api/auth/google/start' })).statusCode).toBe(404);
    config.google.clientId = id;
  });

  it('creates an account, then links by verified email; the code is single-use', async () => {
    claims = { sub: 'g-new', email: 'New.Person@g.test', email_verified: true, name: 'New Person' };
    const back = await googleSignIn();
    expect(back.pathname).toBe('/auth/google');
    expect(back.searchParams.get('next')).toBe('/w/x');
    const code = back.searchParams.get('code')!;
    const anon = new Client(app);
    const r = await anon.ok('POST', '/auth/exchange', { code });
    expect(r.user).toMatchObject({ email: 'new.person@g.test', displayName: 'New Person' });
    expect((await anon.req('POST', '/auth/exchange', { code })).status).toBe(401);
    anon.token = r.token;
    expect((await anon.ok('GET', '/auth/account')).security).toMatchObject({ emailVerified: true, googleLinked: true, hasPassword: false });
    expect((await anon.ok('GET', '/auth/sessions')).sessions[0].method).toBe('google');

    // Existing *unverified* password account with the same email: linked, and its password dropped.
    const squatter = await signup(app, 'linked@g.test');
    claims = { sub: 'g-linked', email: 'linked@g.test', email_verified: true };
    const r2 = await new Client(app).ok('POST', '/auth/exchange', { code: (await googleSignIn()).searchParams.get('code') });
    expect(r2.user.id).toBe(squatter.userId);
    expect((await squatter.req('GET', '/me')).status).toBe(401);
    expect((await new Client(app).req('POST', '/auth/login', { email: 'linked@g.test', password: 'password123' })).status).toBe(401);
  });

  it('refuses unverified Google emails, bad codes, bad states and foreign app redirects', async () => {
    claims = { sub: 'g-unv', email: 'unv@g.test', email_verified: false };
    expect((await googleSignIn()).searchParams.get('error')).toMatch(/isn’t verified/);
    claims = { sub: 'g-x', email: 'x@g.test', email_verified: true };
    expect((await googleSignIn('platform=web', 'bad-code')).searchParams.get('error')).toMatch(/failed/);
    const cb = await app.inject({ url: `/api/auth/google/callback?code=good-code&state=forged` });
    expect(new URL(cb.headers.location as string).searchParams.get('error')).toMatch(/expired/);
    expect((await app.inject({ url: '/api/auth/google/start?platform=mobile&redirect=https://evil.test/' })).statusCode).toBe(400);
    // Off-site "next" is dropped.
    expect((await googleSignIn('platform=web&next=//evil.test')).searchParams.get('next')).toBeNull();
    // Mobile goes back to the app's deep link.
    const m = await googleSignIn('platform=mobile&redirect=huddle://auth');
    expect(m.protocol).toBe('huddle:');
    expect(m.searchParams.get('code')).toBeTruthy();
  });

  it('enforces allowed sign-in methods per workspace, and 2FA after Google', async () => {
    const owner = await signup(app, 'boss@meth.test');
    const pwMember = await signup(app, 'pw@meth.test');
    const w = await workspaceWith(app, owner, [pwMember]);
    // The owner signed in with a password, so they can't remove it.
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { allowedSignInMethods: ['google'] } })).status).toBe(400);
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { allowedSignInMethods: [] } })).status).toBe(400);

    claims = { sub: 'g-boss', email: 'boss@meth.test', email_verified: true };
    await pool.query(`UPDATE users SET email_verified_at=now() WHERE email='boss@meth.test'`);
    const g = await new Client(app).ok('POST', '/auth/exchange', { code: (await googleSignIn()).searchParams.get('code') });
    const ownerG = new Client(app);
    ownerG.token = g.token;
    await ownerG.ok('PATCH', `/w/${w}`, { settings: { allowedSignInMethods: ['google'] } });

    const r = await pwMember.req('GET', `/w/${w}/channels`);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('sign_in_method_required');
    expect((await pwMember.ok('GET', `/workspaces/${w}/access`)).problem.methods).toEqual(['google']);
    expect((await owner.req('GET', `/w/${w}/channels`)).status).toBe(403); // the owner's password session too
    expect((await ownerG.req('GET', `/w/${w}/channels`)).status).toBe(200);

    // With 2FA on, Google sign-in also asks for a code.
    const { secret } = await enable2fa(ownerG);
    const step = await new Client(app).ok('POST', '/auth/exchange', { code: (await googleSignIn()).searchParams.get('code') });
    expect(step.twoFactorRequired).toBe(true);
    const done = await new Client(app).ok('POST', '/auth/2fa/verify', { pendingToken: step.pendingToken, code: totp(secret, Date.now() + 30_000) });
    const c = new Client(app);
    c.token = done.token;
    expect((await c.req('GET', `/w/${w}/channels`)).status).toBe(200);
  });
});
