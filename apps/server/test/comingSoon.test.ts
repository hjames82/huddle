import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool, q } from '../src/db';
import { config } from '../src/config';
import { PASS_COOKIE, makePass, readPass } from '../src/lib/siteGate';
import { Client, setup, signup } from './helpers';

// comingsoon: the server-side gate Caddy consults before serving any page.
let app: FastifyInstance;
let admin: Client;
let member: Client;

async function gate(cookie?: string) {
  const res = await app.inject({ method: 'GET', url: '/api/site-gate', headers: cookie ? { cookie } : {} });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}
async function session(c: Client) {
  return app.inject({ method: 'GET', url: '/api/platform/session', headers: { authorization: `Bearer ${c.token}` } });
}
const passFrom = (setCookie: unknown) => String(setCookie ?? '').split(';')[0];

beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  config.comingSoon = false;
  await app.close();
  await pool.end();
});
beforeEach(async () => {
  config.comingSoon = true;
  await q(`TRUNCATE users, workspaces RESTART IDENTITY CASCADE`);
  admin = await signup(app, 'admin@broken.test');
  member = await signup(app, 'member@broken.test');
  await q(`UPDATE users SET is_platform_admin=true, email_verified_at=now() WHERE id=$1`, [admin.userId]);
});

describe('coming soon gate', () => {
  it('lets everything through when it is off', async () => {
    config.comingSoon = false;
    expect((await gate()).status).toBe(204);
    expect((await session(admin)).headers['set-cookie']).toBeUndefined();
  });

  it('answers visitors with the Coming Soon page only', async () => {
    const r = await gate();
    expect(r.status).toBe(503);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toContain('Coming soon');
    expect(r.body).not.toMatch(/<script/i);
  });

  it('gives platform admins a pass from /platform, and only them', async () => {
    const s = await session(admin);
    expect(s.statusCode).toBe(200);
    expect(String(s.headers['set-cookie'])).toMatch(/HttpOnly/);
    expect((await gate(passFrom(s.headers['set-cookie']))).status).toBe(204);
    // Members get no pass: the console is a 404 for them.
    const m = await session(member);
    expect(m.statusCode).toBe(404);
    expect(m.headers['set-cookie']).toBeUndefined();
  });

  it('rejects forged, tampered, expired and revoked passes', async () => {
    expect((await gate(`${PASS_COOKIE}=${makePass(member.userId)}x`)).status).toBe(503);
    const good = makePass(admin.userId);
    const [, exp, sig] = good.split('.');
    expect((await gate(`${PASS_COOKIE}=${member.userId}.${exp}.${sig}`)).status).toBe(503); // swapped user
    expect(readPass(makePass(admin.userId, Date.now() - 31 * 86400_000))).toBeNull(); // expired
    expect((await gate(`${PASS_COOKIE}=${good}`)).status).toBe(204);
    // Removing the admin role closes the site to that pass at once.
    await q(`UPDATE users SET is_platform_admin=false WHERE id=$1`, [admin.userId]);
    expect((await gate(`${PASS_COOKIE}=${good}`)).status).toBe(503);
  });

  it('clears the pass on sign-out', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${admin.token}` } });
    expect(String(r.headers['set-cookie'])).toMatch(new RegExp(`^${PASS_COOKIE}=;.*Max-Age=0`));
  });
});
