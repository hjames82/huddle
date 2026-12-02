import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool, q } from '../src/db';
import { config } from '../src/config';
import { PASS_COOKIE, forwardedPath, gateDecision, makePass, readPass } from '../src/lib/siteGate';
import { reloadRuntimeConfig } from '../src/lib/runtimeConfig';
import { upsertExternalUser } from '../src/lib/signin';
import { Client, mailbox, setup, signup, workspaceWith } from './helpers';

// comingsoon: the server-side gate Caddy consults before serving a website page or file, the runtime
// switch in the platform console, the admin pass, and invite-only sign-up while the website is offline.
let app: FastifyInstance;
let admin: Client;
let member: Client;

async function gate(uri: string | null, cookie?: string) {
  const headers: Record<string, string> = {};
  if (uri !== null) headers['x-forwarded-uri'] = uri;
  if (cookie) headers.cookie = cookie;
  const res = await app.inject({ method: 'GET', url: '/api/site-gate', headers });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}
async function status(cookie?: string) {
  const res = await app.inject({ method: 'GET', url: '/api/site-gate/status', headers: cookie ? { cookie } : {} });
  return res.json() as { offline: boolean; preview: boolean };
}
async function session(c: Client) {
  return app.inject({ method: 'GET', url: '/api/platform/session', headers: { authorization: `Bearer ${c.token}` } });
}
const passFrom = (setCookie: unknown) => String(setCookie ?? '').split(';')[0];
const register = (email: string, extra: Record<string, unknown> = {}) =>
  new Client(app).req('POST', '/auth/register', { email, password: 'password123', displayName: 'New', ...extra });

beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  config.comingSoon = false;
  await q(`DELETE FROM platform_settings WHERE key='site.comingSoon'`);
  await reloadRuntimeConfig();
  await app.close();
  await pool.end();
});
beforeEach(async () => {
  config.comingSoon = false;
  await q(`DELETE FROM platform_settings WHERE key='site.comingSoon'`);
  await reloadRuntimeConfig();
  await q(`TRUNCATE users, workspaces RESTART IDENTITY CASCADE`);
  admin = await signup(app, 'admin@broken.test');
  member = await signup(app, 'member@broken.test');
  await q(`UPDATE users SET is_platform_admin=true, email_verified_at=now() WHERE id=$1`, [admin.userId]);
  config.comingSoon = true;
});

describe('gate decisions', () => {
  it('masks only the website, keeps the legal and help pages public, and lets passes through', () => {
    const d = (path: string | null, pass = false, offline = true) => gateDecision({ offline, pass, path });
    for (const p of ['/', '/pricing', '/features/huddles', '/compare', '/compare/slack', '/start', '/checkout', '/home/index.html', '/home', '/assets/home-abc.js', '/assets/home-compare-abc.js', '/help/a/b', '/nonsense']) expect(d(p)).toBe('closed');
    for (const p of ['/privacy', '/terms', '/acceptable-use', '/delete-account', '/help', '/help/huddles', '/privacy/']) expect(d(p)).toBe('public');
    expect(d(null)).toBe('closed'); // no address: fail closed
    for (const p of ['/', '/pricing', '/privacy', '/assets/home-abc.js']) {
      expect(d(p, true)).toBe('open');
      expect(d(p, false, false)).toBe('open');
    }
  });

  it('reads the forwarded address the way Caddy matches it', () => {
    expect(forwardedPath('/Privacy?x=1')).toBe('/privacy');
    expect(forwardedPath('/%70rivacy')).toBe('/privacy');
    expect(forwardedPath('//pricing')).toBe('/pricing');
    expect(forwardedPath('/%E0%A4%A')).toBeNull();
    expect(forwardedPath(undefined)).toBeNull();
    expect(gateDecision({ offline: true, pass: false, path: forwardedPath('/PRICING') })).toBe('closed');
  });
});

