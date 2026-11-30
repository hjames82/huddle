import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { pool, q } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { notifyMessage, runEmailDigests } from '../src/lib/notify';
import { mailbox, setup, signup, workspaceWith, type Client } from './helpers';

/**
 * clients: client guests and client channels. Client A (Acme) and client B (Globex) share a
 * client channel with staff. A must never learn anything about B — on any surface.
 */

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

const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));

function sock(token: string, wid: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => s.emit('workspace.subscribe', { workspaceId: wid }, (r: { ok: boolean }) => (r.ok ? resolve(s) : reject(new Error('subscribe failed')))));
  });
}

function record(s: Socket) {
  const got: { ev: string; p: any }[] = [];
  s.onAny((ev, p) => got.push({ ev, p }));
  return got;
}

function multipart(name: string, type: string, content: string) {
  const boundary = '----clientstest';
  const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function upload(c: Client, w: string, name: string) {
  const mp = multipart(name, 'text/plain', `contents of ${name}`);
  const r = await app.inject({ method: 'POST', url: `/api/w/${w}/files`, ...mp, headers: { ...mp.headers, authorization: `Bearer ${c.token}` } });
  return r.json().attachment;
}

async function v1(token: string, method: string, body: Record<string, unknown> = {}) {
  const res = await app.inject({ method: 'POST', url: `/api/v1/${method}`, payload: body, headers: { authorization: `Bearer ${token}` } });
  return res.json();
}

async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const res = await app.inject({
    method: 'POST',
    url: '/mcp',
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
  });
  const body = res.body.startsWith('{') ? res.json() : JSON.parse(res.body.split('\n').find((l) => l.startsWith('data:'))!.slice(5));
  return body.result?.content?.[0]?.text ?? JSON.stringify(body);
}

async function acceptClient(owner: Client, w: string, email: string, company: string, channelIds: string[], name?: string) {
  const r = await owner.ok('POST', `/w/${w}/clients/invites`, { emails: [email], company, channelIds });
  const c = await signup(app, email, name);
  const token = r.invites[0].url.split('/invite/')[1];
  await c.ok('POST', `/invites/${token}/accept`);
  return c;
}

