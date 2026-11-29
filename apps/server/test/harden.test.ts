import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { DELETED_USER_ID } from '@huddle/shared';
import { pool } from '../src/db';
import { config, parseTrustProxy } from '../src/config';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { runRetention } from '../src/jobs';
import { botUserId } from '../src/lib/bots';
import { createSession, signSessionToken } from '../src/lib/auth';
import { runStorageGc, sweepUnattachedUploads } from '../src/lib/harden';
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

const q = (sql: string, params: unknown[] = []) => pool.query(sql, params).then((r) => r.rows);
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

function sock(token: string, wid: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => s.emit('workspace.subscribe', { workspaceId: wid }, (r: { ok: boolean }) => (r.ok ? resolve(s) : reject(new Error('subscribe failed')))));
  });
}
function subscribe(s: Socket, wid: string): Promise<{ ok: boolean; online?: string[] }> {
  return new Promise((r) => s.emit('workspace.subscribe', { workspaceId: wid }, r));
}

async function channel(c: Client, w: string, name: string) {
  return (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === name);
}
async function addGuest(owner: Client, w: string, guest: Client, channelIds: string[]) {
  const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds });
  await guest.ok('POST', `/invites/${invite.token}/accept`);
}
function multipart(name: string, content: string) {
  const boundary = '----hardentest';
  const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
async function upload(c: Client, w: string, name = 'f.txt') {
  const mp = multipart(name, 'bytes');
  const r = await app.inject({ method: 'POST', url: `/api/w/${w}/files`, ...mp, headers: { ...mp.headers, authorization: `Bearer ${c.token}` } });
  expect(r.statusCode).toBe(200);
  const a = r.json().attachment;
  const row = (await q(`SELECT storage_key FROM attachments WHERE id=$1`, [a.id]))[0];
  return { id: a.id as string, file: path.join(config.uploadDir, row.storage_key) };
}

// ------------------------------------------------------------------ P0-1
describe('P0-1 invite channels', () => {
  it('members can only attach channels they can see; admins any; re-checked when accepted', async () => {
    const owner = await signup(app, 'o@p01.test');
    const mem = await signup(app, 'm@p01.test');
    const w = await workspaceWith(app, owner, [mem]);
    const secret = (await owner.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' })).channel;
    const mine = (await mem.ok('POST', `/w/${w}/channels`, { name: 'mine', kind: 'private' })).channel;
    const gen = await channel(owner, w, 'general');
    const other = await signup(app, 'x@p01.test');
    const w2 = await workspaceWith(app, other);
    const foreign = await channel(other, w2, 'general');

    // The hole: a member inviting a guest straight into a private channel they aren't in.
    const r = await mem.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [secret.id] });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('channel_not_offerable');
    expect((await mem.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id, secret.id] })).status).toBe(400);
    expect((await mem.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [foreign.id] })).status).toBe(400); // cross-tenant
    expect((await owner.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [foreign.id] })).status).toBe(400);
    // Public channels and the member's own private channel are fine; admins can offer any channel.
    await mem.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id, mine.id] });
    await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [secret.id] });

    // Accept time: the inviter left the private channel since, so it isn't granted any more.
    const { invite } = await mem.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [mine.id] });
    await mem.ok('POST', `/w/${w}/channels/${mine.id}/leave`);
    const guest = await signup(app, 'g@p01.test');
    const denied = await guest.req('POST', `/invites/${invite.token}/accept`);
    expect(denied.status).toBe(403);
    expect((await guest.req('GET', `/w/${w}`)).status).toBe(404);
  });
});

