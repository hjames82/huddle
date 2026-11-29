import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool, q } from '../src/db';
import { expireAvailability, runReminders, runScheduledMessages } from '../src/jobs';
import { io as connect, type Socket } from 'socket.io-client';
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

async function general(c: Client, w: string) {
  return (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
}
const cmd = (c: Client, w: string, channelId: string, text: string, parentId?: string) =>
  c.ok('POST', `/w/${w}/commands`, { channelId, text, parentId });

describe('drafts', () => {
  it('saves one draft per channel/thread, lists, clears, and is private to its author and tenant', async () => {
    const a = await signup(app, 'a@drafts.test');
    const b = await signup(app, 'b@drafts.test');
    const eve = await signup(app, 'eve@drafts.test');
    const w = await workspaceWith(app, a, [b]);
    const we = await workspaceWith(app, eve);
    const gen = await general(a, w);
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'root' });

    await a.ok('PUT', `/w/${w}/drafts`, { channelId: gen.id, body: 'first' });
    await a.ok('PUT', `/w/${w}/drafts`, { channelId: gen.id, body: 'second' });
    await a.ok('PUT', `/w/${w}/drafts`, { channelId: gen.id, parentId: message.id, body: 'thread draft' });
    let { drafts } = await a.ok('GET', `/w/${w}/drafts`);
    expect(drafts.map((d: any) => d.body).sort()).toEqual(['second', 'thread draft']);
    expect((await b.ok('GET', `/w/${w}/drafts`)).drafts).toEqual([]);

    // Empty body deletes
    await a.ok('PUT', `/w/${w}/drafts`, { channelId: gen.id, body: '  ' });
    drafts = (await a.ok('GET', `/w/${w}/drafts`)).drafts;
    expect(drafts.map((d: any) => d.body)).toEqual(['thread draft']);
    expect((await b.req('DELETE', `/w/${w}/drafts/${drafts[0].id}`)).status).toBe(404);
    await a.ok('DELETE', `/w/${w}/drafts/${drafts[0].id}`);

    // Other tenants and private channels you're not in
    expect((await eve.req('PUT', `/w/${we}/drafts`, { channelId: gen.id, body: 'x' })).status).toBe(404);
    const { channel: priv } = await a.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    expect((await b.req('PUT', `/w/${w}/drafts`, { channelId: priv.id, body: 'x' })).status).toBe(404);

    // Sent list
    const sent = await a.ok('GET', `/w/${w}/sent`);
    expect(sent.items[0].message.body).toBe('root');
  });
});

