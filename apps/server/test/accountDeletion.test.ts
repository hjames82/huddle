import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { one, pool, q } from '../src/db';
import { config } from '../src/config';
import { setStripeFetch } from '../src/lib/billing';
import { newTotpSecret, sealSecret, totp } from '../src/lib/totp';
import { Client, mailbox, setup, signup, workspaceWith } from './helpers';

// Account deletion (App Store 5.1.1(v) / Google Play): POST /api/me/delete.

let app: FastifyInstance;
const stripeCalls: { method: string; path: string }[] = [];
const savedStripe = JSON.parse(JSON.stringify(config.stripe));

beforeAll(async () => {
  app = await setup();
  setStripeFetch((async (input: any, init: any = {}) => {
    const u = new URL(String(input));
    stripeCalls.push({ method: init.method, path: u.pathname });
    return new Response(JSON.stringify({ id: u.pathname.split('/').pop(), status: 'canceled' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);
});
afterAll(async () => {
  Object.assign(config.stripe, savedStripe);
  setStripeFetch(null);
  await app.close();
  await pool.end();
});

async function general(c: Client, wid: string) {
  const { channels } = await c.ok('GET', `/w/${wid}/channels`);
  return channels.find((x: any) => x.name === 'general');
}

const DEL = { confirm: 'DELETE' };

describe('account deletion', () => {
  it('deletes a password account after re-confirmation; messages stay as "Deleted user"', async () => {
    const owner = await signup(app, 'owner@del.test');
    const bob = await signup(app, 'bob@del.test', 'Bob');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await general(owner, w);
    const { message } = await bob.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'hello from bob' });
    await bob.ok('POST', '/notify/devices', { token: 'ExponentPushToken[bob-device]', platform: 'ios' }).catch(() => null);

    const { preview } = await bob.ok('GET', '/me/delete');
    expect(preview).toMatchObject({ email: 'bob@del.test', requires: { password: true, twoFactor: false, emailCode: false }, soleOwnerWorkspaces: [], legalHold: false, blocked: null });

    // Must type DELETE, and the password must be right.
    expect((await bob.req('POST', '/me/delete', { password: 'password123' })).status).toBe(400);
    expect((await bob.req('POST', '/me/delete', { ...DEL, password: 'nope' })).status).toBe(403);
    expect((await bob.req('POST', '/me/delete', { ...DEL })).status).toBe(403);
    // Only a real device session can do it.
    expect((await new Client(app).req('POST', '/me/delete', { ...DEL, password: 'password123' })).status).toBe(401);

    mailbox.length = 0;
    const r = await bob.ok('POST', '/me/delete', { ...DEL, password: 'password123' });
    expect(r).toEqual({ mode: 'deleted', deletedWorkspaces: [] });

    // Gone: the session stops working, the row and everything personal with it.
    expect((await bob.req('GET', '/me')).status).toBe(401);
    expect(await one(`SELECT 1 FROM users WHERE id=$1`, [bob.userId])).toBeFalsy();
    for (const t of ['sessions', 'push_devices', 'workspace_members', 'channel_members'])
      expect((await one(`SELECT count(*)::int AS n FROM ${t} WHERE user_id=$1`, [bob.userId])).n).toBe(0);
    // The message stays for the team, without an author.
    const m = await one(`SELECT user_id, body FROM messages WHERE id=$1`, [message.id]);
    expect(m).toEqual({ user_id: null, body: 'hello from bob' });
    // The email address can sign up again as a new account.
    expect((await new Client(app).req('POST', '/auth/login', { email: 'bob@del.test', password: 'password123' })).status).toBe(401);
    // Confirmation email, and audit entries.
    expect(mailbox.find((x) => x.to === 'bob@del.test' && /deleted/.test(x.subject))).toBeTruthy();
    const log = await owner.ok('GET', `/w/${w}/audit-log`);
    expect(log.entries.some((e: any) => e.action === 'account.deleted')).toBe(true);
    expect(await one(`SELECT 1 FROM platform_audit_log WHERE action='user.self_deleted' AND target_id=$1`, [bob.userId])).toBeTruthy();
  });

  it('a sole owner must hand over or delete their workspaces; a paid plan is cancelled first', async () => {
    const owner = await signup(app, 'solo@del.test', 'Solo');
    const mate = await signup(app, 'mate@del.test');
    const shared = await workspaceWith(app, owner, [mate]);
    const { workspace: mine } = await owner.ok('POST', '/workspaces', { name: 'Just me' });

    const { preview } = await owner.ok('GET', '/me/delete');
    expect(preview.soleOwnerWorkspaces.map((x: any) => [x.name, x.otherMembers])).toEqual([
      ['Acme', 1],
      ['Just me', 0],
    ]);
    const refused = await owner.req('POST', '/me/delete', { ...DEL, password: 'password123' });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('sole_owner');
    // Listing only some of them is still refused; a workspace they don't solely own can't be listed.
    expect((await owner.req('POST', '/me/delete', { ...DEL, password: 'password123', deleteWorkspaceIds: [mine.id] })).status).toBe(409);
    const otherOwner = await signup(app, 'other@del.test');
    const { workspace: theirs } = await otherOwner.ok('POST', '/workspaces', { name: 'Theirs' });
    expect((await owner.req('POST', '/me/delete', { ...DEL, password: 'password123', deleteWorkspaceIds: [mine.id, shared, theirs.id] })).status).toBe(400);

    // Hand the shared one over; delete the solo one (which has a running paid plan) with the account.
    await owner.ok('PATCH', `/w/${shared}/members/${mate.userId}`, { role: 'owner' });
    Object.assign(config.stripe, { secretKey: 'sk_test_1', apiUrl: 'https://api.stripe.test' });
    await q(
      `INSERT INTO workspace_billing (workspace_id, plan, status, stripe_customer_id, stripe_subscription_id, stripe_item_id, seats)
       VALUES ($1,'pro','active','cus_del','sub_del','si_del',1)`,
      [mine.id],
    );
    await q(`INSERT INTO workspace_billing (workspace_id, plan, status, stripe_customer_id) VALUES ($1,'pro','active','cus_shared')`, [shared]);
    stripeCalls.length = 0;
    const r = await owner.ok('POST', '/me/delete', { ...DEL, password: 'password123', deleteWorkspaceIds: [mine.id] });
    expect(r).toEqual({ mode: 'deleted', deletedWorkspaces: ['Just me'] });
    expect(stripeCalls).toContainEqual({ method: 'DELETE', path: '/v1/subscriptions/sub_del' });
    // The co-owned workspace's billing contact moves to the remaining owner.
    expect(stripeCalls).toContainEqual({ method: 'POST', path: '/v1/customers/cus_shared' });
    expect(await one(`SELECT 1 FROM workspaces WHERE id=$1`, [mine.id])).toBeFalsy();
    expect(await one(`SELECT 1 FROM workspaces WHERE id=$1`, [shared])).toBeTruthy();
    expect((await mate.ok('GET', `/w/${shared}/members`)).members.length).toBeGreaterThan(0);
  });

  it('accounts without a password confirm with an emailed code', async () => {
    const g = await signup(app, 'google-only@del.test');
    await q(`UPDATE users SET password_hash=NULL, google_sub='g-123' WHERE id=$1`, [g.userId]);
    const { preview } = await g.ok('GET', '/me/delete');
    expect(preview.requires).toEqual({ password: false, twoFactor: false, emailCode: true });

    expect((await g.req('POST', '/me/delete', { ...DEL, emailCode: '123456' })).status).toBe(403);
    mailbox.length = 0;
    expect(await g.ok('POST', '/me/delete/code')).toEqual({ ok: true, email: 'google-only@del.test' });
    const mail = mailbox.find((x) => x.to === 'google-only@del.test')!;
    const code = /(\d{6}) is your code/.exec(mail.subject)![1];
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await g.req('POST', '/me/delete', { ...DEL, emailCode: wrong })).status).toBe(403);
    expect(await g.ok('POST', '/me/delete', { ...DEL, emailCode: code })).toMatchObject({ mode: 'deleted' });
    expect(await one(`SELECT 1 FROM users WHERE google_sub='g-123'`)).toBeFalsy();

    // Password accounts don't get codes.
    const p = await signup(app, 'has-password@del.test');
    expect((await p.req('POST', '/me/delete/code')).status).toBe(400);
  });

  it('two-factor accounts also need a current code', async () => {
    const t = await signup(app, 'twofa@del.test');
    const secret = newTotpSecret();
    await q(`UPDATE users SET totp_secret=$2, totp_enabled_at=now() WHERE id=$1`, [t.userId, sealSecret(secret)]);
    expect((await t.ok('GET', '/me/delete')).preview.requires).toEqual({ password: true, twoFactor: true, emailCode: false });
    expect((await t.req('POST', '/me/delete', { ...DEL, password: 'password123' })).status).toBe(403);
    expect((await t.req('POST', '/me/delete', { ...DEL, password: 'password123', code: '000000' === totp(secret) ? '111111' : '000000' })).status).toBe(403);
    expect(await t.ok('POST', '/me/delete', { ...DEL, password: 'password123', code: totp(secret) })).toMatchObject({ mode: 'deleted' });
  });

  it('under a legal hold the account is anonymised and the held content kept', async () => {
    const owner = await signup(app, 'hold-owner@del.test');
    const held = await signup(app, 'held@del.test', 'Held Person');
    const w = await workspaceWith(app, owner, [held]);
    const gen = await general(owner, w);
    const { message } = await held.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'evidence' });
    await owner.ok('POST', `/w/${w}/legal-holds`, { name: 'Case 7', userIds: [held.userId], channelIds: [] });

    const { preview } = await held.ok('GET', '/me/delete');
    expect(preview.legalHold).toBe(true);
    const r = await held.ok('POST', '/me/delete', { ...DEL, password: 'password123' });
    expect(r.mode).toBe('anonymised');

    const u = await one(`SELECT * FROM users WHERE id=$1`, [held.userId]);
    expect(u.display_name).toBe('Deleted user');
    expect(u.email).not.toContain('held@del.test');
    expect(u.password_hash).toBeNull();
    expect(u.disabled_at).not.toBeNull();
    expect(u.account_deleted_at).not.toBeNull();
    expect((await one(`SELECT user_id FROM messages WHERE id=$1`, [message.id])).user_id).toBe(held.userId);
    expect((await one(`SELECT count(*)::int AS n FROM sessions WHERE user_id=$1`, [held.userId])).n).toBe(0);
    expect((await one(`SELECT deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [w, held.userId])).deactivated_at).not.toBeNull();
    expect((await held.req('GET', '/me')).status).toBe(401);
    expect((await new Client(app).req('POST', '/auth/login', { email: 'held@del.test', password: 'password123' })).status).toBe(401);
    // The address is free again.
    await signup(app, 'held@del.test');
  });

  it('a workspace under legal hold can’t be deleted with the account', async () => {
    const owner = await signup(app, 'held-ws@del.test');
    const { workspace } = await owner.ok('POST', '/workspaces', { name: 'Held WS' });
    await owner.ok('POST', `/w/${workspace.id}/legal-holds`, { name: 'Case 9', userIds: [owner.userId], channelIds: [] });
    const r = await owner.req('POST', '/me/delete', { ...DEL, password: 'password123', deleteWorkspaceIds: [workspace.id] });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('legal_hold_active');
  });

  it('the only platform admin can’t delete their account', async () => {
    const admin = await signup(app, 'admin@del.test');
    await q(`UPDATE users SET is_platform_admin=false`);
    await q(`UPDATE users SET is_platform_admin=true WHERE id=$1`, [admin.userId]);
    expect((await admin.ok('GET', '/me/delete')).preview.blocked).toMatch(/platform admin/);
    expect((await admin.req('POST', '/me/delete', { ...DEL, password: 'password123' })).status).toBe(400);
    await q(`UPDATE users SET is_platform_admin=false WHERE id=$1`, [admin.userId]);
  });
});