// ------------------------------------------------------------------ P0-2
describe('P0-2 demotion to guest', () => {
  it('needs the channels to keep, removes every other membership, drops rooms and is audited', async () => {
    const owner = await signup(app, 'o@p02.test');
    const mem = await signup(app, 'm@p02.test');
    const w = await workspaceWith(app, owner, [mem]);
    const priv = (await owner.ok('POST', `/w/${w}/channels`, { name: 'priv', kind: 'private', memberIds: [mem.userId] })).channel;
    const keep = (await owner.ok('POST', `/w/${w}/channels`, { name: 'keep', kind: 'private', memberIds: [mem.userId] })).channel;
    const gen = await channel(owner, w, 'general');
    await owner.ok('POST', `/w/${w}/dms`, { userIds: [mem.userId] });
    const s = await sock(mem.token, w);
    const got: string[] = [];
    s.on('message.created', (p: any) => got.push(p.message.body));

    const noChannels = await owner.req('PATCH', `/w/${w}/members/${mem.userId}`, { role: 'guest' });
    expect(noChannels.status).toBe(400);
    expect(noChannels.body.code).toBe('channels_required');
    await owner.ok('PATCH', `/w/${w}/members/${mem.userId}`, { role: 'guest', channelIds: [keep.id] });

    const names = (await mem.ok('GET', `/w/${w}/channels`)).channels.map((c: any) => c.kind === 'dm' ? 'dm' : c.name).sort();
    expect(names).toEqual(['dm', 'keep']);
    expect((await owner.ok('GET', `/w/${w}/members/${mem.userId}/channels`)).channelIds).toEqual([keep.id]);
    expect((await mem.req('GET', `/w/${w}/members/${owner.userId}/channels`)).status).toBe(403);
    expect((await mem.req('GET', `/w/${w}/channels/${priv.id}/messages`)).status).toBe(404);
    expect((await mem.req('GET', `/w/${w}/channels/${gen.id}/messages`)).status).toBe(404);
    const { entries } = await owner.ok('GET', `/w/${w}/audit-log`);
    const e = entries.find((x: any) => x.action === 'member.role_changed' && x.targetId === mem.userId);
    expect(e.metadata).toMatchObject({ from: 'member', to: 'guest', keptChannelIds: [keep.id] });

    await wait();
    await owner.ok('POST', `/w/${w}/channels/${priv.id}/messages`, { body: 'not for guests' });
    await owner.ok('POST', `/w/${w}/channels/${keep.id}/messages`, { body: 'kept' });
    await wait(400);
    expect(got).toEqual(['kept']);
  });
});

