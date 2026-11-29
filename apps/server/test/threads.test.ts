import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { pool } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { setup, signup, workspaceWith, type Client } from './helpers';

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

function sock(token: string, wid: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => s.emit('workspace.subscribe', { workspaceId: wid }, (r: { ok: boolean }) => (r.ok ? resolve(s) : reject(new Error('subscribe failed')))));
  });
}
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const general = async (c: Client, w: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
const link = (w: string, m: any) => `https://chat.example.com/w/${w}/c/${m.channelId}/m/${m.id}`;

describe('history pages', () => {
  it('loads messages around a target, after a message, and centres replies on their thread', async () => {
    const a = await signup(app, 'a@page.test');
    const w = await workspaceWith(app, a);
    const gen = await general(a, w);
    const ids: string[] = [];
    for (let i = 0; i < 9; i++) {
      ids.push((await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `m${i}` })).message.id);
    }
    const r = await a.ok('GET', `/w/${w}/channels/${gen.id}/messages?around=${ids[4]}&limit=2`);
    expect(r.messages.map((m: any) => m.body)).toEqual(['m2', 'm3', 'm4', 'm5', 'm6']);
    expect(r.hasMore).toBe(true);
    expect(r.hasMoreAfter).toBe(true);
    const edge = await a.ok('GET', `/w/${w}/channels/${gen.id}/messages?around=${ids[8]}&limit=2`);
    expect(edge.hasMoreAfter).toBe(false);
    const after = await a.ok('GET', `/w/${w}/channels/${gen.id}/messages?after=${ids[6]}&limit=5`);
    expect(after.messages.map((m: any) => m.body)).toEqual(['m7', 'm8']);
    expect(after.hasMoreAfter).toBe(false);

    const reply = (await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'r', parentId: ids[1] })).message;
    const around = await a.ok('GET', `/w/${w}/channels/${gen.id}/messages?around=${reply.id}&limit=1`);
    expect(around.messages.map((m: any) => m.body)).toEqual(['m0', 'm1', 'm2']);
    // single message lookup for permalinks
    const one = await a.ok('GET', `/w/${w}/messages/${reply.id}`);
    expect(one.message.parentId).toBe(ids[1]);
    expect(one.channel.id).toBe(gen.id);
    // the target must be in that channel
    const { channel: other } = await a.ok('POST', `/w/${w}/channels`, { name: 'other', kind: 'public' });
    expect((await a.req('GET', `/w/${w}/channels/${other.id}/messages?around=${ids[0]}`)).status).toBe(404);
  });
});

describe('also send to channel', () => {
  it('shows the reply in the timeline, counts it unread and follows the posting policy', async () => {
    const o = await signup(app, 'o@also.test');
    const m = await signup(app, 'm@also.test');
    const w = await workspaceWith(app, o, [m]);
    const gen = await general(o, w);
    const root = (await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'root' })).message;
    await o.ok('POST', `/w/${w}/channels/${gen.id}/read`);
    await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'quiet', parentId: root.id });
    const { message } = await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'loud', parentId: root.id, alsoInChannel: true });
    expect(message.alsoInChannel).toBe(true);
    const list = (await o.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.map((x: any) => x.body);
    expect(list).toEqual(['root', 'loud']);
    const side = (await o.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === gen.id);
    expect(side.unreadCount).toBe(1);
    expect((await o.ok('GET', `/w/${w}/messages/${root.id}/thread`)).replies).toHaveLength(2);
    expect((await m.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'x', alsoInChannel: true })).status).toBe(400);

    // announcement channel: members can't broadcast replies
    const { channel: ann } = await o.ok('POST', `/w/${w}/channels`, { name: 'ann', kind: 'public', memberIds: [m.userId] });
    await o.ok('PATCH', `/w/${w}/channels/${ann.id}`, { postingPolicy: 'admins' });
    const a1 = (await o.ok('POST', `/w/${w}/channels/${ann.id}/messages`, { body: 'news' })).message;
    expect((await m.req('POST', `/w/${w}/channels/${ann.id}/messages`, { body: 'x', parentId: a1.id, alsoInChannel: true })).status).toBe(403);
  });
});