describe('scheduled messages', () => {
  it('posts as the author when due, exactly once even with concurrent workers', async () => {
    const a = await signup(app, 'a@sched.test');
    const b = await signup(app, 'b@sched.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);
    const soon = new Date(Date.now() + 3600_000).toISOString();
    const { scheduled } = await a.ok('POST', `/w/${w}/scheduled`, { channelId: gen.id, body: 'later!', sendAt: soon });
    expect(scheduled.status).toBe('pending');
    expect((await b.ok('GET', `/w/${w}/scheduled`)).scheduled).toEqual([]);
    expect((await b.req('DELETE', `/w/${w}/scheduled/${scheduled.id}`)).status).toBe(404);
    expect((await a.req('POST', `/w/${w}/scheduled`, { channelId: gen.id, body: 'x', sendAt: '2001-01-01T00:00:00Z' })).status).toBe(400);

    // Edit + reschedule
    await a.ok('PATCH', `/w/${w}/scheduled/${scheduled.id}`, { body: 'later, edited' });
    await q(`UPDATE scheduled_messages SET send_at = now() - interval '1 second' WHERE id=$1`, [scheduled.id]);
    const counts = await Promise.all([runScheduledMessages(app), runScheduledMessages(app), runScheduledMessages(app)]);
    expect(counts.reduce((x, y) => x + y, 0)).toBe(1);
    const msgs = (await b.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.filter((m: any) => m.body === 'later, edited');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].userId).toBe(a.userId);
    expect((await a.ok('GET', `/w/${w}/scheduled`)).scheduled).toEqual([]);
  });

  it('re-checks permissions at send time and tells the author via Huddlebot', async () => {
    const a = await signup(app, 'a@sched2.test');
    const owner = await signup(app, 'o@sched2.test');
    const w = await workspaceWith(app, owner, [a]);
    const { channel } = await owner.ok('POST', `/w/${w}/channels`, { name: 'ann', kind: 'public' });
    await a.ok('POST', `/w/${w}/channels/${channel.id}/join`);
    const { scheduled } = await a.ok('POST', `/w/${w}/scheduled`, {
      channelId: channel.id,
      body: 'too late',
      sendAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await owner.ok('PATCH', `/w/${w}/channels/${channel.id}`, { postingPolicy: 'admins' });
    await q(`UPDATE scheduled_messages SET send_at = now() WHERE id=$1`, [scheduled.id]);
    await runScheduledMessages(app);
    const [s] = (await a.ok('GET', `/w/${w}/scheduled`)).scheduled;
    expect(s.status).toBe('failed');
    expect(s.error).toMatch(/admins/i);
    // Huddlebot DM shows up in the sidebar with the explanation
    const chans = (await a.ok('GET', `/w/${w}/channels`)).channels;
    const members = (await a.ok('GET', `/w/${w}/members`)).members;
    const bot = members.find((m: any) => m.isBot);
    expect(bot.displayName).toBe('Huddlebot');
    const dm = chans.find((c: any) => c.kind === 'dm' && c.memberIds.includes(bot.userId));
    const { messages } = await a.ok('GET', `/w/${w}/channels/${dm.id}/messages`);
    expect(messages.at(-1).body).toMatch(/couldn't be sent/);
    // Retry after fixing: reschedule puts it back in the queue
    await owner.ok('PATCH', `/w/${w}/channels/${channel.id}`, { postingPolicy: 'everyone' });
    const r = await a.ok('POST', `/w/${w}/scheduled/${s.id}/send`);
    expect(r.scheduled.status).toBe('sent');
  });
});

describe('reminders', () => {
  it('/remind, firing via Huddlebot (+Activity), snooze and complete', async () => {
    const a = await signup(app, 'a@rem.test');
    const w = await workspaceWith(app, a);
    const gen = await general(a, w);
    await a.ok('PATCH', `/w/${w}/me/availability`, { timezone: 'America/New_York' });
    const r = await cmd(a, w, gen.id, '/remind me to stretch in 20 minutes');
    expect(r.ok).toBe(true);
    expect(r.ephemeral.text).toMatch(/I'll remind you “stretch”/);
    const bad = await cmd(a, w, gen.id, '/remind me to stretch whenever');
    expect(bad.ok).toBe(false);

    let [rem] = (await a.ok('GET', `/w/${w}/reminders`)).reminders;
    expect(rem.text).toBe('stretch');
    expect(new Date(rem.remindAt).getTime() - Date.now()).toBeGreaterThan(19 * 60_000);
    await q(`UPDATE reminders SET remind_at=now() WHERE id=$1`, [rem.id]);
    const fired = await Promise.all([runReminders(), runReminders()]);
    expect(fired[0] + fired[1]).toBe(1);
    [rem] = (await a.ok('GET', `/w/${w}/reminders`)).reminders;
    expect(rem.status).toBe('fired');
    expect(rem.botMessageId).toBeTruthy();
    const act = await a.ok('GET', `/w/${w}/activity`);
    expect(act.items[0].message.id).toBe(rem.botMessageId);
    expect(act.items[0].message.body).toMatch(/Reminder: stretch/);

    const snoozed = await a.ok('PATCH', `/w/${w}/reminders/${rem.id}`, { remindAt: new Date(Date.now() + 20 * 60_000).toISOString() });
    expect(snoozed.reminder.status).toBe('pending');
    const done = await a.ok('POST', `/w/${w}/reminders/${rem.id}/complete`);
    expect(done.reminder.status).toBe('completed');
  });

  it('remind me about a message, only if you can see it', async () => {
    const a = await signup(app, 'a@rem2.test');
    const b = await signup(app, 'b@rem2.test');
    const w = await workspaceWith(app, a, [b]);
    const { channel } = await a.ok('POST', `/w/${w}/channels`, { name: 'private-stuff', kind: 'private' });
    const { message } = await a.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'review the doc' });
    const at = new Date(Date.now() + 3600_000).toISOString();
    expect((await b.req('POST', `/w/${w}/reminders`, { messageId: message.id, remindAt: at })).status).toBe(404);
    const { reminder } = await a.ok('POST', `/w/${w}/reminders`, { messageId: message.id, remindAt: at });
    expect(reminder.text).toBe('“review the doc”');
    expect(reminder.channelId).toBe(channel.id);
    const viaPhrase = await a.ok('POST', `/w/${w}/reminders`, { text: 'standup', when: 'every weekday at 9:30am' });
    expect(viaPhrase.reminder.recurrence.kind).toBe('weekdays');
    expect((await b.req('DELETE', `/w/${w}/reminders/${reminder.id}`)).status).toBe(404);
    await a.ok('DELETE', `/w/${w}/reminders/${reminder.id}`);
  });
});

describe('slash commands', () => {
  it('runs built-ins with the same permissions as the person', async () => {
    const a = await signup(app, 'ada@cmd.test', 'Ada Lovelace');
    const b = await signup(app, 'bob@cmd.test', 'Bob');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);

    const shrug = await cmd(a, w, gen.id, '/shrug oh well');
    const me = await cmd(a, w, gen.id, '/me waves');
    const { messages } = await a.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    expect(messages.find((m: any) => m.id === shrug.messageId).body).toBe('oh well ¯\\_(ツ)_/¯');
    expect(messages.find((m: any) => m.id === me.messageId).body).toBe('_waves_');

    expect((await cmd(a, w, gen.id, '/topic Launch week')).ok).toBe(true);
    expect((await a.ok('GET', `/w/${w}/channels/${gen.id}`)).channel.topic).toBe('Launch week');

    const { channel } = await a.ok('POST', `/w/${w}/channels`, { name: 'crew', kind: 'private' });
    const inv = await cmd(a, w, channel.id, `/invite <@${b.userId}>`);
    expect(inv.ephemeral.text).toMatch(/Added Bob/);
    expect((await a.ok('GET', `/w/${w}/channels/${channel.id}/members`)).userIds).toContain(b.userId);
    expect((await cmd(a, w, channel.id, '/invite @bob')).ephemeral.text).toMatch(/already/);

    expect((await cmd(b, w, channel.id, '/mute')).ephemeral.text).toMatch(/Muted/);
    expect((await b.ok('GET', `/w/${w}/channels/${channel.id}`)).channel.muted).toBe(true);
    const left = await cmd(b, w, channel.id, '/leave');
    expect(left.left).toBe(true);
    // b can no longer see #crew, so /msg must not reveal it exists
    expect((await cmd(b, w, gen.id, '/msg #crew hi')).ephemeral.text).toMatch(/couldn't find #crew/);
    expect((await cmd(a, w, gen.id, '/msg #crew hello crew')).ok).toBe(true);
    // The composer encodes #channel as a <#id> link; /msg accepts that too, with the same privacy.
    expect((await cmd(a, w, gen.id, `/msg <#${channel.id}> linked hello`)).ok).toBe(true);
    expect((await cmd(b, w, gen.id, `/msg <#${channel.id}> hi`)).ephemeral.text).toMatch(/couldn't find that channel/);

    const dm = await cmd(a, w, gen.id, '/dm @bob psst');
    expect(dm.ephemeral.text).toBe('Sent to Bob.');
    const dmChan = (await b.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.kind === 'dm' && c.memberIds.includes(a.userId));
    expect((await b.ok('GET', `/w/${w}/channels/${dmChan.id}/messages`)).messages[0].body).toBe('psst');

    const unknown = await cmd(a, w, gen.id, '/frobnicate');
    expect(unknown.ok).toBe(false);
    expect((await cmd(a, w, gen.id, '/help')).ephemeral.text).toMatch(/\/remind/);
    expect((await a.ok('GET', `/w/${w}/commands`)).commands.map((c: any) => c.name)).toContain('dnd');

    // Can't run commands in someone else's workspace / channels you can't see
    const eve = await signup(app, 'eve@cmd.test');
    const we = await workspaceWith(app, eve);
    expect((await eve.req('POST', `/w/${we}/commands`, { channelId: gen.id, text: '/shrug' })).status).toBe(404);
  });

  it('/status (with expiry), /away and /dnd update presence for everyone', async () => {
    const a = await signup(app, 'a@avail.test');
    const b = await signup(app, 'b@avail.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);
    const mine = async () => (await b.ok('GET', `/w/${w}/members`)).members.find((m: any) => m.userId === a.userId);

    await cmd(a, w, gen.id, '/status 🌴 On vacation for 1h');
    let m = await mine();
    expect([m.statusEmoji, m.statusText]).toEqual(['🌴', 'On vacation']);
    expect(m.statusExpiresAt).toBeTruthy();
    await q(`UPDATE workspace_members SET status_expires_at = now() - interval '1 second' WHERE user_id=$1`, [a.userId]);
    await expireAvailability();
    m = await mine();
    expect([m.statusEmoji, m.statusText, m.statusExpiresAt]).toEqual(['', '', null]);

    // Setting a status through the old profile route clears any stale expiry
    await a.ok('PUT', `/w/${w}/me/status`, { statusEmoji: '🎧', statusText: 'Focus', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await a.ok('PATCH', `/w/${w}/members/me`, { statusText: 'Deep focus' });
    expect((await mine()).statusExpiresAt).toBeNull();

    await cmd(a, w, gen.id, '/away');
    expect((await mine()).manualAway).toBe(true);
    await cmd(a, w, gen.id, '/away');
    expect((await mine()).manualAway).toBe(false);

    await cmd(a, w, gen.id, '/dnd 1h');
    expect(new Date((await mine()).dndUntil).getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
    await cmd(a, w, gen.id, '/dnd off');
    expect((await mine()).dndUntil).toBeNull();

    const sched = { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', tz: 'Europe/Berlin' };
    await a.ok('PATCH', `/w/${w}/me/availability`, { dndSchedule: sched });
    expect((await mine()).dndSchedule).toEqual(sched);
    expect((await a.req('PATCH', `/w/${w}/me/availability`, { dndSchedule: { ...sched, tz: 'Mars/Base' } })).status).toBe(400);
    expect((await a.req('PATCH', `/w/${w}/me/availability`, { timezone: 'Nope/Nope' })).status).toBe(400);
  });
});

describe('realtime for commands', () => {
  it('ephemeral replies, drafts and reminders reach only your own devices', async () => {
    const a = await signup(app, 'a@cmdrt.test');
    const b = await signup(app, 'b@cmdrt.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);
    const [a1, a2, b1] = await Promise.all([sock(a.token, w), sock(a.token, w), sock(b.token, w)]);
    const seen: Record<string, string[]> = { a1: [], a2: [], b1: [] };
    for (const [name, s] of Object.entries({ a1, a2, b1 }))
      for (const ev of ['command.ephemeral', 'draft.updated', 'reminder.updated', 'message.created']) s.on(ev, () => seen[name].push(ev));
    await cmd(a, w, gen.id, '/remind me to test sockets in 5 minutes');
    await a.ok('PUT', `/w/${w}/drafts`, { channelId: gen.id, body: 'typing…' });
    await new Promise((r) => setTimeout(r, 300));
    for (const n of ['a1', 'a2']) expect(seen[n].sort()).toEqual(['command.ephemeral', 'draft.updated', 'reminder.updated']);
    expect(seen.b1).toEqual([]);

    // A fired reminder arrives as a Huddlebot DM on the person's devices only.
    await q(`UPDATE reminders SET remind_at=now() WHERE user_id=$1`, [a.userId]);
    await runReminders();
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.a1).toContain('message.created');
    expect(seen.b1).toEqual([]);
  });
});