// ------------------------------------------------------------------ P0-3
describe('P0-3 guest isolation', () => {
  it('guests only DM, list, search and view people who share a channel; admins can widen DMs', async () => {
    const owner = await signup(app, 'o@p03.test');
    const mate = await signup(app, 'mate@p03.test', 'Mate Person');
    const stranger = await signup(app, 'stranger@p03.test', 'Stranger Person');
    const w = await workspaceWith(app, owner, [mate, stranger]);
    const proj = (await owner.ok('POST', `/w/${w}/channels`, { name: 'proj', kind: 'private', memberIds: [mate.userId] })).channel;
    const guest = await signup(app, 'g@p03.test');
    await addGuest(owner, w, guest, [proj.id]);

    expect((await guest.req('POST', `/w/${w}/dms`, { userIds: [stranger.userId] })).status).toBe(403);
    expect((await stranger.req('POST', `/w/${w}/dms`, { userIds: [guest.userId] })).status).toBe(403);
    expect((await stranger.req('POST', `/w/${w}/dms`, { userIds: [guest.userId, mate.userId] })).status).toBe(403);
    await guest.ok('POST', `/w/${w}/dms`, { userIds: [mate.userId] });

    const ids = (await guest.ok('GET', `/w/${w}/members`)).members.map((m: any) => m.userId).sort();
    expect(ids).toEqual([owner.userId, mate.userId, guest.userId].sort());
    expect((await guest.ok('GET', `/w/${w}/search/people?q=person`)).members.map((m: any) => m.userId)).toEqual([mate.userId]);
    expect((await guest.req('GET', `/w/${w}/profiles/${stranger.userId}`)).status).toBe(404);
    await guest.ok('GET', `/w/${w}/profiles/${mate.userId}`);
    expect((await guest.ok('GET', `/w/${w}/profiles`)).profiles.some((p: any) => p.userId === stranger.userId)).toBe(false);
    // Members still see everyone.
    expect((await stranger.ok('GET', `/w/${w}/members`)).members.length).toBe(4);

    // An existing DM stops working for the guest once they no longer share a channel.
    const dm = (await guest.ok('POST', `/w/${w}/dms`, { userIds: [mate.userId] })).channel;
    await owner.ok('DELETE', `/w/${w}/channels/${proj.id}/members/${mate.userId}`);
    expect((await guest.req('POST', `/w/${w}/channels/${dm.id}/messages`, { body: 'hi' })).status).toBe(403);

    // "Guests can message anyone" (owner setting, off by default).
    await owner.ok('PATCH', `/w/${w}`, { settings: { guestsCanMessageAnyone: true } });
    await guest.ok('POST', `/w/${w}/dms`, { userIds: [stranger.userId] });
    await guest.ok('POST', `/w/${w}/channels/${dm.id}/messages`, { body: 'hi again' });
  });

  it('guests get no workspace-wide channel metadata, presence or member events for strangers', async () => {
    const owner = await signup(app, 'o@p03rt.test');
    const mem = await signup(app, 'm@p03rt.test');
    const stranger = await signup(app, 's@p03rt.test');
    const w = await workspaceWith(app, owner, [mem, stranger]);
    const room = (await owner.ok('POST', `/w/${w}/channels`, { name: 'room', kind: 'private' })).channel;
    const guest = await signup(app, 'g@p03rt.test');
    await addGuest(owner, w, guest, [room.id]);

    const sg = await sock(guest.token, w);
    const sm = await sock(mem.token, w);
    const guestGot: Record<string, any[]> = { upserted: [], presence: [], member: [] };
    const memGot: any[] = [];
    sg.on('channel.upserted', (p: any) => guestGot.upserted.push(p));
    sg.on('presence', (p: any) => guestGot.presence.push(p));
    sg.on('member.updated', (p: any) => guestGot.member.push(p));
    sm.on('channel.upserted', (p: any) => memGot.push(p));

    await owner.ok('POST', `/w/${w}/channels`, { name: 'new-public', kind: 'public' });
    await sock(stranger.token, w); // stranger comes online
    await stranger.ok('PATCH', `/w/${w}/members/me`, { title: 'Spy' });
    await owner.ok('PATCH', `/w/${w}/members/me`, { title: 'Boss' }); // shares #room with the guest
    await wait(500);
    expect(memGot.some((p) => p.channel.name === 'new-public')).toBe(true);
    expect(guestGot.upserted).toHaveLength(0);
    expect(guestGot.presence.some((p) => p.userId === stranger.userId)).toBe(false);
    expect(guestGot.member.map((p) => p.member.userId)).toEqual([owner.userId]);
    expect(guestGot.member[0].member.email).toBe(''); // showEmailTo defaults to members
    // The subscribe ack only lists people the guest shares a conversation with.
    const ack = await subscribe(sg, w);
    expect(ack.online).not.toContain(stranger.userId);
    expect(ack.online).toContain(guest.userId);
  });
});

