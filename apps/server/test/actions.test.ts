import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { pool, q } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { listOpenActionItemsForUser } from '../src/lib/actions';
import { runScheduledMessages } from '../src/lib/scheduled';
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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function general(c: Client, w: string) {
  const { channels } = await c.ok('GET', `/w/${w}/channels`);
  return channels.find((x: any) => x.name === 'general');
}
const post = (c: Client, w: string, cid: string, body: object) => c.ok('POST', `/w/${w}/channels/${cid}/messages`, body).then((r) => r.message);
const at = (c: Client) => `<@${c.userId}>`;

let n = 0;
/** Owner `a` (admin), members b, c, d; eve in another workspace. */
async function team() {
  const k = ++n;
  const a = await signup(app, `a${k}@act.test`, 'Ada');
  const b = await signup(app, `b${k}@act.test`, 'Bob');
  const c = await signup(app, `c${k}@act.test`, 'Cy');
  const d = await signup(app, `d${k}@act.test`, 'Di');
  const eve = await signup(app, `eve${k}@act.test`, 'Eve');
  const w = await workspaceWith(app, a, [b, c, d]);
  const we = await workspaceWith(app, eve);
  const gen = await general(a, w);
  return { a, b, c, d, eve, w, we, gen };
}

describe('intent tags and action items', () => {
  it('assigns mentioned people by default, or explicit people who can see the conversation', async () => {
    const { a, b, c, d, eve, w, gen } = await team();
    const m = await post(a, w, gen.id, { body: `${at(b)} ${at(c)} please review`, intent: 'action', dueAt: '2030-01-01T09:00:00Z' });
    expect(m.intent).toMatchObject({ kind: 'action', dueAt: '2030-01-01T09:00:00.000Z', closedAt: null });
    expect(m.intent.targets.map((t: any) => t.userId)).toEqual([b.userId, c.userId]);

    const m2 = await post(a, w, gen.id, { body: 'Deploy checklist', intent: 'action', assigneeIds: [d.userId] });
    expect(m2.intent.targets).toEqual([{ userId: d.userId, doneAt: null }]);

    // Someone from another workspace, or who can't see a private channel, can't be assigned.
    expect((await a.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'x', intent: 'action', assigneeIds: [eve.userId] })).status).toBe(400);
    const { channel: secret } = await a.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    expect((await a.req('POST', `/w/${w}/channels/${secret.id}/messages`, { body: 'x', intent: 'action', assigneeIds: [b.userId] })).status).toBe(400);
    // Default targets quietly skip people who can't see it.
    const m3 = await post(a, w, secret.id, { body: `${at(b)} fyi`, intent: 'reply' });
    expect(m3.intent.targets).toEqual([]);

    const fyi = await post(a, w, gen.id, { body: `${at(b)} heads up`, intent: 'fyi' });
    expect(fyi.intent).toMatchObject({ kind: 'fyi', targets: [] });
    // Ordinary messages carry no tag and no receipt flag.
    const plain = await post(a, w, gen.id, { body: 'hello' });
    expect(plain.intent).toBeUndefined();
    expect(plain.receipts).toBeUndefined();
    // Others see the same tag when they load the channel.
    const { messages } = await c.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    expect(messages.find((x: any) => x.id === m.id).intent.targets).toHaveLength(2);
  });

  it('only assignees tick their own Done; only the sender or admins close', async () => {
    const { a, b, c, d, w, gen } = await team();
    // b posts, assigning c and d.
    const m = await post(b, w, gen.id, { body: `${at(c)} ${at(d)} can you both sign off?`, intent: 'action' });
    const done = (x: Client, v = true) => x.req('POST', `/w/${w}/messages/${m.id}/intent/done`, { done: v });
    const close = (x: Client, v = true) => x.req('POST', `/w/${w}/messages/${m.id}/intent/close`, { closed: v });

    expect((await done(b)).status).toBe(403); // the sender isn't an assignee
    expect((await done(a)).status).toBe(403); // admins can't tick for people either
    const r = await done(c);
    expect(r.status).toBe(200);
    expect(r.body.message.intent.targets.find((t: any) => t.userId === c.userId).doneAt).toBeTruthy();
    expect(r.body.message.intent.targets.find((t: any) => t.userId === d.userId).doneAt).toBeNull();
    expect((await done(c, false)).body.message.intent.targets.every((t: any) => !t.doneAt)).toBe(true);
    await done(c);

    expect((await close(c)).status).toBe(403); // assignees can't close it
    expect((await close(d)).status).toBe(403);
    expect((await close(b)).status).toBe(200); // the sender can
    expect((await done(d)).status).toBe(403); // closed
    expect((await close(b, false)).body.message.intent.closedAt).toBeNull();
    const adminClose = await close(a); // admins can, and it's audited
    expect(adminClose.body.message.intent.closedBy).toBe(a.userId);
    const { entries } = await a.ok('GET', `/w/${w}/audit-log`);
    expect(entries.some((e: any) => e.action === 'action.closed_by_admin' && e.targetId === m.id)).toBe(true);

    // The sender can retag; others can't.
    expect((await c.req('PUT', `/w/${w}/messages/${m.id}/intent`, { intent: null })).status).toBe(403);
    const re = await b.ok('PUT', `/w/${w}/messages/${m.id}/intent`, { intent: 'action', assigneeIds: [c.userId] });
    expect(re.message.intent.targets).toEqual([{ userId: c.userId, doneAt: expect.any(String) }]); // progress kept
    const cleared = await b.ok('PUT', `/w/${w}/messages/${m.id}/intent`, { intent: null });
    expect(cleared.message.intent).toBeUndefined();
  });

  it('never crosses workspaces or private channels', async () => {
    const { a, b, c, eve, w, we } = await team();
    const { channel: secret } = await a.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    await a.ok('POST', `/w/${w}/channels/${secret.id}/members`, { userIds: [b.userId] });
    const m = await post(a, w, secret.id, { body: `${at(b)} todo`, intent: 'action' });
    // c is in the workspace but not the channel.
    expect((await c.req('POST', `/w/${w}/messages/${m.id}/intent/done`, { done: true })).status).toBe(404);
    expect((await c.req('POST', `/w/${w}/messages/${m.id}/intent/close`, { closed: true })).status).toBe(404);
    // eve isn't in the workspace at all, and can't reach it through her own.
    expect((await eve.req('POST', `/w/${w}/messages/${m.id}/intent/done`, { done: true })).status).toBe(404);
    expect((await eve.req('POST', `/w/${we}/messages/${m.id}/intent/done`, { done: true })).status).toBe(404);
    expect((await eve.req('GET', `/w/${w}/actions/assigned`)).status).toBe(404);
    expect((await eve.ok('GET', `/w/${we}/actions/assigned`)).items).toEqual([]);
    expect(await listOpenActionItemsForUser(we, b.userId)).toEqual([]);

    // Leaving the channel removes it from your list.
    expect((await b.ok('GET', `/w/${w}/actions/assigned`)).items).toHaveLength(1);
    await b.ok('POST', `/w/${w}/channels/${secret.id}/leave`);
    expect((await b.ok('GET', `/w/${w}/actions/assigned`)).items).toEqual([]);
  });

  it('lists "Assigned to me" and "Waiting on others"; listOpenActionItemsForUser shape', async () => {
    const { a, b, c, w, gen } = await team();
    const later = await post(a, w, gen.id, { body: `${at(b)} later`, intent: 'action', dueAt: '2031-01-01T00:00:00Z' });
    const soon = await post(a, w, gen.id, { body: `${at(b)} ${at(c)} soon`, intent: 'action', dueAt: '2020-01-01T00:00:00Z' });
    const undated = await post(a, w, gen.id, { body: `${at(b)} whenever`, intent: 'action' });
    const ask = await post(a, w, gen.id, { body: `${at(b)} what do you think?`, intent: 'reply' });

    const items = await listOpenActionItemsForUser(w, b.userId);
    expect(items.map((i) => i.message.id)).toEqual([soon.id, later.id, undated.id]); // due first, overdue first
    expect(items[0]).toMatchObject({ kind: 'action', channelName: 'general', channelKind: 'public', dueAt: '2020-01-01T00:00:00.000Z', overdue: true });
    expect(items[0].message.intent!.targets).toHaveLength(2);
    expect(items[1].overdue).toBe(false);

    const page = await b.ok('GET', `/w/${w}/actions/assigned`);
    expect(page.items.map((i: any) => i.message.id)).toContain(ask.id); // replies you owe, too
    await b.ok('POST', `/w/${w}/messages/${soon.id}/intent/done`, { done: true });
    expect((await listOpenActionItemsForUser(w, b.userId)).map((i) => i.message.id)).toEqual([later.id, undated.id]);

    // Waiting on others: the sender's open items with people outstanding.
    let waiting = (await a.ok('GET', `/w/${w}/actions/waiting`)).items.map((i: any) => i.message.id);
    expect(waiting).toEqual(expect.arrayContaining([soon.id, later.id, undated.id, ask.id]));
    await c.ok('POST', `/w/${w}/messages/${soon.id}/intent/done`, { done: true });
    await a.ok('POST', `/w/${w}/messages/${later.id}/intent/close`, { closed: true });
    waiting = (await a.ok('GET', `/w/${w}/actions/waiting`)).items.map((i: any) => i.message.id);
    expect(waiting).not.toContain(soon.id);
    expect(waiting).not.toContain(later.id);
    expect((await b.ok('GET', `/w/${w}/actions/waiting`)).items).toEqual([]);
  });

  it('"Needs reply" tracks thread replies and DM replies', async () => {
    const { a, b, c, w, gen } = await team();
    const m = await post(a, w, gen.id, { body: `${at(b)} ${at(c)} thoughts?`, intent: 'reply' });
    await post(c, w, gen.id, { body: 'unrelated, not in the thread' });
    await post(b, w, gen.id, { body: 'looks good', parentId: m.id });
    const { parent } = await a.ok('GET', `/w/${w}/messages/${m.id}/thread`);
    expect(parent.intent.targets.find((t: any) => t.userId === b.userId).doneAt).toBeTruthy();
    expect(parent.intent.targets.find((t: any) => t.userId === c.userId).doneAt).toBeNull();
    // Nobody can tick a reply request by hand.
    expect((await c.req('POST', `/w/${w}/messages/${m.id}/intent/done`, { done: true })).status).toBe(403);

    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
    const q1 = await post(a, w, dm.id, { body: 'Can you send me the deck?', intent: 'reply' });
    expect(q1.intent.targets).toEqual([{ userId: b.userId, doneAt: null }]);
    await post(a, w, dm.id, { body: 'no rush' }); // the sender talking doesn't count
    let { messages } = await a.ok('GET', `/w/${w}/channels/${dm.id}/messages`);
    expect(messages.find((x: any) => x.id === q1.id).intent.targets[0].doneAt).toBeNull();
    await post(b, w, dm.id, { body: 'here you go' });
    ({ messages } = await a.ok('GET', `/w/${w}/channels/${dm.id}/messages`));
    expect(messages.find((x: any) => x.id === q1.id).intent.targets[0].doneAt).toBeTruthy();
  });

  it('scheduled messages keep their tag until delivery', async () => {
    const { a, b, w, gen } = await team();
    const { scheduled } = await a.ok('POST', `/w/${w}/scheduled`, {
      channelId: gen.id,
      body: `${at(b)} please do this in the morning`,
      sendAt: new Date(Date.now() + 3600_000).toISOString(),
      intent: 'action',
      requestReceipts: true,
    });
    // Assignees are checked when scheduling.
    const bad = await a.req('POST', `/w/${w}/scheduled`, { channelId: gen.id, body: 'x', sendAt: new Date(Date.now() + 3600_000).toISOString(), intent: 'action', assigneeIds: ['00000000-0000-4000-8000-000000000000'] });
    expect(bad.status).toBe(400);
    await q(`UPDATE scheduled_messages SET send_at=now() WHERE id=$1`, [scheduled.id]);
    await runScheduledMessages(app);
    const [row] = await q(`SELECT message_id FROM scheduled_messages WHERE id=$1`, [scheduled.id]);
    const { parent } = await a.ok('GET', `/w/${w}/messages/${row.message_id}/thread`);
    expect(parent.intent.targets).toEqual([{ userId: b.userId, doneAt: null }]);
    expect(parent.receipts).toBe(true);
  });
});

