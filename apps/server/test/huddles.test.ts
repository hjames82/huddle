import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { connect, type Socket } from 'socket.io-client';
import { AccessToken, TokenVerifier } from 'livekit-server-sdk';
import { HUDDLE_TOKEN_TTL_SECONDS, huddleSummaryText, huddleDuration, clipFilename, isClip, mediaKind, namesList } from '@huddle/shared';
import { pool, q } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { reconcileHuddles, setRoomApiForTests, JOIN_GRACE_MS } from '../src/lib/huddles';
import { resetRateLimits } from '../src/lib/ratelimit';
import { resetRuntimeConfigForTests, reloadRuntimeConfig } from '../src/lib/runtimeConfig';
import { Client, setup, signup, workspaceWith } from './helpers';

const KEY = 'APItestkey';
const SECRET = 'test-secret-0123456789-abcdefghijklmnop';

// A fake LiveKit RoomService: rooms → participants (identity, sid). No network.
const fakeRooms = new Map<string, { identity: string; sid: string }[]>();
const deleted: string[] = [];
let fakeDown = false;

let app: FastifyInstance;
let url = '';
const sockets: Socket[] = [];

beforeAll(async () => {
  process.env.LIVEKIT_URL = 'wss://media.example.test/livekit';
  process.env.LIVEKIT_API_KEY = KEY;
  process.env.LIVEKIT_API_SECRET = SECRET;
  setRoomApiForTests(() => ({
    async listParticipants(room) {
      if (fakeDown) throw new Error('connect ECONNREFUSED');
      const p = fakeRooms.get(room);
      if (!p) throw Object.assign(new Error('requested room does not exist'), { code: 'not_found', status: 404 });
      return p;
    },
    async deleteRoom(room) {
      deleted.push(room);
      fakeRooms.delete(room);
    },
    async listRooms() {
      if (fakeDown) throw new Error('connect ECONNREFUSED');
      return [...fakeRooms.keys()].map((name) => ({ name }));
    },
  }));
  app = await setup();
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
});
afterAll(async () => {
  sockets.forEach((s) => s.close());
  closeRealtime();
  setRoomApiForTests(null);
  delete process.env.LIVEKIT_URL;
  delete process.env.LIVEKIT_API_KEY;
  delete process.env.LIVEKIT_API_SECRET;
  await app.close();
  await pool.end();
});
beforeEach(() => {
  resetRateLimits();
  fakeRooms.clear();
  deleted.length = 0;
  fakeDown = false;
});

let n = 0;
const user = (name: string) => signup(app, `${name}${++n}@huddle.test`, name);
const channelNamed = async (c: Client, w: string, name: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === name);
const verify = (token: string) => new TokenVerifier(KEY, SECRET).verify(token);

/** A webhook signed the way LiveKit signs them: a JWT with the body's sha256. */
async function webhook(event: Record<string, unknown>, opts: { secret?: string; tamper?: boolean } = {}) {
  const body = JSON.stringify({ id: `EV_${++n}`, createdAt: String(Math.floor(Date.now() / 1000)), ...event });
  const at = new AccessToken(KEY, opts.secret ?? SECRET);
  at.sha256 = createHash('sha256').update(body).digest('base64');
  const jwt = await at.toJwt();
  const res = await app.inject({
    method: 'POST',
    url: '/api/huddles/livekit-webhook',
    payload: opts.tamper ? body.replace('participant', 'Participant') : body,
    headers: { 'content-type': 'application/webhook+json', authorization: jwt },
  });
  return { status: res.statusCode, body: res.json() };
}
const joined = (room: string, identity: string, sid: string) => webhook({ event: 'participant_joined', room: { name: room, sid: 'RM_1' }, participant: { identity, sid } });
const left = (room: string, identity: string, sid: string) => webhook({ event: 'participant_left', room: { name: room, sid: 'RM_1' }, participant: { identity, sid } });

function sock(token: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => resolve(s));
  });
}
const subscribe = (s: Socket, wid: string) => new Promise((r) => s.emit('workspace.subscribe', { workspaceId: wid }, r));
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