// ------------------------------------------------------------------ P0-4
describe('P0-4 email visibility', () => {
  it('strips email and phone per showEmailTo everywhere; people always see their own', async () => {
    const owner = await signup(app, 'o@p04.test');
    const admin = await signup(app, 'a@p04.test');
    const mem = await signup(app, 'm@p04.test');
    const w = await workspaceWith(app, owner, [admin, mem]);
    await owner.ok('PATCH', `/w/${w}/members/${admin.userId}`, { role: 'admin' });
    await owner.ok('PATCH', '/me/profile', { phone: '+1 555 0100' });
    const gen = await channel(owner, w, 'general');
    const guest = await signup(app, 'g@p04.test');
    await addGuest(owner, w, guest, [gen.id]);
    const find = (list: any[], id: string) => list.find((m) => m.userId === id);

    // Default 'members': guests don't see others' email/phone.
    let gl = (await guest.ok('GET', `/w/${w}/members`)).members;
    expect(find(gl, owner.userId)).toMatchObject({ email: '', phone: '' });
    expect(find(gl, guest.userId).email).toBe('g@p04.test');
    expect(find((await mem.ok('GET', `/w/${w}/members`)).members, owner.userId)).toMatchObject({ email: 'o@p04.test', phone: '+1 555 0100' });

    await owner.ok('PATCH', `/w/${w}`, { settings: { showEmailTo: 'admins' } });
    const ml = (await mem.ok('GET', `/w/${w}/members`)).members;
    expect(find(ml, owner.userId)).toMatchObject({ email: '', phone: '' });
    expect(find(ml, mem.userId).email).toBe('m@p04.test');
    expect(find((await admin.ok('GET', `/w/${w}/members`)).members, owner.userId).email).toBe('o@p04.test');
    // Search can't be used to probe hidden addresses.
    expect((await mem.ok('GET', `/w/${w}/search/people?q=o@p04`)).members).toHaveLength(0);
    expect((await admin.ok('GET', `/w/${w}/search/people?q=o@p04`)).members).toHaveLength(1);
    // Role change responses are redacted too (the admin sees it all).
    const r = await owner.ok('PATCH', `/w/${w}/members/${mem.userId}`, { role: 'member', deactivated: false });
    expect(r.member.email).toBe('m@p04.test');

    await owner.ok('PATCH', `/w/${w}`, { settings: { showEmailTo: 'everyone' } });
    gl = (await guest.ok('GET', `/w/${w}/members`)).members;
    expect(find(gl, owner.userId).email).toBe('o@p04.test');
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { showEmailTo: 'nobody' } })).status).toBe(400);
  });
});

// ------------------------------------------------------------------ P0-5
describe('P0-5 verified email for domain rules', () => {
  it('invite acceptance into a domain-restricted workspace needs a confirmed address', async () => {
    const owner = await signup(app, 'o@p05.test');
    const w = await workspaceWith(app, owner);
    await owner.ok('PATCH', `/w/${w}`, { settings: { allowedEmailDomains: ['p05.test'], autoJoinAllowedDomains: true } });
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, {});
    const joiner = await signup(app, 'j@p05.test');
    const r = await joiner.req('POST', `/invites/${invite.token}/accept`);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('email_unverified');
    expect((await joiner.req('POST', `/workspaces/${w}/join`)).body.code).toBe('email_unverified');
    await q(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [joiner.userId]);
    await joiner.ok('POST', `/invites/${invite.token}/accept`);
  });
});

