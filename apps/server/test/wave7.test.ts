/**
 * wave7 integration: chan (managers, convert, edit history, all unreads, shared quotes) ×
 * polish (idempotent sends) × scale (storage, signed URLs, pagination, trigram search, legal holds).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool, q, one } from '../src/db';
import { pruneEditHistory } from '../src/lib/chan';
import { runTextExtraction } from '../src/lib/scale/extract';
import { setup, signup, workspaceWith, type Client } from './helpers';

process.env.UNFURL_DISABLED = '1';

let app: FastifyInstance;
beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

function multipart(name: string, type: string, content: string) {
  const boundary = '----wave7';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`),
    Buffer.from(content),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
async function upload(c: Client, w: string, name: string, type: string, content: string) {
  const mp = multipart(name, type, content);
  const r = await app.inject({ method: 'POST', url: `/api/w/${w}/files`, payload: mp.payload, headers: { ...mp.headers, authorization: `Bearer ${c.token}` } });
  expect(r.statusCode).toBe(200);
  return r.json().attachment;
}
const general = async (c: Client, w: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
const uuid = () => crypto.randomUUID();
let n = 0;

describe('edit history × legal holds', () => {
  it('records edit history and immutable hold copies; deletion keeps earlier versions; retention skips held history; export has both', async () => {
    const k = ++n;
    const owner = await signup(app, `own${k}@w7.test`);
    const mem = await signup(app, `mem${k}@w7.test`);
    const w = await workspaceWith(app, owner, [mem]);
    const gen = await general(owner, w);
    const m = (await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'version one' })).message;
    await mem.ok('PATCH', `/w/${w}/messages/${m.id}`, { body: 'version two' }); // before any hold
    const { hold } = await owner.ok('POST', `/w/${w}/legal-holds`, { name: 'Case', userIds: [mem.userId], channelIds: [] });
    await mem.ok('PATCH', `/w/${w}/messages/${m.id}`, { body: 'version three' }); // while held

    const hist = await mem.ok('GET', `/w/${w}/messages/${m.id}/history`);
    expect(hist.versions.map((v: any) => v.body)).toEqual(['version one', 'version two', 'version three']);
    let items = (await owner.ok('GET', `/w/${w}/legal-holds/${hold.id}/items`)).items;
    expect(items.map((i: any) => [i.event, i.body])).toEqual([['edited', 'version two']]);

    // Retention of old versions skips held content (and still prunes the rest).
    const other = (await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'owner a' })).message;
    await owner.ok('PATCH', `/w/${w}/messages/${other.id}`, { body: 'owner b' });
    await q(`UPDATE message_edits SET replaced_at = now() - interval '400 days' WHERE workspace_id=$1`, [w]);
    await owner.ok('PATCH', `/w/${w}`, { settings: { messageRetentionDays: 30 } });
    await pruneEditHistory();
    expect((await q(`SELECT body FROM message_edits WHERE message_id=$1 ORDER BY replaced_at`, [m.id])).map((r: any) => r.body)).toEqual(['version one', 'version two']);
    expect(await q(`SELECT 1 FROM message_edits WHERE message_id=$1`, [other.id])).toHaveLength(0);

    // The hold export carries each message's edit history too.
    const exp = JSON.parse((await app.inject({ url: `/api/w/${w}/legal-holds/${hold.id}/export`, headers: { authorization: `Bearer ${owner.token}` } })).body);
    expect(exp.messages.find((x: any) => x.id === m.id).edit_history.map((e: any) => e.body)).toEqual(['version one', 'version two']);

    // Deleting the held message: the final text and every earlier version survive in the hold.
    await mem.ok('DELETE', `/w/${w}/messages/${m.id}`);
    items = (await owner.ok('GET', `/w/${w}/legal-holds/${hold.id}/items`)).items;
    expect(items.map((i: any) => `${i.event}:${i.body}`).sort()).toEqual(['deleted:version three', 'edited:version one', 'edited:version two']);
    expect(await q(`SELECT 1 FROM message_edits WHERE message_id=$1`, [m.id])).toHaveLength(0);
  });
});

describe('convert channel × trigram/file search × legal holds', () => {
  it('making a channel private hides its messages and file text from non-members at once; a channel hold survives', async () => {
    const k = ++n;
    const owner = await signup(app, `own${k}@w7.test`);
    const out = await signup(app, `out${k}@w7.test`);
    const w = await workspaceWith(app, owner, [out]);
    const { channel } = await owner.ok('POST', `/w/${w}/channels`, { name: `plans${k}`, kind: 'public' });
    const f = await upload(owner, w, 'notes.txt', 'text/plain', 'the zanzibarian roadmap draft');
    await owner.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'Quarterly flamingoes review', attachmentIds: [f.id] });
    await runTextExtraction();
    const { hold } = await owner.ok('POST', `/w/${w}/legal-holds`, { name: 'Chan', userIds: [], channelIds: [channel.id] });

    const msgHits = async (c: Client) => (await c.ok('GET', `/w/${w}/search/messages?q=${encodeURIComponent('flamin')}`)).results.length;
    const fileHits = async (c: Client) => (await c.ok('GET', `/w/${w}/search/files?q=${encodeURIComponent('zanzibar')}`)).files.length;
    expect(await msgHits(out)).toBe(1); // partial word, public channel, non-member
    expect(await fileHits(out)).toBe(1);
    await owner.ok('POST', `/w/${w}/channels/${channel.id}/convert`, { to: 'private' });
    expect(await msgHits(out)).toBe(0);
    expect(await fileHits(out)).toBe(0);
    expect(await msgHits(owner)).toBe(1);
    expect(await fileHits(owner)).toBe(1);

    // The hold still covers the (same) channel: an edit after the conversion is captured.
    const m = (await owner.ok('POST', `/w/${w}/channels/${channel.id}/messages`, { body: 'after convert' })).message;
    await owner.ok('PATCH', `/w/${w}/messages/${m.id}`, { body: 'after convert, edited' });
    const items = (await owner.ok('GET', `/w/${w}/legal-holds/${hold.id}/items`)).items;
    expect(items.map((i: any) => i.body)).toContain('after convert');
  });
});

describe('pagination for chan / polish lists', () => {
  it('all unreads, members (bots left out on request) and channel members page; no limit = everything, as before', async () => {
    const k = ++n;
    const owner = await signup(app, `own${k}@w7.test`);
    const mem = await signup(app, `mem${k}@w7.test`);
    const w = await workspaceWith(app, owner, [mem]);
    const chans = [];
    for (let i = 0; i < 3; i++) chans.push((await owner.ok('POST', `/w/${w}/channels`, { name: `u${k}-${i}`, kind: 'public', memberIds: [mem.userId] })).channel);
    for (const c of chans) await owner.ok('POST', `/w/${w}/channels/${c.id}/messages`, { body: `news in ${c.name}` });
    const all = (await mem.ok('GET', `/w/${w}/unreads`)).groups;
    expect(all.length).toBeGreaterThanOrEqual(3);
    expect((await mem.ok('GET', `/w/${w}/unreads`)).nextCursor).toBeUndefined();
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r: any = await mem.ok('GET', `/w/${w}/unreads?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(r.groups.length).toBeLessThanOrEqual(1);
      seen.push(...r.groups.map((g: any) => g.channel.id));
      cursor = r.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.map((g: any) => g.channel.id));

    // Members: a bot (Brokenbot in the workspace) is left out with bots=0.
    const bot = await one(`INSERT INTO users (email, password_hash, display_name, is_bot) VALUES ($1, NULL, 'Some bot', true) RETURNING id`, [`bot${k}@bots.huddle.invalid`]);
    await q(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'member')`, [w, bot.id]);
    const full = (await owner.ok('GET', `/w/${w}/members`)).members;
    expect(full).toHaveLength(3);
    const people = (await owner.ok('GET', `/w/${w}/members?limit=50&bots=0`)).members;
    expect(people.every((m: any) => !m.isBot)).toBe(true);
    expect(people).toHaveLength(2);
    const p1 = await owner.ok('GET', `/w/${w}/channels/${chans[0].id}/members?limit=1`);
    expect(p1.userIds).toHaveLength(1);
    const p2 = await owner.ok('GET', `/w/${w}/channels/${chans[0].id}/members?limit=1&cursor=${encodeURIComponent(p1.nextCursor)}`);
    expect(new Set([...p1.userIds, ...p2.userIds]).size).toBe(2);
    expect((await owner.ok('GET', `/w/${w}/channels/${chans[0].id}/members`)).userIds).toHaveLength(2);
  });
});

describe('idempotent sends × storage quotas', () => {
  it('a retried send with attachments posts once and counts the file’s bytes once', async () => {
    const k = ++n;
    const owner = await signup(app, `own${k}@w7.test`);
    const w = await workspaceWith(app, owner);
    const gen = await general(owner, w);
    const before = Number((await one(`SELECT storage_bytes FROM workspaces WHERE id=$1`, [w])).storage_bytes);
    const f = await upload(owner, w, 'a.txt', 'text/plain', 'x'.repeat(1000));
    const clientMsgId = uuid();
    const body = { body: 'with a file', attachmentIds: [f.id], clientMsgId };
    const a = (await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, body)).message;
    const b = (await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, body)).message;
    expect(b.id).toBe(a.id);
    expect(a.attachments).toHaveLength(1);
    expect(await q(`SELECT 1 FROM messages WHERE client_msg_id=$1`, [clientMsgId])).toHaveLength(1);
    const after = Number((await one(`SELECT storage_bytes FROM workspaces WHERE id=$1`, [w])).storage_bytes);
    expect(after - before).toBe(1000);
  });
});

describe('shared quotes in search', () => {
  it('search results carry the quoted message (and not one the searcher can’t see)', async () => {
    const k = ++n;
    const owner = await signup(app, `own${k}@w7.test`);
    const mem = await signup(app, `mem${k}@w7.test`);
    const w = await workspaceWith(app, owner, [mem]);
    const gen = await general(owner, w);
    const { channel: secret } = await owner.ok('POST', `/w/${w}/channels`, { name: `sec${k}`, kind: 'private' });
    const pub = (await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'the original kumquat plan' })).message;
    const hidden = (await owner.ok('POST', `/w/${w}/channels/${secret.id}/messages`, { body: 'secret kumquat' })).message;
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'sharing this kumquatish thing', sharedMessageId: pub.id });
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'and this kumquatesque one', sharedMessageId: hidden.id });
    const r = (await mem.ok('GET', `/w/${w}/search/messages?q=kumquati&sort=newest`)).results;
    const shared = r.find((x: any) => x.message.body.startsWith('sharing'));
    expect(shared.message.shared?.id ?? shared.message.shared?.message?.id).toBe(pub.id);
    const hid = (await mem.ok('GET', `/w/${w}/search/messages?q=kumquate`)).results.find((x: any) => x.message.body.startsWith('and this'));
    expect(JSON.stringify(hid.message.shared ?? null)).not.toContain('secret kumquat');
  });
});
