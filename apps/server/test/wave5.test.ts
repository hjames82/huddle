/**
 * wave5 integration: collab (polls, canvases, lists, bookmarks) × harden / dataio / apps.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { DELETED_USER_ID, isReservedEmail } from '@huddle/shared';
import { pool, q, one } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { flushCanvases } from '../src/lib/collab/ydoc';
import { sweepUnattachedUploads } from '../src/lib/harden';
import { jobPath } from '../src/lib/dataio/core';
import { dataioIdle } from '../src/lib/dataio/runner';
import { ZipReader } from '../src/lib/dataio/zip';
import { settleTaps } from '../src/lib/apps/taps';
import { settleWorkflows } from '../src/lib/workflows/engine';
import { createSession } from '../src/lib/auth';
import { setup, signup, workspaceWith, type Client } from './helpers';

process.env.UNFURL_DISABLED = '1';

let app: FastifyInstance;
let url = '';
const sockets: Socket[] = [];
beforeAll(async () => {
  app = await setup();
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
});
afterAll(async () => {
  sockets.forEach((s) => s.close());
  await flushCanvases();
  closeRealtime();
  await app.close();
  await pool.end();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function sock(token: string, wid: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => s.emit('workspace.subscribe', { workspaceId: wid }, (r: { ok: boolean }) => (r.ok ? resolve(s) : reject(new Error('subscribe failed')))));
  });
}
const call = <T = any>(s: Socket, ev: string, p: object) => new Promise<T>((res) => s.emit(ev, p, res));

let n = 0;
/** Owner a, members b and d, guest g (in #general only); d has left #general, so g and d share nothing. */
async function team() {
  const k = ++n;
  const a = await signup(app, `a${k}@w5.test`, 'Ada');
  const b = await signup(app, `b${k}@w5.test`, 'Bob');
  const d = await signup(app, `d${k}@w5.test`, 'Dee');
  const g = await signup(app, `g${k}@w5.test`, 'Gus');
  const w = await workspaceWith(app, a, [b, d]);
  const gen = (await a.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
  const { invite } = await a.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] });
  await g.ok('POST', `/invites/${invite.token}/accept`);
  await d.ok('POST', `/w/${w}/channels/${gen.id}/leave`);
  return { a, b, d, g, w, gen };
}