// ------------------------------------------------------------------ P0-6
describe('P0-6 workspace-scoped sign out', () => {
  it('only ends access to that workspace (HTTP and realtime); only owners act on admins', async () => {
    const owner = await signup(app, 'o@p06.test');
    const admin = await signup(app, 'a@p06.test');
    const victim = await signup(app, 'v@p06.test');
    const w = await workspaceWith(app, owner, [admin, victim]);
    await owner.ok('PATCH', `/w/${w}/members/${admin.userId}`, { role: 'admin' });
    const otherOwner = await signup(app, 'oo@p06.test');
    const w2 = await workspaceWith(app, otherOwner, [victim]);
    const s = await sock(victim.token, w);
    const changed = new Promise((r) => s.on('workspace.access_changed', r));

    expect((await admin.req('POST', `/w/${w}/members/${owner.userId}/sessions/revoke`)).status).toBe(403);
    const peer = await signup(app, 'peer@p06.test');
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'admin' });
    await peer.ok('POST', `/invites/${invite.token}/accept`);
    expect((await admin.req('POST', `/w/${w}/members/${peer.userId}/sessions/revoke`)).status).toBe(403); // admin on admin
    expect((await admin.req('PATCH', `/w/${w}/members/${peer.userId}`, { role: 'member' })).status).toBe(403);
    expect((await admin.ok('POST', `/w/${w}/members/${victim.userId}/sessions/revoke`)).revoked).toBe(1);
    await changed;

    const blocked = await victim.req('GET', `/w/${w}/channels`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('session_ended');
    expect((await victim.ok('GET', `/workspaces/${w}/access`)).problem.code).toBe('session_ended');
    // The other workspace and the account are untouched.
    await victim.ok('GET', `/w/${w2}/channels`);
    await victim.ok('GET', '/me');
    expect((await victim.ok('GET', `/workspaces/${w2}/access`)).problem).toBeNull();
    expect(await subscribe(s, w)).toEqual({ ok: false });
    expect((await subscribe(s, w2)).ok).toBe(true);

    // Signing in again gives a new session that works.
    const again = new Client(app);
    const r = await again.ok('POST', '/auth/login', { email: 'v@p06.test', password: 'password123' });
    again.token = r.token;
    await again.ok('GET', `/w/${w}/channels`);
    // Owners can sign out admins.
    expect((await owner.ok('POST', `/w/${w}/members/${admin.userId}/sessions/revoke`)).revoked).toBe(1);
  });
});

// ------------------------------------------------------------------ P0-7
describe('P0-7 reserved bot identities', () => {
  it('bot addresses can’t be registered or switched to; bots hold no sessions; bots never claim accounts', async () => {
    const anon = new Client(app);
    for (const email of ['huddlebot@bots.huddle.invalid', 'x@huddle.invalid', 'y@other.bots.huddle.invalid']) {
      const r = await anon.req('POST', '/auth/register', { email, password: 'password123', displayName: 'Bot?' });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('reserved_email');
    }
    const a = await signup(app, 'a@p07.test');
    expect((await a.req('POST', '/auth/email/change', { email: 'huddlebot@bots.huddle.invalid', password: 'password123' })).body.code).toBe('reserved_email');

    const botId = await botUserId('huddlebot');
    const bot = (await q(`SELECT password_hash, is_bot FROM users WHERE id=$1`, [botId]))[0];
    expect(bot).toEqual({ password_hash: null, is_bot: true });
    await expect(createSession(botId, 'password', { headers: {}, ip: '' } as any)).rejects.toThrow(/cannot sign in/);
    // A session row for a bot (e.g. one that claimed the account before this fix) doesn't authenticate.
    const sid = (await q(`INSERT INTO sessions (user_id, method, label, user_agent, ip) VALUES ($1,'password','x','','') RETURNING id`, [botId]))[0].id;
    const forged = new Client(app);
    forged.token = signSessionToken(botId, sid);
    expect((await forged.req('GET', '/me')).status).toBe(401);
  });

  it('refuses to turn an existing human account into the bot', async () => {
    await q(`DELETE FROM users WHERE is_bot`);
    await q(`INSERT INTO users (email, password_hash, display_name) VALUES ('huddlebot@bots.huddle.invalid', 'x', 'Imposter')`);
    // botUserId caches ids; a fresh lookup is forced because the cached row is gone.
    await expect(botUserId('huddlebot')).rejects.toThrow(/non-bot/);
    expect((await q(`SELECT is_bot FROM users WHERE email='huddlebot@bots.huddle.invalid'`))[0].is_bot).toBe(false);
    await q(`DELETE FROM users WHERE email='huddlebot@bots.huddle.invalid'`);
    expect(await botUserId('huddlebot')).toBeTruthy();
  });
});

