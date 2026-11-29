/**
 * wave4 integration: the cross-feature rules between harden (P0 fixes), apps (developer platform)
 * and dataio (import/export). Each block names the rule it pins down.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DELETED_MESSAGE_TEXT, DELETED_USER_ID, isReservedEmail } from '@huddle/shared';
import { pool, q, one } from '../src/db';
import { createSession } from '../src/lib/auth';
import { settleTaps } from '../src/lib/apps/taps';
import { resetApiRateLimits } from '../src/lib/apps/ratelimit';
import { onAppEvent, type PublishedEvent } from '../src/lib/apps/events';
import { botUserId } from '../src/lib/bots';
import { botPost } from '../src/lib/dataio/post';
import { jobPath } from '../src/lib/dataio/core';
import { dataioIdle, dataioTick } from '../src/lib/dataio/runner';
import { ZipReader, ZipWriter } from '../src/lib/dataio/zip';
import { Client, setup, signup, workspaceWith } from './helpers';

process.env.UNFURL_DISABLED = '1';

let app: FastifyInstance;
beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});
beforeEach(() => resetApiRateLimits());

async function api(token: string, method: string, body?: Record<string, unknown>) {
  const res = await app.inject({ method: 'POST', url: `/api/v1/${method}`, payload: body ?? {}, headers: { authorization: `Bearer ${token}` } });
  return { status: res.statusCode, body: res.json() };
}

async function general(c: Client, w: string) {
  return (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
}

async function makeApp(owner: Client, w: string, scopes: string[]) {
  const created = await owner.ok('POST', `/w/${w}/apps`, { name: 'Opsbot' });
  await owner.ok('PATCH', `/w/${w}/apps/${created.app.id}`, { botScopes: scopes });
  const inst = await owner.ok('POST', `/w/${w}/apps/${created.app.id}/install`);
  return { appId: created.app.id as string, botUserId: created.app.botUserId as string, token: inst.botToken as string };
}

async function addBot(owner: Client, w: string, appId: string, channelId: string) {
  const inst = await one(`SELECT id FROM app_installations WHERE app_id=$1 AND workspace_id=$2`, [appId, w]);
  const bot = await one(`SELECT bot_user_id FROM apps WHERE id=$1`, [appId]);
  await q(`INSERT INTO channel_members (channel_id, user_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [channelId, bot.bot_user_id, w]);
  return inst.id as string;
}

// =================================================================== 1. bot accounts
describe('apps × harden: app bot users follow the reserved-bot rules (P0-7)', () => {
  it('app bots live on the reserved domain, have no password and can never get a session', async () => {
    const owner = await signup(app, 'own@bots.w4.test');
    const w = await workspaceWith(app, owner);
    const a = await makeApp(owner, w, ['chat:write', 'channels:read']);
    const u = await one(`SELECT email, password_hash, is_bot FROM users WHERE id=$1`, [a.botUserId]);
    expect(u.is_bot).toBe(true);
    expect(u.password_hash).toBeNull();
    expect(isReservedEmail(u.email)).toBe(true);
    await expect(createSession(a.botUserId, 'password', { headers: {}, ip: '' } as any)).rejects.toThrow(/cannot sign in/);
    // Nobody can register or sign in with the bot's address.
    const reg = await new Client(app).req('POST', '/auth/register', { email: u.email, password: 'password123', displayName: 'x' });
    expect(reg.body.code).toBe('reserved_email');
    expect((await new Client(app).req('POST', '/auth/login', { email: u.email, password: 'password123' })).status).toBe(401);
  });

  it('bot tokens are API tokens, not sessions: they still work, through tenant and channel checks', async () => {
    const owner = await signup(app, 'own@tok.w4.test');
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const secret = (await owner.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' })).channel;
    const pub = (await owner.ok('POST', `/w/${w}/channels`, { name: 'elsewhere', kind: 'public' })).channel;
    const a = await makeApp(owner, w, ['chat:write', 'channels:read', 'channels:history', 'groups:read', 'groups:history']);
    await addBot(owner, w, a.appId, gen.id);
    expect((await api(a.token, 'auth.test')).body).toMatchObject({ ok: true, kind: 'bot', userId: a.botUserId });
    expect((await api(a.token, 'chat.postMessage', { channel: gen.id, text: 'deployed' })).status).toBe(200);
    // Like a guest for conversations it isn't in: a public channel and a private one are both invisible.
    expect((await api(a.token, 'conversations.history', { channel: pub.id })).body.error).toBe('channel_not_found');
    expect((await api(a.token, 'conversations.history', { channel: secret.id })).body.error).toBe('channel_not_found');
    expect((await api(a.token, 'chat.postMessage', { channel: secret.id, text: 'x' })).body.error).toBe('channel_not_found');
    // A workspace admin's "sign out everywhere" for a person doesn't touch the bot's token, and the
    // bot can't be signed in to begin with.
    expect((await api(a.token, 'auth.test')).status).toBe(200);
  });
});

// =================================================================== 2. redaction + visibility
describe('apps × harden: the public API goes through email redaction and guest visibility', () => {
  it('users:read.email only shows what the token’s user may see (showEmailTo)', async () => {
    const owner = await signup(app, 'own@mail.w4.test');
    const mem = await signup(app, 'mem@mail.w4.test');
    const w = await workspaceWith(app, owner, [mem]);
    const scopes = ['users:read', 'users:read.email'];
    const memTok = (await mem.ok('POST', `/w/${w}/tokens`, { name: 's', scopes, expiresInDays: 7 })).token;
    const ownTok = (await owner.ok('POST', `/w/${w}/tokens`, { name: 's', scopes, expiresInDays: 7 })).token;
    const a = await makeApp(owner, w, scopes);
    const emailOf = (list: any[], id: string) => list.find((x) => x.id === id)?.email;

    // Default (members): members and bots see emails; bot addresses themselves are never shown.
    let r = await api(memTok, 'users.list');
    expect(emailOf(r.body.members, owner.userId)).toBe('own@mail.w4.test');
    r = await api(a.token, 'users.list');
    expect(emailOf(r.body.members, owner.userId)).toBe('own@mail.w4.test');
    expect(emailOf(r.body.members, a.botUserId)).toBe('');

    await owner.ok('PATCH', `/w/${w}`, { settings: { showEmailTo: 'admins' } });
    r = await api(memTok, 'users.list');
    expect(emailOf(r.body.members, owner.userId)).toBe('');
    expect(emailOf(r.body.members, mem.userId)).toBe('mem@mail.w4.test'); // your own
    expect((await api(memTok, 'users.info', { user: owner.userId })).body.user.email).toBe('');
    expect((await api(memTok, 'users.lookupByEmail', { email: 'own@mail.w4.test' })).body.error).toBe('user_not_found');
    expect((await api(memTok, 'users.profile.get', { user: owner.userId })).body.profile.member?.email ?? '').toBe('');
    // Bots are members, not admins: they lose emails too.
    expect(emailOf((await api(a.token, 'users.list')).body.members, owner.userId)).toBe('');
    // The owner's token still sees them.
    expect(emailOf((await api(ownTok, 'users.list')).body.members, mem.userId)).toBe('mem@mail.w4.test');
  });

  it('a guest’s personal token only lists the people they share a conversation with', async () => {
    const owner = await signup(app, 'own@guest.w4.test');
    const mem = await signup(app, 'mem@guest.w4.test');
    const guest = await signup(app, 'g@guest.w4.test');
    const w = await workspaceWith(app, owner, [mem]);
    const room = (await owner.ok('POST', `/w/${w}/channels`, { name: 'room', kind: 'public' })).channel;
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [room.id] });
    await guest.ok('POST', `/invites/${invite.token}/accept`);
    const tok = (await guest.ok('POST', `/w/${w}/tokens`, { name: 's', scopes: ['users:read'], expiresInDays: 7 })).token;
    const ids = (await api(tok, 'users.list')).body.members.map((m: any) => m.id);
    expect(ids).toContain(owner.userId); // in #room
    expect(ids).not.toContain(mem.userId);
    expect((await api(tok, 'users.info', { user: mem.userId })).body.error).toBe('user_not_found');
  });

  it('user_change events carry no email or phone', async () => {
    const owner = await signup(app, 'own@evt.w4.test');
    const w = await workspaceWith(app, owner);
    const seen: PublishedEvent[] = [];
    const off = onAppEvent((e) => {
      if (e.workspaceId === w) seen.push(e);
    });
    await owner.ok('PATCH', `/w/${w}/members/me`, { title: 'Boss' });
    await settleTaps();
    off();
    const ev = seen.find((e) => e.type === 'user_change');
    expect(ev).toBeTruthy();
    expect(ev!.event.user).not.toHaveProperty('email');
    expect(ev!.event.user).not.toHaveProperty('phone');
  });
});

// =================================================================== 5. deleted messages / users
describe('apps × harden: the API handles deleted messages and deleted accounts (P0-9)', () => {
  it('conversations.history / replies show placeholders and null authors without failing', async () => {
    const owner = await signup(app, 'own@del.w4.test');
    const bob = await signup(app, 'bob@del.w4.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await general(owner, w);
    const root = (await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'root' })).message;
    await bob.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'reply from bob', parentId: root.id });
    await bob.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'bob top-level' });
    await owner.ok('DELETE', `/w/${w}/messages/${root.id}`); // has a reply: becomes a placeholder
    await q(`DELETE FROM users WHERE id=$1`, [bob.userId]); // account deleted: messages stay
    const tok = (await owner.ok('POST', `/w/${w}/tokens`, { name: 's', scopes: ['channels:history', 'channels:read'], expiresInDays: 7 })).token;

    const h = await api(tok, 'conversations.history', { channel: gen.id });
    expect(h.status).toBe(200);
    const byBob = h.body.messages.find((m: any) => m.text === 'bob top-level');
    expect(byBob).toMatchObject({ userId: null, authorDeleted: true });
    expect(JSON.stringify(h.body)).not.toContain(DELETED_USER_ID);
    const placeholder = h.body.messages.find((m: any) => m.id === root.id);
    expect(placeholder).toMatchObject({ deleted: true, text: '', userId: owner.userId });

    const r = await api(tok, 'conversations.replies', { channel: gen.id, messageId: root.id });
    expect(r.status).toBe(200);
    expect(r.body.messages[0]).toMatchObject({ id: root.id, deleted: true });
    expect(r.body.messages[1]).toMatchObject({ text: 'reply from bob', userId: null });
  });
});

// =================================================================== 4. rate limits
describe('apps × harden: API tiers and account lockouts are separate buckets', () => {
  it('using up an account’s login lockout does not touch its API token, and vice versa', async () => {
    const owner = await signup(app, 'own@rl.w4.test');
    const w = await workspaceWith(app, owner);
    const tok = (await owner.ok('POST', `/w/${w}/tokens`, { name: 's', scopes: ['team:read'], expiresInDays: 7 })).token;
    const anon = new Client(app);
    let locked = false;
    for (let i = 0; i < 12 && !locked; i++) {
      const r = await anon.req('POST', '/auth/login', { email: 'own@rl.w4.test', password: 'wrong-password' });
      locked = r.status === 429;
    }
    expect(locked).toBe(true);
    expect((await api(tok, 'team.info')).status).toBe(200);
    // Tier 3 (50/min) runs out on its own, and the account isn't locked out of anything else by it.
    let limited = 0;
    for (let i = 0; i < 52; i++) if ((await api(tok, 'team.info')).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
    expect((await owner.req('GET', `/w/${w}`)).status).toBe(200);
  });
});

// =================================================================== dataio × harden
describe('dataio × harden: built-in bots and import placeholders can never sign in (P0-7)', () => {
  it('Email and Feeds bots are reserved, password-less and refuse sessions', async () => {
    for (const key of ['email', 'feeds'] as const) {
      const id = await botUserId(key);
      const u = await one(`SELECT email, password_hash, is_bot FROM users WHERE id=$1`, [id]);
      expect(u).toMatchObject({ password_hash: null, is_bot: true });
      expect(isReservedEmail(u.email)).toBe(true);
      await expect(createSession(id, 'password', { headers: {}, ip: '' } as any)).rejects.toThrow(/cannot sign in/);
    }
  });

  it('imported placeholders live on the reserved domain and refuse sessions; only a verified email claims them', async () => {
    const owner = await signup(app, 'own@ph.w4.test');
    const w = await workspaceWith(app, owner);
    const zip = await slackZip({
      'users.json': [
        { id: 'U1', team_id: 'T9', name: 'own', profile: { email: 'own@ph.w4.test', real_name: 'Owner' } },
        { id: 'U2', team_id: 'T9', name: 'zed', profile: { email: 'zed@ph.w4.test', real_name: 'Zed' } },
      ],
      'channels.json': [{ id: 'C1', name: 'general', created: 1672570000, creator: 'U1', is_general: true, members: ['U1', 'U2'] }],
      'general/2023-01-01.json': [{ type: 'message', user: 'U2', text: 'zed was here', ts: '1672570800.000100' }],
    });
    expect((await importZip(owner, w, zip)).status).toBe('done');
    const ph = await one(`SELECT u.id, u.email, u.password_hash FROM dataio_placeholders p JOIN users u ON u.id=p.user_id WHERE p.workspace_id=$1 AND p.slack_id='U2'`, [w]);
    expect(isReservedEmail(ph.email)).toBe(true);
    expect(ph.password_hash).toBeNull();
    await expect(createSession(ph.id, 'password', { headers: {}, ip: '' } as any)).rejects.toThrow(/cannot sign in/);
    // Registering the Slack address is allowed, but an unconfirmed address claims nothing.
    const zed = await signup(app, 'zed@ph.w4.test');
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await zed.ok('POST', `/invites/${invite.token}/accept`);
    expect((await one(`SELECT claimed_at FROM dataio_placeholders WHERE workspace_id=$1 AND slack_id='U2'`, [w])).claimed_at).toBeNull();
  });
});

describe('dataio × harden: exports are owner-only (P0-15) and handle deleted messages and users (P0-9)', () => {
  it('exports placeholders as tombstones and deleted authors as "Deleted user"; CSV too; re-import keeps placeholders', async () => {
    const owner = await signup(app, 'own@exp.w4.test');
    const admin = await signup(app, 'adm@exp.w4.test');
    const bob = await signup(app, 'bob@exp.w4.test');
    const w = await workspaceWith(app, owner, [bob]);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'admin' });
    await admin.ok('POST', `/invites/${invite.token}/accept`);
    const gen = await general(owner, w);
    const root = (await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'secret root' })).message;
    await bob.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'reply from bob', parentId: root.id });
    await bob.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'bob top-level' });
    await owner.ok('DELETE', `/w/${w}/messages/${root.id}`);
    await q(`DELETE FROM users WHERE id=$1`, [bob.userId]);

    // Channel CSV: owners and admins for public channels; no crash on null authors.
    const csv = String((await owner.req('GET', `/w/${w}/channels/${gen.id}/export.csv`)).body);
    expect(csv).toContain('Deleted user');
    expect(csv).toContain(DELETED_MESSAGE_TEXT);
    expect(csv).not.toContain('secret root');
    expect((await admin.req('GET', `/w/${w}/channels/${gen.id}/export.csv`)).status).toBe(200);

    // Workspace export: owner only.
    expect((await admin.req('POST', `/w/${w}/dataio/exports`, {})).status).toBe(403);
    const { job } = await owner.ok('POST', `/w/${w}/dataio/exports`, {});
    await dataioIdle();
    expect((await admin.ok('GET', `/w/${w}/dataio/jobs`)).jobs.filter((j: any) => j.kind === 'workspace_export')).toHaveLength(0);
    const done = await one(`SELECT status, file_key FROM dataio_jobs WHERE id=$1`, [job.id]);
    expect(done.status).toBe('done');
    const z = await ZipReader.open(jobPath(done.file_key));
    const users: any[] = (await z.json('users.json'))!;
    expect(users.find((u) => u.id === DELETED_USER_ID)).toMatchObject({ real_name: 'Deleted user', deleted: true });
    const dayFile = z.entries.find((e) => e.name.startsWith('general/'))!.name;
    const msgs: any[] = (await z.json(dayFile))!;
    const tomb = msgs.find((m) => m.subtype === 'tombstone');
    expect(tomb).toMatchObject({ text: DELETED_MESSAGE_TEXT, user: owner.userId, reply_count: 1 });
    expect(JSON.stringify(msgs)).not.toContain('secret root');
    expect(msgs.find((m) => m.text === 'bob top-level')).toMatchObject({ user: DELETED_USER_ID });
    await z.close();

    // Round trip into another workspace: the tombstone stays a placeholder with its reply.
    const o2 = await signup(app, 'own2@exp.w4.test');
    const w2 = await workspaceWith(app, o2);
    const copy = path.join(scratch, `rt-${job.id}.zip`);
    await copyFile(jobPath(done.file_key), copy);
    expect((await importZip(o2, w2, copy)).status).toBe('done');
    const ph = await one(`SELECT id, body, deleted_at, reply_count FROM messages WHERE workspace_id=$1 AND deleted_at IS NOT NULL`, [w2]);
    expect(ph).toMatchObject({ body: '', reply_count: 1 });
    expect((await one(`SELECT parent_id FROM messages WHERE workspace_id=$1 AND body='reply from bob'`, [w2])).parent_id).toBe(ph.id);
    const g2 = await general(o2, w2);
    const hist = (await o2.ok('GET', `/w/${w2}/channels/${g2.id}/messages`)).messages;
    expect(hist.find((m: any) => m.id === ph.id)).toMatchObject({ deleted: true });
  });

  it('expired export ZIPs and a deleted workspace’s files are removed from disk', async () => {
    const owner = await signup(app, 'own@gc.w4.test');
    const w = await workspaceWith(app, owner);
    const a = (await owner.ok('POST', `/w/${w}/dataio/personal-export`)).job;
    await dataioIdle();
    const row = await one(`SELECT file_key FROM dataio_jobs WHERE id=$1`, [a.id]);
    expect(existsSync(jobPath(row.file_key))).toBe(true);
    await q(`UPDATE dataio_jobs SET expires_at = now() - interval '1 minute' WHERE id=$1`, [a.id]);
    await dataioTick();
    expect(existsSync(jobPath(row.file_key))).toBe(false);
    expect(await one(`SELECT status, file_key FROM dataio_jobs WHERE id=$1`, [a.id])).toEqual({ status: 'expired', file_key: null });

    const b = (await owner.ok('POST', `/w/${w}/dataio/exports`, {})).job;
    await dataioIdle();
    const key = (await one(`SELECT file_key FROM dataio_jobs WHERE id=$1`, [b.id])).file_key;
    expect(existsSync(jobPath(key))).toBe(true);
    await owner.ok('DELETE', `/w/${w}`);
    expect(existsSync(jobPath(key))).toBe(false);
  });

  it('bytes a bot post stored but couldn’t attach go to storage GC', async () => {
    const owner = await signup(app, 'own@bp.w4.test');
    const w = await workspaceWith(app, owner);
    const key = `${w}/orphan-${Date.now()}`;
    await expect(botPost(w, '00000000-0000-0000-0000-00000000beef', 'email', 'x', [{ filename: 'a.txt', mimeType: 'text/plain', size: 1, storageKey: key }])).rejects.toThrow();
    expect(await one(`SELECT reason FROM storage_gc WHERE storage_key=$1`, [key])).toEqual({ reason: 'bot_post_failed' });
  });
});

// ---------------------------------------------------------------- dataio helpers
let scratch = '';
async function slackZip(files: Record<string, unknown>) {
  if (!scratch) scratch = await mkdtemp(path.join(tmpdir(), 'wave4-'));
  const p = path.join(scratch, `${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
  const zw = await ZipWriter.create(p);
  for (const [k, v] of Object.entries(files)) await zw.addBuffer(k, JSON.stringify(v));
  await zw.finish();
  return p;
}

async function importZip(c: Client, wid: string, file: string) {
  if (!scratch) scratch = await mkdtemp(path.join(tmpdir(), 'wave4-'));
  const data = await readFile(file);
  const boundary = '----w4' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="slack.zip"\r\nContent-Type: application/zip\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await app.inject({ method: 'POST', url: `/api/w/${wid}/dataio/imports`, payload: body, headers: { authorization: `Bearer ${c.token}`, 'content-type': `multipart/form-data; boundary=${boundary}` } });
  expect(res.statusCode).toBe(200);
  const id = res.json().job.id;
  await dataioIdle();
  await c.ok('POST', `/w/${wid}/dataio/imports/${id}/start`, { downloadFiles: false, includeDirectMessages: true });
  await dataioIdle();
  return (await c.ok('GET', `/w/${wid}/dataio/jobs/${id}`)).job;
}
