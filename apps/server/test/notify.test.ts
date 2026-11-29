import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { DEFAULT_NOTIFICATION_PREFS, broadcastCheck, keywordRuns, matchKeyword, normalizeKeywords, type NotificationPayload } from '@huddle/shared';
import { pool, q } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { runReminders } from '../src/jobs';
import { setMailer, consoleMailer, type Mail } from '../src/lib/mailer';
import {
  checkPushReceipts,
  decide,
  flushNotifications,
  notifyMessage,
  pushTransport,
  resetVapidCache,
  runEmailDigests,
  unsubscribeToken,
  webPushTransport,
  type MessageFacts,
  type RecipientFacts,
} from '../src/lib/notify';
import { setup, signup, workspaceWith, type Client } from './helpers';

// ---------------------------------------------------------------- the decision engine (pure)

const msg = (o: Partial<MessageFacts> = {}): MessageFacts => ({
  authorId: 'author',
  channelKind: 'public',
  parentId: null,
  alsoInChannel: false,
  mentions: [],
  directMentions: [],
  broadcast: null,
  text: 'hello there',
  ...o,
});
const who = (o: Omit<Partial<RecipientFacts>, 'prefs'> & { prefs?: Partial<RecipientFacts['prefs']> } = {}): RecipientFacts => ({
  userId: 'me',
  isMember: true,
  deactivated: false,
  isBot: false,
  channelNotify: 'default',
  muted: false,
  followsThread: false,
  activeNow: false,
  dnd: false,
  ...o,
  prefs: { ...DEFAULT_NOTIFICATION_PREFS, ...(o.prefs ?? {}) },
});

