import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { canConvertChannel, canManageChannel, canViewEditHistory, matchShortcut, newlyMentioned, stepConversation, DEFAULT_WORKSPACE_SETTINGS } from '@huddle/shared';
import { pool } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { flushNotifications, notifyMessage } from '../src/lib/notify';
import { addEditHistoryToZip, pruneEditHistory } from '../src/lib/chan';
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
  await flushNotifications();
  closeRealtime();
  await app.close();
  await pool.end();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function sock(token: string, wid: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => s.emit('workspace.subscribe', { workspaceId: wid }, (r: { ok: boolean }) => (r.ok ? resolve(s) : reject(new Error('subscribe failed')))));
  });
}

let n = 0;
/** Owner a, members b and c, guest g (in #general), eve in another workspace (owner there). */
async function team() {
  const k = ++n;
  const a = await signup(app, `a${k}@chan.test`, 'Ada');
  const b = await signup(app, `b${k}@chan.test`, 'Bob');
  const c = await signup(app, `c${k}@chan.test`, 'Cy');
  const g = await signup(app, `g${k}@chan.test`, 'Gus');
  const eve = await signup(app, `eve${k}@chan.test`, 'Eve');
  const w = await workspaceWith(app, a, [b, c]);
  const we = await workspaceWith(app, eve);
  const { channels } = await a.ok('GET', `/w/${w}/channels`);
  const gen = channels.find((x: any) => x.name === 'general');
  const { invite } = await a.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] });
  await g.ok('POST', `/invites/${invite.token}/accept`);
  return { a, b, c, g, eve, w, we, gen };
}
async function channel(owner: Client, w: string, name: string, kind: 'public' | 'private' = 'public', memberIds: string[] = []) {
  return (await owner.ok('POST', `/w/${w}/channels`, { name, kind, memberIds })).channel;
}

describe('chan: shared helpers', () => {
  it('managers manage, guests never; converting follows Slack', () => {
    const ch = { kind: 'public' as const, createdBy: 'x', managerIds: ['m'], isArchived: false, isDefault: false, isMember: true };
    expect(canManageChannel('member', 'm', ch)).toBe(true);
    expect(canManageChannel('member', 'x', ch)).toBe(false); // creator who stopped managing
    expect(canManageChannel('guest', 'm', ch)).toBe(false);
    expect(canManageChannel('admin', 'z', ch)).toBe(true);
    const s = DEFAULT_WORKSPACE_SETTINGS;
    expect(canConvertChannel('member', 'm', ch, 'private', s)).toBe(true);
    expect(canConvertChannel('member', 'm', { ...ch, kind: 'private' }, 'public', s)).toBe(false);
    expect(canConvertChannel('admin', 'z', { ...ch, kind: 'private' }, 'public', s)).toBe(true);
    expect(canConvertChannel('admin', 'z', { ...ch, isDefault: true }, 'private', s)).toBe(false);
    expect(canConvertChannel('member', 'u', { ...ch, kind: 'group_dm' }, 'private', s)).toBe(true);
    expect(canConvertChannel('guest', 'u', { ...ch, kind: 'group_dm' }, 'private', s)).toBe(false);
  });
  it('edit history audience, new mentions, shortcuts, conversation stepping', () => {
    const m = { userId: 'a', editedAt: '2026-01-01' };
    expect(canViewEditHistory('member', 'a', m, {})).toBe(true);
    expect(canViewEditHistory('member', 'b', m, {})).toBe(false);
    expect(canViewEditHistory('member', 'b', m, { whoCanViewEditHistory: 'everyone' })).toBe(true);
    expect(canViewEditHistory('member', 'a', m, { whoCanViewEditHistory: 'admins' })).toBe(false);
    expect(canViewEditHistory('admin', 'b', m, { whoCanViewEditHistory: 'admins' })).toBe(true);
    expect(canViewEditHistory('admin', 'b', { ...m, editedAt: null }, {})).toBe(false);
    expect(newlyMentioned(['a', 'b'], ['b', 'c', 'c'])).toEqual(['c']);
    const k = (key: string, o: Partial<{ meta: boolean; ctrl: boolean; alt: boolean; shift: boolean }> = {}) => ({
      key, metaKey: !!o.meta, ctrlKey: !!o.ctrl, altKey: !!o.alt, shiftKey: !!o.shift,
    });
    expect(matchShortcut(k('A', { ctrl: true, shift: true }), false)).toBe('unreads');
    expect(matchShortcut(k('a', { meta: true, shift: true }), true)).toBe('unreads');
    expect(matchShortcut(k('a', { ctrl: true, shift: true }), true)).toBe(null); // Ctrl on a Mac isn't the modifier
    expect(matchShortcut(k('ArrowDown', { alt: true }), false)).toBe('nextChannel');
    expect(matchShortcut(k('ArrowUp', { alt: true, shift: true }), false)).toBe('prevUnread');
    expect(matchShortcut(k('ArrowUp', { alt: true }), false, true)).toBe(null); // typing
    expect(matchShortcut(k('F6'), false, true)).toBe('focusRegion');
    expect(matchShortcut(k('t', { ctrl: true }), false)).toBe(null); // the browser's new tab
    // History and Browse channels (P1-13).
    expect(matchShortcut(k('[', { meta: true }), true)).toBe('back');
    expect(matchShortcut(k(']', { ctrl: true }), false)).toBe('forward');
    expect(matchShortcut({ ...k('ü', { ctrl: true }), code: 'BracketLeft' }, false)).toBe('back'); // non-US layouts
    expect(matchShortcut(k('L', { ctrl: true, shift: true }), false)).toBe('browse');
    expect(matchShortcut(k('l', { ctrl: true }), false)).toBe(null); // the browser's address bar
    expect(matchShortcut(k('n', { ctrl: true }), false)).toBe(null); // the browser's new window
    const order = [{ id: '1' }, { id: '2', unreadCount: 2 }, { id: '3', mentionCount: 1, muted: true }, { id: '4', unreadCount: 1 }];
    expect(stepConversation(order, '1', 1)).toBe('2');
    expect(stepConversation(order, '1', -1)).toBe('4');
    expect(stepConversation(order, '2', 1, true)).toBe('4'); // muted 3 is skipped
    expect(stepConversation(order, '4', 1, true)).toBe('2'); // wraps
    expect(stepConversation(order, null, 1)).toBe('1');
  });
});

