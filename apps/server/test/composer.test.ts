import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { pool } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { guardedLookup, isBlockedIp, parseMeta, safeFetchHtml, UNFURL_LIMITS, unfurlsSettled } from '../src/lib/unfurl';
import { setup, signup, workspaceWith, type Client } from './helpers';

// Link previews may only reach the local fixture server below; nothing touches the internet.
process.env.UNFURL_TEST_ALLOW_HOSTS = '127.0.0.1';
process.env.UNFURL_DELAY_MS = '0';

let app: FastifyInstance;
let fixture: http.Server;
let base = '';
let hits = 0;
let apiUrl = '';
const sockets: Socket[] = [];

const PAGE = `<!doctype html><html><head>
  <title>Fallback title</title>
  <meta property="og:title" content="Huddle &amp; friends">
  <meta property="og:description" content='A "great" place to   chat.'>
  <meta property="og:image" content="/img/cover.png">
  <meta property="og:site_name" content="Fixture">
</head><body>hi</body></html>`;

beforeAll(async () => {
  app = await setup();
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  apiUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  fixture = http.createServer((req, res) => {
    hits++;
    const port = (fixture.address() as AddressInfo).port;
    switch (req.url) {
      case '/page':
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(PAGE);
      case '/gzip':
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        return res.end(zlib.gzipSync('<title>Zipped page</title>'));
      case '/redirect':
        res.writeHead(302, { location: '/page' });
        return res.end();
      case '/loop':
        res.writeHead(302, { location: '/loop' });
        return res.end();
      case '/to-private':
        // 127.0.0.1 is allow-listed for tests, but "localhost" is not: the hop must be re-checked.
        res.writeHead(301, { location: `http://localhost:${port}/page` });
        return res.end();
      case '/to-metadata':
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      case '/json':
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"title":"nope"}');
      case '/big': {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<html><head><title>Big page</title></head><body>');
        const chunk = 'x'.repeat(64 * 1024);
        let sent = 0;
        const pump = () => {
          while (sent < 4 * 1024 * 1024) {
            sent += chunk.length;
            if (!res.write(chunk)) return res.once('drain', pump);
          }
          res.end('</body></html>');
        };
        res.on('error', () => {});
        return pump();
      }
      case '/slow':
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<title>');
        return; // never finishes
      default:
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<title>Not found</title>');
    }
  });
  await new Promise<void>((r) => fixture.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await unfurlsSettled();
  sockets.forEach((s) => s.close());
  closeRealtime();
  fixture.closeAllConnections();
  fixture.close();
  await app.close();
  await pool.end();
});

