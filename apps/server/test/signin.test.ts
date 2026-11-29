import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createServer, type Server } from 'node:http';
import { generateKeyPairSync, createHash, type KeyObject } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { io as connect, type Socket } from 'socket.io-client';
import { pool, q } from '../src/db';
import { config } from '../src/config';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { resetRateLimits } from '../src/lib/ratelimit';
import { reloadRuntimeConfig, saveSecrets, saveSettings } from '../src/lib/runtimeConfig';
import { resetAppleCaches } from '../src/lib/apple';
import { totp } from '../src/lib/totp';
import { Client, mailbox, setup, signup, workspaceWith } from './helpers';

/**
 * signin: Sign in with Apple (web + native), passwordless email sign-in, linking/unlinking,
 * platform sign-in method policy. Apple's token endpoint and JWKS are a local mock; identity
 * tokens are signed with a locally generated EC P-256 key.
 */

let app: FastifyInstance;
let url = '';
const sockets: Socket[] = [];

// Apple's signing key (JWKS) and an impostor key with the same kid.
const appleKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const evilKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
// The developer's .p8 key, used for the client secret.
const p8 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const p8Pem = p8.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const SERVICES_ID = 'test.huddle.web';
const BUNDLE_ID = 'test.huddle.app';
const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';

let mock: Server;
let mockIdToken = '';
let lastTokenRequest: URLSearchParams | null = null;
let clientSecretOk = false;
let keysFetches = 0;
const savedApple = { ...config.apple };
const savedGoogle = { ...config.google };

function signAppleToken(claims: Record<string, unknown>, o: { key?: KeyObject; aud?: string; iss?: string; expIn?: number } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    { iss: o.iss ?? 'https://appleid.apple.com', aud: o.aud ?? SERVICES_ID, iat: now, exp: now + (o.expIn ?? 600), email_verified: 'true', ...claims },
    o.key ?? appleKey.privateKey,
    { algorithm: 'ES256', keyid: 'apple-kid', noTimestamp: true },
  );
}

