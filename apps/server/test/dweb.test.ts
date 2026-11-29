import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
beforeAll(async () => { app = await setup(); });
afterAll(async () => { await app.close(); await pool.end(); });

describe('web redesign: thread summaries', () => {
  it('messages list the latest thread participants (most recent first, at most five)', async () => {
    const o = await signup(app, 'o@dweb.test');
    const m = await signup(app, 'm@dweb.test');
    const w = await workspaceWith(app, o, [m]);
    const { channels } = await o.ok('GET', `/w/${w}/channels`);
    const gen = channels.find((c: { name: string }) => c.name === 'general');
    const root = (await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'root' })).message;
    expect(root.replyUserIds).toEqual([]);
    await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'one', parentId: root.id });
    await o.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'two', parentId: root.id });
    await m.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'three', parentId: root.id });
    const { messages } = await o.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    const r = messages.find((x: { id: string }) => x.id === root.id);
    expect(r.replyCount).toBe(3);
    expect(r.replyUserIds).toEqual([m.userId, o.userId]);
  });
});