describe('decision engine', () => {
  it('never notifies the author, bots, deactivated people or non-members', () => {
    const m = msg({ channelKind: 'dm', mentions: ['me'], directMentions: ['me'] });
    expect(decide(m, who({ userId: 'author' }))).toEqual({ notify: false, skip: 'author' });
    expect(decide(m, who({ isBot: true }))).toEqual({ notify: false, skip: 'bot' });
    expect(decide(m, who({ deactivated: true }))).toEqual({ notify: false, skip: 'deactivated' });
    expect(decide(m, who({ isMember: false }))).toEqual({ notify: false, skip: 'not_member' });
  });

  it('DMs and group DMs notify on the default level, not on "nothing"', () => {
    expect(decide(msg({ channelKind: 'dm' }), who())).toEqual({ notify: true, reason: 'dm' });
    expect(decide(msg({ channelKind: 'group_dm' }), who())).toEqual({ notify: true, reason: 'dm' });
    expect(decide(msg({ channelKind: 'dm' }), who({ prefs: { level: 'none' } }))).toMatchObject({ notify: false, skip: 'level_none', wouldBe: 'dm' });
    // A per-conversation override beats the global level.
    expect(decide(msg({ channelKind: 'dm' }), who({ prefs: { level: 'none' }, channelNotify: 'all' }))).toMatchObject({ notify: true });
  });

  it('mentions: direct, group, @channel, @here (only when active)', () => {
    expect(decide(msg({ mentions: ['me'], directMentions: ['me'] }), who())).toEqual({ notify: true, reason: 'mention' });
    expect(decide(msg({ mentions: ['me'] }), who())).toEqual({ notify: true, reason: 'group' });
    expect(decide(msg({ broadcast: 'channel' }), who())).toEqual({ notify: true, reason: 'broadcast' });
    expect(decide(msg({ broadcast: 'here' }), who({ activeNow: true }))).toEqual({ notify: true, reason: 'broadcast' });
    expect(decide(msg({ broadcast: 'here' }), who({ activeNow: false }))).toEqual({ notify: false, skip: 'level_mentions' });
    expect(decide(msg({ mentions: ['someone-else'], directMentions: ['someone-else'] }), who())).toEqual({ notify: false, skip: 'level_mentions' });
  });

  it('channel levels: all / mentions / none / default, and mute', () => {
    const plain = msg();
    expect(decide(plain, who())).toEqual({ notify: false, skip: 'level_mentions' });
    expect(decide(plain, who({ prefs: { level: 'all' } }))).toEqual({ notify: true, reason: 'all' });
    expect(decide(plain, who({ channelNotify: 'all' }))).toEqual({ notify: true, reason: 'all' });
    expect(decide(plain, who({ prefs: { level: 'all' }, channelNotify: 'mentions' }))).toEqual({ notify: false, skip: 'level_mentions' });
    const mention = msg({ mentions: ['me'], directMentions: ['me'] });
    expect(decide(mention, who({ channelNotify: 'none' }))).toMatchObject({ notify: false, skip: 'level_none' });
    expect(decide(mention, who({ muted: true, channelNotify: 'all' }))).toMatchObject({ notify: false, skip: 'muted', wouldBe: 'mention' });
    expect(decide(msg({ channelKind: 'dm' }), who({ muted: true }))).toMatchObject({ notify: false, skip: 'muted' });
  });

  it('highlight keywords are whole-word and case-insensitive', () => {
    const p = { keywords: ['deploy', 'on call'] };
    expect(decide(msg({ text: 'Deploy is done!' }), who({ prefs: p }))).toEqual({ notify: true, reason: 'keyword', keyword: 'deploy' });
    expect(decide(msg({ text: 'who is ON CALL today' }), who({ prefs: p }))).toMatchObject({ notify: true, reason: 'keyword' });
    expect(decide(msg({ text: 'redeployed it' }), who({ prefs: p }))).toEqual({ notify: false, skip: 'level_mentions' });
    expect(decide(msg({ text: 'deploy' }), who({ prefs: { ...p, level: 'none' } }))).toMatchObject({ notify: false, skip: 'level_none' });
  });

  it('thread replies notify followers when thread notifications are on', () => {
    const reply = msg({ parentId: 'root' });
    expect(decide(reply, who({ followsThread: true }))).toEqual({ notify: true, reason: 'thread' });
    expect(decide(reply, who({ followsThread: true, prefs: { threadReplies: false } }))).toEqual({ notify: false, skip: 'no_trigger' });
    expect(decide(reply, who({ followsThread: false, prefs: { level: 'all' } }))).toEqual({ notify: false, skip: 'no_trigger' });
    // …but "also send to channel" replies are timeline messages too.
    expect(decide(msg({ parentId: 'root', alsoInChannel: true }), who({ prefs: { level: 'all' } }))).toEqual({ notify: true, reason: 'all' });
    // A mention inside a thread you don't follow still notifies.
    expect(decide(msg({ parentId: 'root', mentions: ['me'], directMentions: ['me'] }), who())).toEqual({ notify: true, reason: 'mention' });
    // Replies in DM threads you don't follow don't count as DMs.
    expect(decide(msg({ channelKind: 'dm', parentId: 'root' }), who())).toEqual({ notify: false, skip: 'no_trigger' });
  });

  it('Do Not Disturb pauses everything but remembers what it would have been', () => {
    expect(decide(msg({ channelKind: 'dm' }), who({ dnd: true }))).toEqual({ notify: false, skip: 'dnd', wouldBe: 'dm' });
    expect(decide(msg(), who({ dnd: true }))).toEqual({ notify: false, skip: 'level_mentions' });
  });

  it('shared helpers: keywords, broadcast policy', () => {
    expect(normalizeKeywords(' Deploy, deploy ,  On   Call,,')).toEqual(['deploy', 'on call']);
    expect(matchKeyword('the café opened', ['café'])).toBe('café');
    expect(matchKeyword('cafés', ['café'])).toBeNull();
    expect(keywordRuns('Ship the deploy now', ['deploy'])).toEqual([
      { text: 'Ship the ', hit: false },
      { text: 'deploy', hit: true },
      { text: ' now', hit: false },
    ]);
    const s = { largeChannelSize: 10, whoCanBroadcastInLargeChannels: 'admins' as const, defaultNotifyLevel: 'mentions' as const };
    expect(broadcastCheck('member', 5, s)).toEqual({ allowed: true, confirm: false, large: false });
    expect(broadcastCheck('member', 11, s)).toEqual({ allowed: false, confirm: false, large: true });
    expect(broadcastCheck('admin', 11, s)).toEqual({ allowed: true, confirm: true, large: true });
    expect(broadcastCheck('member', 11, { ...s, whoCanBroadcastInLargeChannels: 'everyone' })).toEqual({ allowed: true, confirm: true, large: true });
  });
});

// ---------------------------------------------------------------- integration

let app: FastifyInstance;
let url = '';
const sockets: Socket[] = [];
const pushes: any[] = [];
const receiptCalls: any[] = [];
let ticketFor: (token: string) => any = () => ({ status: 'ok', id: `t-${Math.random().toString(36).slice(2)}` });
let receiptFor: (id: string) => any = () => ({ status: 'ok' });
const webPushes: { endpoint: string; payload: any }[] = [];
let webPushFail: number | null = null;
const mails: Mail[] = [];