describe('sharing and permalinks', () => {
  it('quotes originals only for people who can see them', async () => {
    const o = await signup(app, 'o@share.test', 'Owner');
    const m = await signup(app, 'm@share.test', 'Member');
    const g = await signup(app, 'g@share.test', 'Guest');
    const w = await workspaceWith(app, o, [m]);
    const { invite } = await o.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [(await general(o, w)).id] });
    await g.ok('POST', `/invites/${invite.token}/accept`);
    const gen = await general(o, w);
    const { channel: secret } = await o.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    const { channel: pub } = await o.ok('POST', `/w/${w}/channels`, { name: 'pub', kind: 'public' });
    const hidden = (await o.ok('POST', `/w/${w}/channels/${secret.id}/messages`, { body: 'classified' })).message;
    const open = (await o.ok('POST', `/w/${w}/channels/${pub.id}/messages`, { body: 'public info' })).message;

    // share private message into #general
    const { message: share } = await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'fyi', sharedMessageId: hidden.id });
    expect(share.sharedMessageId).toBe(hidden.id);
    expect(share.shared).toMatchObject({ available: true, message: { body: 'classified', channelName: 'secret' } });
    const forMember = (await m.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.find((x: any) => x.id === share.id);
    expect(forMember.shared).toEqual({ available: false, id: hidden.id });
    expect(JSON.stringify(forMember)).not.toContain('classified');

    // empty comment is fine for a share; member can't share what they can't see
    await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '', sharedMessageId: open.id });
    expect((await m.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '', sharedMessageId: hidden.id })).status).toBe(404);

    // links to messages unfurl per viewer: public for members, never for guests or non-members of private
    const body = `see ${link(w, hidden)} and ${link(w, open)}`;
    const { message: linked } = await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body });
    expect(linked.unfurls.map((u: any) => u.id)).toEqual([hidden.id, open.id]);
    const mView = (await m.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.find((x: any) => x.id === linked.id);
    expect(mView.unfurls.map((u: any) => u.id)).toEqual([open.id]);
    const gView = (await g.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.find((x: any) => x.id === linked.id);
    expect(gView.unfurls).toEqual([]);
    expect(JSON.stringify(gView.unfurls)).not.toContain('public info');

    // deleting the original leaves "unavailable"
    await o.ok('DELETE', `/w/${w}/messages/${hidden.id}`);
    const after = (await o.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.find((x: any) => x.id === share.id);
    expect(after.shared).toEqual({ available: false, id: hidden.id });
  });

  it('never resolves messages from another workspace', async () => {
    const a = await signup(app, 'a@xshare.test');
    const b = await signup(app, 'b@xshare.test');
    const wa = await workspaceWith(app, a);
    const wb = await workspaceWith(app, b, [a]);
    const genB = await general(b, wb);
    const secret = (await b.ok('POST', `/w/${wb}/channels/${genB.id}/messages`, { body: 'b-only' })).message;
    const genA = await general(a, wa);
    expect((await a.req('POST', `/w/${wa}/channels/${genA.id}/messages`, { body: '', sharedMessageId: secret.id })).status).toBe(404);
    expect((await a.req('GET', `/w/${wa}/messages/${secret.id}`)).status).toBe(404);
    // a pasted link from the other workspace (even with the current workspace id swapped in) doesn't unfurl
    const { message } = await a.ok('POST', `/w/${wa}/channels/${genA.id}/messages`, {
      body: `${link(wb, secret)} https://x.test/w/${wa}/c/${genB.id}/m/${secret.id}`,
    });
    expect(message.unfurls).toEqual([]);
  });

  it('sends per-viewer refs over realtime and keeps them out of channel broadcasts', async () => {
    const o = await signup(app, 'o@rtshare.test');
    const m = await signup(app, 'm@rtshare.test');
    const w = await workspaceWith(app, o, [m]);
    const gen = await general(o, w);
    const { channel: secret } = await o.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    const hidden = (await o.ok('POST', `/w/${w}/channels/${secret.id}/messages`, { body: 'classified' })).message;
    const so = await sock(o.token, w);
    const sm = await sock(m.token, w);
    const got: Record<string, any[]> = { o: [], m: [] };
    for (const [k, s] of [['o', so], ['m', sm]] as const) {
      s.on('message.created', (p) => got[k].push(['created', p]));
      s.on('message.refs', (p) => got[k].push(['refs', p]));
    }
    await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'fyi', sharedMessageId: hidden.id });
    await wait();
    expect(JSON.stringify(got.m)).not.toContain('classified');
    expect(got.m.find(([k]) => k === 'refs')[1].shared).toEqual({ available: false, id: hidden.id });
    expect(got.o.find(([k]) => k === 'refs')[1].shared.message.body).toBe('classified');
    expect(got.o.find(([k]) => k === 'created')[1].message.shared).toBeUndefined();
  });
});

