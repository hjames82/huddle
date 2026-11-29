import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gifProblem, isGiphyMediaUrl, createsManagerCycle } from '@huddle/shared';
import { pool } from '../src/db';
import { resetGifCache } from '../src/lib/giphy';
import { resetRateLimits } from '../src/lib/ratelimit';
import { Client, setup, signup, workspaceWith } from './helpers';

// ---------------------------------------------------------------- a fake GIPHY (no real network)
const calls: URL[] = [];
let giphy: Server;
const item = (id: string, title = `${id} GIF`, host = 'media1.giphy.com') => ({
  id,
  title,
  images: {
    fixed_height: { url: `https://${host}/media/v1.abc/${id}/200.gif?cid=x&rid=200.gif`, width: '356', height: '200' },
    fixed_height_still: { url: `https://${host}/media/v1.abc/${id}/200_s.gif?cid=x`, width: '356', height: '200' },
  },
});

let app: FastifyInstance;
beforeAll(async () => {
  giphy = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    calls.push(u);
    if (u.searchParams.get('api_key') !== 'test-key') {
      res.writeHead(401).end('{}');
      return;
    }
    const q = u.searchParams.get('q') ?? '';
    const data =
      u.pathname === '/v1/gifs/trending'
        ? [item('Trend1'), item('Trend2')]
        : q === 'nothing'
          ? []
          : // One result on a non-GIPHY host is dropped by the proxy.
            [item('Cat1', 'Cat GIF'), item('Cat2', 'Dancing Cat GIF by Someone'), item('Evil1', 'evil', 'evil.example.com')];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data, pagination: { total_count: data.length, count: data.length, offset: Number(u.searchParams.get('offset') ?? 0) } }));
  });
  await new Promise<void>((r) => giphy.listen(0, '127.0.0.1', r));
  process.env.GIPHY_API_URL = `http://127.0.0.1:${(giphy.address() as AddressInfo).port}`;
  process.env.GIPHY_API_KEY = 'test-key';
  app = await setup();
});
afterAll(async () => {
  delete process.env.GIPHY_API_KEY;
  delete process.env.GIPHY_API_URL;
  await app.close();
  await pool.end();
  await new Promise((r) => giphy.close(r));
});
beforeEach(() => {
  calls.length = 0;
  resetGifCache();
  resetRateLimits();
});

const channelNamed = async (c: Client, w: string, name: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === name);
const goodGif = { id: 'Cat1', title: 'Cat GIF', url: 'https://media1.giphy.com/media/v1.abc/Cat1/200.gif?cid=x', stillUrl: 'https://media1.giphy.com/media/v1.abc/Cat1/200_s.gif', width: 356, height: 200 };

describe('GIF validation (shared)', () => {
  it('accepts only https GIPHY media URLs for that GIF', () => {
    expect(gifProblem(goodGif)).toBeNull();
    expect(isGiphyMediaUrl('https://i.giphy.com/Cat1.gif')).toBe(true);
    expect(isGiphyMediaUrl('https://media.giphy.com/media/Cat1/giphy.webp', 'Cat1')).toBe(true);
    for (const bad of [
      'http://media1.giphy.com/media/Cat1/200.gif', // not https
      'https://evil.com/media/Cat1/200.gif',
      'https://media1.giphy.com.evil.com/media/Cat1/200.gif',
      'https://giphy.com/media/Cat1/200.gif',
      'https://user:pw@media1.giphy.com/media/Cat1/200.gif',
      'https://media1.giphy.com:8443/media/Cat1/200.gif',
      'javascript:alert(1)//media1.giphy.com/Cat1.gif',
      'https://media1.giphy.com/media/Other/200.gif', // someone else's id
      'https://media1.giphy.com/media/Cat1/200.html',
    ])
      expect(isGiphyMediaUrl(bad, 'Cat1'), bad).toBe(false);
    expect(gifProblem({ ...goodGif, id: '../x' })).not.toBeNull();
    expect(gifProblem({ ...goodGif, width: 99999 })).not.toBeNull();
  });
});