// ------------------------------------------------------------------ P0-8
describe('P0-8 file bytes follow their rows', () => {
  it('message deletion, retention, unattached uploads and workspace deletion remove files from storage', async () => {
    const owner = await signup(app, 'o@p08.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');

    const f1 = await upload(owner, w);
    const { message: m1 } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'file', attachmentIds: [f1.id] });
    expect(existsSync(f1.file)).toBe(true);
    await owner.ok('DELETE', `/w/${w}/messages/${m1.id}`);
    expect((await q(`SELECT 1 FROM storage_gc WHERE storage_key = $1`, [path.relative(config.uploadDir, f1.file)])).length).toBe(1);
    await runStorageGc({ log: () => {} });
    expect(existsSync(f1.file)).toBe(false);

    const f2 = await upload(owner, w);
    const { message: m2 } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'old file', attachmentIds: [f2.id] });
    await q(`UPDATE messages SET created_at = now() - interval '40 days' WHERE id=$1`, [m2.id]);
    await owner.ok('PATCH', `/w/${w}`, { settings: { messageRetentionDays: 30 } });
    await runRetention();
    await runStorageGc({ log: () => {} });
    expect(existsSync(f2.file)).toBe(false);

    const fresh = await upload(owner, w);
    const stale = await upload(owner, w);
    await q(`UPDATE attachments SET created_at = now() - interval '25 hours' WHERE id=$1`, [stale.id]);
    expect(await sweepUnattachedUploads()).toBeGreaterThanOrEqual(1);
    await runStorageGc({ log: () => {} });
    expect(existsSync(stale.file)).toBe(false);
    expect(existsSync(fresh.file)).toBe(true);

    // A key still referenced by a row is never removed, even if queued.
    await q(`INSERT INTO storage_gc (storage_key) VALUES ($1)`, [path.relative(config.uploadDir, fresh.file)]);
    const r = await runStorageGc({ log: () => {} });
    expect(r.kept).toBeGreaterThanOrEqual(1);
    expect(existsSync(fresh.file)).toBe(true);

    const f3 = await upload(owner, w);
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'kept until the workspace goes', attachmentIds: [f3.id] });
    await owner.ok('DELETE', `/w/${w}`);
    await runStorageGc({ log: () => {} });
    expect(existsSync(f3.file)).toBe(false);
    expect(existsSync(fresh.file)).toBe(false);
    expect(existsSync(path.join(config.uploadDir, w))).toBe(false);
  });
});

// ------------------------------------------------------------------ P0-9
describe('P0-9 placeholders and deleted users', () => {
  it('deleting a thread root leaves a placeholder; the last reply removes it; deleted users keep their messages', async () => {
    const owner = await signup(app, 'o@p09.test');
    const mem = await signup(app, 'm@p09.test');
    const w = await workspaceWith(app, owner, [mem]);
    const gen = await channel(owner, w, 'general');
    const { message: root } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'root' });
    const { message: reply } = await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'a reply', parentId: root.id });
    await mem.ok('POST', `/w/${w}/messages/${root.id}/reactions`, { emoji: '👍' });

    await owner.ok('DELETE', `/w/${w}/messages/${root.id}`);
    const t = await mem.ok('GET', `/w/${w}/messages/${root.id}/thread`);
    expect(t.parent).toMatchObject({ id: root.id, deleted: true, body: '', reactions: [] });
    expect(t.replies.map((r: any) => r.body)).toEqual(['a reply']);
    const page = await mem.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    expect(page.messages.find((m: any) => m.id === root.id).deleted).toBe(true);
    expect((await mem.req('PATCH', `/w/${w}/messages/${root.id}`, { body: 'revive' })).status).toBe(404);
    expect((await mem.req('POST', `/w/${w}/messages/${root.id}/reactions`, { emoji: '👍' })).status).toBe(404);

    await mem.ok('DELETE', `/w/${w}/messages/${reply.id}`);
    expect((await mem.req('GET', `/w/${w}/messages/${root.id}/thread`)).status).toBe(404);

    // Deleting an account keeps its messages, attributed to a deleted user.
    const { message: kept } = await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'still here' });
    await q(`DELETE FROM users WHERE id=$1`, [mem.userId]);
    const after = await owner.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    expect(after.messages.find((m: any) => m.id === kept.id)).toMatchObject({ body: 'still here', userId: DELETED_USER_ID, authorDeleted: true });
  });
});