beforeAll(async () => {
  app = await setup();
  resetVapidCache();
  await q(`DELETE FROM push_receipts`); // not tied to users, so the reset in setup() doesn't clear it
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
  pushTransport.fetch = async (u: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (u.includes('getReceipts')) {
      receiptCalls.push(body);
      return new Response(JSON.stringify({ data: Object.fromEntries(body.ids.map((id: string) => [id, receiptFor(id)])) }), { status: 200 });
    }
    pushes.push(...body);
    return new Response(JSON.stringify({ data: body.map((m: any) => ticketFor(m.to)) }), { status: 200 });
  };
  webPushTransport.send = (async (sub: any, payload: string) => {
    if (webPushFail) throw Object.assign(new Error('gone'), { statusCode: webPushFail });
    webPushes.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    return { statusCode: 201, body: '', headers: {} };
  }) as any;
  setMailer({ send: async (m) => void mails.push(m) });
});
afterEach(async () => {
  await flushNotifications();
  pushes.length = 0;
  receiptCalls.length = 0;
  webPushes.length = 0;
  webPushFail = null;
  mails.length = 0;
  ticketFor = () => ({ status: 'ok', id: `t-${Math.random().toString(36).slice(2)}` });
  receiptFor = () => ({ status: 'ok' });
});
afterAll(async () => {
  setMailer(consoleMailer);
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
const pause = (ms = 80) => new Promise((r) => setTimeout(r, ms));
async function general(c: Client, w: string) {
  return (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
}
async function post(c: Client, w: string, cid: string, body: string, extra: Record<string, unknown> = {}) {
  const { message } = await c.ok('POST', `/w/${w}/channels/${cid}/messages`, { body, ...extra });
  await flushNotifications();
  return message;
}
const token = (n: string) => `ExponentPushToken[${n.padEnd(12, 'x')}]`;
const FCM = 'https://fcm.googleapis.com/fcm/send/abc123';
const subKeys = { p256dh: 'BOr6v0vYpX4l7a5LZqE1k8h2Yw9n3mVb6cT0sR4uQ1eA', auth: 'k8JV6sjdbhAi-n1dsfQ' };

describe('preferences', () => {
  it('defaults, updates, cross-device sync, validation and tenant isolation', async () => {
    const a = await signup(app, 'a@prefs.test');
    const eve = await signup(app, 'eve@prefs.test');
    const w = await workspaceWith(app, a);
    await workspaceWith(app, eve);
    const r = await a.ok('GET', `/w/${w}/notify/prefs`);
    expect(r.prefs).toEqual(DEFAULT_NOTIFICATION_PREFS);
    expect(r.push).toMatchObject({ mobileDevices: 0, webSubscriptions: 0 });
    expect(r.push.vapidPublicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    // The generated VAPID key is persisted, so every instance and restart uses the same one.
    resetVapidCache();
    expect((await a.ok('GET', '/notify/web-push/key')).publicKey).toBe(r.push.vapidPublicKey);

    const s = await sock(a.token, w);
    const synced = new Promise<any>((res) => s.once('notify.prefs', res));
    const { prefs } = await a.ok('PATCH', `/w/${w}/notify/prefs`, { level: 'all', keywords: ['Deploy', ' deploy ', 'Launch'], email: '1h', sounds: false });
    expect(prefs).toMatchObject({ level: 'all', keywords: ['deploy', 'launch'], email: '1h', sounds: false, threadReplies: true });
    expect((await synced).prefs.level).toBe('all');
    expect((await a.req('PATCH', `/w/${w}/notify/prefs`, { level: 'loud' })).status).toBe(400);
    expect((await a.req('PATCH', `/w/${w}/notify/prefs`, { bogus: true })).status).toBe(400);
    expect((await eve.req('GET', `/w/${w}/notify/prefs`)).status).toBe(404);
    expect((await eve.req('PATCH', `/w/${w}/notify/prefs`, { level: 'none' })).status).toBe(404);
    expect((await new (a.constructor as any)(app).req('GET', `/w/${w}/notify/prefs`)).status).toBe(401);
  });

  it("new members get the admin's default level; only admins can change it", async () => {
    const owner = await signup(app, 'o@defaults.test');
    const m1 = await signup(app, 'm1@defaults.test');
    const m2 = await signup(app, 'm2@defaults.test');
    const w = await workspaceWith(app, owner, [m1]);
    expect((await m1.req('PATCH', `/w/${w}`, { settings: { defaultNotifyLevel: 'all' } })).status).toBe(403);
    await owner.ok('PATCH', `/w/${w}`, { settings: { defaultNotifyLevel: 'all' } });
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await m2.ok('POST', `/invites/${invite.token}/accept`);
    expect((await m2.ok('GET', `/w/${w}/notify/prefs`)).prefs.level).toBe('all');
    // Existing members keep what they had.
    expect((await m1.ok('GET', `/w/${w}/notify/prefs`)).prefs.level).toBe('mentions');
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { defaultNotifyLevel: 'loud' } })).status).toBe(400);
  });

  it("channel overrides accept 'default', which follows the workspace preference", async () => {
    const a = await signup(app, 'a@override.test');
    const b = await signup(app, 'b@override.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(b, w);
    expect(gen.notify).toBe('default');
    let d = await notifyMessage(w, (await post(a, w, gen.id, 'plain message')).id);
    expect(d.get(b.userId)).toMatchObject({ notify: false, skip: 'level_mentions' });
    const { channel } = await b.ok('PATCH', `/w/${w}/channels/${gen.id}/prefs`, { notify: 'all' });
    expect(channel.notify).toBe('all');
    d = await notifyMessage(w, (await post(a, w, gen.id, 'another')).id);
    expect(d.get(b.userId)).toMatchObject({ notify: true, reason: 'all' });
    await b.ok('PATCH', `/w/${w}/channels/${gen.id}/prefs`, { notify: 'default' });
    await b.ok('PATCH', `/w/${w}/notify/prefs`, { level: 'all' });
    d = await notifyMessage(w, (await post(a, w, gen.id, 'third')).id);
    expect(d.get(b.userId)).toMatchObject({ notify: true, reason: 'all' });
  });
});

describe('delivery decisions from real messages', () => {
  it('DMs, mentions, groups, keywords, followed threads, deactivated members, DND and Huddlebot reminders', async () => {
    const a = await signup(app, 'a@deliver.test', 'Ada');
    const b = await signup(app, 'b@deliver.test', 'Bob');
    const c = await signup(app, 'c@deliver.test', 'Cy');
    const w = await workspaceWith(app, a, [b, c]);
    const gen = await general(a, w);

    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
    let d = await notifyMessage(w, (await post(a, w, dm.id, 'hi Bob')).id);
    expect(d.get(b.userId)).toEqual({ notify: true, reason: 'dm' });
    expect(d.get(a.userId)).toMatchObject({ skip: 'author' });
    expect(d.has(c.userId)).toBe(false);

    d = await notifyMessage(w, (await post(a, w, gen.id, `hey <@${b.userId}>`)).id);
    expect(d.get(b.userId)).toEqual({ notify: true, reason: 'mention' });
    expect(d.get(c.userId)).toMatchObject({ notify: false });

    const { group } = await a.ok('POST', `/w/${w}/groups`, { handle: 'ops', name: 'Ops', memberIds: [c.userId] });
    d = await notifyMessage(w, (await post(a, w, gen.id, `ping <@&${group.id}>`)).id);
    expect(d.get(c.userId)).toEqual({ notify: true, reason: 'group' });

    await c.ok('PATCH', `/w/${w}/notify/prefs`, { keywords: ['bob'] });
    d = await notifyMessage(w, (await post(a, w, gen.id, `thanks <@${b.userId}>!`)).id);
    // Keywords match the rendered text (names), never the raw user-id tokens.
    expect(d.get(c.userId)).toMatchObject({ notify: true, reason: 'keyword' });

    const root = await post(b, w, gen.id, 'root post');
    await post(c, w, gen.id, 'first reply', { parentId: root.id }); // c follows by replying
    d = await notifyMessage(w, (await post(a, w, gen.id, 'second reply', { parentId: root.id })).id);
    expect(d.get(b.userId)).toEqual({ notify: true, reason: 'thread' }); // root author follows
    expect(d.get(c.userId)).toEqual({ notify: true, reason: 'thread' });
    await c.ok('PATCH', `/w/${w}/notify/prefs`, { threadReplies: false });
    d = await notifyMessage(w, (await post(a, w, gen.id, 'third reply', { parentId: root.id })).id);
    expect(d.get(c.userId)).toMatchObject({ notify: false, skip: 'no_trigger' });

    await b.ok('PATCH', `/w/${w}/me/availability`, { dndUntil: new Date(Date.now() + 3600_000).toISOString() });
    d = await notifyMessage(w, (await post(a, w, dm.id, 'are you there?')).id);
    expect(d.get(b.userId)).toEqual({ notify: false, skip: 'dnd', wouldBe: 'dm' });
    await b.ok('PATCH', `/w/${w}/me/availability`, { dndUntil: null });

    await a.ok('PATCH', `/w/${w}/members/${c.userId}`, { deactivated: true });
    d = await notifyMessage(w, (await post(a, w, gen.id, `<@${c.userId}> hello?`)).id);
    expect(d.get(c.userId)?.notify).toBe(false);

    // Reminders arrive as Huddlebot DMs, which notify like any DM.
    const s = await sock(b.token, w);
    const got = new Promise<NotificationPayload>((res) => s.on('notification', (p: NotificationPayload) => p.reason === 'dm' && res(p)));
    await b.ok('POST', `/w/${w}/reminders`, { text: 'stretch', when: 'in 5 minutes' });
    await q(`UPDATE reminders SET remind_at = now() WHERE user_id=$1`, [b.userId]);
    await runReminders();
    await flushNotifications();
    const n = await got;
    expect(n.title).toBe('Huddlebot');
    expect(n.body).toContain('stretch');
  });

  it('@channel in large channels can be limited to admins', async () => {
    const a = await signup(app, 'a@bcast.test');
    const b = await signup(app, 'b@bcast.test');
    const c = await signup(app, 'c@bcast.test');
    const w = await workspaceWith(app, a, [b, c]);
    const gen = await general(a, w);
    await a.ok('PATCH', `/w/${w}`, { settings: { largeChannelSize: 2, whoCanBroadcastInLargeChannels: 'admins' } });
    const r = await b.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '@channel lunch!' });
    expect(r.status).toBe(403);
    expect(r.body.message).toMatch(/Only admins/);
    expect((await b.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'lunch!' })).status).toBe(200);
    const m = await post(a, w, gen.id, '@here lunch!');
    expect(m.id).toBeTruthy();
    await a.ok('PATCH', `/w/${w}`, { settings: { whoCanBroadcastInLargeChannels: 'everyone' } });
    expect((await b.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '@channel lunch!' })).status).toBe(200);
  });
});