describe('chan: channel managers (P1-5)', () => {
  it('the creator manages; managers rename, set posting, remove people and archive; members cannot', async () => {
    const { a, b, c, w } = await team();
    const ch = await channel(b, w, 'proj', 'public', [c.userId]);
    expect(ch.managerIds).toEqual([b.userId]);
    // c is a plain member: can change the topic, not the name, posting or membership.
    expect((await c.req('PATCH', `/w/${w}/channels/${ch.id}`, { topic: 'hi' })).status).toBe(200);
    expect((await c.req('PATCH', `/w/${w}/channels/${ch.id}`, { name: 'nope' })).status).toBe(403);
    expect((await c.req('PATCH', `/w/${w}/channels/${ch.id}`, { postingPolicy: 'admins' })).status).toBe(403);
    expect((await c.req('PUT', `/w/${w}/channels/${ch.id}/managers/${c.userId}`, { manager: true })).status).toBe(403);
    // b (manager) makes c a manager; c can now rename and set posting permissions.
    const r = await b.ok('PUT', `/w/${w}/channels/${ch.id}/managers/${c.userId}`, { manager: true });
    expect(r.channel.managerIds.sort()).toEqual([b.userId, c.userId].sort());
    expect((await c.ok('PATCH', `/w/${w}/channels/${ch.id}`, { name: 'proj-x', postingPolicy: 'admins' })).channel.name).toBe('proj-x');
    // Default channels stay an admin decision.
    expect((await c.req('PATCH', `/w/${w}/channels/${ch.id}`, { isDefault: true })).status).toBe(403);
    // Admin removes b as manager; b loses rights.
    await a.ok('POST', `/w/${w}/channels/${ch.id}/join`);
    await a.ok('PUT', `/w/${w}/channels/${ch.id}/managers/${b.userId}`, { manager: false });
    expect((await b.req('PATCH', `/w/${w}/channels/${ch.id}`, { name: 'bees' })).status).toBe(403);
    expect((await b.req('DELETE', `/w/${w}/channels/${ch.id}/members/${a.userId}`)).status).toBe(403);
    // Manager c removes b, then archives.
    expect((await c.req('DELETE', `/w/${w}/channels/${ch.id}/members/${b.userId}`)).status).toBe(204);
    expect((await c.ok('POST', `/w/${w}/channels/${ch.id}/archive`)).channel.isArchived).toBe(true);
    // Audit
    const { entries } = await a.ok('GET', `/w/${w}/audit-log`);
    expect(entries.map((e: any) => e.action)).toEqual(expect.arrayContaining(['channel.manager_added', 'channel.manager_removed']));
  });

  it('guests and non-members can’t be managers; managers of one channel don’t manage others; no cross-tenant', async () => {
    const { a, b, c, g, eve, w, we, gen } = await team();
    expect((await a.req('PUT', `/w/${w}/channels/${gen.id}/managers/${g.userId}`, { manager: true })).body.code).toBe('guest_manager');
    const ch = await channel(b, w, 'mine');
    expect((await b.req('PUT', `/w/${w}/channels/${ch.id}/managers/${c.userId}`, { manager: true })).body.code).toBe('not_in_channel');
    // b manages #mine only
    expect((await b.req('PATCH', `/w/${w}/channels/${gen.id}`, { name: 'x' })).status).toBe(403);
    // Eve (owner elsewhere) can't touch this workspace's channel, even through her own workspace id.
    expect((await eve.req('PUT', `/w/${w}/channels/${ch.id}/managers/${eve.userId}`, { manager: true })).status).toBe(404);
    expect((await eve.req('PUT', `/w/${we}/channels/${ch.id}/managers/${eve.userId}`, { manager: true })).status).toBe(404);
    expect((await eve.req('POST', `/w/${we}/channels/${ch.id}/convert`, { to: 'private' })).status).toBe(404);
  });

  it('managers set the bookmarks policy', async () => {
    const { b, c, w } = await team();
    const ch = await channel(b, w, 'marks', 'public', [c.userId]);
    const st = await b.ok('GET', `/w/${w}/channels/${ch.id}/bookmarks`);
    expect(st.canSetPolicy).toBe(true);
    expect((await c.ok('GET', `/w/${w}/channels/${ch.id}/bookmarks`)).canSetPolicy).toBe(false);
  });
});

