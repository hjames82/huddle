import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { runRetention } from '../src/jobs';
import { setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
beforeAll(async () => { app = await setup(); });
afterAll(async () => { await app.close(); await pool.end(); });

describe('auth', () => {
  it('registers, logs in, rejects bad password and duplicate email', async () => {
    const a = await signup(app, 'auth@x.test');
    expect((await a.ok('GET', '/me')).user.email).toBe('auth@x.test');
    expect((await a.req('POST', '/auth/login', { email: 'auth@x.test', password: 'nope' })).status).toBe(401);
    expect((await a.req('POST', '/auth/register', { email: 'AUTH@x.test', password: 'password123', displayName: 'x' })).status).toBe(409);
    a.token = '';
    expect((await a.req('GET', '/me')).status).toBe(401);
  });
});

describe('tenant isolation', () => {
  it('a member of workspace A cannot see anything in workspace B', async () => {
    const alice = await signup(app, 'alice@iso.test');
    const bob = await signup(app, 'bob@iso.test');
    const wa = await workspaceWith(app, alice);
    const wb = await workspaceWith(app, bob);
    const { channels } = await bob.ok('GET', `/w/${wb}/channels`);
    const general = channels.find((c: any) => c.name === 'general');
    const { message } = await bob.ok('POST', `/w/${wb}/channels/${general.id}/messages`, { body: 'secret' });

    expect((await alice.req('GET', `/w/${wb}`)).status).toBe(404);
    expect((await alice.req('GET', `/w/${wb}/channels/${general.id}/messages`)).status).toBe(404);
    // Even using her own workspace id with B's channel/message ids:
    expect((await alice.req('GET', `/w/${wa}/channels/${general.id}/messages`)).status).toBe(404);
    expect((await alice.req('PATCH', `/w/${wa}/messages/${message.id}`, { body: 'hacked' })).status).toBe(404);
    expect((await alice.req('POST', `/w/${wa}/messages/${message.id}/reactions`, { emoji: '👍' })).status).toBe(404);
    expect((await alice.ok('GET', `/w/${wa}/search?q=secret`)).results).toHaveLength(0);
    // DMs can't include outsiders
    expect((await alice.req('POST', `/w/${wa}/dms`, { userIds: [bob.userId] })).status).toBe(400);
  });
});

describe('channels & messaging', () => {
  it('full message lifecycle with threads, reactions, pins, unread counts', async () => {
    const owner = await signup(app, 'o@msg.test', 'Owner');
    const mem = await signup(app, 'm@msg.test', 'Member');
    const w = await workspaceWith(app, owner, [mem]);
    const { channels } = await mem.ok('GET', `/w/${w}/channels`);
    expect(channels.map((c: any) => c.name).sort()).toEqual(['general', 'random']); // auto-joined defaults
    const gen = channels.find((c: any) => c.name === 'general');

    const { message } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `hi <@${mem.userId}> **bold**` });
    expect(message.mentions).toEqual([mem.userId]);
    let side = (await mem.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === gen.id);
    expect(side.unreadCount).toBe(1);
    expect(side.mentionCount).toBe(1);
    await mem.ok('POST', `/w/${w}/channels/${gen.id}/read`);
    side = (await mem.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === gen.id);
    expect(side.unreadCount).toBe(0);

    // thread
    await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'reply', parentId: message.id });
    const thread = await owner.ok('GET', `/w/${w}/messages/${message.id}/thread`);
    expect(thread.parent.replyCount).toBe(1);
    expect(thread.replies[0].body).toBe('reply');
    const act = await owner.ok('GET', `/w/${w}/activity`);
    expect(act.items[0].kind).toBe('thread_reply');
    // replies are not in the channel timeline
    expect((await owner.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages).toHaveLength(1);

    // reactions toggle
    let r = await mem.ok('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: '👍' });
    expect(r.reactions).toEqual([{ emoji: '👍', userIds: [mem.userId] }]);
    r = await mem.ok('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: '👍' });
    expect(r.reactions).toEqual([]);

    // pins + saved
    await mem.ok('POST', `/w/${w}/messages/${message.id}/pin`);
    expect((await mem.ok('GET', `/w/${w}/channels/${gen.id}/pins`)).messages).toHaveLength(1);
    await mem.ok('POST', `/w/${w}/messages/${message.id}/save`);
    expect((await mem.ok('GET', `/w/${w}/saved`)).items[0].message.id).toBe(message.id);

    // edit: only author
    expect((await mem.req('PATCH', `/w/${w}/messages/${message.id}`, { body: 'x' })).status).toBe(403);
    const edited = await owner.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: 'edited text' });
    expect(edited.message.editedAt).toBeTruthy();

    // search
    expect((await mem.ok('GET', `/w/${w}/search?q=edited`)).results).toHaveLength(1);

    // delete: member can't delete others', owner can delete any
    expect((await mem.req('DELETE', `/w/${w}/messages/${message.id}`)).status).toBe(403);
    expect((await owner.req('DELETE', `/w/${w}/messages/${message.id}`)).status).toBe(204);
  });

  it('private channels are invisible to non-members; DMs are reused', async () => {
    const owner = await signup(app, 'o@priv.test');
    const a = await signup(app, 'a@priv.test');
    const b = await signup(app, 'b@priv.test');
    const w = await workspaceWith(app, owner, [a, b]);
    const { channel } = await a.ok('POST', `/w/${w}/channels`, { name: 'Secret Plans', kind: 'private' });
    expect(channel.name).toBe('secret-plans');
    expect((await b.req('GET', `/w/${w}/channels/${channel.id}`)).status).toBe(404);
    expect((await b.ok('GET', `/w/${w}/channels/browse`)).channels.find((c: any) => c.id === channel.id)).toBeUndefined();
    await a.ok('POST', `/w/${w}/channels/${channel.id}/members`, { userIds: [b.userId] });
    expect((await b.req('GET', `/w/${w}/channels/${channel.id}`)).status).toBe(200);

    const d1 = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
    const d2 = await b.ok('POST', `/w/${w}/dms`, { userIds: [a.userId] });
    expect(d1.channel.id).toBe(d2.channel.id);
    expect(d1.channel.kind).toBe('dm');
    await a.ok('POST', `/w/${w}/channels/${d1.channel.id}/messages`, { body: 'psst' });
    expect((await owner.req('GET', `/w/${w}/channels/${d1.channel.id}/messages`)).status).toBe(404);
    const side = (await b.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === d1.channel.id);
    expect(side.mentionCount).toBe(1); // DMs count as mentions
  });

  it('posting in a public channel you have not joined joins it', async () => {
    const owner = await signup(app, 'o@join.test');
    const a = await signup(app, 'a@join.test');
    const w = await workspaceWith(app, owner, [a]);
    const { channel } = await owner.ok('POST', `/w/${w}/channels`, { name: 'eng', kind: 'public' });
    await a.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'hello' });
    expect((await a.ok('GET', `/w/${w}/channels`)).channels.some((c: any) => c.id === channel.id)).toBe(true);
  });
});

