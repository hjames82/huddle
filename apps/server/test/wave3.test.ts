import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
beforeAll(async () => { app = await setup(); });
afterAll(async () => { await app.close(); await pool.end(); });

describe('Today inbox × action items', () => {
  it('shows actions assigned to me in Today, and Done there only hides them', async () => {
    const a = await signup(app, 'a@w3.test', 'Ada');
    const b = await signup(app, 'b@w3.test', 'Bob');
    const w = await workspaceWith(app, a, [b]);
    const gen = (await a.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, {
      body: 'Please ship the release notes',
      intent: 'action',
      assigneeIds: [b.userId],
    });
    const today = await b.ok('GET', `/w/${w}/inbox`);
    const item = today.items.find((i: any) => i.kind === 'action_item');
    expect(item).toBeTruthy();
    expect(item.refId).toBe(message.id);
    expect(item.title).toBe('Action needed');
    // Not in the author's Today
    expect((await a.ok('GET', `/w/${w}/inbox`)).items.some((i: any) => i.kind === 'action_item')).toBe(false);
    await b.ok('POST', `/w/${w}/inbox/done`, { keys: [item.key] });
    expect((await b.ok('GET', `/w/${w}/inbox`)).items.some((i: any) => i.key === item.key)).toBe(false);
    // The action itself is still open
    expect((await b.ok('GET', `/w/${w}/actions/assigned`)).items.map((i: any) => i.message.id)).toContain(message.id);
  });
});