describe('mobile push (Expo)', () => {
  it('registers tokens, pushes with deep links + badge, skips focused viewers, removes invalid tokens', async () => {
    const a = await signup(app, 'a@push.test', 'Ada');
    const b = await signup(app, 'b@push.test', 'Bob');
    const w = await workspaceWith(app, a, [b]);
    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });

    expect((await b.req('POST', '/notify/push-tokens', { token: 'not-a-token' })).status).toBe(400);
    await b.ok('POST', '/notify/push-tokens', { token: token('bobphone'), platform: 'ios' });
    await b.ok('POST', '/notify/push-tokens', { token: token('bobphone'), platform: 'ios' }); // idempotent
    expect((await b.ok('GET', `/w/${w}/notify/prefs`)).push.mobileDevices).toBe(1);

    const m1 = await post(a, w, dm.id, `hello <@${b.userId}>`);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({
      to: token('bobphone'),
      title: 'Ada',
      body: 'hello @Bob',
      sound: 'default',
      badge: 1,
      data: { url: `huddle://w/${w}/c/${dm.id}/m/${m1.id}`, workspaceId: w, channelId: dm.id, messageId: m1.id },
    });

    // Viewing that DM on the web: nothing is pushed.
    const s = await sock(b.token, w);
    s.emit('focus', { client: 'web', active: true, channelId: dm.id });
    await pause();
    let inApp = 0;
    s.on('notification', () => inApp++);
    await post(a, w, dm.id, 'see this?');
    expect(pushes).toHaveLength(1);
    expect(inApp).toBe(0);
    // App open on the phone (another conversation): the in-app banner covers it, no push.
    s.emit('focus', { client: 'mobile', active: true, channelId: null });
    await pause();
    await post(a, w, dm.id, 'and this?');
    await pause();
    expect(pushes).toHaveLength(1);
    expect(inApp).toBe(1);
    // App in the background: push again, badge counts all unread DMs/mentions.
    s.emit('focus', { client: 'mobile', active: false, channelId: null });
    await pause();
    await b.ok('PATCH', `/w/${w}/notify/prefs`, { sounds: false });
    await post(a, w, dm.id, 'ping');
    expect(pushes).toHaveLength(2);
    expect(pushes[1]).toMatchObject({ badge: 4, sound: null });
    // Turned off in preferences → no push.
    await b.ok('PATCH', `/w/${w}/notify/prefs`, { mobilePush: false });
    await post(a, w, dm.id, 'ping again');
    expect(pushes).toHaveLength(2);
    await b.ok('PATCH', `/w/${w}/notify/prefs`, { mobilePush: true });

    // Expo says the device is gone → token removed at once.
    ticketFor = () => ({ status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } });
    await post(a, w, dm.id, 'anyone?');
    expect((await q(`SELECT 1 FROM push_devices WHERE user_id=$1`, [b.userId])).length).toBe(0);

    // Unregister only removes your own token.
    await b.ok('POST', '/notify/push-tokens', { token: token('bobphone2') });
    await a.ok('DELETE', '/notify/push-tokens', { token: token('bobphone2') });
    expect((await q(`SELECT 1 FROM push_devices WHERE token=$1`, [token('bobphone2')])).length).toBe(1);
    await b.ok('DELETE', '/notify/push-tokens', { token: token('bobphone2') });
    expect((await q(`SELECT 1 FROM push_devices WHERE token=$1`, [token('bobphone2')])).length).toBe(0);
  });

  it('batches by 100 and checks receipts later, removing unregistered devices', async () => {
    const a = await signup(app, 'a@batch.test');
    const b = await signup(app, 'b@batch.test');
    const w = await workspaceWith(app, a, [b]);
    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
    const tokens = Array.from({ length: 105 }, (_, i) => token(`dev${i}`));
    await q(`INSERT INTO push_devices (user_id, token) SELECT $1, unnest($2::text[])`, [b.userId, tokens]);
    let calls = 0;
    const orig = pushTransport.fetch;
    pushTransport.fetch = async (u, init) => {
      if (!u.includes('getReceipts')) calls++;
      return orig(u, init);
    };
    await post(a, w, dm.id, 'big batch');
    pushTransport.fetch = orig;
    expect(calls).toBe(2);
    expect(pushes).toHaveLength(105);
    expect(Number((await q(`SELECT count(*) AS n FROM push_receipts WHERE token = ANY($1)`, [tokens]))[0].n)).toBe(105);

    expect(await checkPushReceipts()).toBe(0); // too fresh
    await q(`UPDATE push_receipts SET created_at = now() - interval '20 minutes' WHERE token = ANY($1)`, [tokens]);
    const bad = new Set(tokens.slice(0, 3));
    const ids = new Map((await q(`SELECT ticket_id, token FROM push_receipts WHERE token = ANY($1)`, [tokens])).map((r) => [r.ticket_id, r.token]));
    receiptFor = (id) => (bad.has(ids.get(id)!) ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok' });
    const [n1, n2] = await Promise.all([checkPushReceipts(), checkPushReceipts()]);
    expect(n1 + n2).toBe(105);
    expect((await q(`SELECT 1 FROM push_receipts WHERE token = ANY($1)`, [tokens])).length).toBe(0);
    expect(Number((await q(`SELECT count(*) AS n FROM push_devices WHERE user_id=$1`, [b.userId]))[0].n)).toBe(102);
  });
});

