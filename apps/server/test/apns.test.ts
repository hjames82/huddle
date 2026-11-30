// ios: direct APNs delivery for iOS builds without Expo's push service. A local HTTP/2 server
// stands in for Apple's production and sandbox hosts; the real HTTP/2 client is used.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http2 from 'node:http2';
import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { pool, q } from '../src/db';
import { closeApnsSessions, flushNotifications, pushTransport, resetApnsTokenCache } from '../src/lib/notify';
import { apnsPayload } from '../src/lib/notify/apns';
import { saveSecrets, saveSettings } from '../src/lib/runtimeConfig';
import { setup, signup, workspaceWith, type Client } from './helpers';

type Seen = { env: 'production' | 'sandbox'; path: string; headers: http2.IncomingHttpHeaders; body: any };
const seen: Seen[] = [];
/** What each fake host answers for a device token: [status, reason]. Default 200. */
let answer: (env: Seen['env'], token: string) => [number, string?] = () => [200];

function fakeApple(env: Seen['env']) {
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    let raw = '';
    stream.setEncoding('utf8');
    stream.on('data', (c) => (raw += c));
    stream.on('end', () => {
      const path = String(headers[':path']);
      seen.push({ env, path, headers, body: JSON.parse(raw) });
      const [status, reason] = answer(env, path.replace('/3/device/', ''));
      stream.respond({ ':status': status, 'apns-id': 'test-id' });
      stream.end(reason ? JSON.stringify({ reason }) : '');
    });
  });
  return new Promise<{ server: http2.Http2Server; origin: string }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as any).port}` })),
  );
}

let app: FastifyInstance;
let prod: Awaited<ReturnType<typeof fakeApple>>;
let sandbox: Awaited<ReturnType<typeof fakeApple>>;
let publicKey: KeyObject;
let pem: string;
const expoPushes: any[] = [];
const origFetch = pushTransport.fetch;

const TOKEN = (c: string) => c.repeat(64);

beforeAll(async () => {
  app = await setup();
  prod = await fakeApple('production');
  sandbox = await fakeApple('sandbox');
  process.env.APNS_HOST = prod.origin;
  process.env.APNS_SANDBOX_HOST = sandbox.origin;
  const kp = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  publicKey = kp.publicKey;
  pem = kp.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  pushTransport.fetch = async (_u: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    expoPushes.push(...body);
    return new Response(JSON.stringify({ data: body.map(() => ({ status: 'ok', id: `t-${Math.random()}` })) }), { status: 200 });
  };
});
afterEach(async () => {
  await flushNotifications();
  seen.length = 0;
  expoPushes.length = 0;
  answer = () => [200];
});
afterAll(async () => {
  await saveSettings({ 'apns.teamId': null, 'apns.keyId': null, 'apns.bundleId': null }, null);
  await saveSecrets({ 'apns.privateKey': null }, null);
  pushTransport.fetch = origFetch;
  delete process.env.APNS_HOST;
  delete process.env.APNS_SANDBOX_HOST;
  closeApnsSessions();
  prod.server.close();
  sandbox.server.close();
  await app.close();
  await pool.end();
});

let n = 0;
async function platformAdmin() {
  const c = await signup(app, `root${++n}@apns.test`, 'Root');
  await q(`UPDATE users SET is_platform_admin=true, email_verified_at=now() WHERE id=$1`, [c.userId]);
  return c;
}
async function dmPair() {
  const a = await signup(app, `a${++n}@apns.test`, 'Ada');
  const b = await signup(app, `b${++n}@apns.test`, 'Bob');
  const w = await workspaceWith(app, a, [b]);
  const { channel } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
  return { a, b, w, dm: channel.id as string };
}
async function post(c: Client, w: string, cid: string, body: string) {
  const { message } = await c.ok('POST', `/w/${w}/channels/${cid}/messages`, { body });
  await flushNotifications();
  return message;
}

describe('APNs device tokens', () => {
  it('registers native tokens (hex, iOS only) next to Expo tokens', async () => {
    const { b } = await dmPair();
    expect((await b.req('POST', '/notify/push-tokens', { token: 'abc', platform: 'ios', kind: 'apns' })).status).toBe(400);
    expect((await b.req('POST', '/notify/push-tokens', { token: TOKEN('a'), platform: 'android', kind: 'apns' })).status).toBe(400);
    expect((await b.req('POST', '/notify/push-tokens', { token: TOKEN('a'), platform: 'ios' })).status).toBe(400); // not an Expo token
    expect((await b.req('POST', '/notify/push-tokens', { token: TOKEN('a'), platform: 'ios', kind: 'fcm' })).status).toBe(400);
    await b.ok('POST', '/notify/push-tokens', { token: TOKEN('A'), platform: 'ios', kind: 'apns' });
    await b.ok('POST', '/notify/push-tokens', { token: TOKEN('a'), platform: 'ios', kind: 'apns' }); // same device (case-insensitive)
    const rows = await q(`SELECT token, kind, platform, apns_env FROM push_devices WHERE user_id=$1`, [b.userId]);
    expect(rows).toEqual([{ token: TOKEN('a'), kind: 'apns', platform: 'ios', apns_env: null }]);
    await b.ok('DELETE', '/notify/push-tokens', { token: TOKEN('A') });
    expect(await q(`SELECT 1 FROM push_devices WHERE user_id=$1`, [b.userId])).toHaveLength(0);
  });
});

describe('platform console: Push notifications (APNs)', () => {
  it('is configured in Integrations with a write-only .p8 key', async () => {
    const root = await platformAdmin();
    const before = await root.ok('GET', '/platform/integrations');
    expect(before.apns).toMatchObject({ configured: false, teamId: '', privateKey: { set: false } });
    expect((await root.req('PATCH', '/platform/integrations', { apns: { privateKey: 'not a key' } })).status).toBe(400);
    expect((await root.req('PATCH', '/platform/integrations', { apns: { teamId: 'short' } })).status).toBe(400);
    expect((await root.req('PATCH', '/platform/integrations', { apns: { bundleId: 'bad id!' } })).status).toBe(400);
    const user = await signup(app, `u${++n}@apns.test`);
    expect((await user.req('PATCH', '/platform/integrations', { apns: { teamId: 'ABCDE12345' } })).status).toBe(404); // the console is hidden from non-admins

    const r = await root.ok('PATCH', '/platform/integrations', {
      apns: { teamId: 'abcde12345', keyId: 'KEY1234567', bundleId: 'com.example.huddle', privateKey: pem },
    });
    expect(r.apns).toMatchObject({ configured: true, teamId: 'ABCDE12345', teamIdSource: 'db', keyId: 'KEY1234567', bundleId: 'com.example.huddle', privateKey: { set: true, last4: null, source: 'db' } });
    expect(JSON.stringify(r)).not.toContain('PRIVATE KEY');
    const audit = await q(`SELECT metadata AS meta FROM platform_audit_log WHERE action='integrations.updated' ORDER BY created_at DESC LIMIT 1`);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].meta)).toContain('apns.privateKey');
    expect(JSON.stringify(audit[0].meta)).not.toContain('PRIVATE KEY');
  });
});

describe('APNs delivery', () => {
  it('pushes alerts with a signed provider token, learns the environment, removes dead tokens', async () => {
    const { a, b, w, dm } = await dmPair();
    await b.ok('POST', '/notify/push-tokens', { token: TOKEN('b'), platform: 'ios', kind: 'apns' });
    // An Xcode (development-signed) build: production says BadDeviceToken, the sandbox accepts it.
    answer = (env) => (env === 'production' ? [400, 'BadDeviceToken'] : [200]);
    const m1 = await post(a, w, dm, `hello <@${b.userId}>`);
    expect(seen.map((s) => s.env)).toEqual(['production', 'sandbox']);
    const req = seen[1];
    expect(req.path).toBe(`/3/device/${TOKEN('b')}`);
    expect(req.headers[':method']).toBe('POST');
    expect(req.headers['apns-topic']).toBe('com.example.huddle');
    expect(req.headers['apns-push-type']).toBe('alert');
    expect(req.headers['apns-priority']).toBe('10');
    expect(req.body).toEqual({
      aps: { alert: { title: 'Ada', body: 'hello @Bob' }, sound: 'default', badge: 1, 'thread-id': dm },
      body: expect.objectContaining({ url: `huddle://w/${w}/c/${dm}/m/${m1.id}`, workspaceId: w, channelId: dm, messageId: m1.id }),
    });
    // ES256 JWT: kid = Key ID, iss = Team ID, signed with the .p8 key.
    const jwt = String(req.headers.authorization).replace(/^bearer /, '');
    const [h, c, sig] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toMatchObject({ iss: 'ABCDE12345', iat: expect.any(Number) });
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true);
    expect((await q(`SELECT apns_env FROM push_devices WHERE token=$1`, [TOKEN('b')]))[0].apns_env).toBe('sandbox');
    expect(expoPushes).toHaveLength(0); // never through Expo

    // Next time it goes straight to the sandbox, and the provider token is reused.
    seen.length = 0;
    await post(a, w, dm, 'again');
    expect(seen.map((s) => s.env)).toEqual(['sandbox']);
    expect(String(seen[0].headers.authorization)).toBe(`bearer ${jwt}`);

    // Apple says the app was removed (410 Unregistered) → token deleted.
    seen.length = 0;
    answer = () => [410, 'Unregistered'];
    await post(a, w, dm, 'still there?');
    expect(seen).toHaveLength(1);
    expect(await q(`SELECT 1 FROM push_devices WHERE token=$1`, [TOKEN('b')])).toHaveLength(0);
  });

  it('a token both environments reject is removed; configuration errors keep the token', async () => {
    const { a, b, w, dm } = await dmPair();
    await b.ok('POST', '/notify/push-tokens', { token: TOKEN('c'), platform: 'ios', kind: 'apns' });
    answer = () => [403, 'InvalidProviderToken'];
    await post(a, w, dm, 'one');
    expect(seen.map((s) => s.env)).toEqual(['production']);
    expect(await q(`SELECT 1 FROM push_devices WHERE token=$1`, [TOKEN('c')])).toHaveLength(1);

    seen.length = 0;
    answer = () => [400, 'DeviceTokenNotForTopic'];
    await post(a, w, dm, 'two');
    expect(await q(`SELECT 1 FROM push_devices WHERE token=$1`, [TOKEN('c')])).toHaveLength(1);

    seen.length = 0;
    answer = () => [400, 'BadDeviceToken'];
    await post(a, w, dm, 'three');
    expect(seen.map((s) => s.env)).toEqual(['production', 'sandbox']);
    expect(await q(`SELECT 1 FROM push_devices WHERE token=$1`, [TOKEN('c')])).toHaveLength(0);
  });

  it('mixes Expo and APNs devices for one person; without APNs set up only Expo is used', async () => {
    const { a, b, w, dm } = await dmPair();
    await b.ok('POST', '/notify/push-tokens', { token: TOKEN('d'), platform: 'ios', kind: 'apns' });
    await b.ok('POST', '/notify/push-tokens', { token: 'ExponentPushToken[androidphone1]', platform: 'android' });
    await post(a, w, dm, 'both');
    expect(seen).toHaveLength(1);
    expect(seen[0].env).toBe('production');
    expect(expoPushes.map((p) => p.to)).toEqual(['ExponentPushToken[androidphone1]']);
    expect((await q(`SELECT apns_env FROM push_devices WHERE token=$1`, [TOKEN('d')]))[0].apns_env).toBe('production');

    // Remove the key: APNs devices are skipped (kept for later), Expo still works.
    const root = await platformAdmin();
    const r = await root.ok('PATCH', '/platform/integrations', { apns: { privateKey: null } });
    expect(r.apns.configured).toBe(false);
    resetApnsTokenCache();
    seen.length = 0;
    expoPushes.length = 0;
    await post(a, w, dm, 'expo only');
    expect(seen).toHaveLength(0);
    expect(expoPushes).toHaveLength(1);
    expect(await q(`SELECT 1 FROM push_devices WHERE token=$1`, [TOKEN('d')])).toHaveLength(1);
    expect(r.apns.devices).toBeGreaterThanOrEqual(1);
  });
});

describe('payload', () => {
  it('omits sound when silent and keeps alerts small', () => {
    const p = apnsPayload({ title: 't'.repeat(500), body: 'b'.repeat(5000), data: { x: 1 }, sound: null });
    expect(p.aps).toEqual({ alert: { title: 't'.repeat(200), body: 'b'.repeat(1000) } });
    expect(p.body).toEqual({ x: 1 });
  });
});