describe('chan: converting channels (P1-6)', () => {
  it('public → private: managers may; non-members lose access live; private → public is admin-only', async () => {
    const { a, b, c, g, w } = await team();
    const ch = await channel(b, w, 'open');
    await b.ok('POST', `/w/${w}/channels/${ch.id}/messages`, { body: 'history' });
    expect((await c.req('GET', `/w/${w}/channels/${ch.id}/messages`)).status).toBe(200); // c previews it
    const cs = await sock(c.token, w);
    const removed: string[] = [];
    cs.on('channel.removed', (p: any) => removed.push(p.channelId));
    expect((await c.req('POST', `/w/${w}/channels/${ch.id}/convert`, { to: 'private' })).status).toBe(403);
    const r = await b.ok('POST', `/w/${w}/channels/${ch.id}/convert`, { to: 'private' });
    expect(r.channel.kind).toBe('private');
    expect(r.channel.isMember).toBe(true);
    await wait(150);
    expect(removed).toContain(ch.id);
    expect((await c.req('GET', `/w/${w}/channels/${ch.id}/messages`)).status).toBe(404);
    expect((await c.req('POST', `/w/${w}/channels/${ch.id}/join`)).status).toBe(404);
    expect((await c.ok('GET', `/w/${w}/channels/browse`)).channels.map((x: any) => x.id)).not.toContain(ch.id);
    // Search no longer finds it for c.
    expect((await c.ok('GET', `/w/${w}/search?q=history`)).results).toHaveLength(0);
    // Back to public: manager can't, admin can.
    expect((await b.req('POST', `/w/${w}/channels/${ch.id}/convert`, { to: 'public' })).status).toBe(403);
    expect((await a.req('POST', `/w/${w}/channels/${ch.id}/convert`, { to: 'public' })).status).toBe(404); // admins must be in it
    await b.ok('POST', `/w/${w}/channels/${ch.id}/members`, { userIds: [a.userId] });
    expect((await a.ok('POST', `/w/${w}/channels/${ch.id}/convert`, { to: 'public' })).channel.kind).toBe('public');
    expect((await c.req('GET', `/w/${w}/channels/${ch.id}/messages`)).status).toBe(200);
    // Guests still can't see public channels they're not in.
    expect((await g.req('GET', `/w/${w}/channels/${ch.id}/messages`)).status).toBe(404);
    const { entries } = await a.ok('GET', `/w/${w}/audit-log`);
    expect(entries.filter((e: any) => e.action === 'channel.converted').length).toBe(2);
  });

  it('default channels stay public; archived ones can’t convert', async () => {
    const { a, w, gen } = await team();
    expect((await a.req('POST', `/w/${w}/channels/${gen.id}/convert`, { to: 'private' })).status).toBe(400);
    const ch = await channel(a, w, 'old');
    await a.ok('POST', `/w/${w}/channels/${ch.id}/archive`);
    expect((await a.req('POST', `/w/${w}/channels/${ch.id}/convert`, { to: 'private' })).status).toBe(403);
  });

  it('group DM → private channel keeps members and history; the converter manages it', async () => {
    const { a, b, c, w } = await team();
    const { channel: dm } = await b.ok('POST', `/w/${w}/dms`, { userIds: [a.userId, c.userId] });
    await b.ok('POST', `/w/${w}/channels/${dm.id}/messages`, { body: 'plan' });
    expect((await b.req('POST', `/w/${w}/channels/${dm.id}/convert`, { to: 'private' })).status).toBe(400); // needs a name
    expect((await b.req('POST', `/w/${w}/channels/${dm.id}/convert`, { to: 'public', name: 'x' })).status).toBe(403);
    const r = await b.ok('POST', `/w/${w}/channels/${dm.id}/convert`, { to: 'private', name: 'Launch Team' });
    expect(r.channel).toMatchObject({ id: dm.id, kind: 'private', name: 'launch-team', managerIds: [b.userId] });
    const msgs = (await c.ok('GET', `/w/${w}/channels/${dm.id}/messages`)).messages;
    expect(msgs.map((m: any) => m.body)).toContain('plan');
    expect((await c.ok('GET', `/w/${w}/channels/${dm.id}/members`)).userIds.sort()).toEqual([a.userId, b.userId, c.userId].sort());
    // A fresh group DM with the same people is a new conversation.
    const { channel: again } = await b.ok('POST', `/w/${w}/dms`, { userIds: [a.userId, c.userId] });
    expect(again.id).not.toBe(dm.id);
    // Name clashes are refused.
    expect((await b.req('POST', `/w/${w}/channels/${again.id}/convert`, { to: 'private', name: 'launch-team' })).status).toBe(409);
  });

  it('a group DM with a guest needs an admin to become a channel', async () => {
    const { a, b, g, w } = await team();
    const { channel: dm } = await b.ok('POST', `/w/${w}/dms`, { userIds: [a.userId, g.userId] });
    expect((await b.req('POST', `/w/${w}/channels/${dm.id}/convert`, { to: 'private', name: 'with-guest' })).body.code).toBe('guest_needs_admin');
    expect((await g.req('POST', `/w/${w}/channels/${dm.id}/convert`, { to: 'private', name: 'g' })).status).toBe(403);
    expect((await a.ok('POST', `/w/${w}/channels/${dm.id}/convert`, { to: 'private', name: 'with-guest' })).channel.kind).toBe('private');
  });
});