describe('read receipts', () => {
  it('only for messages that ask; only the sender and admins see them; nobody fakes others', async () => {
    const { a, b, c, d, eve, w, we, gen } = await team();
    // b (a member) asks for receipts.
    const m = await post(b, w, gen.id, { body: 'Please read the new policy', requestReceipts: true });
    expect(m.receipts).toBe(true);
    const plain = await post(b, w, gen.id, { body: 'ordinary message' });
    expect(plain.receipts).toBeUndefined();

    // c sees both; only the requested one is recorded.
    expect((await c.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id, plain.id] })).recorded).toBe(1);
    expect((await c.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id] })).recorded).toBe(0); // once
    expect((await b.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id] })).recorded).toBe(0); // not your own
    // Naming someone else changes nothing: the receipt is always the caller's. Other tenants record nothing.
    expect((await d.req('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id], userId: c.userId })).status).toBe(200);
    expect((await eve.req('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id] })).status).toBe(404);
    expect((await eve.ok('POST', `/w/${we}/receipts/seen`, { messageIds: [m.id] })).recorded).toBe(0);

    // Sender: Seen by 2 of 3 (a, c, d; never the sender).
    const { summaries } = await b.ok('POST', `/w/${w}/receipts/summary`, { messageIds: [m.id, plain.id] });
    expect(summaries).toEqual([{ messageId: m.id, seen: 2, total: 3 }]);
    const detail = (await b.ok('GET', `/w/${w}/messages/${m.id}/receipts`)).receipts;
    expect(detail.seenBy.map((s: any) => s.userId).sort()).toEqual([c.userId, d.userId].sort());
    expect(detail.notSeen).toEqual([a.userId]);
    // Admins see them too.
    expect((await a.ok('GET', `/w/${w}/messages/${m.id}/receipts`)).receipts.seen).toBe(2);
    // Recipients don't — not even counts.
    expect((await c.req('GET', `/w/${w}/messages/${m.id}/receipts`)).status).toBe(404);
    expect((await c.ok('POST', `/w/${w}/receipts/summary`, { messageIds: [m.id] })).summaries).toEqual([]);
    expect((await b.req('GET', `/w/${w}/messages/${plain.id}/receipts`)).status).toBe(404);
    expect((await eve.req('GET', `/w/${we}/messages/${m.id}/receipts`)).status).toBe(404);
  });

  it('private channels: non-members can neither record nor read', async () => {
    const { a, b, c, w } = await team();
    const { channel: secret } = await b.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    await b.ok('POST', `/w/${w}/channels/${secret.id}/members`, { userIds: [c.userId] });
    const m = await post(b, w, secret.id, { body: 'confidential', requestReceipts: true });
    // a is an admin of the workspace but not in the private channel.
    expect((await a.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id] })).recorded).toBe(0);
    expect((await a.req('GET', `/w/${w}/messages/${m.id}/receipts`)).status).toBe(404);
    expect((await a.ok('POST', `/w/${w}/receipts/summary`, { messageIds: [m.id] })).summaries).toEqual([]);
    await c.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id] });
    expect((await b.ok('POST', `/w/${w}/receipts/summary`, { messageIds: [m.id] })).summaries).toEqual([{ messageId: m.id, seen: 1, total: 1 }]);
  });

  it('are automatic for announcement channels and @channel by admins; admins can turn them off', async () => {
    const { a, b, w, gen } = await team();
    const { channel: ann } = await a.ok('POST', `/w/${w}/channels`, { name: 'announcements', kind: 'public' });
    await a.ok('PATCH', `/w/${w}/channels/${ann.id}`, { postingPolicy: 'admins' });
    expect((await post(a, w, ann.id, { body: 'Office closed Friday' })).receipts).toBe(true);
    expect((await post(a, w, ann.id, { body: 'no receipts please', requestReceipts: false })).receipts).toBeUndefined();
    expect((await post(a, w, gen.id, { body: '@channel all hands at 3' })).receipts).toBe(true);
    expect((await post(b, w, gen.id, { body: '@channel cake in the kitchen' })).receipts).toBeUndefined();
    expect((await post(a, w, gen.id, { body: '@here anyone around?' })).receipts).toBeUndefined();

    const m = await post(b, w, gen.id, { body: 'read me', requestReceipts: true });
    expect((await b.req('PATCH', `/w/${w}`, { settings: { allowReadReceipts: false } })).status).toBe(403);
    await a.ok('PATCH', `/w/${w}`, { settings: { allowReadReceipts: false } });
    expect((await post(b, w, gen.id, { body: 'read me too', requestReceipts: true })).receipts).toBeUndefined();
    expect((await a.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id] })).recorded).toBe(0);
    expect((await b.ok('POST', `/w/${w}/receipts/summary`, { messageIds: [m.id] })).summaries).toEqual([]);
    expect((await b.req('GET', `/w/${w}/messages/${m.id}/receipts`)).status).toBe(404);
  });

  it('pushes live counts to the sender and admins only', async () => {
    const { a, b, c, d, w, gen } = await team();
    const sb = await sock(b.token, w);
    const sa = await sock(a.token, w);
    const sd = await sock(d.token, w);
    const got: Record<string, any[]> = { a: [], b: [], d: [] };
    sb.on('receipts.updated', (p) => got.b.push(p));
    sa.on('receipts.updated', (p) => got.a.push(p));
    sd.on('receipts.updated', (p) => got.d.push(p));
    const m = await post(b, w, gen.id, { body: 'live', requestReceipts: true });
    await c.ok('POST', `/w/${w}/receipts/seen`, { messageIds: [m.id] });
    await wait(300);
    expect(got.b).toEqual([{ workspaceId: w, channelId: gen.id, summary: { messageId: m.id, seen: 1, total: 3 } }]);
    expect(got.a).toHaveLength(1);
    expect(got.d).toEqual([]);
  });
});

