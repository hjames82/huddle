import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { pool } from '../src/db';
import { setup, signup, workspaceWith, type Client } from './helpers';

let app: FastifyInstance;
beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

async function general(c: Client, wid: string) {
  const { channels } = await c.ok('GET', `/w/${wid}/channels`);
  return channels.find((ch: any) => ch.name === 'general').id as string;
}

describe('polish: idempotent sends (clientMsgId)', () => {
  let owner: Client;
  let bob: Client;
  let wid: string;
  let cid: string;
  beforeAll(async () => {
    owner = await signup(app, 'own@send.test');
    bob = await signup(app, 'bob@send.test');
    wid = await workspaceWith(app, owner, [bob]);
    cid = await general(owner, wid);
  });

  it('a retried send posts once and returns the same message with its clientMsgId', async () => {
    const clientMsgId = randomUUID();
    const a = await owner.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'hello once', clientMsgId });
    const b = await owner.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'hello once', clientMsgId });
    expect(b.message.id).toBe(a.message.id);
    expect(a.message.clientMsgId).toBe(clientMsgId);
    const rows = await pool.query(`SELECT count(*)::int AS n FROM messages WHERE channel_id=$1 AND body='hello once'`, [cid]);
    expect(rows.rows[0].n).toBe(1);
  });

  it('concurrent duplicates still post once', async () => {
    const clientMsgId = randomUUID();
    const rs = await Promise.all([1, 2, 3].map(() => owner.req('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'race', clientMsgId })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(new Set(rs.map((r) => r.body.message.id)).size).toBe(1);
  });

  it('the same client id from another person is a different message (scoped per sender)', async () => {
    const clientMsgId = randomUUID();
    const a = await owner.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'mine', clientMsgId });
    const b = await bob.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'theirs', clientMsgId });
    expect(b.message.id).not.toBe(a.message.id);
    expect(b.message.body).toBe('theirs');
  });

  it('a deleted original is not brought back by a retry of the tombstone; a fully deleted one can be re-sent', async () => {
    const clientMsgId = randomUUID();
    const a = await owner.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'has replies', clientMsgId });
    await bob.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'a reply', parentId: a.message.id });
    await owner.ok('DELETE', `/w/${wid}/messages/${a.message.id}`); // becomes a tombstone (it has replies)
    const r = await owner.req('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'has replies', clientMsgId });
    expect(r.status).toBe(400);

    const id2 = randomUUID();
    const b = await owner.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'gone', clientMsgId: id2 });
    await owner.ok('DELETE', `/w/${wid}/messages/${b.message.id}`);
    const again = await owner.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'gone', clientMsgId: id2 });
    expect(again.message.id).not.toBe(b.message.id);
  });

  it('rejects a malformed client id', async () => {
    const r = await owner.req('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'x', clientMsgId: 'not-a-uuid' });
    expect(r.status).toBe(400);
  });

  it('thread replies are idempotent too', async () => {
    const root = await owner.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'root' });
    const clientMsgId = randomUUID();
    await bob.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'reply', parentId: root.message.id, clientMsgId });
    await bob.ok('POST', `/w/${wid}/channels/${cid}/messages`, { body: 'reply', parentId: root.message.id, clientMsgId });
    const rows = await pool.query(`SELECT reply_count FROM messages WHERE id=$1`, [root.message.id]);
    expect(rows.rows[0].reply_count).toBe(1);
  });
});

describe('polish: first-run checklist', () => {
  let owner: Client;
  let member: Client;
  let other: Client;
  let wid: string;
  beforeAll(async () => {
    owner = await signup(app, 'own@onb.test');
    member = await signup(app, 'mem@onb.test');
    other = await signup(app, 'x@onb.test');
    const { workspace } = await owner.ok('POST', '/workspaces', { name: 'Fresh' });
    wid = workspace.id;
    await other.ok('POST', '/workspaces', { name: 'Elsewhere' });
  });

  it('a new owner sees it with nothing done', async () => {
    const { onboarding } = await owner.ok('GET', `/w/${wid}/onboarding`);
    expect(onboarding.eligible).toBe(true);
    expect(onboarding.dismissed).toBe(false);
    expect(onboarding.done).not.toContain('invite');
    expect(onboarding.done).not.toContain('channel');
  });

  it('detects invites and new channels; members are not eligible', async () => {
    await pool.query(`UPDATE workspaces SET created_at = now() - interval '1 hour' WHERE id=$1`, [wid]);
    const { invite } = await owner.ok('POST', `/w/${wid}/invites`, { role: 'member' });
    await member.ok('POST', `/invites/${invite.token}/accept`);
    await owner.ok('POST', `/w/${wid}/channels`, { name: 'launch', kind: 'public' });
    const { onboarding } = await owner.ok('GET', `/w/${wid}/onboarding`);
    expect(onboarding.done).toEqual(expect.arrayContaining(['invite', 'channel']));
    const m = await member.ok('GET', `/w/${wid}/onboarding`);
    expect(m.onboarding.eligible).toBe(false);
  });

  it('ticks, unticks and dismisses per person', async () => {
    let r = await owner.ok('POST', `/w/${wid}/onboarding`, { step: 'today' });
    expect(r.onboarding.done).toContain('today');
    r = await owner.ok('POST', `/w/${wid}/onboarding`, { step: 'mobile' });
    expect(r.onboarding.done).toEqual(expect.arrayContaining(['today', 'mobile']));
    r = await owner.ok('POST', `/w/${wid}/onboarding`, { step: 'mobile', done: false });
    expect(r.onboarding.done).not.toContain('mobile');
    r = await owner.ok('POST', `/w/${wid}/onboarding`, { dismissed: true });
    expect(r.onboarding.dismissed).toBe(true);
    expect(r.onboarding.done).toContain('today'); // ticks survive dismissing
    const m = await member.ok('GET', `/w/${wid}/onboarding`);
    expect(m.onboarding.dismissed).toBe(false);
    r = await owner.ok('POST', `/w/${wid}/onboarding`, { dismissed: false });
    expect(r.onboarding.dismissed).toBe(false);
  });

  it('validates input and hides other workspaces', async () => {
    expect((await owner.req('POST', `/w/${wid}/onboarding`, { step: 'nope' })).status).toBe(400);
    expect((await owner.req('POST', `/w/${wid}/onboarding`, { extra: 1 })).status).toBe(400);
    expect((await other.req('GET', `/w/${wid}/onboarding`)).status).toBe(404);
  });

  it('older workspaces never show it', async () => {
    await pool.query(`UPDATE workspaces SET created_at = now() - interval '60 days' WHERE id=$1`, [wid]);
    const { onboarding } = await owner.ok('GET', `/w/${wid}/onboarding`);
    expect(onboarding.eligible).toBe(false);
  });
});