describe('SSRF protection', () => {
  it('classifies private, loopback, link-local and metadata addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.100.100.200', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', 'ff02::1', '[::1]', 'not-an-ip'])
      expect(isBlockedIp(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4001:80b::200e']) expect(isBlockedIp(ip), ip).toBe(false);
  });

  it('refuses non-public destinations before connecting', async () => {
    const saved = process.env.UNFURL_TEST_ALLOW_HOSTS;
    process.env.UNFURL_TEST_ALLOW_HOSTS = '';
    try {
      for (const u of [
        `${base}/page`,
        'http://localhost/',
        'http://[::1]/',
        'http://[::ffff:7f00:1]/',
        'http://169.254.169.254/latest/meta-data/',
        'http://0x7f000001/',
        'http://2130706433/',
        'http://10.0.0.5/',
        'http://intranet/',
        'ftp://example.com/',
        'file:///etc/passwd',
        'http://example.com:22/',
        'http://user:pw@example.com/',
      ]) {
        await expect(safeFetchHtml(u), u).rejects.toThrow();
      }
    } finally {
      process.env.UNFURL_TEST_ALLOW_HOSTS = saved;
    }
  });

  it('fails DNS resolution closed when a name resolves to a private address', async () => {
    const err = await new Promise<any>((r) => guardedLookup(false)('localhost', {}, (e) => r(e)));
    expect(err?.code).toBe('EBLOCKED');
    const ok = await new Promise<any>((r) => guardedLookup(true)('localhost', {}, (e, addr) => r(e ?? addr)));
    expect(typeof ok).toBe('string');
  });

  it('re-checks every redirect hop and caps redirects', async () => {
    expect((await safeFetchHtml(`${base}/redirect`))?.url).toBe(`${base}/page`);
    await expect(safeFetchHtml(`${base}/to-private`)).rejects.toThrow(/refusing|not allowed/);
    await expect(safeFetchHtml(`${base}/to-metadata`)).rejects.toThrow(/not allowed/);
    await expect(safeFetchHtml(`${base}/loop`)).rejects.toThrow(/too many redirects/);
  });

  it('only reads HTML, caps the size, decompresses, and times out', async () => {
    expect(await safeFetchHtml(`${base}/json`)).toBeNull();
    expect(await safeFetchHtml(`${base}/nope`)).toBeNull();
    const big = await safeFetchHtml(`${base}/big`);
    expect(big!.html.length).toBeLessThanOrEqual(UNFURL_LIMITS.maxBytes);
    expect(big!.html).toContain('<title>Big page</title>');
    expect((await safeFetchHtml(`${base}/gzip`))!.html).toContain('Zipped page');
    const t0 = Date.now();
    await expect(safeFetchHtml(`${base}/slow`, { ...UNFURL_LIMITS, timeoutMs: 300 })).rejects.toThrow();
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('preview metadata', () => {
  it('prefers OpenGraph, decodes entities and resolves relative images', () => {
    expect(parseMeta(PAGE, 'https://ex.com/a/b')).toEqual({
      url: 'https://ex.com/a/b',
      title: 'Huddle & friends',
      description: 'A "great" place to chat.',
      imageUrl: 'https://ex.com/img/cover.png',
      siteName: 'Fixture',
    });
  });
  it('falls back to twitter tags, <title> and the host name', () => {
    const p = parseMeta(
      `<head><title>T</title><meta name="twitter:description" content="D"><meta name="twitter:image" content="javascript:alert(1)"></head>`,
      'https://www.example.org/x',
    );
    expect(p).toEqual({ url: 'https://www.example.org/x', title: 'T', description: 'D', imageUrl: null, siteName: 'example.org' });
    expect(parseMeta('<html><body>nothing</body></html>', 'https://x.io')).toBeNull();
  });
});

async function general(c: Client, w: string) {
  return (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
}

describe('link previews', () => {
  it('unfurls in the background; only the author can remove one; edits keep it removed', async () => {
    const a = await signup(app, 'a@unfurl.test');
    const b = await signup(app, 'b@unfurl.test');
    const out = await signup(app, 'o@unfurl.test');
    const w = await workspaceWith(app, a, [b]);
    const wo = await workspaceWith(app, out);
    const gen = await general(a, w);
    const body = `look ${base}/page and ${base}/redirect \`${base}/gzip\` and ${base}/json`;
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body });
    expect(message.previews).toEqual([]);
    await unfurlsSettled();
    let list = (await b.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages;
    let m = list.find((x: any) => x.id === message.id);
    expect(m.previews.map((p: any) => p.url)).toEqual([`${base}/page`, `${base}/redirect`]);
    expect(m.previews[0]).toMatchObject({ title: 'Huddle & friends', siteName: 'Fixture', imageUrl: `${base}/img/cover.png` });

    // not the author / other tenant
    expect((await b.req('POST', `/w/${w}/messages/${message.id}/previews/remove`, { url: `${base}/page` })).status).toBe(403);
    expect((await out.req('POST', `/w/${wo}/messages/${message.id}/previews/remove`, { url: `${base}/page` })).status).toBe(404);
    const r = await a.ok('POST', `/w/${w}/messages/${message.id}/previews/remove`, { url: `${base}/page` });
    expect(r.message.previews.map((p: any) => p.url)).toEqual([`${base}/redirect`]);
    expect((await a.req('POST', `/w/${w}/messages/${message.id}/previews/remove`, { url: `${base}/page` })).status).toBe(404);

    // Editing keeps the dismissed preview hidden and drops previews whose URL is gone.
    await a.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: `still ${base}/page` });
    await unfurlsSettled();
    m = (await b.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.find((x: any) => x.id === message.id);
    expect(m.previews).toEqual([]);

    // A recent preview of the same URL is reused rather than fetched again.
    const before = hits;
    await b.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `${base}/page` });
    await unfurlsSettled();
    expect(hits).toBe(before);
    list = (await b.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages;
    expect(list[list.length - 1].previews[0].title).toBe('Huddle & friends');
  });

  it('broadcasts message.updated with the previews to channel members', async () => {
    const a = await signup(app, 'a-rt@unfurl.test');
    const b = await signup(app, 'b-rt@unfurl.test');
    const w = await workspaceWith(app, a, [b]);
    const s = connect(apiUrl, { auth: { token: b.token }, transports: ['websocket'] });
    sockets.push(s);
    await new Promise<void>((resolve, reject) => {
      s.on('connect_error', reject);
      s.on('connect', () => s.emit('workspace.subscribe', { workspaceId: w }, (r: { ok: boolean }) => (r.ok ? resolve() : reject(new Error('subscribe')))));
    });
    const updates: any[] = [];
    s.on('message.updated', (p) => updates.push(p.message));
    const gen = await general(a, w);
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `${base}/gzip` });
    await unfurlsSettled();
    await new Promise((r) => setTimeout(r, 200));
    const u = updates.find((m) => m.id === message.id);
    expect(u.previews).toEqual([{ url: `${base}/gzip`, title: 'Zipped page', description: '', imageUrl: null, siteName: '127.0.0.1' }]);
    expect(u.saved).toBeUndefined();
  });

  it('fetches at most three URLs per message', async () => {
    const a = await signup(app, 'a3@unfurl.test');
    const w = await workspaceWith(app, a);
    const gen = await general(a, w);
    const urls = ['p1', 'p2', 'p3', 'p4'].map((p) => `${base}/page?${p}`);
    const before = hits;
    await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: urls.join(' ') });
    await unfurlsSettled();
    expect(hits - before).toBeLessThanOrEqual(3);
  });
});

