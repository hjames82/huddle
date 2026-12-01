import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { pool } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
let url = '';
const sockets: Socket[] = [];
beforeAll(async () => {
  app = await setup();
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as any;
  url = `http://127.0.0.1:${addr.port}`;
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

describe('realtime', () => {
  it('delivers messages to channel members only, across tenants', async () => {
    const a = await signup(app, 'a@rt.test');
    const b = await signup(app, 'b@rt.test');
    const eve = await signup(app, 'eve@rt.test');
    const w = await workspaceWith(app, a, [b]);
    const we = await workspaceWith(app, eve);
    const sb = await sock(b.token, w);
    const se = await sock(eve.token, we);
    // eve can't subscribe to someone else's workspace
    const bad = await new Promise((r) => se.emit('workspace.subscribe', { workspaceId: w }, r));
    expect(bad).toEqual({ ok: false });

    const got: any[] = [];
    const leaked: any[] = [];
    sb.on('message.created', (p) => got.push(p));
    se.on('message.created', (p) => leaked.push(p));
    const gen = (await a.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
    await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'live!' });

    // newly-created private channel: b is added later and should start receiving
    const { channel } = await a.ok('POST', `/w/${w}/channels`, { name: 'p', kind: 'private' });
    await a.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'before b' });
    await a.ok('POST', `/w/${w}/channels/${channel.id}/members`, { userIds: [b.userId] });
    await new Promise((r) => setTimeout(r, 100));
    await a.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'after b' });
    await new Promise((r) => setTimeout(r, 300));
    expect(got.map((p) => p.message.body)).toEqual(['live!', 'after b']);
    expect(leaked).toEqual([]);
  });

  it('rejects unauthenticated sockets', async () => {
    await expect(sock('garbage', '00000000-0000-0000-0000-000000000000')).rejects.toThrow();
  });

  it('typing relays the channel’s own workspace and drops malformed payloads (P1-18)', async () => {
    const a = await signup(app, 'ta@rt.test');
    const b = await signup(app, 'tb@rt.test');
    const w = await workspaceWith(app, a, [b]);
    const w2 = await workspaceWith(app, a, [b]);
    const sa = await sock(a.token, w);
    await new Promise((r) => sa.emit('workspace.subscribe', { workspaceId: w2 }, r));
    const sb = await sock(b.token, w);
    const gen = (await a.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
    const got: any[] = [];
    sb.on('typing', (p) => got.push(p));
    // Claims the other workspace, and a thread id that isn't one: the first is corrected, the second dropped.
    sa.emit('typing', { workspaceId: w2, channelId: gen.id, parentId: null });
    sa.emit('typing', { workspaceId: w, channelId: gen.id, parentId: 'not-a-uuid' } as any);
    sa.emit('typing', { workspaceId: w, channelId: { $ne: 1 } } as any);
    await new Promise((r) => setTimeout(r, 300));
    expect(got).toEqual([{ workspaceId: w, channelId: gen.id, userId: a.userId, parentId: null }]);
    // ?before= that isn't a date is a 400, not a 500.
    expect((await a.req('GET', `/w/${w}/audit-log?before=garbage`)).status).toBe(400);
    expect((await a.req('GET', `/w/${w}/audit-log?before=${encodeURIComponent(new Date().toISOString())}`)).status).toBe(200);
  });
});