describe('GIF proxy', () => {
  it('hides the GIF UI when no key is configured', async () => {
    const o = await signup(app, 'o@nokey.test');
    const w = await workspaceWith(app, o);
    delete process.env.GIPHY_API_KEY;
    try {
      const { capability } = await o.ok('GET', `/w/${w}/gifs/config`);
      expect(capability).toMatchObject({ available: false, configured: false });
      expect((await o.req('GET', `/w/${w}/gifs/search?q=cat`)).status).toBe(404);
      expect((await o.ok('GET', `/w/${w}/commands`)).commands.map((c: any) => c.name)).not.toContain('giphy');
    } finally {
      process.env.GIPHY_API_KEY = 'test-key';
    }
  });

  it('searches through the server, passes the rating, never leaks the key, and caches', async () => {
    const o = await signup(app, 'o@proxy.test');
    const w = await workspaceWith(app, o);
    const { capability } = await o.ok('GET', `/w/${w}/gifs/config`);
    expect(capability).toEqual({ available: true, configured: true, enabled: true, rating: 'pg' });
    const r = await o.req('GET', `/w/${w}/gifs/search?q=cat`);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain('test-key');
    expect(r.body.gifs.map((g: any) => g.id)).toEqual(['Cat1', 'Cat2']); // the evil.example.com one is dropped
    expect(r.body.gifs[0]).toEqual({ ...goodGif, url: 'https://media1.giphy.com/media/v1.abc/Cat1/200.gif?cid=x&rid=200.gif', stillUrl: 'https://media1.giphy.com/media/v1.abc/Cat1/200_s.gif?cid=x' });
    expect(calls).toHaveLength(1);
    expect(calls[0].pathname).toBe('/v1/gifs/search');
    expect(calls[0].searchParams.get('rating')).toBe('pg');
    expect(calls[0].searchParams.get('q')).toBe('cat');
    await o.ok('GET', `/w/${w}/gifs/search?q=cat`);
    expect(calls).toHaveLength(1); // cached

    await o.ok('PATCH', `/w/${w}`, { settings: { gifs: { enabled: true, rating: 'g' } } });
    await o.ok('GET', `/w/${w}/gifs/trending`);
    expect(calls[1].pathname).toBe('/v1/gifs/trending');
    expect(calls[1].searchParams.get('rating')).toBe('g');
  });

  it('rate-limits each person', async () => {
    const o = await signup(app, 'o@rl.test');
    const w = await workspaceWith(app, o);
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await o.req('GET', `/w/${w}/gifs/search?q=cat${i}`)).status;
    expect(last).toBe(429);
  });

  it('admins can turn GIFs off; members cannot change the policy', async () => {
    const o = await signup(app, 'o@pol.test');
    const m = await signup(app, 'm@pol.test');
    const w = await workspaceWith(app, o, [m]);
    expect((await m.req('PATCH', `/w/${w}`, { settings: { gifs: { enabled: false, rating: 'pg' } } })).status).toBe(403);
    expect((await o.req('PATCH', `/w/${w}`, { settings: { gifs: { enabled: true, rating: 'nc-17' } } })).status).toBe(400);
    await o.ok('PATCH', `/w/${w}`, { settings: { gifs: { enabled: false, rating: 'pg' } } });
    expect((await m.ok('GET', `/w/${w}/gifs/config`)).capability.available).toBe(false);
    expect((await m.req('GET', `/w/${w}/gifs/search?q=cat`)).status).toBe(403);
    const gen = await channelNamed(m, w, 'general');
    expect((await m.req('POST', `/w/${w}/channels/${gen.id}/messages`, { gif: goodGif })).status).toBe(403);
    expect((await m.ok('GET', `/w/${w}/commands`)).commands.map((c: any) => c.name)).not.toContain('giphy');
  });

  it('is tenant-scoped', async () => {
    const o = await signup(app, 'o@iso-g.test');
    const x = await signup(app, 'x@iso-g.test');
    const w = await workspaceWith(app, o);
    expect((await x.req('GET', `/w/${w}/gifs/search?q=cat`)).status).toBe(404);
    expect((await x.req('GET', `/w/${w}/gifs/config`)).status).toBe(404);
  });
});