describe('web push', () => {
  it('subscribes only to real push services, pushes when no tab is open, drops expired subscriptions', async () => {
    const a = await signup(app, 'a@webpush.test', 'Ada');
    const b = await signup(app, 'b@webpush.test', 'Bob');
    const w = await workspaceWith(app, a, [b]);
    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });

    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/latest', 'https://evil.example.com/push', 'https://fcm.googleapis.com.evil.com/x']) {
      expect((await b.req('POST', '/notify/web-push/subscriptions', { endpoint, keys: subKeys })).status).toBe(400);
    }
    await b.ok('POST', '/notify/web-push/subscriptions', { endpoint: FCM, keys: subKeys });
    await b.ok('POST', '/notify/web-push/subscriptions', { endpoint: 'https://web.push.apple.com/QGuQ', keys: subKeys });
    expect((await b.ok('GET', `/w/${w}/notify/prefs`)).push.webSubscriptions).toBe(2);

    const m = await post(a, w, dm.id, 'web hello');
    expect(webPushes.map((p) => p.endpoint).sort()).toEqual([FCM, 'https://web.push.apple.com/QGuQ']);
    expect(webPushes[0].payload).toMatchObject({ id: m.id, title: 'Ada', body: 'web hello', path: `/w/${w}/c/${dm.id}/m/${m.id}`, workspaceName: 'Acme' });

    // A tab is open (even in the background): the in-tab notification handles it.
    const s = await sock(b.token, w);
    s.emit('focus', { client: 'web', active: false, channelId: null });
    await pause();
    const inTab = new Promise<NotificationPayload>((res) => s.once('notification', res));
    await post(a, w, dm.id, 'tab is open');
    expect((await inTab).body).toBe('tab is open');
    expect(webPushes).toHaveLength(2);
    s.close();
    await pause(150);

    webPushFail = 410;
    await post(a, w, dm.id, 'expired?');
    expect((await q(`SELECT 1 FROM web_push_subscriptions WHERE user_id=$1`, [b.userId])).length).toBe(0);

    // Disabled in preferences: no web push.
    webPushFail = null;
    await b.ok('POST', '/notify/web-push/subscriptions', { endpoint: FCM, keys: subKeys });
    await b.ok('PATCH', `/w/${w}/notify/prefs`, { webPush: false });
    await post(a, w, dm.id, 'quiet');
    expect(webPushes).toHaveLength(2);
    // Someone else can't remove your subscription; you can.
    await a.ok('DELETE', '/notify/web-push/subscriptions', { endpoint: FCM });
    expect((await q(`SELECT 1 FROM web_push_subscriptions WHERE endpoint=$1`, [FCM])).length).toBe(1);
    await b.ok('DELETE', '/notify/web-push/subscriptions', { endpoint: FCM });
    expect((await q(`SELECT 1 FROM web_push_subscriptions WHERE endpoint=$1`, [FCM])).length).toBe(0);
  });

  it('"Send test notification" reaches every enabled channel', async () => {
    const a = await signup(app, 'a@testnote.test');
    const w = await workspaceWith(app, a);
    await a.ok('POST', '/notify/push-tokens', { token: token('adaphone') });
    await a.ok('POST', '/notify/web-push/subscriptions', { endpoint: FCM, keys: subKeys });
    const s = await sock(a.token, w);
    s.emit('focus', { client: 'web', active: true, channelId: (await general(a, w)).id });
    await pause();
    const got = new Promise<NotificationPayload>((res) => s.once('notification', res));
    const r = await a.ok('POST', `/w/${w}/notify/test`);
    expect(r).toEqual({ inApp: true, mobile: 1, web: 1, paused: false });
    expect((await got).reason).toBe('test');
    expect(pushes[0].data.url).toMatch(new RegExp(`^huddle://w/${w}/c/`));
  });
});