let k = 0;
/** A workspace with staff (owner, sam), a client channel, client A + A2 (Acme), client B (Globex). */
async function world() {
  k++;
  const owner = await signup(app, `owner${k}@cl.test`, 'Olivia');
  const sam = await signup(app, `sam${k}@cl.test`, 'Sam');
  const w = await workspaceWith(app, owner, [sam]);
  const { channel: proj } = await owner.ok('POST', `/w/${w}/client-channels`, { name: `proj-${k}`, memberIds: [sam.userId] });
  const { channel: internal } = await owner.ok('POST', `/w/${w}/channels`, { name: `internal-${k}`, kind: 'private', memberIds: [sam.userId] });
  const general = (await owner.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
  const a = await acceptClient(owner, w, `alice${k}@acme.test`, 'Acme', [proj.id], 'Alice');
  const a2 = await acceptClient(owner, w, `andy${k}@acme.test`, 'Acme', [proj.id], 'Andy');
  const b = await acceptClient(owner, w, `bella${k}@globex.test`, 'Globex', [proj.id], 'Bella');
  return { owner, sam, w, proj, internal, general, a, a2, b };
}

const bodies = (msgs: any[]) => msgs.map((m) => m.body);
const post = async (c: Client, w: string, cid: string, body: string, extra: Record<string, unknown> = {}) =>
  (await c.ok('POST', `/w/${w}/channels/${cid}/messages`, { body, ...extra })).message;

// ======================================================================== setup & admin

describe('client invites and client channels', () => {
  it('invites clients into client channels only, labels them, and audits every step', async () => {
    const { owner, sam, w, proj, internal, a, b } = await world();
    // Members list shows the client badge data.
    const members = (await owner.ok('GET', `/w/${w}/members`)).members;
    const alice = members.find((m: any) => m.userId === a.userId);
    expect(alice).toMatchObject({ role: 'guest', isClient: true, clientCompany: 'Acme' });
    // The channel is a client channel.
    expect((await owner.ok('GET', `/w/${w}/channels/${proj.id}`)).channel.clientChannel).toBe(true);
    // Admin → Clients, grouped by company.
    const { companies } = await owner.ok('GET', `/w/${w}/clients`);
    expect(companies.map((c: any) => c.company)).toEqual(['Acme', 'Globex']);
    expect(companies[0].members.map((m: any) => m.displayName)).toEqual(['Alice', 'Andy']);
    expect((await sam.req('GET', `/w/${w}/clients`)).status).toBe(403);
    // Invites to a non-client channel are refused, and clients can't be added to one.
    expect((await owner.req('POST', `/w/${w}/clients/invites`, { emails: ['x@y.test'], company: 'Y', channelIds: [internal.id] })).status).toBe(400);
    const add = await owner.req('POST', `/w/${w}/channels/${internal.id}/members`, { userIds: [a.userId] });
    expect(add.status).toBe(400);
    expect(add.body.code).toBe('client_channel_required');
    // A channel with clients in it can't stop being a client channel; a plain member can't change it.
    expect((await owner.req('PUT', `/w/${w}/channels/${proj.id}/client-channel`, { clientChannel: false })).status).toBe(400);
    expect((await sam.req('PUT', `/w/${w}/channels/${internal.id}/client-channel`, { clientChannel: true })).status).toBe(403);
    // Managers can mark their channel; then clients can be added to it (audited).
    await owner.ok('PUT', `/w/${w}/channels/${internal.id}/client-channel`, { clientChannel: true });
    await owner.ok('POST', `/w/${w}/channels/${internal.id}/members`, { userIds: [b.userId] });
    await owner.ok('DELETE', `/w/${w}/channels/${internal.id}/members/${b.userId}`);
    const audit = await q(`SELECT action, metadata FROM audit_log WHERE workspace_id=$1 ORDER BY created_at`, [w]);
    const actions = audit.map((r) => r.action);
    expect(actions.filter((x) => x === 'client.invited')).toHaveLength(3);
    expect(actions.filter((x) => x === 'client.joined')).toHaveLength(3);
    expect(actions).toContain('client.added');
    expect(actions).toContain('client.removed');
    expect(actions).toContain('channel.client_channel_changed');
    // Clients can't invite or create client channels.
    expect((await a.req('POST', `/w/${w}/clients/invites`, { emails: ['z@z.test'], company: 'Z', channelIds: [proj.id] })).status).toBe(403);
    expect((await a.req('POST', `/w/${w}/client-channels`, { name: 'nope' })).status).toBe(403);
  });

  it('turning a guest into a client needs every channel they are in to be a client channel', async () => {
    const { owner, w, proj, general } = await world();
    const g = await signup(app, `guest${k}@cl.test`);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [general.id] });
    await g.ok('POST', `/invites/${invite.token}/accept`);
    expect((await owner.req('PATCH', `/w/${w}/clients/${g.userId}`, { isClient: true, company: 'Initech' })).status).toBe(400);
    await owner.ok('DELETE', `/w/${w}/channels/${general.id}/members/${g.userId}`).catch(() => {});
    await q(`DELETE FROM channel_members WHERE user_id=$1 AND channel_id=$2`, [g.userId, general.id]);
    await owner.ok('POST', `/w/${w}/channels/${proj.id}/members`, { userIds: [g.userId] });
    const { member } = await owner.ok('PATCH', `/w/${w}/clients/${g.userId}`, { isClient: true, company: 'Initech' });
    expect(member).toMatchObject({ isClient: true, clientCompany: 'Initech' });
  });
});

// ======================================================================== REST visibility