describe('chan: guests (P1-7, P1-8)', () => {
  it('only admins add guests to channels (managers when the workspace allows it)', async () => {
    const { a, b, g, w } = await team();
    const ch = await channel(b, w, 'g-room');
    expect((await b.req('POST', `/w/${w}/channels/${ch.id}/members`, { userIds: [g.userId] })).body.code).toBe('guest_needs_admin');
    expect((await b.req('POST', `/w/${w}/channels`, { name: 'g2', kind: 'private', memberIds: [g.userId] })).body.code).toBe('guest_needs_admin');
    await a.ok('PATCH', `/w/${w}`, { settings: { whoCanAddGuestsToChannels: 'admins_and_managers' } });
    expect((await b.ok('POST', `/w/${w}/channels/${ch.id}/members`, { userIds: [g.userId] })).userIds).toContain(g.userId);
    // Members who don't manage the channel still can't.
    const other = await channel(a, w, 'admins-room');
    await a.ok('POST', `/w/${w}/channels/${other.id}/members`, { userIds: [b.userId] });
    expect((await b.req('POST', `/w/${w}/channels/${other.id}/members`, { userIds: [g.userId] })).status).toBe(403);
    // Non-guests can still be added by any member.
    const c2 = await signup(app, `m${n}@chan.test`);
    const { invite } = await a.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await c2.ok('POST', `/invites/${invite.token}/accept`);
    expect((await b.ok('POST', `/w/${w}/channels/${other.id}/members`, { userIds: [c2.userId] })).userIds).toContain(c2.userId);
  });

  it('guest invites follow the workspace invite policy', async () => {
    const { a, b, w, gen } = await team();
    expect((await b.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] })).status).toBe(200);
    await a.ok('PATCH', `/w/${w}`, { settings: { whoCanInvite: 'admins' } });
    expect((await b.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] })).status).toBe(403);
  });

  it('single-channel guests are limited to one channel everywhere; admins switch the type', async () => {
    const { a, b, w, gen } = await team();
    expect((await a.req('POST', `/w/${w}/invites`, { role: 'guest', guestKind: 'single', channelIds: [] })).status).toBe(400);
    const extra = await channel(a, w, 'second');
    expect((await a.req('POST', `/w/${w}/invites`, { role: 'guest', guestKind: 'single', channelIds: [gen.id, extra.id] })).body.code).toBe('single_channel_guest');
    const { invite } = await a.ok('POST', `/w/${w}/invites`, { role: 'guest', guestKind: 'single', channelIds: [gen.id] });
    expect(invite.guestKind).toBe('single');
    const s = await signup(app, `single${n}@chan.test`, 'Sol');
    await s.ok('POST', `/invites/${invite.token}/accept`);
    const { members } = await a.ok('GET', `/w/${w}/members`);
    expect(members.find((m: any) => m.userId === s.userId)).toMatchObject({ role: 'guest', guestKind: 'single' });
    // Admins can't add them to a second channel, by any route.
    expect((await a.req('POST', `/w/${w}/channels/${extra.id}/members`, { userIds: [s.userId] })).body.code).toBe('single_channel_guest');
    expect((await a.req('POST', `/w/${w}/channels`, { name: 'third', kind: 'private', memberIds: [s.userId] })).body.code).toBe('single_channel_guest');
    expect((await a.ok('GET', `/w/${w}/channels`)).channels.map((c: any) => c.name)).not.toContain('third'); // rolled back
    // DMs with people in their channel are fine.
    expect((await s.req('POST', `/w/${w}/dms`, { userIds: [b.userId] })).status).toBe(200);
    // Switch to multi-channel, then the add works; back to single is refused while in 2 channels.
    expect((await b.req('PUT', `/w/${w}/members/${s.userId}/guest-kind`, { guestKind: 'multi' })).status).toBe(403);
    expect((await a.ok('PUT', `/w/${w}/members/${s.userId}/guest-kind`, { guestKind: 'multi' })).member.guestKind).toBe('multi');
    await a.ok('POST', `/w/${w}/channels/${extra.id}/members`, { userIds: [s.userId] });
    expect((await a.req('PUT', `/w/${w}/members/${s.userId}/guest-kind`, { guestKind: 'single' })).body.code).toBe('single_channel_guest');
    expect((await a.req('PUT', `/w/${w}/members/${b.userId}/guest-kind`, { guestKind: 'single' })).status).toBe(400);
  });

  it('cross-tenant: guest-kind changes only in your own workspace', async () => {
    const { g, eve, w, we } = await team();
    expect((await eve.req('PUT', `/w/${we}/members/${g.userId}/guest-kind`, { guestKind: 'single' })).status).toBe(404);
    expect((await eve.req('PUT', `/w/${w}/members/${g.userId}/guest-kind`, { guestKind: 'single' })).status).toBe(404);
  });
});

