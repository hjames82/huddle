import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
beforeAll(async () => { app = await setup(); });
afterAll(async () => { await app.close(); await pool.end(); });

describe('design foundations', () => {
  it('stores appearance preferences per user and merges partial updates', async () => {
    const a = await signup(app, 'a@design.test');
    expect((await a.ok('GET', '/me')).user.uiPrefs).toEqual({ theme: 'calm', colorMode: 'system', density: 'comfortable' });
    await a.ok('PATCH', '/me', { uiPrefs: { theme: 'sand' } });
    const r = await a.ok('PATCH', '/me', { uiPrefs: { colorMode: 'dark' } });
    expect(r.user.uiPrefs).toEqual({ theme: 'sand', colorMode: 'dark', density: 'comfortable' });
    expect((await a.req('PATCH', '/me', { uiPrefs: { theme: 'neon' } })).status).toBe(400);
    // v1 look names still accepted and migrated to v2 looks
    expect((await a.ok('PATCH', '/me', { uiPrefs: { theme: 'indigo' } })).user.uiPrefs.theme).toBe('calm');
  });

  it('channel icons: set on create, members can change, values are validated', async () => {
    const owner = await signup(app, 'o@icon.test');
    const mem = await signup(app, 'm@icon.test');
    const w = await workspaceWith(app, owner, [mem]);
    const { channel } = await owner.ok('POST', `/w/${w}/channels`, { name: 'launch', kind: 'public', iconEmoji: '🚀', iconColor: '#BE123C' });
    expect(channel.iconEmoji).toBe('🚀');
    expect(channel.iconColor).toBe('#BE123C');
    await mem.ok('POST', `/w/${w}/channels/${channel.id}/join`);
    const u = await mem.ok('PATCH', `/w/${w}/channels/${channel.id}`, { iconEmoji: '🎯', iconColor: null });
    expect(u.channel.iconEmoji).toBe('🎯');
    expect(u.channel.iconColor).toBeNull();
    expect((await mem.req('PATCH', `/w/${w}/channels/${channel.id}`, { iconColor: '#123456' })).status).toBe(400);
    expect((await mem.req('PATCH', `/w/${w}/channels/${channel.id}`, { iconEmoji: '<b>' })).status).toBe(400);
    // icon changes do not grant other management rights
    expect((await mem.req('PATCH', `/w/${w}/channels/${channel.id}`, { iconEmoji: '🎯', name: 'x' })).status).toBe(403);
  });
});