// ---- custom emoji

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

function emojiForm(name: string, data: Buffer, type = 'image/png', filename = 'e.png') {
  const boundary = '----huddleemoji';
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\n${name}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`;
  const payload = Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
async function addEmoji(c: Client, w: string, name: string, data = PNG, type?: string) {
  const f = emojiForm(name, data, type);
  const r = await app.inject({ method: 'POST', url: `/api/w/${w}/custom-emoji`, ...f, headers: { ...f.headers, authorization: `Bearer ${c.token}` } });
  return { status: r.statusCode, body: r.json() };
}

describe('custom emoji', () => {
  it('members add, list and use them; validation and permissions hold', async () => {
    const owner = await signup(app, 'o@emoji.test');
    const mem = await signup(app, 'm@emoji.test');
    const other = await signup(app, 'x@emoji.test');
    const out = await signup(app, 'out@emoji.test');
    const w = await workspaceWith(app, owner, [mem, other]);
    const wo = await workspaceWith(app, out);

    const ok = await addEmoji(mem, w, ':Party-Parrot:');
    expect(ok.status).toBe(200);
    const e = ok.body.emoji;
    expect(e.name).toBe('party-parrot');
    expect(e.createdBy).toBe(mem.userId);

    expect((await addEmoji(mem, w, 'party-parrot')).status).toBe(409);
    expect((await addEmoji(mem, w, 'smile')).status).toBe(409);
    expect((await addEmoji(mem, w, 'bad name!')).status).toBe(400);
    expect((await addEmoji(mem, w, 'fake', Buffer.from('<svg onload=alert(1)>'), 'image/png')).status).toBe(400);
    expect((await addEmoji(mem, w, 'huge', Buffer.concat([PNG, Buffer.alloc(300 * 1024)]))).status).toBe(400);

    const list = await other.ok('GET', `/w/${w}/custom-emoji`);
    expect(list.emoji.map((x: any) => x.name)).toEqual(['party-parrot']);
    expect((await out.ok('GET', `/w/${wo}/custom-emoji`)).emoji).toEqual([]);

    const img = await app.inject({ url: `${e.url}`, headers: { authorization: `Bearer ${other.token}` } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect((await app.inject({ url: `${e.url}`, headers: { authorization: `Bearer ${out.token}` } })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/w/${wo}/custom-emoji/${e.id}/image`, headers: { authorization: `Bearer ${out.token}` } })).statusCode).toBe(404);

    // react with it
    const gen = await general(owner, w);
    const { message } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'nice :party-parrot:' });
    const rx = await other.ok('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: ':party-parrot:' });
    expect(rx.reactions).toEqual([{ emoji: ':party-parrot:', userIds: [other.userId] }]);

    // only the creator or an admin can remove
    expect((await other.req('DELETE', `/w/${w}/custom-emoji/${e.id}`)).status).toBe(403);
    expect((await out.req('DELETE', `/w/${wo}/custom-emoji/${e.id}`)).status).toBe(404);
    const e2 = (await addEmoji(other, w, 'blob')).body.emoji;
    expect((await owner.req('DELETE', `/w/${w}/custom-emoji/${e2.id}`)).status).toBe(204);
    expect((await mem.req('DELETE', `/w/${w}/custom-emoji/${e.id}`)).status).toBe(204);
    expect((await mem.ok('GET', `/w/${w}/custom-emoji`)).emoji).toEqual([]);

    const audit = (await owner.ok('GET', `/w/${w}/audit-log`)).entries.map((x: any) => x.action);
    expect(audit).toEqual(expect.arrayContaining(['emoji.added', 'emoji.removed']));
  });

  it('admins can restrict who adds emoji; guests never can', async () => {
    const owner = await signup(app, 'o2@emoji.test');
    const mem = await signup(app, 'm2@emoji.test');
    const guest = await signup(app, 'g2@emoji.test');
    const w = await workspaceWith(app, owner, [mem]);
    const gen = await general(owner, w);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] });
    await guest.ok('POST', `/invites/${invite.token}/accept`);
    expect((await addEmoji(guest, w, 'nope')).status).toBe(403);

    expect((await mem.req('PATCH', `/w/${w}`, { settings: { whoCanAddEmoji: 'admins' } })).status).toBe(403);
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { whoCanAddEmoji: 'nobody' } })).status).toBe(400);
    const ws = await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanAddEmoji: 'admins' } });
    expect(ws.workspace.settings.whoCanAddEmoji).toBe('admins');
    expect((await addEmoji(mem, w, 'later')).status).toBe(403);
    expect((await addEmoji(owner, w, 'later')).status).toBe(200);
  });
});
