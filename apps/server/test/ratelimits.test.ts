import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { LIMITS, resetRateLimits } from '../src/lib/ratelimit';
import { setup, signup, workspaceWith, type Client } from './helpers';

/**
 * Abuse limits on endpoints that create accounts, send email or are costly (lib/ratelimit.ts):
 * sign-up per IP, invites per person and per address (people and clients), invite-token guessing,
 * email sign-in codes, password reset, search, billing sessions and new workspaces.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});
beforeEach(() => resetRateLimits());

let n = 0;
const uniq = () => `${Date.now().toString(36)}${++n}`;

function from(ip: string, method: 'GET' | 'POST', url: string, payload?: unknown, token?: string) {
  return app.inject({ method, url: `/api${url}`, payload: payload as any, remoteAddress: ip, headers: token ? { authorization: `Bearer ${token}` } : {} });
}

/** Temporarily lower a limit (the defaults are too high to reach quickly). */
async function withMax<T>(limit: { max: number }, max: number, fn: () => Promise<T>): Promise<T> {
  const was = limit.max;
  limit.max = max;
  try {
    return await fn();
  } finally {
    limit.max = was;
  }
}

describe('rate limits', () => {
  it('sign-up: per IP, other addresses unaffected', async () => {
    await withMax(LIMITS.registerPerIp, 3, async () => {
      for (let i = 0; i < 3; i++) {
        const r = await from('10.9.0.1', 'POST', '/auth/register', { email: `reg${uniq()}@rl.test`, password: 'password123', displayName: 'R' });
        expect(r.statusCode).toBe(200);
      }
      const over = await from('10.9.0.1', 'POST', '/auth/register', { email: `reg${uniq()}@rl.test`, password: 'password123', displayName: 'R' });
      expect(over.statusCode).toBe(429);
      expect(over.json().code).toBe('rate_limited');
      expect((await from('10.9.0.2', 'POST', '/auth/register', { email: `reg${uniq()}@rl.test`, password: 'password123', displayName: 'R' })).statusCode).toBe(200);
    });
  });

  it('email sign-in codes and password reset stay limited per IP and per address', async () => {
    const email = `code${uniq()}@rl.test`;
    await signup(app, email);
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await from('10.9.1.1', 'POST', '/auth/password/forgot', { email })).statusCode;
    expect(last).toBe(429);
    let verify = 0;
    for (let i = 0; i < 40; i++) verify = (await from('10.9.1.2', 'POST', '/auth/email-link/verify', { email, code: '000000' })).statusCode;
    expect(verify).toBe(429);
  });

  it('invites: per person per workspace and per address; client invites skip an over-invited address', async () => {
    const owner = await signup(app, `own${uniq()}@rl.test`, 'Owner');
    const w = await workspaceWith(app, owner);
    const target = `target${uniq()}@rl.test`;
    for (let i = 0; i < LIMITS.invitesPerAddress.max; i++) await owner.ok('POST', `/w/${w}/invites`, { email: target });
    const again = await owner.req('POST', `/w/${w}/invites`, { email: target });
    expect(again.status).toBe(429);
    // Link-only invites (no address) still work.
    await owner.ok('POST', `/w/${w}/invites`, {});

    // Clients: the over-invited address is skipped, the others are invited.
    const { channel } = await owner.ok('POST', `/w/${w}/client-channels`, { name: `client-${uniq()}` });
    const fresh = `fresh${uniq()}@client.test`;
    const r = await owner.ok('POST', `/w/${w}/clients/invites`, { emails: [target, fresh], company: 'Globex', channelIds: [channel.id] });
    expect(r.invites.map((i: any) => i.email)).toEqual([fresh]);
    expect(r.skipped).toEqual([{ email: target, reason: expect.stringMatching(/too many times/) }]);

    // Per person: every invite request counts, people and clients alike.
    await withMax(LIMITS.invitesPerUser, 2, async () => {
      resetRateLimits();
      await owner.ok('POST', `/w/${w}/invites`, {});
      await owner.ok('POST', `/w/${w}/clients/invites`, { emails: [`c${uniq()}@client.test`], company: 'Globex', channelIds: [channel.id] });
      expect((await owner.req('POST', `/w/${w}/invites`, {})).status).toBe(429);
      expect((await owner.req('POST', `/w/${w}/clients/invites`, { emails: [`c${uniq()}@client.test`], company: 'Globex', channelIds: [channel.id] })).status).toBe(429);
      // Another admin of the same workspace has their own budget.
      const other = await signup(app, `adm${uniq()}@rl.test`, 'Admin Two');
      resetRateLimits();
      const { invite: inv2 } = await owner.ok('POST', `/w/${w}/invites`, { role: 'admin' });
      await other.ok('POST', `/invites/${inv2.token}/accept`);
      await owner.ok('POST', `/w/${w}/invites`, {});
      expect((await owner.req('POST', `/w/${w}/invites`, {})).status).toBe(429);
      expect((await other.req('POST', `/w/${w}/invites`, {})).status).toBe(200);
    });
  });

  it('guessing invite tokens is limited per IP; real invites still open', async () => {
    const owner = await signup(app, `own${uniq()}@rl.test`, 'Owner');
    const w = await workspaceWith(app, owner);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, {});
    let last = 0;
    for (let i = 0; i < LIMITS.inviteMissPerIp.max + 1; i++) last = (await from('10.9.2.1', 'GET', `/invites/nope${i}`)).statusCode;
    expect(last).toBe(429);
    expect((await from('10.9.2.2', 'GET', `/invites/nope`)).statusCode).toBe(404);
    // Opening a real invite never counts.
    for (let i = 0; i < 5; i++) expect((await from('10.9.2.3', 'GET', `/invites/${invite.token}`)).statusCode).toBe(200);
  });

  it('search, new workspaces and billing sessions are limited per person', async () => {
    const owner = await signup(app, `own${uniq()}@rl.test`, 'Owner');
    const member = await signup(app, `mem${uniq()}@rl.test`, 'Member');
    const w = await workspaceWith(app, owner, [member]);
    await withMax(LIMITS.searchPerUser, 3, async () => {
      for (let i = 0; i < 3; i++) await owner.ok('GET', `/w/${w}/search?q=hello`);
      expect((await owner.req('GET', `/w/${w}/search?q=hello`)).status).toBe(429);
      expect((await owner.req('GET', `/w/${w}/search/messages?q=hello`)).status).toBe(429);
      expect((await member.req('GET', `/w/${w}/search?q=hello`)).status).toBe(200);
    });
    await withMax(LIMITS.workspacesPerUser, 1, async () => {
      resetRateLimits();
      await owner.ok('POST', '/workspaces', { name: 'One more' });
      expect((await owner.req('POST', '/workspaces', { name: 'Too many' })).status).toBe(429);
    });
    await withMax(LIMITS.billingPerUser, 2, async () => {
      for (let i = 0; i < 2; i++) expect((await owner.req('POST', `/w/${w}/billing/portal`)).status).not.toBe(429);
      expect((await owner.req('POST', `/w/${w}/billing/portal`)).status).toBe(429);
      expect((await owner.req('POST', `/w/${w}/billing/checkout`, { plan: 'pro' })).status).toBe(429);
      // A member's attempts don't use up the owner's budget (and vice versa).
      expect((await member.req('POST', `/w/${w}/billing/checkout`, { plan: 'pro' })).status).not.toBe(429);
    });
  });
});