describe('workspace controls', () => {
  it('admins set policies; members are bound by them', async () => {
    const owner = await signup(app, 'o@pol.test');
    const mem = await signup(app, 'm@pol.test');
    const w = await workspaceWith(app, owner, [mem]);
    expect((await mem.req('PATCH', `/w/${w}`, { settings: { allowGuests: false } })).status).toBe(403);
    await owner.ok('PATCH', `/w/${w}`, {
      settings: {
        whoCanCreatePublicChannels: 'admins',
        whoCanInvite: 'admins',
        messageEditWindowMinutes: 0,
        whoCanDeleteMessages: 'admins_only',
        allowDirectMessages: false,
        features: { reactions: false },
      },
    });
    expect((await mem.req('POST', `/w/${w}/channels`, { name: 'x', kind: 'public' })).status).toBe(403);
    expect((await mem.req('POST', `/w/${w}/channels`, { name: 'x', kind: 'private' })).status).toBe(200);
    expect((await mem.req('POST', `/w/${w}/invites`, {})).status).toBe(403);
    expect((await mem.req('POST', `/w/${w}/dms`, { userIds: [owner.userId] })).status).toBe(403);
    const gen = (await mem.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
    const { message } = await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'mine' });
    expect((await mem.req('PATCH', `/w/${w}/messages/${message.id}`, { body: 'x' })).status).toBe(403);
    expect((await mem.req('DELETE', `/w/${w}/messages/${message.id}`)).status).toBe(403);
    expect((await mem.req('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: '👍' })).status).toBe(403);
    // unknown settings keys rejected
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { bogus: 1 } })).status).toBe(400);
    // announcement-only channel
    await owner.ok('PATCH', `/w/${w}/channels/${gen.id}`, { postingPolicy: 'admins' });
    expect((await mem.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'hi' })).status).toBe(403);
    const log = await owner.ok('GET', `/w/${w}/audit-log`);
    expect(log.entries.map((e: any) => e.action)).toContain('workspace.updated');
    expect((await mem.req('GET', `/w/${w}/audit-log`)).status).toBe(403);
  });

  it('role changes, deactivation and owner protection', async () => {
    const owner = await signup(app, 'o@role.test');
    const admin = await signup(app, 'a@role.test');
    const mem = await signup(app, 'm@role.test');
    const w = await workspaceWith(app, owner, [admin, mem]);
    await owner.ok('PATCH', `/w/${w}/members/${admin.userId}`, { role: 'admin' });
    expect((await admin.req('PATCH', `/w/${w}/members/${owner.userId}`, { role: 'member' })).status).toBe(403);
    expect((await admin.req('PATCH', `/w/${w}/members/${mem.userId}`, { role: 'owner' })).status).toBe(403);
    await admin.ok('PATCH', `/w/${w}/members/${mem.userId}`, { deactivated: true });
    expect((await mem.req('GET', `/w/${w}/channels`)).status).toBe(404);
    expect((await owner.req('DELETE', `/w/${w}/members/me`)).status).toBe(400); // last owner can't leave
  });

  it('guests only see the channels they were invited to', async () => {
    const owner = await signup(app, 'o@guest.test');
    const g = await signup(app, 'g@guest.test');
    const { workspace } = await owner.ok('POST', '/workspaces', { name: 'G' });
    const w = workspace.id;
    const { channel } = await owner.ok('POST', `/w/${w}/channels`, { name: 'client', kind: 'public' });
    expect((await owner.req('POST', `/w/${w}/invites`, { role: 'guest' })).status).toBe(400);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [channel.id] });
    await g.ok('POST', `/invites/${invite.token}/accept`);
    const { channels } = await g.ok('GET', `/w/${w}/channels`);
    expect(channels.map((c: any) => c.name)).toEqual(['client']);
    const gen = (await owner.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
    expect((await g.req('GET', `/w/${w}/channels/${gen.id}/messages`)).status).toBe(404);
    expect((await g.ok('GET', `/w/${w}/channels/browse`)).channels).toEqual([]);
    expect((await g.req('POST', `/w/${w}/channels`, { name: 'x', kind: 'private' })).status).toBe(403);
    // turning guests off blocks new guest invites
    await owner.ok('PATCH', `/w/${w}`, { settings: { allowGuests: false } });
    expect((await owner.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [channel.id] })).status).toBe(403);
  });

  it('email domain restrictions and auto-join', async () => {
    const owner = await signup(app, 'o@corp.test');
    const outsider = await signup(app, 'x@other.test');
    const insider = await signup(app, 'i@corp.test');
    const { workspace } = await owner.ok('POST', '/workspaces', { name: 'Corp' });
    const w = workspace.id;
    await owner.ok('PATCH', `/w/${w}`, { settings: { allowedEmailDomains: ['corp.test'], autoJoinAllowedDomains: true } });
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, {});
    expect((await outsider.req('POST', `/invites/${invite.token}/accept`)).status).toBe(403);
    expect((await owner.req('POST', `/w/${w}/invites`, { email: 'z@other.test' })).status).toBe(400);
    expect((await outsider.ok('GET', '/workspaces/joinable')).workspaces).toHaveLength(0);
    // harden (P0-5): domain auto-join needs a confirmed address (it used to trust any registered email).
    expect((await insider.ok('GET', '/workspaces/joinable')).workspaces).toHaveLength(0);
    expect((await insider.req('POST', `/workspaces/${w}/join`)).status).toBe(403);
    await pool.query(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [insider.userId]);
    const j = await insider.ok('GET', '/workspaces/joinable');
    expect(j.workspaces.map((x: any) => x.id)).toEqual([w]);
    await insider.ok('POST', `/workspaces/${w}/join`);
    expect((await insider.ok('GET', `/w/${w}/channels`)).channels.length).toBe(2);
  });

  it('invites can be revoked and email invites are single-use', async () => {
    const owner = await signup(app, 'o@inv.test');
    const a = await signup(app, 'a@inv.test');
    const { workspace } = await owner.ok('POST', '/workspaces', { name: 'Inv' });
    const w = workspace.id;
    const r1 = await owner.ok('POST', `/w/${w}/invites`, {});
    await owner.ok('DELETE', `/w/${w}/invites/${r1.invite.id}`);
    expect((await a.req('GET', `/invites/${r1.invite.token}`)).status).toBe(404);
    const r2 = await owner.ok('POST', `/w/${w}/invites`, { email: 'a@inv.test' });
    await a.ok('POST', `/invites/${r2.invite.token}/accept`);
    expect((await a.req('GET', `/invites/${r2.invite.token}`)).status).toBe(404);
  });

  it('retention policy deletes old messages', async () => {
    const owner = await signup(app, 'o@ret.test');
    const { workspace } = await owner.ok('POST', '/workspaces', { name: 'Ret' });
    const w = workspace.id;
    const gen = (await owner.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
    const { message: old } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'old' });
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'new' });
    await pool.query(`UPDATE messages SET created_at = now() - interval '40 days' WHERE id=$1`, [old.id]);
    await owner.ok('PATCH', `/w/${w}`, { settings: { messageRetentionDays: 30 } });
    await runRetention();
    const { messages } = await owner.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    expect(messages.map((m: any) => m.body)).toEqual(['new']);
  });

  it('stats and export work for admins', async () => {
    const owner = await signup(app, 'o@stat.test');
    const { workspace } = await owner.ok('POST', '/workspaces', { name: 'Stat' });
    const s = await owner.ok('GET', `/w/${workspace.id}/stats`);
    expect(s.stats.members).toBe(1);
    expect(s.stats.messagesByDay).toHaveLength(14);
    const e = await owner.ok('GET', `/w/${workspace.id}/export`);
    expect(e.channels.length).toBe(2);
  });
});