// ------------------------------------------------------------------ P0-11
describe('P0-11 per-account brute-force limits', () => {
  it('2FA and email codes lock the account across IPs and email the owner once', async () => {
    const a = await signup(app, 'tfa@p11.test');
    const setupRes = await a.ok('POST', '/auth/2fa/setup');
    await a.ok('POST', '/auth/2fa/enable', { code: totp(setupRes.secret) });
    const step = await new Client(app).ok('POST', '/auth/login', { email: 'tfa@p11.test', password: 'password123' });
    mailbox.length = 0;
    let last: any;
    for (let i = 0; i < 12; i++) {
      last = await app.inject({
        method: 'POST',
        url: '/api/auth/2fa/verify',
        payload: { pendingToken: step.pendingToken, code: '000000' },
        remoteAddress: `10.1.0.${i + 1}`, // a fresh IP every time
      });
    }
    expect(last.statusCode).toBe(429);
    expect(last.json().code).toBe('account_locked');
    // Even the right code is refused while locked.
    const right = await app.inject({ method: 'POST', url: '/api/auth/2fa/verify', payload: { pendingToken: step.pendingToken, code: totp(setupRes.secret, Date.now() + 30_000) }, remoteAddress: '10.2.0.1' });
    expect(right.statusCode).toBe(429);
    expect(mailbox.filter((m) => m.to === 'tfa@p11.test' && /Too many attempts/.test(m.subject))).toHaveLength(1);

    await signup(app, 'code@p11.test');
    for (let i = 0; i < 11; i++) {
      last = await app.inject({ method: 'POST', url: '/api/auth/email-link/verify', payload: { email: 'code@p11.test', code: '123456' }, remoteAddress: `10.3.0.${i + 1}` });
    }
    expect(last.json().code).toBe('account_locked');

    for (let i = 0; i < 6; i++) {
      last = await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: 'code@p11.test' }, remoteAddress: `10.4.0.${i + 1}` });
    }
    expect(last.json().code).toBe('account_locked');
  });
});