beforeAll(async () => {
  app = await setup();
  await q(`DELETE FROM email_signin_tokens`); // not tied to users, so not cleared by setup()
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
  mock = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/keys') {
        keysFetches++;
        const jwk = appleKey.publicKey.export({ format: 'jwk' });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [{ ...jwk, kid: 'apple-kid', alg: 'ES256', use: 'sig' }] }));
        return;
      }
      const p = new URLSearchParams(body);
      if (req.url === '/google-token') {
        const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const idToken = `${enc({ alg: 'RS256' })}.${enc({ iss: 'https://accounts.google.com', aud: 'g-client', exp: Math.floor(Date.now() / 1000) + 300, sub: 'google-linked', email: 'someone@gmail.test', email_verified: true })}.sig`;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id_token: idToken }));
        return;
      }
      lastTokenRequest = p;
      // The client secret must be an ES256 JWT signed with the .p8 key, per Apple's rules.
      try {
        const c = jwt.verify(p.get('client_secret') ?? '', p8.publicKey, { algorithms: ['ES256'], audience: 'https://appleid.apple.com', issuer: TEAM_ID }) as any;
        const header = jwt.decode(p.get('client_secret') ?? '', { complete: true })!.header;
        clientSecretOk = c.sub === SERVICES_ID && header.kid === KEY_ID;
      } catch {
        clientSecretOk = false;
      }
      if (!clientSecretOk || p.get('code') !== 'good-code' || p.get('grant_type') !== 'authorization_code' || p.get('client_id') !== SERVICES_ID) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'x', id_token: mockIdToken }));
    });
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(mock.address() as any).port}`;
  Object.assign(config.apple, {
    servicesId: SERVICES_ID,
    teamId: TEAM_ID,
    keyId: KEY_ID,
    privateKey: p8Pem,
    bundleIds: BUNDLE_ID,
    authUrl: 'https://appleid.example.test/auth/authorize',
    tokenUrl: `${base}/token`,
    keysUrl: `${base}/keys`,
  });
  Object.assign(config.google, { clientId: 'g-client', clientSecret: 'g-secret', authUrl: 'https://accounts.example.test/auth', tokenUrl: `${base}/google-token` });
  resetAppleCaches();
});
afterAll(async () => {
  Object.assign(config.apple, savedApple);
  Object.assign(config.google, savedGoogle);
  sockets.forEach((s) => s.close());
  closeRealtime();
  await new Promise((r) => mock.close(r));
  await app.close();
  await pool.end();
});
beforeEach(() => resetRateLimits());
afterEach(async () => {
  // Policies live in the database; every test starts from the defaults.
  await saveSettings({ policies: null }, null);
});

const lastMailTo = (to: string) => [...mailbox].reverse().find((m) => m.to === to);
const codeIn = (text: string) => /Your sign-in code: (\d{6})/.exec(text)?.[1] ?? '';
const linkTokenIn = (text: string) => /\/auth\/email\?token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';

async function admin() {
  const c = await signup(app, `root${Math.random().toString(36).slice(2, 8)}@platform.test`);
  await q(`UPDATE users SET is_platform_admin=true, email_verified_at=now() WHERE id=$1`, [c.userId]);
  return c;
}
const setPolicies = (p: Record<string, unknown>) => saveSettings({ policies: p as any }, null);

/** Run the Apple web flow up to our callback; returns where the callback sent the browser. */
async function appleWeb(o: { claims?: Record<string, unknown>; user?: unknown; params?: string; tokenOpts?: Parameters<typeof signAppleToken>[1]; nonce?: string; token?: Client } = {}) {
  let auth: URL;
  if (o.token) {
    const r = await o.token.ok('POST', '/auth/apple/link', { platform: 'web', password: 'password123' });
    auth = new URL(r.url);
  } else {
    const start = await app.inject({ url: `/api/auth/apple/start?${o.params ?? 'platform=web&next=/w/x'}` });
    expect(start.statusCode).toBe(302);
    auth = new URL(start.headers.location as string);
  }
  const nonce = auth.searchParams.get('nonce')!;
  mockIdToken = signAppleToken({ sub: 'apple-sub-1', email: 'ann@x.test', nonce: o.nonce ?? nonce, ...o.claims }, o.tokenOpts);
  const form = new URLSearchParams({ state: auth.searchParams.get('state')!, code: 'good-code' });
  if (o.user) form.set('user', JSON.stringify(o.user));
  const cb = await app.inject({ method: 'POST', url: '/api/auth/apple/callback', payload: form.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  expect(cb.statusCode).toBe(303);
  return { back: new URL(cb.headers.location as string), auth };
}

async function exchange(back: URL) {
  const c = new Client(app);
  const r = await c.ok('POST', '/auth/exchange', { code: back.searchParams.get('code') });
  c.token = r.token;
  c.userId = r.user?.id;
  return { c, r };
}

describe('Sign in with Apple (web)', () => {
  it('is offered only when configured and enabled; the authorize request is right', async () => {
    expect(await new Client(app).ok('GET', '/auth/providers')).toMatchObject({ apple: true, appleNative: true, emailLink: true, password: true });
    const { auth } = await appleWeb({ claims: { sub: 'apple-first', email: 'first@x.test' } });
    expect(auth.origin + auth.pathname).toBe('https://appleid.example.test/auth/authorize');
    expect(Object.fromEntries(auth.searchParams)).toMatchObject({
      client_id: SERVICES_ID,
      response_type: 'code',
      response_mode: 'form_post',
      scope: 'name email',
      redirect_uri: `${config.apiPublicUrl}/api/auth/apple/callback`,
    });
    expect(auth.searchParams.get('state')).toBeTruthy();
    expect(auth.searchParams.get('nonce')).toBeTruthy();
    const id = config.apple.servicesId;
    config.apple.servicesId = '';
    try {
      expect((await new Client(app).ok('GET', '/auth/providers')).apple).toBe(false);
      expect((await app.inject({ url: '/api/auth/apple/start' })).statusCode).toBe(404);
    } finally {
      config.apple.servicesId = id;
    }
  });

  it('creates the account on first sign-in with the name Apple sends once; later sign-ins find it by Apple id', async () => {
    const { back } = await appleWeb({ user: { name: { firstName: 'Ann', lastName: 'Apple' }, email: 'ann@x.test' } });
    expect(back.pathname).toBe('/auth/apple');
    expect(back.searchParams.get('next')).toBe('/w/x');
    expect(clientSecretOk).toBe(true);
    expect(lastTokenRequest?.get('redirect_uri')).toBe(`${config.apiPublicUrl}/api/auth/apple/callback`);
    const { c, r } = await exchange(back);
    expect(r.user).toMatchObject({ displayName: 'Ann Apple', email: 'ann@x.test' });
    expect((await c.ok('GET', '/auth/account')).security).toMatchObject({ appleLinked: true, hasPassword: false, emailVerified: true, applePrivateEmail: false });
    expect((await c.ok('GET', '/auth/sessions')).sessions[0].method).toBe('apple');
    // Second time: no user JSON, email changed at Apple's side — still the same account, name kept.
    const again = await exchange((await appleWeb({ claims: { email: 'ann.new@x.test' } })).back);
    expect(again.r.user).toMatchObject({ id: r.user.id, displayName: 'Ann Apple' });
    // The state is single use.
    const { auth } = await appleWeb();
    const replay = await app.inject({
      method: 'POST',
      url: '/api/auth/apple/callback',
      payload: new URLSearchParams({ state: auth.searchParams.get('state')!, code: 'good-code' }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(new URL(replay.headers.location as string).searchParams.get('error')).toMatch(/expired/);
  });

  it('rejects identity tokens with a bad signature, issuer, audience, expiry or nonce', async () => {
    const cases: Parameters<typeof appleWeb>[0][] = [
      { tokenOpts: { key: evilKey.privateKey } },
      { tokenOpts: { iss: 'https://evil.example' } },
      { tokenOpts: { aud: 'someone.else' } },
      { tokenOpts: { expIn: -3600 } },
      { nonce: 'not-the-nonce' },
    ];
    for (const c of cases) {
      const { back } = await appleWeb({ ...c, claims: { sub: 'apple-bad', email: 'bad@x.test' } });
      expect(back.searchParams.get('error')).toMatch(/Apple sign-in failed/);
      expect(back.searchParams.get('code')).toBeNull();
    }
    expect((await q(`SELECT 1 FROM users WHERE email='bad@x.test'`)).length).toBe(0);
    // Cancelling on Apple's page.
    const start = await app.inject({ url: '/api/auth/apple/start?platform=web' });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const cb = await app.inject({
      method: 'POST',
      url: '/api/auth/apple/callback',
      payload: `state=${state}&error=user_cancelled_authorize`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(new URL(cb.headers.location as string).searchParams.get('error')).toMatch(/cancelled/);
  });

  it('links to an existing account by verified email; refuses unverified emails; handles private relay addresses', async () => {
    const ada = await signup(app, 'ada.apple@x.test', 'Ada');
    await q(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [ada.userId]);
    const { r } = await exchange((await appleWeb({ claims: { sub: 'apple-ada', email: 'ada.apple@x.test' } })).back);
    expect(r.user.id).toBe(ada.userId);
    expect((await ada.ok('GET', '/auth/account')).security).toMatchObject({ appleLinked: true, hasPassword: true });

    const unverified = await appleWeb({ claims: { sub: 'apple-unv', email: 'unv@x.test', email_verified: 'false' } });
    expect(unverified.back.searchParams.get('error')).toMatch(/isn’t verified/);

    const relay = await exchange((await appleWeb({ claims: { sub: 'apple-relay', email: 'abc123@privaterelay.appleid.com', is_private_email: 'true' } })).back);
    expect(relay.r.user.email).toBe('abc123@privaterelay.appleid.com');
    const sec = (await relay.c.ok('GET', '/auth/account')).security;
    expect(sec).toMatchObject({ appleLinked: true, applePrivateEmail: true });
  });

  it('respects the sign-up policy and invites, platform method policy, and 2FA', async () => {
    const root = await admin();
    const owner = await signup(app, 'owner.apple@x.test');
    const w = await workspaceWith(app, owner);
    await root.ok('PATCH', '/platform/policies', { openSignup: false });
    const closed = await appleWeb({ claims: { sub: 'apple-closed', email: 'closed@x.test' } });
    expect(closed.back.searchParams.get('error')).toMatch(/invitation only/);
    expect((await q(`SELECT 1 FROM users WHERE email='closed@x.test'`)).length).toBe(0);
    // With an invite link the account can be created.
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, {});
    const invited = await appleWeb({ claims: { sub: 'apple-closed', email: 'closed@x.test' }, params: `platform=web&invite=${invite.token}` });
    expect(invited.back.searchParams.get('code')).toBeTruthy();

    // Platform turns Apple off: hidden and refused everywhere.
    await root.ok('PATCH', '/platform/policies', { openSignup: true, signInMethods: ['password', 'email_link', 'google'] });
    expect((await new Client(app).ok('GET', '/auth/providers')).apple).toBe(false);
    expect((await app.inject({ url: '/api/auth/apple/start' })).statusCode).toBe(404);
    expect((await new Client(app).req('POST', '/auth/exchange', { code: invited.back.searchParams.get('code') })).status).toBe(403);
    await root.ok('PATCH', '/platform/policies', { signInMethods: ['password', 'email_link', 'google', 'apple'] });

    // 2FA applies after Apple too.
    const { c } = await exchange((await appleWeb({ claims: { sub: 'apple-2fa', email: 'tfa.apple@x.test' } })).back);
    const s = await c.ok('POST', '/auth/2fa/setup');
    await c.ok('POST', '/auth/2fa/enable', { code: totp(s.secret) });
    const step = (await exchange((await appleWeb({ claims: { sub: 'apple-2fa', email: 'tfa.apple@x.test' } })).back)).r;
    expect(step.twoFactorRequired).toBe(true);
    await q(`UPDATE users SET totp_last_step=0 WHERE id=$1`, [c.userId]);
    const done = await new Client(app).ok('POST', '/auth/2fa/verify', { pendingToken: step.pendingToken, code: totp(s.secret, Date.now() + 30_000) });
    expect(done.token).toBeTruthy();
  });
});

describe('Sign in with Apple (native iOS)', () => {
  const nonce = async () => (await new Client(app).ok('POST', '/auth/apple/nonce')).nonce as string;

  it('accepts identity tokens for an allowed bundle id with a fresh server nonce, once', async () => {
    const n = await nonce();
    const identityToken = signAppleToken({ sub: 'apple-native', email: 'native@x.test', nonce: n }, { aud: BUNDLE_ID });
    const r = await new Client(app).ok('POST', '/auth/apple/native', { identityToken, nonce: n, fullName: { givenName: 'Nat', familyName: 'Ive' }, device: 'iPhone' });
    expect(r.user).toMatchObject({ email: 'native@x.test', displayName: 'Nat Ive' });
    expect(r.newAccount).toBe(true);
    // Replaying the same token + nonce fails.
    expect((await new Client(app).req('POST', '/auth/apple/native', { identityToken, nonce: n })).status).toBe(401);
    // The SHA-256 form of the nonce is accepted too.
    const n2 = await nonce();
    const hashed = createHash('sha256').update(n2).digest('hex');
    const r2 = await new Client(app).ok('POST', '/auth/apple/native', { identityToken: signAppleToken({ sub: 'apple-native', email: 'native@x.test', nonce: hashed }, { aud: BUNDLE_ID }), nonce: n2 });
    expect(r2.user.id).toBe(r.user.id);
    expect(r2.newAccount).toBeUndefined();
  });

  it('checks the audience against the allowed bundle ids, and the nonce', async () => {
    const n = await nonce();
    // A web (Services ID) token is not accepted by the native endpoint.
    expect((await new Client(app).req('POST', '/auth/apple/native', { identityToken: signAppleToken({ sub: 's', email: 'n2@x.test', nonce: n }), nonce: n })).status).toBe(401);
    const n3 = await nonce();
    expect((await new Client(app).req('POST', '/auth/apple/native', { identityToken: signAppleToken({ sub: 's', email: 'n2@x.test', nonce: 'other' }, { aud: BUNDLE_ID }), nonce: n3 })).status).toBe(401);
    // A nonce the server never issued.
    const fake = 'f'.repeat(32);
    expect((await new Client(app).req('POST', '/auth/apple/native', { identityToken: signAppleToken({ sub: 's', email: 'n2@x.test', nonce: fake }, { aud: BUNDLE_ID }), nonce: fake })).status).toBe(401);
    expect((await q(`SELECT 1 FROM users WHERE email='n2@x.test'`)).length).toBe(0);
    // Unknown signing key ids refetch the JWKS at most once a minute.
    const before = keysFetches;
    const n4 = await nonce();
    const bad = jwt.sign({ sub: 's', aud: BUNDLE_ID, iss: 'https://appleid.apple.com', nonce: n4 }, appleKey.privateKey, { algorithm: 'ES256', keyid: 'unknown', expiresIn: 60 });
    expect((await new Client(app).req('POST', '/auth/apple/native', { identityToken: bad, nonce: n4 })).status).toBe(401);
    expect((await new Client(app).req('POST', '/auth/apple/native', { identityToken: bad, nonce: n4 })).status).toBe(401);
    expect(keysFetches - before).toBeLessThanOrEqual(1);
  });
});

describe('Email sign-in (link + code)', () => {
  async function request(email: string, extra: Record<string, unknown> = {}) {
    return new Client(app).req('POST', '/auth/email-link/send', { email, ...extra });
  }

  it('signs in with the emailed code or link, each once; marks the email verified', async () => {
    const u = await signup(app, 'link@x.test', 'Linda');
    expect((await request('link@x.test')).body).toEqual({ ok: true });
    const mail = lastMailTo('link@x.test')!;
    expect(mail.subject).toMatch(/sign-in code/);
    const code = codeIn(mail.text);
    expect(code).toMatch(/^\d{6}$/);
    expect(mail.html).toContain(code);
    const r = await new Client(app).ok('POST', '/auth/email-link/verify', { email: 'link@x.test', code: `${code.slice(0, 3)} ${code.slice(3)}` });
    expect(r.user.id).toBe(u.userId);
    expect(r.user.emailVerified ?? true).toBeTruthy();
    expect((await q(`SELECT email_verified_at FROM users WHERE id=$1`, [u.userId]))[0].email_verified_at).not.toBeNull();
    const c = new Client(app);
    c.token = r.token;
    expect((await c.ok('GET', '/auth/sessions')).sessions.find((s: any) => s.current).method).toBe('email_link');
    // Single use: the code and the link from the same email are spent.
    expect((await new Client(app).req('POST', '/auth/email-link/verify', { email: 'link@x.test', code })).status).toBe(401);
    expect((await new Client(app).req('POST', '/auth/email-link/verify', { token: linkTokenIn(mail.text) })).status).toBe(401);
    // A fresh link works once.
    await request('link@x.test', { next: '/w/abc' });
    const token = linkTokenIn(lastMailTo('link@x.test')!.text);
    const viaLink = await new Client(app).ok('POST', '/auth/email-link/verify', { token });
    expect(viaLink).toMatchObject({ next: '/w/abc' });
    expect((await new Client(app).req('POST', '/auth/email-link/verify', { token })).status).toBe(401);
  });

  it('expires after 15 minutes; the newest request invalidates older ones; wrong guesses burn the code', async () => {
    await signup(app, 'exp@x.test');
    await request('exp@x.test');
    const old = codeIn(lastMailTo('exp@x.test')!.text);
    await q(`UPDATE email_signin_tokens SET expires_at = now() - interval '1 minute' WHERE email='exp@x.test'`);
    expect((await new Client(app).req('POST', '/auth/email-link/verify', { email: 'exp@x.test', code: old })).status).toBe(401);

    await request('exp@x.test');
    const first = lastMailTo('exp@x.test')!.text;
    await request('exp@x.test');
    const second = lastMailTo('exp@x.test')!.text;
    expect((await new Client(app).req('POST', '/auth/email-link/verify', { token: linkTokenIn(first) })).status).toBe(401);
    if (codeIn(first) !== codeIn(second)) expect((await new Client(app).req('POST', '/auth/email-link/verify', { email: 'exp@x.test', code: codeIn(first) })).status).toBe(401);
    const good = codeIn(second);
    const wrong = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await new Client(app).req('POST', '/auth/email-link/verify', { email: 'exp@x.test', code: wrong })).status).toBe(401);
    expect((await new Client(app).req('POST', '/auth/email-link/verify', { email: 'exp@x.test', code: good })).status).toBe(401);
    expect((await new Client(app).req('POST', '/auth/email-link/verify', { token: linkTokenIn(second) })).status).toBe(401);
  });

  it('answers identically whether or not the account exists, and rate-limits per address', async () => {
    await signup(app, 'known@x.test');
    const dis = await signup(app, 'disabled.link@x.test');
    await q(`UPDATE users SET disabled_at=now() WHERE id=$1`, [dis.userId]);
    const a = await request('known@x.test');
    const b = await request('nobody@x.test');
    const c = await request('disabled.link@x.test');
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(mailbox.some((m) => m.to === 'disabled.link@x.test' && /sign-in code/.test(m.subject))).toBe(false);
    for (let i = 0; i < 4; i++) await request('nobody@x.test');
    const limited = await request('nobody@x.test');
    expect(limited.status).toBe(429);
    for (let i = 0; i < 4; i++) await request('known@x.test');
    expect(await request('known@x.test')).toEqual(limited);
  });

  it('creates new accounts (asking for a name) when sign-up is open, only with an invite when it is closed', async () => {
    await request('fresh@x.test');
    const r = await new Client(app).ok('POST', '/auth/email-link/verify', { email: 'fresh@x.test', code: codeIn(lastMailTo('fresh@x.test')!.text) });
    expect(r).toMatchObject({ newAccount: true, user: { email: 'fresh@x.test', displayName: 'fresh' } });

    const owner = await signup(app, 'owner.link@x.test');
    const w = await workspaceWith(app, owner);
    await setPolicies({ openSignup: false });
    mailbox.length = 0;
    expect((await request('closed.link@x.test')).body).toEqual({ ok: true });
    const notice = lastMailTo('closed.link@x.test')!;
    expect(notice.text).toMatch(/invitation only/);
    expect(codeIn(notice.text)).toBe('');
    expect((await q(`SELECT 1 FROM email_signin_tokens WHERE email='closed.link@x.test'`)).length).toBe(0);
    expect((await q(`SELECT 1 FROM users WHERE email='closed.link@x.test'`)).length).toBe(0);
    // An invite to the address lets the account be created.
    await owner.ok('POST', `/w/${w}/invites`, { email: 'closed.link@x.test' });
    await request('closed.link@x.test');
    const ok = await new Client(app).ok('POST', '/auth/email-link/verify', { email: 'closed.link@x.test', code: codeIn(lastMailTo('closed.link@x.test')!.text) });
    expect(ok.newAccount).toBe(true);
  });

  it('asks for the 2FA code as a second step and blocks disabled accounts', async () => {
    const u = await signup(app, 'tfa.link@x.test');
    const s = await u.ok('POST', '/auth/2fa/setup');
    await u.ok('POST', '/auth/2fa/enable', { code: totp(s.secret) });
    await request('tfa.link@x.test');
    const step = await new Client(app).ok('POST', '/auth/email-link/verify', { email: 'tfa.link@x.test', code: codeIn(lastMailTo('tfa.link@x.test')!.text) });
    expect(step).toMatchObject({ twoFactorRequired: true });
    expect(step.token).toBeUndefined();
    await q(`UPDATE users SET totp_last_step=0 WHERE id=$1`, [u.userId]);
    const done = await new Client(app).ok('POST', '/auth/2fa/verify', { pendingToken: step.pendingToken, code: totp(s.secret, Date.now() + 30_000) });
    const c = new Client(app);
    c.token = done.token;
    expect((await c.ok('GET', '/auth/sessions')).sessions.find((x: any) => x.current).method).toBe('email_link');

    const d = await signup(app, 'dis2.link@x.test');
    await request('dis2.link@x.test');
    const code = codeIn(lastMailTo('dis2.link@x.test')!.text);
    await q(`UPDATE users SET disabled_at=now() WHERE id=$1`, [d.userId]);
    const r = await new Client(app).req('POST', '/auth/email-link/verify', { email: 'dis2.link@x.test', code });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('account_disabled');
  });

  it('is refused when the platform turns it off', async () => {
    await setPolicies({ signInMethods: ['password'] });
    expect((await new Client(app).ok('GET', '/auth/providers')).emailLink).toBe(false);
    expect((await request('x@x.test')).status).toBe(403);
  });
});

describe('linking and policies', () => {
  it('links Apple to the signed-in account (password confirmed); refuses an Apple id owned by someone else', async () => {
    const me = await signup(app, 'linker@x.test');
    expect((await me.req('POST', '/auth/apple/link', { platform: 'web', password: 'wrong' })).status).toBe(403);
    const { back } = await appleWeb({ token: me, claims: { sub: 'apple-linker', email: 'whatever@privaterelay.appleid.com', is_private_email: true } });
    expect(back.searchParams.get('linked')).toBe('apple');
    expect((await me.ok('GET', '/auth/account')).security).toMatchObject({ appleLinked: true, applePrivateEmail: true, email: 'linker@x.test' });
    // Signing in with that Apple id now opens this account.
    expect((await exchange((await appleWeb({ claims: { sub: 'apple-linker', email: 'whatever@privaterelay.appleid.com' } })).back)).r.user.id).toBe(me.userId);
    const other = await signup(app, 'linker2@x.test');
    const conflict = await appleWeb({ token: other, claims: { sub: 'apple-linker', email: 'x@privaterelay.appleid.com' } });
    expect(conflict.back.searchParams.get('error')).toMatch(/already linked to another/);
  });

  it('links and unlinks Google from Account & security', async () => {
    const me = await signup(app, 'glink@x.test');
    const { url: authUrl } = await me.ok('POST', '/auth/google/link', { platform: 'web', password: 'password123', next: '/w/x' });
    const state = new URL(authUrl).searchParams.get('state');
    const cb = await app.inject({ url: `/api/auth/google/callback?code=c&state=${state}` });
    const back = new URL(cb.headers.location as string);
    expect(back.pathname).toBe('/auth/google');
    expect(back.searchParams.get('linked')).toBe('google');
    expect(back.searchParams.get('next')).toBe('/w/x');
    expect((await me.ok('GET', '/auth/account')).security).toMatchObject({ googleLinked: true, email: 'glink@x.test' });
    expect((await me.req('POST', '/auth/google/unlink', { password: 'nope' })).status).toBe(403);
    expect((await me.ok('POST', '/auth/google/unlink', { password: 'password123' })).security.googleLinked).toBe(false);
    // Signed-out callers can't start a link.
    expect((await new Client(app).req('POST', '/auth/google/link', { platform: 'web' })).status).toBe(401);
  });

  it('migration 007 widens only the old full default list', async () => {
    const owner = await signup(app, 'mig@x.test');
    const a = await workspaceWith(app, owner);
    const b = await workspaceWith(app, owner);
    await q(`UPDATE workspaces SET settings = jsonb_set(settings, '{allowedSignInMethods}', '["password","google"]') WHERE id=$1`, [a]);
    await q(`UPDATE workspaces SET settings = jsonb_set(settings, '{allowedSignInMethods}', '["password"]') WHERE id=$1`, [b]);
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync(new URL('../migrations/007_signin.sql', import.meta.url), 'utf8');
    await q(sql.slice(sql.indexOf('UPDATE workspaces')));
    const rows = await q(`SELECT id, settings->'allowedSignInMethods' AS m FROM workspaces WHERE id = ANY($1)`, [[a, b]]);
    expect(rows.find((r) => r.id === a)!.m).toEqual(['password', 'email_link', 'google', 'apple']);
    expect(rows.find((r) => r.id === b)!.m).toEqual(['password']);
  });

  it('never unlinks the last way to sign in', async () => {
    const { c } = await exchange((await appleWeb({ claims: { sub: 'apple-only', email: 'only@x.test' } })).back);
    // Email sign-in is available, so Apple can go.
    await setPolicies({ signInMethods: ['password', 'google', 'apple'] });
    const r = await c.req('POST', '/auth/apple/unlink', {});
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('last_sign_in_method');
    await c.ok('POST', '/auth/password', { newPassword: 'password123' });
    const ok = await c.ok('POST', '/auth/apple/unlink', { password: 'password123' });
    expect(ok.security).toMatchObject({ appleLinked: false, hasPassword: true });
    expect((await c.req('POST', '/auth/apple/unlink', { password: 'password123' })).status).toBe(400);
    // With email sign-in on, a provider-only account can unlink (it can still get in by email).
    await setPolicies({});
    const g = await exchange((await appleWeb({ claims: { sub: 'apple-only-2', email: 'only2@x.test' } })).back);
    expect((await g.c.ok('POST', '/auth/apple/unlink', {})).security.appleLinked).toBe(false);
  });

  it('applies workspace sign-in method rules to new session methods (HTTP and realtime)', async () => {
    const owner = await signup(app, 'pol.owner@x.test');
    const w = await workspaceWith(app, owner);
    // New workspaces allow every method.
    expect((await owner.ok('GET', `/w/${w}`)).workspace.settings.allowedSignInMethods).toEqual(['password', 'email_link', 'google', 'apple', 'sso']);
    await request2('pol.member@x.test');
    const member = new Client(app);
    const r = await member.ok('POST', '/auth/email-link/verify', { email: 'pol.member@x.test', code: codeIn(lastMailTo('pol.member@x.test')!.text) });
    member.token = r.token;
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, {});
    await member.ok('POST', `/invites/${invite.token}/accept`);
    expect((await member.req('GET', `/w/${w}/channels`)).status).toBe(200);
    await owner.ok('PATCH', `/w/${w}`, { settings: { allowedSignInMethods: ['password'] } });
    const blocked = await member.req('GET', `/w/${w}/channels`);
    expect(blocked.status).toBe(403);
    expect((await member.ok('GET', `/workspaces/${w}/access`)).problem).toMatchObject({ code: 'sign_in_method_required', methods: ['password'] });
    const s = await new Promise<Socket>((resolve, reject) => {
      const x = connect(url, { auth: { token: member.token }, transports: ['websocket'], reconnection: false });
      sockets.push(x);
      x.on('connect_error', reject);
      x.on('connect', () => resolve(x));
    });
    expect(await new Promise((res) => s.emit('workspace.subscribe', { workspaceId: w }, (x: any) => res(x.ok)))).toBe(false);
    await owner.ok('PATCH', `/w/${w}`, { settings: { allowedSignInMethods: ['password', 'email_link'] } });
    expect((await member.req('GET', `/w/${w}/channels`)).status).toBe(200);
    expect(await new Promise((res) => s.emit('workspace.subscribe', { workspaceId: w }, (x: any) => res(x.ok)))).toBe(true);
    // An admin signed in by email link can't drop email link (lock-out guard).
    await owner.ok('PATCH', `/w/${w}`, { settings: { allowedSignInMethods: ['email_link', 'apple'] } }).catch(() => {});
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { allowedSignInMethods: ['apple'] } })).status).toBe(400);
  });

  async function request2(email: string) {
    return new Client(app).ok('POST', '/auth/email-link/send', { email });
  }

  it('platform policy: a disabled method is refused, and admins can’t switch off their own', async () => {
    const root = await admin();
    expect((await root.req('PATCH', '/platform/policies', { signInMethods: ['email_link'] })).status).toBe(400);
    expect((await root.req('PATCH', '/platform/policies', { signInMethods: [] })).status).toBe(400);
    const p = await root.ok('PATCH', '/platform/policies', { signInMethods: ['password', 'apple'] });
    expect(p.signInMethods).toEqual(['password', 'apple']);
    expect(await new Client(app).ok('GET', '/auth/providers')).toMatchObject({ password: true, google: false, emailLink: false, apple: true });
    await setPolicies({ signInMethods: ['email_link'] });
    const login = await new Client(app).req('POST', '/auth/login', { email: 'pol.owner@x.test', password: 'password123' });
    expect(login.status).toBe(403);
    expect(login.body.code).toBe('sign_in_method_disabled');
    expect((await new Client(app).req('POST', '/auth/register', { email: 'np@x.test', password: 'password123', displayName: 'N' })).status).toBe(403);
  });

  it('Apple settings in the console: validated, the private key is write-only', async () => {
    const root = await admin();
    const bad = await root.req('PATCH', '/platform/integrations', { apple: { privateKey: 'not a key' } });
    expect(bad.status).toBe(400);
    expect((await root.req('PATCH', '/platform/integrations', { apple: { teamId: 'short' } })).status).toBe(400);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect((await root.req('PATCH', '/platform/integrations', { apple: { privateKey: rsa } })).status).toBe(400);
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const r = await root.ok('PATCH', '/platform/integrations', {
      apple: { servicesId: 'com.example.web', teamId: 'abcde12345', keyId: 'ZYXWV98765', privateKey: other, bundleIds: ['com.example.app', 'com.example.app'] },
    });
    expect(r.apple).toMatchObject({
      servicesId: 'com.example.web',
      servicesIdSource: 'db',
      teamId: 'ABCDE12345',
      keyId: 'ZYXWV98765',
      bundleIds: ['com.example.app'],
      privateKey: { set: true, last4: null, source: 'db' },
      returnUrl: `${config.apiPublicUrl}/api/auth/apple/callback`,
      configured: true,
    });
    const body = JSON.stringify(await root.ok('GET', '/platform/integrations'));
    expect(body).not.toContain('PRIVATE KEY');
    expect(body).not.toContain(other.split('\n')[1].slice(0, 20));
    const audit = await q(`SELECT metadata FROM platform_audit_log WHERE action='integrations.updated' ORDER BY created_at DESC LIMIT 1`);
    expect(JSON.stringify(audit[0].metadata)).not.toContain('PRIVATE');
    // Clearing falls back to the .env values.
    const cleared = await root.ok('PATCH', '/platform/integrations', { apple: { servicesId: null, teamId: null, keyId: null, privateKey: null, bundleIds: null } });
    expect(cleared.apple).toMatchObject({ servicesId: SERVICES_ID, servicesIdSource: 'env', privateKey: { source: 'env' }, bundleIds: [BUNDLE_ID] });
    await saveSecrets({ 'apple.privateKey': null }, null);
    await reloadRuntimeConfig();
  });
});