describe('GIF messages', () => {
  it('stores validated GIFs, rejects non-GIPHY URLs, works in threads', async () => {
    const o = await signup(app, 'o@gmsg.test');
    const m = await signup(app, 'm@gmsg.test');
    const w = await workspaceWith(app, o, [m]);
    const gen = await channelNamed(m, w, 'general');
    const url = `/w/${w}/channels/${gen.id}/messages`;
    for (const bad of [
      { ...goodGif, url: 'https://evil.example.com/Cat1/200.gif' },
      { ...goodGif, stillUrl: 'http://media1.giphy.com/media/Cat1/200_s.gif' },
      { ...goodGif, url: 'data:image/gif;base64,R0lGOD' },
      { ...goodGif, id: 'Cat1"><script>' },
      'https://media1.giphy.com/media/Cat1/200.gif',
    ]) {
      const r = await m.req('POST', url, { gif: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    const { message } = await m.ok('POST', url, { gif: goodGif });
    expect(message.body).toBe('');
    expect(message.gif).toEqual(goodGif);
    const page = await o.ok('GET', url);
    expect(page.messages.at(-1).gif).toEqual(goodGif);

    // A GIF our proxy returned is stored as our copy (the client can't rename it).
    await m.ok('GET', `/w/${w}/gifs/search?q=cat`);
    const r2 = await m.ok('POST', url, { gif: { ...goodGif, id: 'Cat2', title: 'renamed', url: goodGif.url.replace(/Cat1/g, 'Cat2'), stillUrl: goodGif.stillUrl.replace(/Cat1/g, 'Cat2') } });
    expect(r2.message.gif.title).toBe('Dancing Cat GIF by Someone');

    const reply = await o.ok('POST', url, { gif: goodGif, body: 'nice', parentId: message.id });
    expect(reply.message.parentId).toBe(message.id);
    expect(reply.message.gif.id).toBe('Cat1');
    const thread = await m.ok('GET', `/w/${w}/messages/${message.id}/thread`);
    expect(thread.replies[0].gif.id).toBe('Cat1');
  });

  it('/giphy shows an ephemeral preview only to the sender', async () => {
    const o = await signup(app, 'o@gcmd.test');
    const w = await workspaceWith(app, o);
    const gen = await channelNamed(o, w, 'general');
    expect((await o.ok('GET', `/w/${w}/commands`)).commands.map((c: any) => c.name)).toContain('giphy');
    const r = await o.ok('POST', `/w/${w}/commands`, { channelId: gen.id, text: '/giphy cat' });
    expect(r.ok).toBe(true);
    expect(r.ephemeral.gif.query).toBe('cat');
    expect(['Cat1', 'Cat2']).toContain(r.ephemeral.gif.gif.id);
    // Nothing was posted yet.
    expect((await o.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.some((m: any) => m.gif)).toBe(false);
    const none = await o.ok('POST', `/w/${w}/commands`, { channelId: gen.id, text: '/giphy nothing' });
    expect(none.ok).toBe(false);
    expect(none.ephemeral.gif).toBeUndefined();
    expect((await o.ok('POST', `/w/${w}/commands`, { channelId: gen.id, text: '/giphy' })).ok).toBe(false);
  });

  it('saves the autoplay preference', async () => {
    const o = await signup(app, 'o@auto.test');
    const r = await o.ok('PUT', '/me/gif-prefs', { autoplayGifs: false });
    expect(r.user.uiPrefs.autoplayGifs).toBe(false);
    expect((await o.ok('GET', '/me')).user.uiPrefs).toMatchObject({ autoplayGifs: false, theme: 'indigo' });
  });
});

// ================================================================ profiles

describe('extended profiles', () => {
  it('saves and validates profile fields', async () => {
    const o = await signup(app, 'o@prof.test', 'Owner');
    const m = await signup(app, 'm@prof.test', 'Mem');
    const w = await workspaceWith(app, o, [m]);
    const wh = { tz: 'Europe/London', days: [null, ...Array(5).fill({ start: '09:00', end: '18:00' }), null] };
    const { profile } = await m.ok('PATCH', `/w/${w}/profiles/me`, {
      about: '**Hi** there',
      bannerColor: '#1D4ED8',
      workingHours: wh,
      startDate: '2025-03-04',
      links: [{ label: '', url: 'https://github.com/mem' }],
      expertise: ['Postgres', ' postgres ', 'Design'],
    });
    expect(profile).toMatchObject({ about: '**Hi** there', bannerColor: '#1D4ED8', startDate: '2025-03-04', expertise: ['Postgres', 'Design'], workingHours: wh });
    expect(profile.links).toEqual([{ label: 'github.com/mem', url: 'https://github.com/mem' }]);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { links: [{ label: 'x', url: 'javascript:alert(1)' }] })).status).toBe(400);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { links: Array(6).fill({ label: 'x', url: 'https://a.com' }) })).status).toBe(400);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { bannerColor: 'red' })).status).toBe(400);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { startDate: '2025-02-30' })).status).toBe(400);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { workingHours: { tz: 'Mars/Base', days: wh.days } })).status).toBe(400);
    // Members can't edit someone else's profile; admins only edit manager / start date / fields.
    expect((await m.req('PATCH', `/w/${w}/profiles/${o.userId}`, { about: 'hacked' })).status).toBe(403);
    expect((await o.req('PATCH', `/w/${w}/profiles/${m.userId}`, { about: 'hacked' })).status).toBe(403);
    await o.ok('PATCH', `/w/${w}/profiles/${m.userId}`, { startDate: '2024-01-01' });
    const seen = (await o.ok('GET', `/w/${w}/profiles/${m.userId}`)).profile;
    expect(seen.startDate).toBe('2024-01-01');
    expect(seen.about).toBe('**Hi** there');
  });

  it('banner uploads use the avatar rules', async () => {
    const o = await signup(app, 'o@ban.test');
    const x = await signup(app, 'x@ban.test');
    const w = await workspaceWith(app, o);
    const send = (c: Client, content: Buffer) => {
      const boundary = '----b';
      const payload = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.png"\r\nContent-Type: image/png\r\n\r\n`),
        content,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return app.inject({ method: 'POST', url: `/api/w/${w}/profiles/me/banner`, payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${c.token}` } });
    };
    expect((await send(o, Buffer.from('<svg onload=alert(1)>'))).statusCode).toBe(400);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
    expect((await send(o, Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]))).statusCode).toBe(400);
    const ok = await send(o, png);
    expect(ok.statusCode).toBe(200);
    const bannerUrl = ok.json().profile.bannerUrl as string;
    expect(bannerUrl).toMatch(new RegExp(`^/api/w/${w}/profiles/${o.userId}/banner`));
    const img = await app.inject({ method: 'GET', url: bannerUrl, headers: { authorization: `Bearer ${o.token}` } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    // Not a member: 404.
    expect((await app.inject({ method: 'GET', url: bannerUrl, headers: { authorization: `Bearer ${x.token}` } })).statusCode).toBe(404);
    const del = await o.ok('DELETE', `/w/${w}/profiles/me/banner`);
    expect(del.profile.bannerUrl).toBeNull();
  });

  it('manager + reports, and cycles are prevented', async () => {
    expect(createsManagerCycle('a', 'a', new Map())).toBe(true);
    expect(createsManagerCycle('a', 'b', new Map([['b', 'c'], ['c', 'a']]))).toBe(true);
    expect(createsManagerCycle('a', 'b', new Map([['b', 'c']]))).toBe(false);

    const a = await signup(app, 'a@mgr.test', 'A');
    const b = await signup(app, 'b@mgr.test', 'B');
    const c = await signup(app, 'c@mgr.test', 'C');
    const outsider = await signup(app, 'z@mgr.test', 'Z');
    await workspaceWith(app, outsider);
    const w = await workspaceWith(app, a, [b, c]);
    // c → b → a
    await b.ok('PATCH', `/w/${w}/profiles/me`, { managerId: a.userId });
    await c.ok('PATCH', `/w/${w}/profiles/me`, { managerId: b.userId });
    const pa = (await c.ok('GET', `/w/${w}/profiles/${a.userId}`)).profile;
    expect(pa.reportIds).toEqual([b.userId]);
    expect((await a.req('PATCH', `/w/${w}/profiles/me`, { managerId: a.userId })).status).toBe(400);
    const loop = await a.req('PATCH', `/w/${w}/profiles/me`, { managerId: c.userId });
    expect(loop.status).toBe(400);
    expect(loop.body.code).toBe('manager_cycle');
    // An admin can't create one either.
    expect((await a.req('PATCH', `/w/${w}/profiles/${b.userId}`, { managerId: c.userId })).status).toBe(400);
    // Managers must be in this workspace.
    expect((await c.req('PATCH', `/w/${w}/profiles/me`, { managerId: outsider.userId })).status).toBe(400);
    const list = (await a.ok('GET', `/w/${w}/profiles`)).profiles;
    expect(list.find((p: any) => p.userId === b.userId).reportIds).toEqual([c.userId]);
  });

  it('completeness can be dismissed', async () => {
    const o = await signup(app, 'o@cmp.test');
    const w = await workspaceWith(app, o);
    expect((await o.ok('GET', `/w/${w}/profiles/me`)).profile.completenessDismissed).toBe(false);
    await o.ok('PUT', `/w/${w}/profiles/me/completeness`, { dismissed: true });
    expect((await o.ok('GET', `/w/${w}/profiles/me`)).profile.completenessDismissed).toBe(true);
  });
});

describe('custom profile fields', () => {
  it('admin CRUD, validation and visibility', async () => {
    const o = await signup(app, 'o@cf.test', 'Owner');
    const m = await signup(app, 'm@cf.test', 'Mem');
    const w = await workspaceWith(app, o, [m]);
    expect((await m.req('POST', `/w/${w}/profile-fields`, { name: 'Team', type: 'text' })).status).toBe(403);
    expect((await o.req('POST', `/w/${w}/profile-fields`, { name: 'Office', type: 'select', options: [] })).status).toBe(400);
    const team = (await o.ok('POST', `/w/${w}/profile-fields`, { name: 'Team', type: 'select', options: ['Core', 'Growth'], required: true })).field;
    const salary = (await o.ok('POST', `/w/${w}/profile-fields`, { name: 'Employee ID', type: 'text', visibility: 'admins' })).field;
    const site = (await o.ok('POST', `/w/${w}/profile-fields`, { name: 'Portfolio', type: 'link' })).field;
    expect((await o.req('POST', `/w/${w}/profile-fields`, { name: 'team', type: 'text' })).status).toBe(409);

    // Members don't see admins-only fields at all.
    expect((await m.ok('GET', `/w/${w}/profile-fields`)).fields.map((f: any) => f.name)).toEqual(['Team', 'Portfolio']);
    expect((await o.ok('GET', `/w/${w}/profile-fields`)).fields.map((f: any) => f.name)).toEqual(['Team', 'Employee ID', 'Portfolio']);

    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { fields: { [team.id]: 'Nope' } })).status).toBe(400);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { fields: { [site.id]: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { fields: { [salary.id]: 'E1' } })).status).toBe(400);
    expect((await m.req('PATCH', `/w/${w}/profiles/me`, { fields: { [team.id]: '' } })).status).toBe(400); // required
    await m.ok('PATCH', `/w/${w}/profiles/me`, { fields: { [team.id]: 'Core', [site.id]: 'https://mem.dev' } });
    await o.ok('PATCH', `/w/${w}/profiles/${m.userId}`, { fields: { [salary.id]: 'E-1042' } });

    const asMember = (await m.ok('GET', `/w/${w}/profiles/${m.userId}`)).profile.fields;
    expect(asMember).toEqual({ [team.id]: 'Core', [site.id]: 'https://mem.dev' });
    const listMember = (await m.ok('GET', `/w/${w}/profiles`)).profiles.find((p: any) => p.userId === m.userId);
    expect(listMember.fields[salary.id]).toBeUndefined();
    expect((await o.ok('GET', `/w/${w}/profiles/${m.userId}`)).profile.fields[salary.id]).toBe('E-1042');

    // Removing an option clears values that no longer fit.
    await o.ok('PATCH', `/w/${w}/profile-fields/${team.id}`, { options: ['Growth'] });
    expect((await o.ok('GET', `/w/${w}/profiles/${m.userId}`)).profile.fields[team.id]).toBeUndefined();
    const order = await o.ok('PUT', `/w/${w}/profile-fields/order`, { ids: [site.id, team.id, salary.id] });
    expect(order.fields.map((f: any) => f.name)).toEqual(['Portfolio', 'Team', 'Employee ID']);
    await o.ok('DELETE', `/w/${w}/profile-fields/${site.id}`);
    expect((await m.ok('GET', `/w/${w}/profile-fields`)).fields.map((f: any) => f.name)).toEqual(['Team']);
    const audit = (await o.ok('GET', `/w/${w}/audit-log`)).entries.map((e: any) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['profile_field.created', 'profile_field.deleted', 'profile.updated_by_admin']));
  });

  it('cross-tenant isolation', async () => {
    const a = await signup(app, 'a@cfiso.test');
    const b = await signup(app, 'b@cfiso.test');
    const wa = await workspaceWith(app, a);
    const wb = await workspaceWith(app, b);
    const fa = (await a.ok('POST', `/w/${wa}/profile-fields`, { name: 'Secret', type: 'text' })).field;
    // b is an admin of wb but not a member of wa.
    expect((await b.req('GET', `/w/${wa}/profiles`)).status).toBe(404);
    expect((await b.req('GET', `/w/${wa}/profile-fields`)).status).toBe(404);
    expect((await b.req('PATCH', `/w/${wb}/profile-fields/${fa.id}`, { name: 'Mine' })).status).toBe(404);
    expect((await b.req('DELETE', `/w/${wb}/profile-fields/${fa.id}`)).status).toBe(404);
    // A field from another workspace can't be written through yours.
    expect((await b.req('PATCH', `/w/${wb}/profiles/me`, { fields: { [fa.id]: 'x' } })).status).toBe(400);
    // Someone from another workspace isn't a profile here, and can't be your manager.
    expect((await b.req('GET', `/w/${wb}/profiles/${a.userId}`)).status).toBe(404);
    expect((await b.req('PATCH', `/w/${wb}/profiles/me`, { managerId: a.userId })).status).toBe(400);
    expect((await b.req('PATCH', `/w/${wb}/profiles/${a.userId}`, { startDate: '2020-01-01' })).status).toBe(404);
    expect((await b.ok('GET', `/w/${wb}/profiles`)).profiles.map((p: any) => p.userId)).toEqual([b.userId]);
  });
});