// ------------------------------------------------------------------ P0-12
describe('P0-12 edits, reactions, pins and topics follow the posting rules', () => {
  it('archived channels are read-only, and edits can’t sneak in @channel', async () => {
    const owner = await signup(app, 'o@p12.test');
    const mem = await signup(app, 'm@p12.test');
    const third = await signup(app, 't@p12.test');
    const w = await workspaceWith(app, owner, [mem, third]);
    const ch = (await owner.ok('POST', `/w/${w}/channels`, { name: 'big', kind: 'public', memberIds: [mem.userId, third.userId] })).channel;
    const { message } = await mem.ok('POST', `/w/${w}/channels/${ch.id}/messages`, { body: 'hello' });

    await owner.ok('PATCH', `/w/${w}`, { settings: { largeChannelSize: 2, whoCanBroadcastInLargeChannels: 'admins' } });
    expect((await mem.req('POST', `/w/${w}/channels/${ch.id}/messages`, { body: '@channel hi' })).status).toBe(403);
    expect((await mem.req('PATCH', `/w/${w}/messages/${message.id}`, { body: '@channel sneaky' })).status).toBe(403);
    expect((await q(`SELECT broadcast FROM messages WHERE id=$1`, [message.id]))[0].broadcast).toBe(false);

    // DMs never broadcast, even when edited.
    const dm = (await mem.ok('POST', `/w/${w}/dms`, { userIds: [owner.userId] })).channel;
    const { message: dmMsg } = await mem.ok('POST', `/w/${w}/channels/${dm.id}/messages`, { body: 'hey' });
    await mem.ok('PATCH', `/w/${w}/messages/${dmMsg.id}`, { body: '@here hey' });
    expect((await q(`SELECT broadcast FROM messages WHERE id=$1`, [dmMsg.id]))[0].broadcast).toBe(false);

    await owner.ok('POST', `/w/${w}/channels/${ch.id}/archive`);
    const edit = await mem.req('PATCH', `/w/${w}/messages/${message.id}`, { body: 'edited' });
    expect(edit.status).toBe(403);
    expect(edit.body.code).toBe('channel_archived');
    expect((await mem.req('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: '🎉' })).status).toBe(403);
    expect((await mem.req('POST', `/w/${w}/messages/${message.id}/pin`)).status).toBe(403);
    expect((await mem.req('PATCH', `/w/${w}/channels/${ch.id}`, { topic: 'new topic' })).status).toBe(403);
    expect((await mem.req('DELETE', `/w/${w}/messages/${message.id}`)).status).toBe(403);
    // Admins can still moderate (delete) and unarchive.
    await owner.ok('DELETE', `/w/${w}/messages/${message.id}`);
    await owner.ok('POST', `/w/${w}/channels/${ch.id}/unarchive`);
    await mem.ok('PATCH', `/w/${w}/channels/${ch.id}`, { topic: 'back' });
  });
});

// ------------------------------------------------------------------ P0-15
describe('P0-15 owner-only policies', () => {
  it('admins can’t change security, retention, contact visibility, export or the AI key', async () => {
    const owner = await signup(app, 'o@p15.test');
    const admin = await signup(app, 'a@p15.test');
    const w = await workspaceWith(app, owner, [admin]);
    await owner.ok('PATCH', `/w/${w}/members/${admin.userId}`, { role: 'admin' });
    for (const settings of [
      { requireVerifiedEmail: true },
      { allowedSignInMethods: ['password'] },
      { allowedEmailDomains: ['p15.test'] },
      { messageRetentionDays: 30 },
      { showEmailTo: 'everyone' },
      { guestsCanMessageAnyone: true },
    ]) {
      expect((await admin.req('PATCH', `/w/${w}`, { settings })).status).toBe(403);
    }
    // Other policies are fine, and sending owner-only values unchanged (as the mobile app does) is too.
    const cur = (await admin.ok('GET', `/w/${w}`)).workspace.settings;
    await admin.ok('PATCH', `/w/${w}`, { settings: { ...cur, welcomeMessage: 'hi' } });
    expect((await admin.req('GET', `/w/${w}/export`)).status).toBe(403);
    expect((await admin.req('PUT', `/w/${w}/ai/key`, { apiKey: 'sk-ant-api03-good-key-0123456789' })).status).toBe(403);
    const gen = await channel(owner, w, 'general');
    expect((await admin.req('PUT', `/w/${w}/channels/${gen.id}/retention`, { retentionDays: 30 })).status).toBe(403);
    expect((await admin.req('POST', `/w/${w}/control/presets/client/apply`)).status).toBe(403); // retention + verified email
    await admin.ok('POST', `/w/${w}/control/presets/company/apply`); // no owner-only keys
    expect((await admin.req('DELETE', `/w/${w}`)).status).toBe(403);
    await owner.ok('PATCH', `/w/${w}`, { settings: { messageRetentionDays: 30, showEmailTo: 'admins' } });
    await owner.ok('GET', `/w/${w}/export`);
  });
});

// ------------------------------------------------------------------ P1-1
describe('P1-1 TRUST_PROXY', () => {
  it('parses booleans, hop counts and address lists', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    const hops = parseTrustProxy('1') as (a: string, h: number) => boolean;
    expect(hops('1.2.3.4', 0)).toBe(true);
    expect(hops('1.2.3.4', 1)).toBe(false);
    expect(parseTrustProxy('loopback,10.0.0.0/8')).toBe('loopback,10.0.0.0/8');
  });
});