describe('thread following', () => {
  it('auto-follows, tracks unread per thread, lists unread first and syncs devices', async () => {
    const o = await signup(app, 'o@follow.test');
    const m = await signup(app, 'm@follow.test');
    const x = await signup(app, 'x@follow.test');
    const w = await workspaceWith(app, o, [m, x]);
    const gen = await general(o, w);
    const t1 = (await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'thread one' })).message;
    const t2 = (await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'thread two' })).message;
    const so = await sock(o.token, w);
    const updates: any[] = [];
    so.on('thread.updated', (p) => updates.push(p));

    // nobody follows a thread with no replies
    expect((await o.ok('GET', `/w/${w}/threads`)).threads).toHaveLength(0);
    await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'reply 1', parentId: t1.id });
    await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'own reply', parentId: t2.id });
    await wait();
    // the root author follows t1 and has one unread; the replier follows too (and has read it)
    let list = await o.ok('GET', `/w/${w}/threads`);
    expect(list.threads.map((t: any) => [t.root.body, t.unreadCount])).toEqual([
      ['thread one', 1],
      ['thread two', 0],
    ]);
    expect(list.unreadThreads).toBe(1);
    expect(list.threads[0].replies.map((r: any) => r.body)).toEqual(['reply 1']);
    expect((await o.ok('GET', `/w/${w}/threads/unread`)).unreadThreads).toBe(1);
    expect((await m.ok('GET', `/w/${w}/threads/${t1.id}`)).state).toMatchObject({ following: true, unreadCount: 0 });
    expect(updates.some((u) => u.threadId === t1.id && u.unreadCount === 1 && u.unreadThreads === 1)).toBe(true);

    // reading syncs
    expect((await o.ok('POST', `/w/${w}/threads/${t1.id}/read`)).state.unreadCount).toBe(0);
    await wait();
    expect(updates.at(-1)).toMatchObject({ threadId: t1.id, unreadCount: 0, unreadThreads: 0 });

    // unfollow: no longer listed, and further replies don't re-follow the root author
    await o.ok('DELETE', `/w/${w}/threads/${t1.id}/follow`);
    await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'reply 2', parentId: t1.id });
    list = await o.ok('GET', `/w/${w}/threads`);
    expect(list.threads.map((t: any) => t.root.body)).toEqual(['thread two']);
    // …but a mention does
    await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `hey <@${o.userId}>`, parentId: t1.id });
    list = await o.ok('GET', `/w/${w}/threads`);
    expect(list.threads[0]).toMatchObject({ threadId: t1.id, unreadCount: 2 });
    // x was never involved
    expect((await x.ok('GET', `/w/${w}/threads`)).threads).toHaveLength(0);
    await x.ok('POST', `/w/${w}/threads/${t2.id}/follow`);
    expect((await x.ok('GET', `/w/${w}/threads`)).threads.map((t: any) => t.threadId)).toEqual([t2.id]);

    // mark unread from a reply, then read all
    const t2replies = (await o.ok('GET', `/w/${w}/messages/${t2.id}/thread`)).replies;
    await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'late', parentId: t2.id });
    await o.ok('POST', `/w/${w}/threads/${t2.id}/read`);
    await o.ok('POST', `/w/${w}/messages/${t2replies[0].id}/unread`);
    expect((await o.ok('GET', `/w/${w}/threads/${t2.id}`)).state.unreadCount).toBe(1); // own reply doesn't count
    await o.ok('POST', `/w/${w}/threads/read-all`);
    expect((await o.ok('GET', `/w/${w}/threads/unread`)).unreadThreads).toBe(0);
  });

  it('drops threads from channels you can no longer see', async () => {
    const o = await signup(app, 'o@leave.test');
    const m = await signup(app, 'm@leave.test');
    const w = await workspaceWith(app, o, [m]);
    const { channel } = await o.ok('POST', `/w/${w}/channels`, { name: 'priv', kind: 'private', memberIds: [m.userId] });
    const root = (await m.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'root' })).message;
    await o.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'r', parentId: root.id });
    expect((await m.ok('GET', `/w/${w}/threads/unread`)).unreadThreads).toBe(1);
    await m.ok('POST', `/w/${w}/channels/${channel.id}/leave`);
    expect((await m.ok('GET', `/w/${w}/threads`)).threads).toHaveLength(0);
    expect((await m.ok('GET', `/w/${w}/threads/unread`)).unreadThreads).toBe(0);
    expect((await m.req('POST', `/w/${w}/threads/${root.id}/follow`)).status).toBe(404);
  });
});