// =================================================================== harden: sockets, sessions, roles
describe('collab × harden: canvas rooms follow workspace access', () => {
  it('per-workspace sign-out drops live canvas rooms; rejoining is refused', async () => {
    const { a, b, w, gen } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/channels/${gen.id}/canvas`);
    const sb = await sock(b.token, w);
    expect((await call(sb, 'canvas.join', { workspaceId: w, canvasId: canvas.id })).ok).toBe(true);
    let got = 0;
    sb.on('canvas.awareness', () => got++);
    const sa = await sock(a.token, w);
    await call(sa, 'canvas.join', { workspaceId: w, canvasId: canvas.id });
    sa.emit('canvas.awareness', { canvasId: canvas.id, update: new Uint8Array([1, 2, 3]) });
    await wait(150);
    expect(got).toBe(1);

    await a.ok('POST', `/w/${w}/members/${b.userId}/sessions/revoke`);
    await wait(250);
    sa.emit('canvas.awareness', { canvasId: canvas.id, update: new Uint8Array([4]) });
    await wait(150);
    expect(got).toBe(1); // no longer in the room
    expect((await call(sb, 'canvas.update', { canvasId: canvas.id, update: new Uint8Array([0, 0]) })).ok).toBe(false);
    expect((await call(sb, 'canvas.join', { workspaceId: w, canvasId: canvas.id })).ok).toBe(false);
  });

  it('a member demoted to guest loses a public channel canvas they are not in, live', async () => {
    const { a, d, w, gen } = await team();
    const pub = (await a.ok('POST', `/w/${w}/channels`, { name: `pub${n}`, kind: 'public' })).channel;
    const { canvas } = await a.ok('POST', `/w/${w}/channels/${pub.id}/canvas`);
    const sd = await sock(d.token, w);
    expect((await call(sd, 'canvas.join', { workspaceId: w, canvasId: canvas.id })).ok).toBe(true); // non-member, non-guest: view
    let got = 0;
    sd.on('canvas.awareness', () => got++);
    await a.ok('PATCH', `/w/${w}/members/${d.userId}`, { role: 'guest', channelIds: [gen.id] });
    await wait(300);
    const sa = await sock(a.token, w);
    await call(sa, 'canvas.join', { workspaceId: w, canvasId: canvas.id });
    sa.emit('canvas.awareness', { canvasId: canvas.id, update: new Uint8Array([1]) });
    await wait(150);
    expect(got).toBe(0);
    expect((await call(sd, 'canvas.join', { workspaceId: w, canvasId: canvas.id })).ok).toBe(false);
    expect((await d.req('GET', `/w/${w}/canvases/${canvas.id}`)).status).toBe(404);
  });

  it('guests only get cursors of people they share a conversation with', async () => {
    const { a, d, g, w, gen } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/canvases`, {
      title: 'Shared',
      shares: [
        { principalType: 'channel', principalId: gen.id, level: 'edit' },
        { principalType: 'workspace', principalId: w, level: 'edit' },
      ],
    });
    const sg = await sock(g.token, w);
    expect((await call(sg, 'canvas.join', { workspaceId: w, canvasId: canvas.id })).ok).toBe(true);
    const seen: number[] = [];
    sg.on('canvas.awareness', (p: any) => seen.push(new Uint8Array(p.update)[0]));
    const sd = await sock(d.token, w);
    const sa = await sock(a.token, w);
    await call(sd, 'canvas.join', { workspaceId: w, canvasId: canvas.id });
    await call(sa, 'canvas.join', { workspaceId: w, canvasId: canvas.id });
    sd.emit('canvas.awareness', { canvasId: canvas.id, update: new Uint8Array([7]) }); // d shares nothing with g
    sa.emit('canvas.awareness', { canvasId: canvas.id, update: new Uint8Array([9]) }); // a is in #general with g
    await wait(300);
    expect(seen).toEqual([9]);
  });

  it('guests only put people they may see in list cells, and list CSVs don’t name the others', async () => {
    const { a, d, g, w, gen } = await team();
    const { list } = await a.ok('POST', `/w/${w}/lists`, { title: 'Tasks', shares: [{ principalType: 'user', principalId: g.userId, level: 'edit' }] });
    expect((await g.req('POST', `/w/${w}/lists/${list.id}/items`, { values: { name: 'x', owner: d.userId } })).status).toBe(400);
    expect((await g.req('POST', `/w/${w}/lists/${list.id}/items`, { values: { name: 'y', owner: a.userId } })).status).toBe(200);
    // CSV for a guest doesn't name people they can't see.
    await a.ok('POST', `/w/${w}/lists/${list.id}/items`, { values: { name: 'z', owner: d.userId } });
    const csv = String((await g.req('GET', `/w/${w}/lists/${list.id}/csv`)).body);
    expect(csv).not.toContain('Dee');
    expect(csv).toContain('Someone');
    expect(csv).toContain('Ada');
    // Guests can't create canvases or lists at all (collab), so they never pick share targets.
    expect((await g.req('POST', `/w/${w}/canvases`, { title: 'Mine', shares: [{ principalType: 'channel', principalId: gen.id, level: 'view' }] })).status).toBe(403);
  });
});