describe('email notifications for missed activity', () => {
  async function age(userId: string, minutes: number) {
    await q(`UPDATE notify_events SET created_at = now() - make_interval(mins => $2) WHERE user_id=$1`, [userId, minutes]);
    await q(`INSERT INTO notify_activity (user_id, last_active_at) VALUES ($1, now() - make_interval(mins => $2))
             ON CONFLICT (user_id) DO UPDATE SET last_active_at = EXCLUDED.last_active_at`, [userId, minutes]);
  }

  it('sends one batched email after the delay, once per window, only for unread DMs/mentions', async () => {
    const a = await signup(app, 'a@email.test', 'Ada');
    const b = await signup(app, 'b@email.test', 'Bob');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);
    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
    mails.length = 0; // sign-up sends email confirmations (auth); only digests matter here
    await post(a, w, dm.id, 'quick question <script>alert(1)</script>');
    await post(a, w, gen.id, `<@${b.userId}> can you review?`);
    await post(a, w, gen.id, 'not for Bob');

    // Too soon: nothing yet.
    expect(await runEmailDigests()).toBe(0);
    await age(b.userId, 20);
    // Two workers at once still send exactly one email.
    const sent = await Promise.all([runEmailDigests(), runEmailDigests()]);
    expect(sent[0] + sent[1]).toBe(1);
    expect(mails).toHaveLength(1);
    const mail = mails[0];
    expect(mail.to).toBe('b@email.test');
    expect(mail.subject).toBe('[Acme] You have 2 unread messages');
    expect(mail.text).toContain('Direct message from Ada');
    expect(mail.text).toContain('Ada mentioned you in #general');
    expect(mail.text).toContain('@Bob can you review?');
    expect(mail.text).not.toContain('not for Bob');
    expect(mail.text).toMatch(/\/unsubscribe\?token=/);
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.html).not.toContain('<script>');

    // Same items are never emailed twice; a new one waits for the next window.
    await post(a, w, dm.id, 'one more');
    await age(b.userId, 20);
    expect(await runEmailDigests()).toBe(0);
    await q(`UPDATE notification_prefs SET email_last_sent_at = now() - interval '16 minutes' WHERE user_id=$1`, [b.userId]);
    expect(await runEmailDigests()).toBe(1);
    expect(mails[1].subject).toBe('[Acme] Direct message from Ada');

    // Read before the email goes out → no email.
    await post(a, w, dm.id, 'read me');
    await b.ok('POST', `/w/${w}/channels/${dm.id}/read`);
    await age(b.userId, 20);
    await q(`UPDATE notification_prefs SET email_last_sent_at = NULL WHERE user_id=$1`, [b.userId]);
    expect(await runEmailDigests()).toBe(0);
  });

  it('respects activity, DND, frequency and the signed unsubscribe link', async () => {
    const a = await signup(app, 'a@email2.test', 'Ada');
    const b = await signup(app, 'b@email2.test', 'Bob');
    const eve = await signup(app, 'eve@email2.test');
    const w = await workspaceWith(app, a, [b]);
    const we = await workspaceWith(app, eve);
    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });

    // Using the app right now (foreground socket) → no email.
    await post(a, w, dm.id, 'hi');
    await age(b.userId, 20);
    const s = await sock(b.token, w);
    s.emit('focus', { client: 'mobile', active: true, channelId: null });
    await pause();
    expect(await runEmailDigests()).toBe(0);
    s.emit('focus', { client: 'mobile', active: false, channelId: null });
    await pause();
    // …and that counted as activity just now.
    expect(await runEmailDigests()).toBe(0);
    s.close();

    // DND: held back until it ends.
    await age(b.userId, 20);
    await b.ok('PATCH', `/w/${w}/me/availability`, { dndUntil: new Date(Date.now() + 3600_000).toISOString() });
    expect(await runEmailDigests()).toBe(0);
    await b.ok('PATCH', `/w/${w}/me/availability`, { dndUntil: null });

    // Hourly: 20 minutes away isn't enough.
    await b.ok('PATCH', `/w/${w}/notify/prefs`, { email: '1h' });
    expect(await runEmailDigests()).toBe(0);
    await age(b.userId, 61);
    expect(await runEmailDigests()).toBe(1);

    // Unsubscribe: info + one-click off, no sign-in; bad and forged tokens fail.
    const tok = unsubscribeToken(b.userId, w);
    const anon = new (a.constructor as any)(app) as Client;
    expect((await anon.ok('GET', `/notify/unsubscribe?token=${encodeURIComponent(tok)}`))).toEqual({ workspaceName: 'Acme', email: 'b@email2.test', frequency: '1h' });
    expect((await anon.req('POST', '/notify/unsubscribe', { token: 'nope' })).status).toBe(404);
    expect((await anon.req('POST', '/notify/unsubscribe', { token: b.token })).status).toBe(404); // a sign-in token isn't an unsubscribe token
    expect((await anon.req('POST', '/notify/unsubscribe', { token: unsubscribeToken(eve.userId, w) })).status).toBe(404); // not a member there
    await anon.ok('POST', '/notify/unsubscribe', { token: tok });
    expect((await b.ok('GET', `/w/${w}/notify/prefs`)).prefs.email).toBe('off');
    expect((await eve.ok('GET', `/w/${we}/notify/prefs`)).prefs.email).toBe('15m');

    await post(a, w, dm.id, 'after unsubscribing');
    await age(b.userId, 120);
    await q(`UPDATE notification_prefs SET email_last_sent_at = NULL WHERE user_id=$1`, [b.userId]);
    expect(await runEmailDigests()).toBe(0);
  });

  it('badge endpoint counts unread DMs and mentions across workspaces', async () => {
    const a = await signup(app, 'a@badge.test');
    const b = await signup(app, 'b@badge.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);
    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
    await post(a, w, dm.id, 'one');
    await post(a, w, gen.id, `<@${b.userId}> two`);
    await post(a, w, gen.id, 'not counted');
    expect((await b.ok('GET', '/notify/badge')).count).toBe(2);
    await b.ok('PATCH', `/w/${w}/channels/${gen.id}/prefs`, { muted: true });
    expect((await b.ok('GET', '/notify/badge')).count).toBe(1);
  });
});