describe('client isolation over REST', () => {
  it('history, threads, reactions, files, permalinks: a client only sees staff, themselves and their own company', async () => {
    const { owner, sam, w, proj, internal, a, a2, b } = await world();
    const staffMsg = await post(owner, w, proj.id, 'Kickoff agenda');
    const aMsg = await post(a, w, proj.id, 'Acme budget is 10k');
    const bMsg = await post(b, w, proj.id, 'Globex budget is 99k');
    await post(a2, w, proj.id, 'Acme colleague here');
    // B reacts to staff, replies in the staff thread, and uploads a file.
    await b.ok('POST', `/w/${w}/messages/${staffMsg.id}/reactions`, { emoji: 'tada' });
    await a.ok('POST', `/w/${w}/messages/${staffMsg.id}/reactions`, { emoji: 'tada' });
    await post(b, w, proj.id, 'B reply in thread', { parentId: staffMsg.id });
    await post(sam, w, proj.id, 'Sam reply in thread', { parentId: staffMsg.id });
    const file = await upload(b, w, 'globex-contract.txt');
    const bFile = await post(b, w, proj.id, 'contract attached', { attachmentIds: [file.id] });
    // Staff replies in B's own thread: still B's conversation, invisible to A.
    const inB = await post(sam, w, proj.id, 'Sam answering Bella', { parentId: bMsg.id });

    const hist = async (c: Client) => (await c.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages;
    const seenByA = await hist(a);
    expect(bodies(seenByA)).toEqual(['Kickoff agenda', 'Acme budget is 10k', 'Acme colleague here']);
    expect(bodies(await hist(b))).toEqual(['Kickoff agenda', 'Globex budget is 99k', 'contract attached']);
    expect((await hist(owner)).length).toBe(5);
    // Reactions and thread summaries only count what A may see.
    const kick = seenByA.find((m: any) => m.id === staffMsg.id);
    expect(kick.reactions).toEqual([{ emoji: 'tada', userIds: [a.userId] }]);
    expect(kick.replyCount).toBe(1);
    expect(kick.replyUserIds).toEqual([sam.userId]);
    const kickStaff = (await hist(owner)).find((m: any) => m.id === staffMsg.id);
    expect(kickStaff.replyCount).toBe(2);
    expect(kickStaff.reactions[0].userIds.sort()).toEqual([a.userId, b.userId].sort());
    // The thread view leaves B's reply out.
    const thread = await a.ok('GET', `/w/${w}/messages/${staffMsg.id}/thread`);
    expect(bodies(thread.replies)).toEqual(['Sam reply in thread']);

    // B's messages, threads and files don't exist for A.
    for (const path of [`/w/${w}/messages/${bMsg.id}`, `/w/${w}/messages/${bMsg.id}/thread`, `/w/${w}/messages/${inB.id}`, `/w/${w}/messages/${bMsg.id}/history`]) {
      expect((await a.req('GET', path)).status).toBe(404);
    }
    expect((await a.req('POST', `/w/${w}/messages/${bMsg.id}/reactions`, { emoji: 'eyes' })).status).toBe(404);
    expect((await a.req('POST', `/w/${w}/channels/${proj.id}/messages`, { body: 'butting in', parentId: bMsg.id })).status).toBe(404);
    expect((await a.req('POST', `/w/${w}/messages/${bMsg.id}/save`)).status).toBe(404);
    expect((await a.req('GET', `/w/${w}/channels/${proj.id}/messages?around=${bMsg.id}`)).status).toBe(404);
    const dl = await app.inject({ url: file.url, headers: { authorization: `Bearer ${a.token}` } });
    expect(dl.statusCode).toBe(404);
    expect((await app.inject({ url: file.url, headers: { authorization: `Bearer ${sam.token}` } })).statusCode).toBe(200);
    expect(bFile.attachments).toHaveLength(1);
    // Files browser and file search.
    expect((await a.ok('GET', `/w/${w}/files`)).files).toHaveLength(0);
    expect((await a.ok('GET', `/w/${w}/search/files?q=contract`)).files).toHaveLength(0);
    expect((await sam.ok('GET', `/w/${w}/search/files?q=contract`)).files).toHaveLength(1);

    // Permalinks and shared quotes from other channels never resolve for a client.
    const secret = await post(owner, w, internal.id, 'Internal margin notes');
    expect((await a.req('GET', `/w/${w}/messages/${secret.id}`)).status).toBe(404);
    const share = await post(owner, w, proj.id, '', { sharedMessageId: secret.id });
    const shareB = await post(owner, w, proj.id, `see https://huddle.test/w/${w}/m/${bMsg.id}`, { sharedMessageId: bMsg.id });
    const seen2 = await hist(a);
    expect(seen2.find((m: any) => m.id === share.id).shared).toEqual({ available: false, id: secret.id });
    expect(seen2.find((m: any) => m.id === shareB.id).shared).toEqual({ available: false, id: bMsg.id });
    expect(seen2.find((m: any) => m.id === shareB.id).unfurls).toEqual([]);
    expect((await sam.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages.find((m: any) => m.id === shareB.id).shared.available).toBe(true);
    // Clients can't share what they can't see.
    expect((await a.req('POST', `/w/${w}/channels/${proj.id}/messages`, { body: '', sharedMessageId: bMsg.id })).status).toBe(404);
  });

  it('same-company visibility follows the workspace setting', async () => {
    const { owner, w, proj, a, a2, b } = await world();
    await post(a2, w, proj.id, 'from Andy');
    await post(b, w, proj.id, 'from Bella');
    const names = async () => bodies((await a.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages);
    expect(await names()).toEqual(['from Andy']);
    expect((await a.ok('GET', `/w/${w}/members`)).members.map((m: any) => m.userId)).toContain(a2.userId);
    await owner.ok('PATCH', `/w/${w}`, { settings: { clientsSeeSameCompany: false } });
    expect(await names()).toEqual([]);
    expect((await a.ok('GET', `/w/${w}/members`)).members.map((m: any) => m.userId)).not.toContain(a2.userId);
    await owner.ok('PATCH', `/w/${w}`, { settings: { clientsSeeSameCompany: true } });
    expect(await names()).toEqual(['from Andy']);
  });

  it('people: member lists, channel members, profiles, people search and member counts', async () => {
    const { owner, sam, w, proj, a, a2, b } = await world();
    const ids = (await a.ok('GET', `/w/${w}/members`)).members.map((m: any) => m.userId).sort();
    expect(ids).toEqual([owner.userId, sam.userId, a.userId, a2.userId].sort());
    expect((await a.ok('GET', `/w/${w}/channels/${proj.id}/members`)).userIds.sort()).toEqual([owner.userId, sam.userId, a.userId, a2.userId].sort());
    expect((await a.ok('GET', `/w/${w}/channels/${proj.id}/members?limit=10`)).userIds).not.toContain(b.userId);
    expect((await owner.ok('GET', `/w/${w}/channels/${proj.id}/members`)).userIds).toContain(b.userId);
    expect((await a.req('GET', `/w/${w}/profiles/${b.userId}`)).status).toBe(404);
    expect((await a.ok('GET', `/w/${w}/search/people?q=Bella`)).members).toHaveLength(0);
    expect((await a.ok('GET', `/w/${w}/profiles`)).profiles.some((p: any) => p.userId === b.userId)).toBe(false);
    const side = (await a.ok('GET', `/w/${w}/channels`)).channels;
    expect(side.map((c: any) => c.id)).toEqual([proj.id]);
    expect(side[0].memberCount).toBe(4);
    // B sees the same from the other side.
    expect((await b.ok('GET', `/w/${w}/members`)).members.map((m: any) => m.userId)).not.toContain(a.userId);
  });

  it('can’t browse, join, or be linked into other channels; DMs only with staff they share a channel with', async () => {
    const { owner, sam, w, proj, internal, general, a, a2, b } = await world();
    expect((await a.ok('GET', `/w/${w}/channels/browse`)).channels).toEqual([]);
    expect((await a.req('POST', `/w/${w}/channels/${general.id}/join`)).status).toBe(404);
    expect((await a.req('GET', `/w/${w}/channels/${internal.id}/messages`)).status).toBe(404);
    expect((await a.req('POST', `/w/${w}/channels`, { name: 'my-own', kind: 'private' })).status).toBe(403);
    // DMs
    expect((await a.req('POST', `/w/${w}/dms`, { userIds: [b.userId] })).status).toBe(403);
    expect((await b.req('POST', `/w/${w}/dms`, { userIds: [a.userId] })).status).toBe(403);
    expect((await a.req('POST', `/w/${w}/dms`, { userIds: [a2.userId] })).status).toBe(403); // never 1:1 with another guest
    expect((await a.req('POST', `/w/${w}/dms`, { userIds: [b.userId, sam.userId] })).status).toBe(403); // two companies
    expect((await sam.req('POST', `/w/${w}/dms`, { userIds: [a.userId, b.userId] })).status).toBe(403);
    await a.ok('POST', `/w/${w}/dms`, { userIds: [sam.userId] });
    await a.ok('POST', `/w/${w}/dms`, { userIds: [sam.userId, a2.userId] }); // same company + staff is fine
    // Staff who don't share a channel with the client can't DM them, even with "guests can message anyone".
    const stranger = await signup(app, `stranger${k}@cl.test`);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await stranger.ok('POST', `/invites/${invite.token}/accept`);
    await q(`DELETE FROM channel_members WHERE user_id=$1`, [stranger.userId]);
    await owner.ok('PATCH', `/w/${w}`, { settings: { guestsCanMessageAnyone: true } });
    expect((await stranger.req('POST', `/w/${w}/dms`, { userIds: [a.userId] })).status).toBe(403);
    expect((await a.req('POST', `/w/${w}/dms`, { userIds: [b.userId] })).status).toBe(403);
  });

  it('mentions: clients can’t mention other clients; staff mentions of hidden people show as "a guest"', async () => {
    const { owner, w, proj, a, b } = await world();
    const m = await post(a, w, proj.id, `hey <@${b.userId}> and <@${owner.userId}>`);
    expect(m.mentions).toEqual([owner.userId]);
    expect(m.body).toBe(`hey @a guest and <@${owner.userId}>`);
    const stored = (await q(`SELECT body, mentions FROM messages WHERE id=$1`, [m.id]))[0];
    expect(stored.mentions).toEqual([owner.userId]);
    const s = await post(owner, w, proj.id, `<@${b.userId}> please review with <@${a.userId}>`);
    const viewA = (await a.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages.find((x: any) => x.id === s.id);
    expect(viewA.body).toBe(`@a guest please review with <@${a.userId}>`);
    expect(viewA.mentions).toEqual([a.userId]);
    const viewB = (await b.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages.find((x: any) => x.id === s.id);
    expect(viewB.body).toBe(`<@${b.userId}> please review with @a guest`);
    // Clients can't assign action items to people they may not see.
    const assign = await a.req('POST', `/w/${w}/channels/${proj.id}/messages`, { body: 'do this', intent: 'action', assigneeIds: [b.userId] });
    expect(assign.status).toBe(400);
    // Staff sharing B's message: A's Today never previews it.
    const bMsg = await post(b, w, proj.id, 'Globex private numbers');
    await post(owner, w, proj.id, `<@${a.userId}>`, { sharedMessageId: bMsg.id });
    expect(JSON.stringify(await a.ok('GET', `/w/${w}/inbox`))).not.toContain('Globex private numbers');
  });

  it('search, saved, pins, activity, unreads, Today and thread counts only count what a client may see', async () => {
    const { owner, sam, w, proj, a, b } = await world();
    const root = await post(owner, w, proj.id, 'Status zebra update');
    await post(a, w, proj.id, 'zebra from Acme', { parentId: root.id }); // A follows the thread
    await a.ok('POST', `/w/${w}/channels/${proj.id}/read`, {});
    await a.ok('POST', `/w/${w}/threads/${root.id}/read`, {});
    await post(b, w, proj.id, 'zebra secret from Globex');
    await post(b, w, proj.id, `@channel zebra all hands from Globex`);
    await post(b, w, proj.id, 'B zebra reply', { parentId: root.id });
    const pinMe = await post(b, w, proj.id, 'pin me');
    await owner.ok('POST', `/w/${w}/messages/${pinMe.id}/pin`);
    await owner.ok('POST', `/w/${w}/messages/${root.id}/pin`);

    const search = await a.ok('GET', `/w/${w}/search/messages?q=zebra`);
    expect(bodies(search.results.map((r: any) => r.message)).sort()).toEqual(['Status zebra update', 'zebra from Acme'].sort());
    expect((await a.ok('GET', `/w/${w}/search?q=Globex`)).results).toHaveLength(0);
    expect((await sam.ok('GET', `/w/${w}/search/messages?q=Globex`)).results.length).toBe(2);
    expect(bodies((await a.ok('GET', `/w/${w}/channels/${proj.id}/pins`)).messages)).toEqual(['Status zebra update']);
    // Unread badges, All unreads, Today, threads.
    const side = (await a.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === proj.id);
    expect(side.unreadCount).toBe(0);
    expect(side.mentionCount).toBe(0);
    expect((await a.ok('GET', `/w/${w}/unreads`)).groups).toEqual([]);
    const today = await a.ok('GET', `/w/${w}/inbox`);
    expect(JSON.stringify(today)).not.toContain('Globex');
    const threads = await a.ok('GET', `/w/${w}/threads`);
    expect(threads.unreadThreads).toBe(0);
    expect(JSON.stringify(threads)).not.toContain('Globex');
    expect((await a.ok('GET', `/w/${w}/activity`)).items).toHaveLength(0);
    expect((await a.ok('GET', `/w/${w}/activity?limit=10`)).items).toHaveLength(0);
    // Staff do see B's activity as unread.
    expect((await sam.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === proj.id).unreadCount).toBeGreaterThan(0);
    // Now a staff message: that one counts for A.
    await post(sam, w, proj.id, 'staff zebra news');
    expect((await a.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.id === proj.id).unreadCount).toBe(1);
    const unreads = await a.ok('GET', `/w/${w}/unreads`);
    expect(bodies(unreads.groups[0].messages)).toEqual(['staff zebra news']);
  });

  it('polls and read receipts: votes and "seen by" lists of hidden clients are invisible', async () => {
    const { owner, w, proj, a, b } = await world();
    const { message } = await owner.ok('POST', `/w/${w}/channels/${proj.id}/polls`, { question: 'Launch day?', options: ['Mon', 'Tue'] });
    const opts = message.poll.options;
    await b.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [opts[0].id] });
    await a.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [opts[1].id] });
    const pollA = (await a.ok('GET', `/w/${w}/messages/${message.id}/poll`)).poll;
    expect(pollA.options[0]).toMatchObject({ count: 0, voterIds: [] });
    expect(pollA.options[1]).toMatchObject({ count: 1, voterIds: [a.userId] });
    expect(pollA.voterCount).toBe(1);
    const inHistory = (await a.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages.find((m: any) => m.id === message.id);
    expect(inHistory.poll.totalVotes).toBe(1);
    expect((await owner.ok('GET', `/w/${w}/messages/${message.id}/poll`)).poll.totalVotes).toBe(2);

    // Read receipts on A's own message: "seen by" never mentions B.
    await owner.ok('PATCH', `/w/${w}`, { settings: { allowReadReceipts: true } });
    const asked = await post(a, w, proj.id, 'Please confirm', { requestReceipts: true });
    await b.req('POST', `/w/${w}/receipts/seen`, { messageIds: [asked.id] });
    await owner.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [asked.id] });
    const r = await a.ok('GET', `/w/${w}/messages/${asked.id}/receipts`);
    const all = [...r.receipts.seenBy.map((x: any) => x.userId), ...r.receipts.notSeen];
    expect(all).not.toContain(b.userId);
    expect(all).toContain(owner.userId);
    expect(r.receipts.seenBy.map((x: any) => x.userId)).toEqual([owner.userId]);
    const sums = (await a.ok('POST', `/w/${w}/receipts/summary`, { messageIds: [asked.id] })).summaries;
    expect(sums).toEqual([{ messageId: asked.id, seen: 1, total: 3 }]); // owner, sam, andy — not bella
  });

  it('notifications and email digests: a client never hears about another company’s messages', async () => {
    const { owner, w, proj, a, b } = await world();
    const bMsg = await post(b, w, proj.id, '@channel Globex all hands');
    const d = await notifyMessage(w, bMsg.id);
    expect(d.has(a.userId)).toBe(false);
    expect(d.has(owner.userId)).toBe(true);
    // A staff mention of B and A: A's notification names B as "a guest".
    const s = await post(owner, w, proj.id, `<@${a.userId}> <@${b.userId}> sync tomorrow`);
    const d2 = await notifyMessage(w, s.id);
    expect(d2.get(a.userId)?.notify).toBe(true);
    // Email digest: even a stray event for B's message never reaches A's inbox.
    await q(`INSERT INTO notification_prefs (workspace_id, user_id, email_frequency) VALUES ($1,$2,'15m') ON CONFLICT (workspace_id, user_id) DO UPDATE SET email_frequency='15m'`, [w, a.userId]).catch(async () => {
      await q(`INSERT INTO notification_prefs (workspace_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [w, a.userId]);
    });
    await q(`INSERT INTO notify_events (workspace_id, user_id, message_id, channel_id, reason) VALUES ($1,$2,$3,$4,'mention') ON CONFLICT DO NOTHING`, [w, a.userId, bMsg.id, proj.id]);
    await q(`UPDATE notify_events SET created_at = now() - interval '30 minutes' WHERE user_id=$1`, [a.userId]);
    await q(`INSERT INTO notify_activity (user_id, last_active_at) VALUES ($1, now() - interval '30 minutes') ON CONFLICT (user_id) DO UPDATE SET last_active_at = EXCLUDED.last_active_at`, [a.userId]);
    mailbox.length = 0;
    await runEmailDigests();
    const mine = mailbox.filter((m) => m.to === `alice${k}@acme.test`);
    for (const m of mine) {
      expect(m.text).not.toContain('Globex');
      expect(m.text).not.toContain('Bella');
    }
    expect(mine.some((m) => m.text.includes('sync tomorrow'))).toBe(true);
    expect(mine.every((m) => m.text.includes('@a guest'))).toBe(true);
  });

  it('API tokens and MCP tools of a client see exactly the same', async () => {
    const { w, proj, owner, a, b } = await world();
    await owner.ok('PATCH', `/w/${w}`, { settings: { mcpAccess: 'everyone' } });
    await post(owner, w, proj.id, 'staff tapir note');
    await post(b, w, proj.id, 'Globex tapir secret');
    const created = await a.req('POST', `/w/${w}/tokens`, {
      name: 'mine',
      scopes: ['channels:read', 'channels:history', 'groups:read', 'groups:history', 'search:read', 'users:read', 'im:read', 'im:history', 'chat:write'],
      expiresInDays: 7,
    });
    expect(created.status).toBe(200);
    const token = created.body.token;
    const hist = await v1(token, 'conversations.history', { channel: proj.id });
    expect(JSON.stringify(hist)).not.toContain('Globex');
    expect(JSON.stringify(hist)).toContain('staff tapir note');
    expect(JSON.stringify(await v1(token, 'search.messages', { query: 'tapir' }))).not.toContain('Globex');
    expect(JSON.stringify(await v1(token, 'users.list'))).not.toContain(b.userId);
    expect(JSON.stringify(await v1(token, 'users.info', { user: b.userId }))).not.toContain('Bella');
    const read = await mcp(token, 'read_channel', { channel_id: proj.id });
    expect(read).not.toContain('Globex');
    expect(read).toContain('staff tapir note');
    expect(await mcp(token, 'search_messages', { query: 'tapir' })).not.toContain('Globex');
  });

  it('the staff "client view" preview shows exactly what that client sees', async () => {
    const { owner, sam, w, proj, a, a2, b } = await world();
    await post(owner, w, proj.id, 'staff hello');
    await post(b, w, proj.id, 'Globex note');
    await post(a2, w, proj.id, 'Andy note');
    const preview = await sam.ok('GET', `/w/${w}/channels/${proj.id}/client-view/${a.userId}`);
    const real = await a.ok('GET', `/w/${w}/channels/${proj.id}/messages`);
    expect(bodies(preview.messages)).toEqual(bodies(real.messages));
    expect(preview.memberIds).not.toContain(b.userId);
    expect(preview.client).toMatchObject({ userId: a.userId, clientCompany: 'Acme' });
    expect((await a.req('GET', `/w/${w}/channels/${proj.id}/client-view/${a2.userId}`)).status).toBe(404);
    expect((await sam.req('GET', `/w/${w}/channels/${proj.id}/client-view/${sam.userId}`)).status).toBe(404);
    expect((await q(`SELECT 1 FROM audit_log WHERE workspace_id=$1 AND action='client.view_previewed'`, [w])).length).toBe(1);
  });

  it('cross-tenant: a client of one workspace has no access to another', async () => {
    const one1 = await world();
    const two = await world();
    expect((await one1.a.req('GET', `/w/${two.w}/channels`)).status).toBe(404);
    expect((await one1.a.req('GET', `/w/${two.w}/channels/${two.proj.id}/messages`)).status).toBe(404);
    expect((await one1.a.req('GET', `/w/${one1.w}/channels/${two.proj.id}/messages`)).status).toBe(404);
    expect((await one1.owner.req('POST', `/w/${one1.w}/clients/invites`, { emails: ['x@x.test'], company: 'X', channelIds: [two.proj.id] })).status).toBe(400);
    expect((await one1.owner.req('GET', `/w/${one1.w}/channels/${two.proj.id}/client-view/${two.a.userId}`)).status).toBe(404);
  });
});

describe('client isolation: canvases, lists, groups, huddles, bot posts', () => {
  it('canvases and lists a client shares into the channel stay invisible to other companies', async () => {
    const { owner, w, proj, a, b } = await world();
    // Guests can't create canvases; even one that a client somehow made is never reachable through the channel.
    expect((await b.req('POST', `/w/${w}/canvases`, { title: 'Globex plan' })).status).toBe(403);
    const { canvas } = await owner.ok('POST', `/w/${w}/canvases`, { title: 'Globex plan', shares: [{ principalType: 'channel', principalId: proj.id, level: 'view' }] });
    await q(`UPDATE canvases SET created_by=$2 WHERE id=$1`, [canvas.id, b.userId]);
    expect((await owner.req('GET', `/w/${w}/canvases/${canvas.id}`)).status).toBe(200);
    expect((await a.req('GET', `/w/${w}/canvases/${canvas.id}`)).status).toBe(404);
    expect((await b.req('GET', `/w/${w}/canvases/${canvas.id}`)).status).toBe(200);
    expect(JSON.stringify(await a.ok('GET', `/w/${w}/collab/library`))).not.toContain('Globex plan');
    const { canvas: staffCanvas } = await owner.ok('POST', `/w/${w}/canvases`, { title: 'Staff plan', shares: [{ principalType: 'channel', principalId: proj.id, level: 'view' }] });
    expect((await a.ok('GET', `/w/${w}/canvases/${staffCanvas.id}`)).canvas.level).toBe('view');
  });

  it('user groups only list the members a client may see', async () => {
    const { owner, w, a, b, sam } = await world();
    const { group } = await owner.ok('POST', `/w/${w}/groups`, { handle: `team${k}`, name: 'Team', memberIds: [sam.userId, a.userId, b.userId] });
    const seen = (await a.ok('GET', `/w/${w}/groups`)).groups.find((g: any) => g.id === group.id);
    expect(seen.memberIds.sort()).toEqual([sam.userId, a.userId].sort());
    // A group mention by a client never notifies (or reaches) another company's client.
    const m = await post(a, w, (await a.ok('GET', `/w/${w}/channels`)).channels[0].id, `<@&${group.id}> hello`);
    expect(m.mentions).not.toContain(b.userId);
  });

  it('huddles: nobody shares a call with someone they may not see; participant lists are filtered', async () => {
    process.env.LIVEKIT_URL = 'wss://media.example.test/livekit';
    process.env.LIVEKIT_API_KEY = 'devkey';
    process.env.LIVEKIT_API_SECRET = 'devsecret-devsecret-devsecret-devsecret';
    const { owner, w, proj, a, b } = await world();
    const started = await b.req('POST', `/w/${w}/channels/${proj.id}/huddle`);
    expect(started.status).toBe(200);
    await owner.ok('POST', `/w/${w}/channels/${proj.id}/huddle`);
    const join = await a.req('POST', `/w/${w}/channels/${proj.id}/huddle`);
    expect(join.status).toBe(409);
    expect(join.body.code).toBe('huddle_unavailable');
    const live = (await a.ok('GET', `/w/${w}/channels/${proj.id}/huddle`)).huddle;
    expect(live.participants.map((p: any) => p.userId)).toEqual([owner.userId]);
    expect(live.startedBy).toBeNull();
    expect(JSON.stringify(await a.ok('GET', `/w/${w}/huddles`))).not.toContain(b.userId);
  });

  it('only bots may post on someone’s behalf, and such posts are only as visible as that person', async () => {
    const { owner, w, proj, a, b } = await world();
    const m = await post(owner, w, proj.id, 'not really for Bella', { onBehalfOf: b.userId });
    expect((await q(`SELECT on_behalf_of FROM messages WHERE id=$1`, [m.id]))[0].on_behalf_of).toBeNull();
    // A bot (workflow) post carrying B's form answers.
    await q(`UPDATE messages SET on_behalf_of=$2 WHERE id=$1`, [m.id, b.userId]);
    expect(bodies((await a.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages)).not.toContain('not really for Bella');
    expect((await a.req('GET', `/w/${w}/messages/${m.id}`)).status).toBe(404);
    expect(bodies((await b.ok('GET', `/w/${w}/channels/${proj.id}/messages`)).messages)).toContain('not really for Bella');
  });
});

// ======================================================================== realtime

describe('client isolation over realtime', () => {
  it('per-recipient fan-out: messages, edits, reactions, typing, polls, presence', async () => {
    const { owner, sam, w, proj, a, a2, b } = await world();
    const sa = await sock(a.token, w);
    const sb = await sock(b.token, w);
    const ss = await sock(sam.token, w);
    const gotA = record(sa);
    const gotS = record(ss);
    const staffMsg = await post(owner, w, proj.id, 'staff live');
    const bMsg = await post(b, w, proj.id, 'Globex live');
    await b.ok('PATCH', `/w/${w}/messages/${bMsg.id}`, { body: 'Globex live edited' });
    await b.ok('POST', `/w/${w}/messages/${staffMsg.id}/reactions`, { emoji: 'fire' });
    await post(b, w, proj.id, 'Globex reply', { parentId: staffMsg.id });
    await post(owner, w, proj.id, `<@${b.userId}> thanks`);
    sb.emit('typing', { workspaceId: w, channelId: proj.id });
    const aMsg = await post(a2, w, proj.id, 'Andy live');
    await wait(700);

    const created = gotA.filter((e) => e.ev === 'message.created').map((e) => e.p.message.body);
    expect(created).toEqual(['staff live', `@a guest thanks`, 'Andy live']);
    const all = JSON.stringify(gotA);
    expect(all).not.toContain('Globex');
    expect(all).not.toContain(bMsg.id);
    expect(all).not.toContain(b.userId);
    expect(gotA.some((e) => e.ev === 'typing')).toBe(false);
    const reaction = gotA.find((e) => e.ev === 'reaction.updated');
    expect(reaction?.p.reactions ?? []).toEqual([]);
    const parentUpdate = gotA.filter((e) => e.ev === 'message.updated' && e.p.message.id === staffMsg.id).at(-1);
    expect(parentUpdate?.p.message.replyCount ?? 0).toBe(0);
    // Staff get everything, unfiltered.
    const staffCreated = gotS.filter((e) => e.ev === 'message.created').map((e) => e.p.message.body);
    expect(staffCreated).toContain('Globex live');
    expect(gotS.some((e) => e.ev === 'typing' && e.p.userId === b.userId)).toBe(true);
    expect(gotS.find((e) => e.ev === 'reaction.updated')?.p.reactions[0].userIds).toEqual([b.userId]);
    expect(aMsg.body).toBe('Andy live');

    // Presence: B coming online isn't announced to A; A2 is.
    const pres: any[] = [];
    sa.on('presence', (p) => pres.push(p));
    await sock(b.token, w);
    await sock(a2.token, w);
    await wait(400);
    expect(pres.some((p) => p.userId === b.userId)).toBe(false);
    expect(pres.some((p) => p.userId === a2.userId)).toBe(true);
    const ack = await new Promise<any>((res) => sa.emit('workspace.subscribe', { workspaceId: w }, res));
    expect(ack.online).not.toContain(b.userId);
    // Member updates of B never reach A.
    const upd: any[] = [];
    sa.on('member.updated', (p) => upd.push(p));
    await b.ok('PATCH', `/w/${w}/members/me`, { title: 'Globex CFO' });
    await wait(300);
    expect(upd.some((p) => p.member.userId === b.userId)).toBe(false);
  });
});