describe('shared helpers', () => {
  it('formats the huddle summary and clip names', () => {
    expect(huddleSummaryText(3, 25 * 60_000)).toBe('A huddle happened · 3 participants · 25 min');
    expect(huddleSummaryText(1, 10_000)).toBe('A huddle happened · 1 participant · less than a minute');
    expect(huddleDuration(65 * 60_000)).toBe('1 h 5 min');
    expect(namesList(['Ada', 'Linus', 'Grace', 'Alan'])).toBe('Ada, Linus and 2 others');
    const f = clipFilename('video', 'video/webm;codecs=vp9', new Date(2026, 10, 29, 14, 30, 5));
    expect(f).toBe('clip-video-20261129-143005.webm');
    expect(isClip({ filename: f })).toBe(true);
    expect(isClip({ filename: 'holiday.webm' })).toBe(false);
    expect(mediaKind({ filename: 'clip-audio-20261129-143005.webm', mimeType: 'video/webm' })).toBe('audio');
    expect(mediaKind({ filename: 'x.pdf', mimeType: 'application/pdf' })).toBeNull();
  });
});

describe('huddles', () => {
  it('hides huddles when LiveKit is not configured', async () => {
    const saved = process.env.LIVEKIT_API_SECRET;
    delete process.env.LIVEKIT_API_SECRET;
    try {
      const ada = await user('ada');
      const w = await workspaceWith(app, ada);
      const gen = await channelNamed(ada, w, 'general');
      const { capability } = await ada.ok('GET', `/w/${w}/huddles/config`);
      expect(capability).toMatchObject({ available: false, configured: false, enabled: true });
      expect((await ada.req('POST', `/w/${w}/channels/${gen.id}/huddle`)).body.code).toBe('huddles_unavailable');
    } finally {
      process.env.LIVEKIT_API_SECRET = saved;
    }
  });

  it('issues short-lived tokens for one room with publish/subscribe grants', async () => {
    const ada = await user('ada');
    const w = await workspaceWith(app, ada);
    const gen = await channelNamed(ada, w, 'general');
    expect((await ada.ok('GET', `/w/${w}/huddles/config`)).capability.available).toBe(true);
    const j = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    expect(j.url).toBe('wss://media.example.test/livekit');
    expect(j.identity).toBe(ada.userId);
    expect(j.huddle).toMatchObject({ channelId: gen.id, startedBy: ada.userId, endedAt: null });
    expect(j.huddle.participants.map((p: any) => p.userId)).toEqual([ada.userId]);
    const claims = await verify(j.token);
    expect(claims.sub).toBe(ada.userId);
    expect(claims.name).toBe('ada');
    expect(claims.video).toMatchObject({ roomJoin: true, room: j.huddle.id, canPublish: true, canSubscribe: true, canPublishData: true });
    expect(claims.video?.roomAdmin).toBeFalsy();
    expect(claims.video?.roomCreate).toBeFalsy();
    expect(claims.video?.canPublishSources?.map((x) => String(x).toLowerCase()).sort()).toEqual(['camera', 'microphone', 'screen_share', 'screen_share_audio']);
    const ttl = (claims as any).exp - (claims as any).nbf;
    expect(ttl).toBe(HUDDLE_TOKEN_TTL_SECONDS);
    expect(ttl).toBeLessThanOrEqual(15 * 60);
    // The huddle message is in the channel, as a huddle card.
    const { messages } = await ada.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    const m = messages.find((x: any) => x.huddleId === j.huddle.id);
    expect(m).toMatchObject({ body: 'Started a huddle', userId: ada.userId });
    expect(j.huddle.messageId).toBe(m.id);
    // A second start joins the same huddle.
    const again = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    expect(again.huddle.id).toBe(j.huddle.id);
  });

  it('only issues tokens to people who can see the conversation', async () => {
    const ada = await user('ada');
    const bob = await user('bob');
    const eve = await user('eve');
    const guest = await user('guest');
    const outsider = await user('outsider');
    const w = await workspaceWith(app, ada, [bob, eve]);
    const gen = await channelNamed(ada, w, 'general');
    const { channel: secret } = await ada.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    const { channel: client } = await ada.ok('POST', `/w/${w}/channels`, { name: 'client', kind: 'public' });
    const { invite } = await ada.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [client.id] });
    await guest.ok('POST', `/invites/${invite.token}/accept`);
    const { channel: dm } = await ada.ok('POST', `/w/${w}/dms`, { userIds: [bob.userId] });

    // Private channel: non-members get 404 for start, join and reading the huddle.
    const priv = await ada.ok('POST', `/w/${w}/channels/${secret.id}/huddle`);
    expect((await bob.req('POST', `/w/${w}/channels/${secret.id}/huddle`)).status).toBe(404);
    expect((await bob.req('POST', `/w/${w}/huddles/${priv.huddle.id}/join`)).status).toBe(404);
    expect((await bob.req('GET', `/w/${w}/huddles/${priv.huddle.id}`)).status).toBe(404);
    expect((await bob.ok('GET', `/w/${w}/huddles`)).huddles.map((h: any) => h.id)).not.toContain(priv.huddle.id);
    // DM: only its two members.
    const call = await ada.ok('POST', `/w/${w}/channels/${dm.id}/huddle`);
    expect((await eve.req('POST', `/w/${w}/huddles/${call.huddle.id}/join`)).status).toBe(404);
    const bobJoin = await bob.ok('POST', `/w/${w}/huddles/${call.huddle.id}/join`);
    expect((await verify(bobJoin.token)).video?.room).toBe(call.huddle.id);
    // Guests: only the channels they were invited to.
    const open = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    expect((await guest.req('POST', `/w/${w}/huddles/${open.huddle.id}/join`)).status).toBe(404);
    expect((await guest.req('POST', `/w/${w}/channels/${gen.id}/huddle`)).status).toBe(404);
    expect((await guest.ok('POST', `/w/${w}/channels/${client.id}/huddle`)).token).toBeTruthy();
    // Public channel you're not in: joining the huddle joins the channel (members only, not guests).
    await eve.ok('POST', `/w/${w}/channels/${gen.id}/leave`);
    expect((await eve.ok('POST', `/w/${w}/huddles/${open.huddle.id}/join`)).token).toBeTruthy();
    expect((await eve.ok('GET', `/w/${w}/channels/${gen.id}`)).channel.isMember).toBe(true);
    // Cross-tenant: another workspace's member can't use our huddle id, in either workspace.
    const w2 = await workspaceWith(app, outsider);
    expect((await outsider.req('POST', `/w/${w2}/huddles/${open.huddle.id}/join`)).status).toBe(404);
    expect((await outsider.req('GET', `/w/${w2}/huddles/${open.huddle.id}`)).status).toBe(404);
    expect((await outsider.req('POST', `/w/${w}/huddles/${open.huddle.id}/join`)).status).toBe(404);
    expect((await outsider.req('POST', `/w/${w2}/channels/${gen.id}/huddle`)).status).toBe(404);
    expect((await outsider.ok('GET', `/w/${w2}/huddles`)).huddles).toEqual([]);
    // Signed out.
    expect((await new Client(app).req('POST', `/w/${w}/huddles/${open.huddle.id}/join`)).status).toBe(401);
  });

  it('verifies webhook signatures', async () => {
    const ada = await user('ada');
    const w = await workspaceWith(app, ada);
    const gen = await channelNamed(ada, w, 'general');
    const j = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    const ev = { event: 'participant_left', room: { name: j.huddle.id }, participant: { identity: ada.userId, sid: 'PA_1' } };
    expect((await webhook(ev, { secret: 'some-other-secret-0123456789abcdef' })).status).toBe(401);
    expect((await webhook(ev, { tamper: true })).status).toBe(401);
    const res = await app.inject({ method: 'POST', url: '/api/huddles/livekit-webhook', payload: JSON.stringify(ev), headers: { 'content-type': 'application/webhook+json' } });
    expect(res.statusCode).toBe(401);
    // Still live: none of those were accepted.
    expect((await ada.ok('GET', `/w/${w}/huddles/${j.huddle.id}`)).huddle.endedAt).toBeNull();
    const { rows } = await pool.query(`SELECT last_ok, last_error FROM job_runs WHERE name='livekit_webhook'`);
    expect(rows[0]).toMatchObject({ last_ok: false });
    // Unknown rooms are ignored (not errors).
    expect((await joined('00000000-0000-4000-8000-000000000000', ada.userId, 'PA_X')).body.result).toBe('ignored');
  });

  it('tracks participants and posts the summary when the last person leaves', async () => {
    const ada = await user('ada');
    const bob = await user('bob');
    const w = await workspaceWith(app, ada, [bob]);
    const gen = await channelNamed(ada, w, 'general');
    const s = await sock(bob.token);
    await subscribe(s, w);
    const updates: any[] = [];
    const msgs: any[] = [];
    s.on('huddle.updated', (p: any) => updates.push(p));
    s.on('message.updated', (p: any) => msgs.push(p.message));

    const j = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    const hid = j.huddle.id;
    expect((await joined(hid, ada.userId, 'PA_ada')).body.result).toBe('joined');
    // Bob connects straight to LiveKit (e.g. the token came from another device): the webhook adds him.
    expect((await joined(hid, bob.userId, 'PA_bob1')).body.result).toBe('joined');
    let h = (await bob.ok('GET', `/w/${w}/huddles/${hid}`)).huddle;
    expect(h.participants.map((p: any) => p.userId).sort()).toEqual([ada.userId, bob.userId].sort());
    expect(h.peakParticipants).toBe(2);
    // The sidebar list shows it as live.
    expect((await bob.ok('GET', `/w/${w}/huddles`)).huddles.map((x: any) => x.id)).toEqual([hid]);
    // Bob moves to his phone: a new token, then the old connection's "left" arrives late — ignored.
    await bob.ok('POST', `/w/${w}/huddles/${hid}/join`);
    await joined(hid, bob.userId, 'PA_bob2');
    await left(hid, bob.userId, 'PA_bob1');
    h = (await bob.ok('GET', `/w/${w}/huddles/${hid}`)).huddle;
    expect(h.participants).toHaveLength(2);
    // Ada leaves (client report): still live with Bob.
    h = (await ada.ok('POST', `/w/${w}/huddles/${hid}/leave`)).huddle;
    expect(h.endedAt).toBeNull();
    expect(h.participants.map((p: any) => p.userId)).toEqual([bob.userId]);
    // Bob's current connection leaves → the huddle ends.
    expect((await left(hid, bob.userId, 'PA_bob2')).body.result).toBe('left');
    h = (await bob.ok('GET', `/w/${w}/huddles/${hid}`)).huddle;
    expect(h.endedAt).not.toBeNull();
    expect(h.participants).toEqual([]);
    expect(h.everJoinedIds.sort()).toEqual([ada.userId, bob.userId].sort());
    expect(deleted).toContain(hid);
    const { messages } = await bob.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    expect(messages.find((m: any) => m.huddleId === hid).body).toBe('A huddle happened · 2 participants · less than a minute');
    expect((await bob.ok('GET', `/w/${w}/huddles`)).huddles).toEqual([]);
    // Joining an ended huddle is refused; starting again makes a new one.
    expect((await bob.req('POST', `/w/${w}/huddles/${hid}/join`)).body.code).toBe('huddle_ended');
    expect((await bob.ok('POST', `/w/${w}/channels/${gen.id}/huddle`)).huddle.id).not.toBe(hid);
    // room_finished ends it too.
    const next = (await bob.ok('GET', `/w/${w}/channels/${gen.id}/huddle`)).huddle;
    expect((await webhook({ event: 'room_finished', room: { name: next.id } })).body.result).toBe('ended');
    expect((await bob.ok('GET', `/w/${w}/channels/${gen.id}/huddle`)).huddle).toBeNull();
    await wait();
    expect(updates.some((u) => u.huddle.id === hid && u.huddle.participants.length === 2)).toBe(true);
    expect(updates.some((u) => u.huddle.id === hid && u.huddle.endedAt)).toBe(true);
    expect(msgs.some((m) => m.huddleId === hid && m.body.startsWith('A huddle happened'))).toBe(true);
  });

  it('reconciles with LiveKit when webhooks are missing', async () => {
    const ada = await user('ada');
    const bob = await user('bob');
    const w = await workspaceWith(app, ada, [bob]);
    const gen = await channelNamed(ada, w, 'general');
    const j = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    const hid = j.huddle.id;
    // Within the grace period a missing room doesn't drop Ada (she may still be connecting).
    await reconcileHuddles();
    expect((await ada.ok('GET', `/w/${w}/huddles/${hid}`)).huddle.participants).toHaveLength(1);
    // LiveKit says Ada and Bob are in (no webhooks arrived).
    fakeRooms.set(hid, [
      { identity: ada.userId, sid: 'PA_a' },
      { identity: bob.userId, sid: 'PA_b' },
    ]);
    await reconcileHuddles();
    let h = (await ada.ok('GET', `/w/${w}/huddles/${hid}`)).huddle;
    expect(h.participants.map((p: any) => p.userId).sort()).toEqual([ada.userId, bob.userId].sort());
    // LiveKit unreachable: nothing changes.
    fakeDown = true;
    fakeRooms.set(hid, []);
    await q(`UPDATE huddle_participants SET last_joined_at = now() - make_interval(secs => $2) WHERE huddle_id=$1`, [hid, JOIN_GRACE_MS / 1000 + 5]);
    await reconcileHuddles();
    expect((await ada.ok('GET', `/w/${w}/huddles/${hid}`)).huddle.participants).toHaveLength(2);
    // Back up and the room is empty (tabs closed without saying goodbye): everyone out, huddle over.
    fakeDown = false;
    await reconcileHuddles();
    h = (await ada.ok('GET', `/w/${w}/huddles/${hid}`)).huddle;
    expect(h.endedAt).not.toBeNull();
  });

  it('enforces the participant limit and the admin switch', async () => {
    const ada = await user('ada');
    const bob = await user('bob');
    const cy = await user('cy');
    const w = await workspaceWith(app, ada, [bob, cy]);
    const gen = await channelNamed(ada, w, 'general');
    expect((await bob.req('PUT', `/w/${w}/huddles/settings`, { enabled: false, maxParticipants: 10 })).status).toBe(403);
    expect((await ada.req('PUT', `/w/${w}/huddles/settings`, { enabled: true, maxParticipants: 1 })).status).toBe(400);
    expect((await ada.ok('PUT', `/w/${w}/huddles/settings`, { enabled: true, maxParticipants: 2 })).capability).toMatchObject({ available: true, maxParticipants: 2 });
    const j = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    await bob.ok('POST', `/w/${w}/huddles/${j.huddle.id}/join`);
    expect((await cy.req('POST', `/w/${w}/huddles/${j.huddle.id}/join`)).body.code).toBe('huddle_full');
    // Rejoining when you're already in doesn't count you twice.
    expect((await bob.ok('POST', `/w/${w}/huddles/${j.huddle.id}/join`)).token).toBeTruthy();
    // Turning huddles off ends live ones (and closes their LiveKit rooms) and stops new tokens.
    const off = await ada.ok('PUT', `/w/${w}/huddles/settings`, { enabled: false, maxParticipants: 2 });
    expect(off).toMatchObject({ ended: 1, capability: { available: false, enabled: false } });
    expect(deleted).toContain(j.huddle.id);
    expect((await bob.ok('GET', `/w/${w}/huddles/${j.huddle.id}`)).huddle.endedAt).not.toBeNull();
    expect((await bob.req('POST', `/w/${w}/channels/${gen.id}/huddle`)).body.code).toBe('huddles_disabled');
    expect((await bob.ok('GET', `/w/${w}/huddles/config`)).capability.available).toBe(false);
    expect((await bob.ok('GET', `/w/${w}`)).workspace.settings.huddles).toEqual({ enabled: false, maxParticipants: 2 });
    const { entries } = await ada.ok('GET', `/w/${w}/audit-log`);
    expect(entries.some((e: any) => e.action === 'settings.updated' && e.metadata?.endedHuddles === 1)).toBe(true);
  });

  it('rings DM members and invitees, but not during Do Not Disturb', async () => {
    const ada = await user('ada');
    const bob = await user('bob');
    const cy = await user('cy');
    const guest = await user('guest');
    const w = await workspaceWith(app, ada, [bob, cy]);
    const { channel: other } = await ada.ok('POST', `/w/${w}/channels`, { name: 'other', kind: 'public' });
    const { invite } = await ada.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [other.id] });
    await guest.ok('POST', `/invites/${invite.token}/accept`);
    const sb = await sock(bob.token);
    const sc = await sock(cy.token);
    await subscribe(sb, w);
    await subscribe(sc, w);
    const bobRings: any[] = [];
    const cyRings: any[] = [];
    const ended: any[] = [];
    sb.on('huddle.ring', (p: any) => bobRings.push(p));
    sc.on('huddle.ring', (p: any) => cyRings.push(p));
    sb.on('huddle.ring.ended', (p: any) => ended.push(p));

    const { channel: dm } = await ada.ok('POST', `/w/${w}/dms`, { userIds: [bob.userId] });
    const call = await ada.ok('POST', `/w/${w}/channels/${dm.id}/huddle`);
    await wait();
    expect(bobRings).toHaveLength(1);
    expect(bobRings[0]).toMatchObject({ fromUserId: ada.userId, channelId: dm.id, channelKind: 'dm' });
    expect(bobRings[0].huddle.id).toBe(call.huddle.id);
    // Declining stops ringing on all of Bob's devices; Ada hears about it.
    await bob.ok('POST', `/w/${w}/huddles/${call.huddle.id}/decline`);
    await wait();
    expect(ended.some((e) => e.huddleId === call.huddle.id)).toBe(true);

    // Channel huddles don't ring; invites do. Cy is in Do Not Disturb.
    const gen = await channelNamed(ada, w, 'general');
    const j = await ada.ok('POST', `/w/${w}/channels/${gen.id}/huddle`);
    await wait();
    expect(bobRings).toHaveLength(1);
    await q(`UPDATE workspace_members SET dnd_until = now() + interval '1 hour' WHERE workspace_id=$1 AND user_id=$2`, [w, cy.userId]);
    const r = await ada.ok('POST', `/w/${w}/huddles/${j.huddle.id}/invite`, { userIds: [bob.userId, cy.userId, guest.userId] });
    expect(r.rung).toEqual([bob.userId]);
    expect(r.skipped.sort()).toEqual([cy.userId, guest.userId].sort()); // DND, and a guest who can't see #general
    await wait();
    expect(bobRings).toHaveLength(2);
    expect(cyRings).toHaveLength(0);
    // Only people in the conversation can invite.
    expect((await guest.req('POST', `/w/${w}/huddles/${j.huddle.id}/invite`, { userIds: [bob.userId] })).status).toBe(404);
  });

  it('platform console: LiveKit settings are admin-only and the secret is write-only', async () => {
    const root = await user('root');
    await q(`UPDATE users SET is_platform_admin=true, email_verified_at=now() WHERE id=$1`, [root.userId]);
    const nobody = await user('nobody');
    expect((await nobody.req('GET', '/platform/livekit')).status).toBe(404);
    expect((await nobody.req('PATCH', '/platform/livekit', { apiKey: 'x' })).status).toBe(404);
    let i = await root.ok('GET', '/platform/livekit');
    expect(i).toMatchObject({ configured: true, url: 'wss://media.example.test/livekit', urlSource: 'env', apiKey: KEY, apiKeySource: 'env', apiUrl: 'https://media.example.test/livekit' });
    expect(i.apiSecret).toMatchObject({ set: true, source: 'env' });
    expect(JSON.stringify(i)).not.toContain(SECRET);
    expect(i.webhookUrl).toMatch(/\/api\/huddles\/livekit-webhook$/);
    expect((await root.req('PATCH', '/platform/livekit', { url: 'ftp://nope' })).status).toBe(400);
    i = await root.ok('PATCH', '/platform/livekit', { url: 'wss://rtc.example.test', apiUrl: 'http://livekit:7880', apiSecret: 'another-secret-abcdefghijklmnop1234' });
    expect(i).toMatchObject({ url: 'wss://rtc.example.test', urlSource: 'db', apiUrl: 'http://livekit:7880', apiUrlSource: 'db' });
    expect(i.apiSecret).toMatchObject({ set: true, source: 'db', last4: '1234' });
    expect(JSON.stringify(i)).not.toContain('another-secret');
    const t = await root.ok('POST', '/platform/livekit/test');
    expect(t.ok).toBe(true);
    fakeDown = true;
    expect((await root.ok('POST', '/platform/livekit/test')).ok).toBe(false);
    // Clearing goes back to the .env values.
    i = await root.ok('PATCH', '/platform/livekit', { url: null, apiUrl: null, apiSecret: null });
    expect(i).toMatchObject({ url: 'wss://media.example.test/livekit', urlSource: 'env' });
    expect(i.apiSecret.source).toBe('env');
    resetRuntimeConfigForTests();
    await reloadRuntimeConfig();
  });
});