// =================================================================== harden: deleted, archived, storage
describe('collab × harden: deleted messages/users, archived channels, storage GC', () => {
  it('a deleted poll message keeps no poll; deleted voters show as Deleted user; archived channels reject votes', async () => {
    const { a, b, w, gen } = await team();
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Lunch?', options: ['Pizza', 'Sushi'] });
    const [p] = message.poll.options.map((o: any) => o.id);
    await b.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [p] });
    await a.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [p] });
    await q(`DELETE FROM users WHERE id=$1`, [b.userId]);
    let poll = (await a.ok('GET', `/w/${w}/messages/${message.id}/poll`)).poll;
    expect(poll.options[0].count).toBe(2);
    expect(poll.options[0].voterIds).toEqual(expect.arrayContaining([DELETED_USER_ID, a.userId]));

    // With a reply, deleting the poll leaves a placeholder without the poll.
    await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'reply', parentId: message.id });
    await a.ok('DELETE', `/w/${w}/messages/${message.id}`);
    expect((await a.req('GET', `/w/${w}/messages/${message.id}/poll`)).status).toBe(404);
    expect((await a.req('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [p] })).status).toBe(404);
    const hist = (await a.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages;
    const ph = hist.find((m: any) => m.id === message.id);
    expect(ph.deleted).toBe(true);
    expect(ph.poll).toBeUndefined();

    // Archived channel: votes are refused, canvas is read-only.
    const ch = (await a.ok('POST', `/w/${w}/channels`, { name: `arch${n}`, kind: 'public' })).channel;
    const pm = (await a.ok('POST', `/w/${w}/channels/${ch.id}/polls`, { question: 'Q?', options: ['A', 'B'] })).message;
    const { canvas } = await a.ok('POST', `/w/${w}/channels/${ch.id}/canvas`);
    await a.ok('POST', `/w/${w}/channels/${ch.id}/archive`);
    expect((await a.req('PUT', `/w/${w}/messages/${pm.id}/poll/votes`, { optionIds: [pm.poll.options[0].id] })).status).toBe(403);
    expect((await a.ok('GET', `/w/${w}/canvases/${canvas.id}`)).canvas.level).toBe('view');
    expect((await a.req('POST', `/w/${w}/channels/${ch.id}/bookmarks`, { kind: 'link', title: 'x', url: 'https://example.com' })).status).toBe(403);
  });

  it('person cells and creators of deleted accounts become Deleted user', async () => {
    const { a, b, w } = await team();
    const { list } = await a.ok('POST', `/w/${w}/lists`, { title: 'L', shares: [{ principalType: 'workspace', principalId: w, level: 'edit' }] });
    const { item } = await b.ok('POST', `/w/${w}/lists/${list.id}/items`, { values: { name: 'by bob', owner: b.userId } });
    await b.ok('POST', `/w/${w}/lists/${list.id}/items/${item.id}/comments`, { body: 'hi' });
    await q(`DELETE FROM users WHERE id=$1`, [b.userId]);
    const got = (await a.ok('GET', `/w/${w}/lists/${list.id}`)).items[0];
    expect(got.values.owner).toBe(DELETED_USER_ID);
    expect(got.createdBy).toBe(DELETED_USER_ID);
    expect((await a.ok('GET', `/w/${w}/lists/${list.id}/items/${item.id}/comments`)).comments[0].userId).toBe(DELETED_USER_ID);
    expect(String((await a.req('GET', `/w/${w}/lists/${list.id}/csv`)).body)).toContain('Deleted user');
  });

  it('canvas images survive the unattached-upload sweep and are GC’d with their canvas', async () => {
    const { a, w } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/canvases`, { title: 'Pics' });
    const att = await one(
      `INSERT INTO attachments (workspace_id, uploader_id, filename, mime_type, size, storage_key, created_at)
       VALUES ($1,$2,'a.png','image/png',1,$3, now() - interval '3 days') RETURNING id`,
      [w, a.userId, `${w}/canvas-img-${n}`],
    );
    await a.ok('POST', `/w/${w}/canvases/${canvas.id}/files`, { attachmentId: att.id });
    await sweepUnattachedUploads();
    expect(await one(`SELECT 1 AS x FROM attachments WHERE id=$1`, [att.id])).toEqual({ x: 1 });
    await a.ok('DELETE', `/w/${w}/canvases/${canvas.id}`);
    expect(await one(`SELECT 1 FROM attachments WHERE id=$1`, [att.id])).toBeFalsy();
    expect(await one(`SELECT reason FROM storage_gc WHERE storage_key=$1`, [`${w}/canvas-img-${n}`])).toEqual({ reason: 'attachment' });
  });
});

// =================================================================== dataio + apps
describe('collab × dataio / apps', () => {
  it('owner exports include canvases (Markdown + JSON) and lists (CSV + JSON); personal exports your own', async () => {
    const { a, b, w, gen } = await team();
    await a.ok('POST', `/w/${w}/channels/${gen.id}/canvas`);
    await b.ok('POST', `/w/${w}/canvases`, { title: 'Bob notes' });
    await a.ok('POST', `/w/${w}/lists`, { title: 'Roadmap' });
    const { job } = await a.ok('POST', `/w/${w}/dataio/exports`, {});
    await dataioIdle();
    const row = await one(`SELECT status, file_key FROM dataio_jobs WHERE id=$1`, [job.id]);
    expect(row.status).toBe('done');
    let z = await ZipReader.open(jobPath(row.file_key));
    let names = z.entries.map((e) => e.name);
    expect(names.some((x) => /^canvases\/Bob notes-.*\.md$/.test(x))).toBe(true);
    expect(names.filter((x) => x.startsWith('canvases/') && x.endsWith('.json')).length).toBe(2);
    expect(names.some((x) => /^lists\/Roadmap-.*\.csv$/.test(x))).toBe(true);
    await z.close();

    const pj = (await b.ok('POST', `/w/${w}/dataio/personal-export`)).job;
    await dataioIdle();
    const pr = await one(`SELECT file_key FROM dataio_jobs WHERE id=$1`, [pj.id]);
    z = await ZipReader.open(jobPath(pr.file_key));
    names = z.entries.map((e) => e.name);
    expect(names.some((x) => x.startsWith('canvases/Bob notes'))).toBe(true);
    expect(names.some((x) => x.startsWith('lists/'))).toBe(false);
    await z.close();
  });

  it('conversations.history returns poll messages with their fallback text and a poll summary', async () => {
    const { a, w, gen } = await team();
    await a.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Ship it?', options: ['Yes', 'No'] });
    const { token } = await a.ok('POST', `/w/${w}/tokens`, { name: 's', scopes: ['channels:history'], expiresInDays: 7 });
    const res = await app.inject({ method: 'POST', url: '/api/v1/conversations.history', payload: { channel: gen.id }, headers: { authorization: `Bearer ${token}` } });
    const m = res.json().messages.find((x: any) => x.poll);
    expect(m.text).toContain('Ship it?');
    expect(m.poll).toMatchObject({ question: 'Ship it?', closed: false });
    expect(m.poll.options.map((o: any) => o.text)).toEqual(['Yes', 'No']);
    expect(m.blocks).toBeNull();
  });
});

// =================================================================== mcp × harden / platform
describe('mcp × harden: tool results and token lifetime', () => {
  async function mcpCall(token: string, name: string, args: Record<string, unknown>) {
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    });
    let body: any = null;
    try {
      body = res.json();
    } catch {
      const line = res.body.split('\n').find((l) => l.startsWith('data:'));
      body = line ? JSON.parse(line.slice(5)) : null;
    }
    return { status: res.statusCode, body };
  }
  const scopes = ['channels:read', 'channels:history', 'search:read', 'users:read'];

  it('a guest’s MCP results never name people they can’t see; deleted authors are "Deleted user"', async () => {
    const { a, b, d, g, w, gen } = await team();
    await a.ok('PATCH', `/w/${w}`, { settings: { mcpAccess: 'everyone' } });
    await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `zebra ping <@${d.userId}>` });
    await b.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'zebra from bob' });
    await q(`DELETE FROM users WHERE id=$1`, [b.userId]);
    const tok = (await g.ok('POST', `/w/${w}/tokens`, { name: 'm', scopes, expiresInDays: 7 })).token;
    const r = await mcpCall(tok, 'search_messages', { query: 'zebra' });
    expect(r.status).toBe(200);
    const text = r.body.result.content[0].text as string;
    expect(text).not.toContain('Dee'); // d shares no conversation with the guest
    expect(text).toContain('Deleted user');
    expect(text).toContain('Ada');
  });

  it('personal/MCP tokens survive a workspace sign-out (API tokens), but stop for disabled accounts, removed members and suspended workspaces', async () => {
    const { a, b, w } = await team();
    const tok = (await b.ok('POST', `/w/${w}/tokens`, { name: 'm', scopes, expiresInDays: 7 })).token;
    expect((await mcpCall(tok, 'list_channels', {})).status).toBe(200);
    await a.ok('POST', `/w/${w}/members/${b.userId}/sessions/revoke`);
    expect((await mcpCall(tok, 'list_channels', {})).status).toBe(200);

    await q(`UPDATE users SET disabled_at=now() WHERE id=$1`, [b.userId]);
    expect((await mcpCall(tok, 'list_channels', {})).status).toBe(401);
    const api = await app.inject({ method: 'POST', url: '/api/v1/auth.test', headers: { authorization: `Bearer ${tok}` } });
    expect(api.statusCode).toBe(401);
    await q(`UPDATE users SET disabled_at=NULL WHERE id=$1`, [b.userId]);
    expect((await mcpCall(tok, 'list_channels', {})).status).toBe(200);

    await q(`UPDATE workspaces SET suspended_at=now() WHERE id=$1`, [w]);
    expect((await mcpCall(tok, 'list_channels', {})).status).toBeGreaterThanOrEqual(401);
    await q(`UPDATE workspaces SET suspended_at=NULL WHERE id=$1`, [w]);

    await q(`UPDATE workspace_members SET deactivated_at=now() WHERE workspace_id=$1 AND user_id=$2`, [w, b.userId]);
    expect((await mcpCall(tok, 'list_channels', {})).status).toBe(401);
  });
});

// =================================================================== workflows × collab / harden
describe('workflows × collab / harden', () => {
  const settleAll = async () => {
    for (let i = 0; i < 6; i++) {
      await settleTaps();
      await settleWorkflows();
    }
  };
  const build = async (c: Client, w: string, definition: any, name = 'Flow') => {
    const { workflow } = await c.ok('POST', `/w/${w}/workflows`, { name, definition });
    const p = await c.ok('POST', `/w/${w}/workflows/${workflow.id}/publish`);
    return { id: workflow.id as string, hook: (p.webhookUrl as string | null)?.replace(/^https?:\/\/[^/]+/, '') ?? '' };
  };
  const runsOf = async (c: Client, w: string, id: string) => (await c.ok('GET', `/w/${w}/workflows/${id}/runs`)).runs as any[];

  it('“Add a row to a List” adds a row as the publisher, with variables converted per column', async () => {
    const { a, b, w } = await team();
    const { list } = await a.ok('POST', `/w/${w}/lists`, { title: 'Launches' });
    const wf = await build(a, w, {
      trigger: { type: 'webhook', variables: [{ name: 'title', type: 'text', required: true }, { name: 'who', type: 'user' }] },
      steps: [{ id: 'row', type: 'add_list_row', listId: list.id, values: { name: '{{trigger.title}}', status: 'In progress', owner: '{{trigger.who}}', due: '2026-12-24' } }],
    });
    expect((await app.inject({ method: 'POST', url: wf.hook, payload: { title: 'Ship v2', who: b.userId } })).statusCode).toBe(202);
    await settleAll();
    const [run] = await runsOf(a, w, wf.id);
    expect(run.status, run.error).toBe('succeeded');
    const { items } = await a.ok('GET', `/w/${w}/lists/${list.id}`);
    expect(items).toHaveLength(1);
    expect(items[0].values).toEqual({ name: 'Ship v2', status: 'doing', owner: b.userId, due: '2026-12-24' });
    expect(items[0].createdBy).toBe(a.userId);

    // A publisher who can only view the list gets a clear failure.
    await a.ok('PUT', `/w/${w}/lists/${list.id}/shares`, { shares: [{ principalType: 'user', principalId: b.userId, level: 'view' }] });
    const wf2 = await build(b, w, { trigger: { type: 'webhook', variables: [] }, steps: [{ id: 'row', type: 'add_list_row', listId: list.id, values: { name: 'x' } }] });
    await app.inject({ method: 'POST', url: wf2.hook, payload: {} });
    await settleAll();
    const [r2] = await runsOf(b, w, wf2.id);
    expect(r2.status).toBe('failed');
    expect(r2.error).toMatch(/can only view that list/);
  });

  it('runs fail clearly when the publisher is gone, and respect archived channels; the Workflows bot is a reserved bot', async () => {
    const { a, b, w, gen } = await team();
    const arch = (await a.ok('POST', `/w/${w}/channels`, { name: `wfarch${n}`, kind: 'public' })).channel;
    await b.ok('POST', `/w/${w}/channels/${arch.id}/join`);
    const posting = await build(b, w, { trigger: { type: 'webhook', variables: [] }, steps: [{ id: 'p', type: 'send_message', channelId: gen.id, text: 'hi' }] });
    const toArch = await build(b, w, { trigger: { type: 'webhook', variables: [] }, steps: [{ id: 'p', type: 'send_message', channelId: arch.id, text: 'hi' }] });
    await app.inject({ method: 'POST', url: posting.hook, payload: {} });
    await settleAll();
    expect((await runsOf(b, w, posting.id))[0].status).toBe('succeeded');
    const bot = await one(`SELECT u.id, u.email, u.password_hash FROM apps a JOIN users u ON u.id=a.bot_user_id WHERE a.workspace_id=$1 AND a.system_kind='workflows'`, [w]);
    expect(isReservedEmail(bot.email)).toBe(true);
    expect(bot.password_hash).toBeNull();
    await expect(createSession(bot.id, 'password', { headers: {}, ip: '' } as any)).rejects.toThrow(/cannot sign in/);

    await a.ok('POST', `/w/${w}/channels/${arch.id}/archive`);
    await app.inject({ method: 'POST', url: toArch.hook, payload: {} });
    await settleAll();
    expect((await runsOf(b, w, toArch.id))[0].error).toMatch(/archived/);

    await q(`UPDATE workspace_members SET deactivated_at=now() WHERE workspace_id=$1 AND user_id=$2`, [w, b.userId]);
    await app.inject({ method: 'POST', url: posting.hook, payload: {} });
    await settleAll();
    const latest = (await q(`SELECT status, error FROM workflow_runs WHERE workflow_id=$1 ORDER BY created_at DESC LIMIT 1`, [posting.id]))[0];
    expect(latest.status).toBe('failed');
    expect(latest.error).toMatch(/no longer an active member/);
  });

  it('joining the workspace into a default channel fires “someone joins a channel” (welcome template)', async () => {
    const owner = await signup(app, `own${++n}@w5join.test`);
    const w = await workspaceWith(app, owner);
    const gen = (await owner.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
    const { workflow } = await owner.ok('POST', `/w/${w}/workflows`, { name: 'Welcome', templateId: 'welcome' });
    await owner.ok('PATCH', `/w/${w}/workflows/${workflow.id}`, { draft: { ...workflow.draft, trigger: { type: 'member_joined', channelId: gen.id } } });
    await owner.ok('POST', `/w/${w}/workflows/${workflow.id}/publish`);
    const newbie = await signup(app, `new${n}@w5join.test`);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await newbie.ok('POST', `/invites/${invite.token}/accept`);
    await settleAll();
    const bot = await one(`SELECT bot_user_id FROM apps WHERE workspace_id=$1 AND system_kind='workflows'`, [w]);
    const dm = await one(`SELECT id FROM channels WHERE workspace_id=$1 AND kind='dm' AND dm_key=$2`, [w, [newbie.userId, bot.bot_user_id].sort().join(',')]);
    expect(dm).toBeTruthy();
    const msgs = (await newbie.ok('GET', `/w/${w}/channels/${dm.id}/messages`)).messages;
    expect(msgs[0].body).toContain(`Welcome to <#${gen.id}>`);
  });
});