describe('coming soon gate', () => {
  it('lets everything through when it is off', async () => {
    config.comingSoon = false;
    for (const uri of ['/', '/pricing', '/assets/home-abc.js', null]) expect((await gate(uri)).status).toBe(204);
    expect(await status()).toEqual({ offline: false, preview: false });
  });

  it('answers visitors with the Coming Soon page for website pages and the website bundle', async () => {
    for (const uri of ['/', '/pricing', '/features', '/compare', '/compare/microsoft-teams', '/start?plan=pro', '/home/index.html', '/assets/home-abc.js', '/PRICING', null]) {
      const r = await gate(uri);
      expect(r.status, String(uri)).toBe(503);
      expect(r.headers['x-site-page']).toBeUndefined();
    }
    const r = await gate('/');
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toContain('Coming soon');
    expect(r.body).not.toMatch(/<script/i);
    // Team members find their way in.
    expect(r.body).toContain('href="/signin"');
    expect(r.body).toContain('href="/workspaces"');
  });

  it('keeps the legal and help pages public: the gate asks Caddy for public.html', async () => {
    for (const uri of ['/privacy', '/terms', '/acceptable-use', '/delete-account', '/help', '/help/huddles?q=x']) {
      const r = await gate(uri);
      expect(r.status, uri).toBe(204);
      expect(r.headers['x-site-page']).toBe('public');
    }
  });

  it('gives platform admins a pass from /platform, and only them', async () => {
    const s = await session(admin);
    expect(s.statusCode).toBe(200);
    expect(String(s.headers['set-cookie'])).toMatch(/HttpOnly/);
    const pass = passFrom(s.headers['set-cookie']);
    for (const uri of ['/', '/pricing', '/assets/home-abc.js', '/privacy']) {
      const r = await gate(uri, pass);
      expect(r.status).toBe(204);
      expect(r.headers['x-site-page']).toBeUndefined(); // the real website, legal pages included
    }
    expect(await status(pass)).toEqual({ offline: true, preview: true });
    expect(await status()).toEqual({ offline: true, preview: false });
    // Members get no pass: the console is a 404 for them.
    const m = await session(member);
    expect(m.statusCode).toBe(404);
    expect(m.headers['set-cookie']).toBeUndefined();
  });

  it('gives platform admins a pass when they sign in normally, and not members', async () => {
    const login = (email: string) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'password123' } });
    const a = await login('admin@broken.test');
    expect(a.statusCode).toBe(200);
    expect(String(a.headers['set-cookie'])).toMatch(new RegExp(`^${PASS_COOKIE}=.*HttpOnly`));
    expect((await gate('/pricing', passFrom(a.headers['set-cookie']))).status).toBe(204);
    const m = await login('member@broken.test');
    expect(m.statusCode).toBe(200);
    expect(m.headers['set-cookie']).toBeUndefined();
  });

  it('rejects forged, tampered, expired and revoked passes', async () => {
    expect((await gate('/', `${PASS_COOKIE}=${makePass(member.userId)}`)).status).toBe(503); // not an admin
    expect((await gate('/', `${PASS_COOKIE}=${makePass(admin.userId)}x`)).status).toBe(503);
    const good = makePass(admin.userId);
    const [, exp, sig] = good.split('.');
    expect((await gate('/', `${PASS_COOKIE}=${member.userId}.${exp}.${sig}`)).status).toBe(503); // swapped user
    expect(readPass(makePass(admin.userId, Date.now() - 31 * 86400_000))).toBeNull(); // expired
    expect((await gate('/', `${PASS_COOKIE}=%E0%A4%A`)).status).toBe(503); // malformed cookie
    expect((await gate('/', `${PASS_COOKIE}=${good}`)).status).toBe(204);
    // Removing the admin role closes the site to that pass at once.
    await q(`UPDATE users SET is_platform_admin=false WHERE id=$1`, [admin.userId]);
    expect((await gate('/', `${PASS_COOKIE}=${good}`)).status).toBe(503);
  });

  it('clears the pass on sign-out', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${admin.token}` } });
    expect(String(r.headers['set-cookie'])).toMatch(new RegExp(`^${PASS_COOKIE}=;.*Max-Age=0`));
  });
});

describe('website switch in the platform console', () => {
  it('turns Coming Soon on and off at runtime, over COMING_SOON, audit-logged', async () => {
    expect(await admin.ok('GET', '/platform/site')).toEqual({ offline: true, source: 'env', envDefault: true });
    const on = await app.inject({ method: 'PUT', url: '/api/platform/site', payload: { offline: false }, headers: { authorization: `Bearer ${admin.token}` } });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toEqual({ offline: false, source: 'db', envDefault: true });
    expect(String(on.headers['set-cookie'])).toContain(`${PASS_COOKIE}=`); // the admin keeps previewing it
    expect((await gate('/pricing')).status).toBe(204); // online for everyone, although COMING_SOON is on
    expect(await status()).toEqual({ offline: false, preview: false });
    expect((await register('open@x.test')).status).toBe(200); // and sign-up is open again

    // The console's choice wins either way.
    config.comingSoon = false;
    expect((await admin.ok('PUT', '/platform/site', { offline: true })).offline).toBe(true);
    expect((await gate('/pricing')).status).toBe(503);
    expect((await register('closed@x.test')).body.code).toBe('signups_closed');

    // null: back to the server's COMING_SOON.
    expect(await admin.ok('PUT', '/platform/site', { offline: null })).toEqual({ offline: false, source: 'env', envDefault: false });
    expect((await gate('/pricing')).status).toBe(204);

    const log = await admin.ok('GET', '/platform/audit?action=site.coming_soon_changed');
    expect(log.entries).toHaveLength(3);
    expect(log.entries.map((e: any) => e.metadata.to.offline).sort()).toEqual([false, false, true]);
  });

  it('is hidden from everyone but platform admins', async () => {
    expect((await member.req('GET', '/platform/site')).status).toBe(404);
    expect((await member.req('PUT', '/platform/site', { offline: false })).status).toBe(404);
    expect((await new Client(app).req('PUT', '/platform/site', { offline: false })).status).toBe(404);
    expect((await admin.req('PUT', '/platform/site', { offline: 'no' })).status).toBe(400);
  });
});

describe('sign-up while the website is offline', () => {
  it('refuses new accounts without an invite', async () => {
    const r = await register('stranger@x.test');
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'signups_closed', message: 'Broken isn’t open for sign-ups yet. Ask your team for an invite.' });
    expect((await register('stranger2@x.test', { inviteToken: 'bogus-token' })).status).toBe(403);
    expect((await q(`SELECT count(*)::int AS n FROM users`))[0].n).toBe(2);
  });

  it('lets invited people in: workspace invite links, email invites and client invites', async () => {
    config.comingSoon = false;
    const w = await workspaceWith(app, member);
    config.comingSoon = true;
    const { invite } = await member.ok('POST', `/w/${w}/invites`, {});
    expect((await register('link@x.test', { inviteToken: invite.token })).status).toBe(200);
    await member.ok('POST', `/w/${w}/invites`, { email: 'byemail@x.test' });
    expect((await register('byemail@x.test')).status).toBe(200);
    // A link meant for one address doesn't open sign-up for another.
    const { invite: forAda } = await member.ok('POST', `/w/${w}/invites`, { email: 'ada@x.test' });
    expect((await register('notada@x.test', { inviteToken: forAda.token })).status).toBe(403);
    // Client invites (a client channel).
    const { channel: proj } = await member.ok('POST', `/w/${w}/client-channels`, { name: 'acme-project', memberIds: [] });
    const r = await member.ok('POST', `/w/${w}/clients/invites`, { emails: ['client@acme.test'], company: 'Acme', channelIds: [proj.id] });
    const clientToken = r.invites[0].url.split('/invite/')[1];
    expect((await register('client@acme.test', { inviteToken: clientToken })).status).toBe(200);
    // Revoked or used invites don't count.
    await q(`UPDATE invites SET revoked_at=now()`);
    expect((await register('late@x.test', { inviteToken: invite.token })).status).toBe(403);
  });

  it('always lets the first account and PLATFORM_ADMIN_EMAILS register', async () => {
    const saved = process.env.PLATFORM_ADMIN_EMAILS;
    process.env.PLATFORM_ADMIN_EMAILS = 'boss@broken.test';
    try {
      expect((await register('boss@broken.test')).status).toBe(200);
    } finally {
      process.env.PLATFORM_ADMIN_EMAILS = saved;
    }
    await q(`TRUNCATE users, workspaces RESTART IDENTITY CASCADE`);
    expect((await register('first@x.test')).status).toBe(200); // a brand-new install
    expect((await register('second@x.test')).status).toBe(403);
  });

  it('existing people still sign in and create workspaces', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'member@broken.test', password: 'password123' } });
    expect(r.statusCode).toBe(200);
    expect((await member.req('POST', '/workspaces', { name: 'Team' })).status).toBe(200);
  });

  it('applies to Google and Apple sign-up and to email-code sign-up', async () => {
    const google = (email: string, sub: string) => upsertExternalUser({ provider: 'google', sub, email, emailVerified: true });
    await expect(google('new@gmail.test', 'g-new')).rejects.toMatchObject({ code: 'signups_closed' });
    await expect(upsertExternalUser({ provider: 'apple', sub: 'a-new', email: 'new@icloud.test', emailVerified: true })).rejects.toMatchObject({ code: 'signups_closed' });
    // Existing accounts sign in (and link) as usual.
    expect((await google('member@broken.test', 'g-member')).created).toBe(false);

    // Email code: no code for an address that can't register (the same answer, and a "no account" email).
    mailbox.length = 0;
    const r = await new Client(app).req('POST', '/auth/email-link/send', { email: 'nocode@x.test' });
    expect(r.status).toBe(200);
    expect(mailbox.at(-1)?.subject).toBe('Signing in to Broken');
    expect(mailbox.at(-1)?.text).toContain('no Broken account');
    expect((await q(`SELECT count(*)::int AS n FROM email_signin_tokens WHERE email='nocode@x.test'`))[0].n).toBe(0);
  });
});