describe('unread tools', () => {
  it('marks a channel unread from a message and everything read at once', async () => {
    const o = await signup(app, 'o@unread.test');
    const m = await signup(app, 'm@unread.test');
    const w = await workspaceWith(app, o, [m]);
    const gen = await general(o, w);
    const msgs = [];
    for (const body of ['one', `two <@${m.userId}>`, 'three']) msgs.push((await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body })).message);
    await m.ok('POST', `/w/${w}/channels/${gen.id}/read`);
    const sm = await sock(m.token, w);
    const events: any[] = [];
    sm.on('channel.unread', (p) => events.push(['unread', p]));
    sm.on('channel.read', (p) => events.push(['read', p]));

    const r = await m.ok('POST', `/w/${w}/messages/${msgs[1].id}/unread`);
    expect(r.threadId).toBeNull();
    expect(new Date(r.lastReadAt) < new Date(msgs[1].createdAt)).toBe(true);
    let side = (await m.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === gen.id);
    expect([side.unreadCount, side.mentionCount]).toEqual([2, 1]);
    await wait();
    expect(events[0]).toEqual(['unread', expect.objectContaining({ channelId: gen.id, unreadCount: 2, mentionCount: 1 })]);

    await m.ok('POST', `/w/${w}/read-all`);
    side = (await m.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === gen.id);
    expect(side.unreadCount).toBe(0);
    await wait();
    expect(events.filter(([k]) => k === 'read').map(([, p]) => p.channelId)).toContain(gen.id);

    // only members can mark unread; outsiders can't touch other workspaces
    const { channel: pub } = await o.ok('POST', `/w/${w}/channels`, { name: 'pub2', kind: 'public' });
    const pm = (await o.ok('POST', `/w/${w}/channels/${pub.id}/messages`, { body: 'hi' })).message;
    expect((await m.req('POST', `/w/${w}/messages/${pm.id}/unread`)).status).toBe(403);
    const eve = await signup(app, 'eve@unread.test');
    const we = await workspaceWith(app, eve);
    expect((await eve.req('POST', `/w/${we}/messages/${pm.id}/unread`)).status).toBe(404);
    expect((await eve.req('GET', `/w/${we}/threads/${pm.id}`)).status).toBe(404);
  });
});