describe('chan: edit history (P1-4) and edit mentions', () => {
  it('stores versions; author and admins see them by default; workspace setting widens/narrows', async () => {
    const { a, b, c, g, eve, w, we, gen } = await team();
    const { message } = await b.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'v1' });
    expect((await b.req('GET', `/w/${w}/messages/${message.id}/history`)).status).toBe(403); // not edited
    await b.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: 'v2' });
    await b.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: 'v3' });
    const h = await b.ok('GET', `/w/${w}/messages/${message.id}/history`);
    expect(h.versions.map((v: any) => v.body)).toEqual(['v1', 'v2', 'v3']);
    expect(h.versions.at(-1).replacedAt).toBe(null);
    expect((await a.req('GET', `/w/${w}/messages/${message.id}/history`)).status).toBe(200);
    expect((await c.req('GET', `/w/${w}/messages/${message.id}/history`)).status).toBe(403);
    expect((await g.req('GET', `/w/${w}/messages/${message.id}/history`)).status).toBe(403);
    await a.ok('PATCH', `/w/${w}`, { settings: { whoCanViewEditHistory: 'everyone' } });
    expect((await c.req('GET', `/w/${w}/messages/${message.id}/history`)).status).toBe(200);
    await a.ok('PATCH', `/w/${w}`, { settings: { whoCanViewEditHistory: 'admins' } });
    expect((await b.req('GET', `/w/${w}/messages/${message.id}/history`)).status).toBe(403);
    expect((await a.req('GET', `/w/${w}/messages/${message.id}/history`)).status).toBe(200);
    // Cross-tenant: nothing.
    expect((await eve.req('GET', `/w/${we}/messages/${message.id}/history`)).status).toBe(404);
    // Private channel: non-members can't see it even when the setting is "everyone".
    await a.ok('PATCH', `/w/${w}`, { settings: { whoCanViewEditHistory: 'everyone' } });
    const p = await channel(b, w, 'hush', 'private');
    const { message: pm } = await b.ok('POST', `/w/${w}/channels/${p.id}/messages`, { body: 'secret v1' });
    await b.ok('PATCH', `/w/${w}/messages/${pm.id}`, { body: 'secret v2' });
    expect((await c.req('GET', `/w/${w}/messages/${pm.id}/history`)).status).toBe(404);
  });

  it('retention prunes old versions; deleting the message removes them; owner export includes them', async () => {
    const { a, b, w, gen } = await team();
    const { message } = await b.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'one' });
    await b.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: 'two' });
    await pool.query(`UPDATE workspaces SET settings = settings || '{"messageRetentionDays": 30}'::jsonb WHERE id=$1`, [w]);
    await pool.query(`UPDATE message_edits SET replaced_at = now() - interval '40 days' WHERE message_id=$1`, [message.id]);
    expect(await pruneEditHistory()).toBeGreaterThanOrEqual(1);
    expect((await pool.query(`SELECT count(*)::int AS n FROM message_edits WHERE message_id=$1`, [message.id])).rows[0].n).toBe(0);
    await b.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: 'three' });
    const files: Record<string, string> = {};
    await addEditHistoryToZip({ addBuffer: async (name: string, d: string) => void (files[name] = d) } as any, w, [gen.id]);
    expect(JSON.parse(files['edit_history.json'])).toEqual([expect.objectContaining({ message_id: message.id, text: 'two', author: b.userId })]);
    await b.ok('DELETE', `/w/${w}/messages/${message.id}`);
    expect((await pool.query(`SELECT count(*)::int AS n FROM message_edits WHERE message_id=$1`, [message.id])).rows[0].n).toBe(0);
    void a;
  });

  it('an edit notifies only the newly mentioned people', async () => {
    const { b, c, a, w, gen } = await team();
    const { message } = await b.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `hey <@${a.userId}>` });
    await flushNotifications();
    await pool.query(`DELETE FROM notify_events WHERE message_id=$1`, [message.id]);
    await b.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: `hey <@${a.userId}> and <@${c.userId}>` });
    await flushNotifications();
    const ev = (await pool.query(`SELECT user_id, reason FROM notify_events WHERE message_id=$1`, [message.id])).rows;
    expect(ev).toEqual([{ user_id: c.userId, reason: 'mention' }]);
    const d = await notifyMessage(w, message.id, { onlyMentioned: [c.userId] });
    expect([...d.keys()]).toEqual([c.userId]);
    // An edit with no new mentions notifies nobody.
    await pool.query(`DELETE FROM notify_events WHERE message_id=$1`, [message.id]);
    await b.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: `hi <@${a.userId}> <@${c.userId}>` });
    await flushNotifications();
    expect((await pool.query(`SELECT count(*)::int AS n FROM notify_events WHERE message_id=$1`, [message.id])).rows[0].n).toBe(0);
  });
});