describe('quiet hours by default', () => {
  const schedOf = async (w: string, uid: string) =>
    (await q(`SELECT dnd_schedule, default_quiet_hours FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [w, uid]))[0];

  it('new members get weekdays 9–18 in their zone, once it is known, with a one-time notice', async () => {
    const a = await signup(app, 'qa@quiet.test');
    const b = await signup(app, 'qb@quiet.test');
    const c = await signup(app, 'qc@quiet.test');
    await b.ok('PATCH', '/me/profile', { timezone: 'Europe/Berlin' });
    const w = await workspaceWith(app, a, [b, c]);
    expect(await schedOf(w, b.userId)).toEqual({ dnd_schedule: { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', tz: 'Europe/Berlin' }, default_quiet_hours: 'applied' });
    // No zone yet → waits rather than guessing UTC.
    expect(await schedOf(w, c.userId)).toEqual({ dnd_schedule: null, default_quiet_hours: 'pending' });
    expect((await c.ok('GET', `/w/${w}/quiet-hours`)).notice).toBe(false);
    await c.ok('PATCH', '/me/profile', { timezone: 'Asia/Tokyo' });
    expect((await schedOf(w, c.userId)).dnd_schedule.tz).toBe('Asia/Tokyo');

    const qh = await b.ok('GET', `/w/${w}/quiet-hours`);
    expect(qh).toMatchObject({ state: 'applied', notice: true });
    await b.ok('POST', `/w/${w}/quiet-hours/notice`);
    expect((await b.ok('GET', `/w/${w}/quiet-hours`)).notice).toBe(false);
    // The members list shows it (so others' composers can be respectful).
    const mem = (await a.ok('GET', `/w/${w}/members`)).members.find((m: any) => m.userId === b.userId);
    expect(mem.dndSchedule.tz).toBe('Europe/Berlin');

    // Moving zones moves the default; once you edit it, it's yours.
    await b.ok('PATCH', '/me/profile', { timezone: 'America/New_York' });
    expect((await schedOf(w, b.userId)).dnd_schedule.tz).toBe('America/New_York');
    await b.ok('PATCH', `/w/${w}/me/availability`, { dndSchedule: { days: [1, 2, 3, 4], start: '08:00', end: '16:00', tz: 'America/New_York' } });
    expect((await schedOf(w, b.userId)).default_quiet_hours).toBe('custom');
    await b.ok('PATCH', '/me/profile', { timezone: 'Europe/London' });
    expect((await schedOf(w, b.userId)).dnd_schedule).toMatchObject({ start: '08:00', tz: 'America/New_York' });
  });

  it('admins can turn the default off; existing members are unaffected', async () => {
    const a = await signup(app, 'xa@quiet.test');
    const b = await signup(app, 'xb@quiet.test');
    const c = await signup(app, 'xc@quiet.test');
    await b.ok('PATCH', '/me/profile', { timezone: 'Europe/Paris' });
    const w = await workspaceWith(app, a);
    await a.ok('PATCH', `/w/${w}`, { settings: { defaultQuietHours: false } });
    const { invite } = await a.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await b.ok('POST', `/invites/${invite.token}/accept`);
    expect(await schedOf(w, b.userId)).toEqual({ dnd_schedule: null, default_quiet_hours: null });
    // Members from before this feature (NULL state) keep whatever they had when their zone changes.
    await q(`UPDATE workspace_members SET default_quiet_hours=NULL, dnd_schedule=NULL WHERE workspace_id=$1 AND user_id=$2`, [w, a.userId]);
    await a.ok('PATCH', '/me/profile', { timezone: 'Europe/Rome' });
    expect(await schedOf(w, a.userId)).toEqual({ dnd_schedule: null, default_quiet_hours: null });
    // Turning it back on applies to people who join afterwards.
    await a.ok('PATCH', `/w/${w}`, { settings: { defaultQuietHours: true } });
    await c.ok('PATCH', '/me/profile', { timezone: 'Europe/Madrid' });
    const { invite: i2 } = await a.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await c.ok('POST', `/invites/${i2.token}/accept`);
    expect((await schedOf(w, c.userId)).default_quiet_hours).toBe('applied');
  });
});