describe('chan: all unreads (P1-14) and shared quotes', () => {
  it('groups unread messages by conversation, skips muted, and marking read clears a group', async () => {
    const { a, b, w, gen } = await team();
    const ch = await channel(b, w, 'busy', 'public', [a.userId]);
    const muted = await channel(b, w, 'quiet', 'public', [a.userId]);
    await a.ok('PATCH', `/w/${w}/channels/${muted.id}/prefs`, { muted: true });
    await a.ok('POST', `/w/${w}/channels/${gen.id}/read`);
    await b.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'g1' });
    await b.ok('POST', `/w/${w}/channels/${ch.id}/messages`, { body: 'b1' });
    await b.ok('POST', `/w/${w}/channels/${ch.id}/messages`, { body: 'b2' });
    await b.ok('POST', `/w/${w}/channels/${muted.id}/messages`, { body: 'q1' });
    const { groups } = await a.ok('GET', `/w/${w}/unreads`);
    const names = groups.map((g: any) => g.channel.name);
    expect(names).toContain('busy');
    expect(names).toContain('general');
    expect(names).not.toContain('quiet');
    const busy = groups.find((g: any) => g.channel.name === 'busy');
    expect(busy.messages.map((m: any) => m.body)).toEqual(['b1', 'b2']);
    expect(busy.unreadCount).toBe(2);
    expect(names[0]).toBe('busy'); // newest activity first
    await a.ok('POST', `/w/${w}/channels/${ch.id}/read`);
    expect((await a.ok('GET', `/w/${w}/unreads`)).groups.map((g: any) => g.channel.name)).not.toContain('busy');
    // The sender has nothing unread from their own messages.
    expect((await b.ok('GET', `/w/${w}/unreads`)).groups.map((g: any) => g.channel.name)).not.toContain('busy');
  });

  it('shared messages carry their quote in search, saved, activity and Today (when visible)', async () => {
    const { a, b, c, w, gen } = await team();
    const p = await channel(b, w, 'inner', 'private', [a.userId]);
    const { message: orig } = await b.ok('POST', `/w/${w}/channels/${p.id}/messages`, { body: 'quarterly numbers' });
    const { message: share } = await b.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '', sharedMessageId: orig.id });
    const { channel: dm } = await b.ok('POST', `/w/${w}/dms`, { userIds: [a.userId] });
    await b.ok('POST', `/w/${w}/channels/${dm.id}/messages`, { body: '', sharedMessageId: orig.id });
    await a.ok('POST', `/w/${w}/messages/${share.id}/save`);
    const saved = (await a.ok('GET', `/w/${w}/saved`)).items[0].message;
    expect(saved.shared).toMatchObject({ available: true, message: { body: 'quarterly numbers' } });
    const today = await a.ok('GET', `/w/${w}/inbox`);
    const dmItem = today.items.find((i: any) => i.channelId === dm.id);
    expect(dmItem.preview).toBe('quarterly numbers');
    // c can't see #inner: the quote is unavailable for them.
    await c.ok('POST', `/w/${w}/messages/${share.id}/save`);
    expect((await c.ok('GET', `/w/${w}/saved`)).items[0].message.shared).toMatchObject({ available: false });
    const res = (await a.ok('GET', `/w/${w}/search?q=quarterly`)).results;
    expect(res.length).toBeGreaterThan(0);
  });
});
