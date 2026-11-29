import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import * as Y from 'yjs';
import { canvasToMarkdown, defaultListColumns, parsePollCommand, validateColumns, validateListValue, type ListColumn } from '@huddle/shared';
import { pool } from '../src/db';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { compactCanvas, flushCanvases } from '../src/lib/collab/ydoc';
import { setup, signup, workspaceWith, type Client } from './helpers';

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
async function until(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(20);
  }
}

function sock(token: string, wid: string) {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(url, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect_error', reject);
    s.on('connect', () => s.emit('workspace.subscribe', { workspaceId: wid }, (r: { ok: boolean }) => (r.ok ? resolve(s) : reject(new Error('subscribe failed')))));
  });
}

let n = 0;
/** Owner a, members b and c, guest g (in #general only), eve in another workspace; #secret is a's private channel with b. */
async function team() {
  const k = ++n;
  const a = await signup(app, `a${k}@collab.test`, 'Ada');
  const b = await signup(app, `b${k}@collab.test`, 'Bob');
  const c = await signup(app, `c${k}@collab.test`, 'Cy');
  const g = await signup(app, `g${k}@collab.test`, 'Gus');
  const eve = await signup(app, `eve${k}@collab.test`, 'Eve');
  const w = await workspaceWith(app, a, [b, c]);
  const we = await workspaceWith(app, eve);
  const { channels } = await a.ok('GET', `/w/${w}/channels`);
  const gen = channels.find((x: any) => x.name === 'general');
  const { invite } = await a.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] });
  await g.ok('POST', `/invites/${invite.token}/accept`);
  const { channel: secret } = await a.ok('POST', `/w/${w}/channels`, { name: `secret${k}`, kind: 'private', memberIds: [b.userId] });
  return { a, b, c, g, eve, w, we, gen, secret };
}

// ======================================================================== polls

describe('polls', () => {
  it('parses /poll arguments', () => {
    expect(parsePollCommand('"Lunch?" "Pizza" "Sushi"')).toEqual({ question: 'Lunch?', options: ['Pizza', 'Sushi'] });
    expect(parsePollCommand('“Lunch?” “Pizza” “Tacos”')).toEqual({ question: 'Lunch?', options: ['Pizza', 'Tacos'] });
    expect(parsePollCommand('Where to? Park, Beach')).toEqual({ question: 'Where to?', options: ['Park', 'Beach'] });
    expect('error' in parsePollCommand('"Only one" "A"')).toBe(true);
    expect('error' in parsePollCommand('"Dupes" "A" "a"')).toBe(true);
  });

  it('single choice moves the vote; multiple allows several; unvote clears', async () => {
    const { a, b, w, gen } = await team();
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Lunch?', options: ['Pizza', 'Sushi', 'Tacos'] });
    expect(message.poll.question).toBe('Lunch?');
    expect(message.body).toContain('Lunch?');
    const [p, s, tc] = message.poll.options.map((o: any) => o.id);
    let r = await b.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [p] });
    expect(r.poll.myVotes).toEqual([p]);
    r = await b.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [s] });
    expect(r.poll.options.find((o: any) => o.id === p).count).toBe(0);
    expect(r.poll.options.find((o: any) => o.id === s).voterIds).toEqual([b.userId]);
    expect((await b.req('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [p, s] })).status).toBe(400);
    r = await b.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [] });
    expect(r.poll.totalVotes).toBe(0);

    const multi = (await a.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Which days?', options: ['Mon', 'Tue', 'Wed'], multiple: true })).message;
    const ids = multi.poll.options.map((o: any) => o.id);
    r = await b.ok('PUT', `/w/${w}/messages/${multi.id}/poll/votes`, { optionIds: [ids[0], ids[2]] });
    expect(r.poll.totalVotes).toBe(2);
    expect(r.poll.voterCount).toBe(1);
    await a.ok('PUT', `/w/${w}/messages/${multi.id}/poll/votes`, { optionIds: [ids[0]] });
    const { poll } = await b.ok('GET', `/w/${w}/messages/${multi.id}/poll`);
    expect(poll.options[0].count).toBe(2);
    expect(poll.voterCount).toBe(2);
    // Options from another poll are rejected.
    expect((await b.req('PUT', `/w/${w}/messages/${multi.id}/poll/votes`, { optionIds: [tc] })).status).toBe(400);
  });

  it('anonymous polls never reveal voters, not even to the creator or in broadcasts', async () => {
    const { a, b, w, gen } = await team();
    const sa = await sock(a.token, w);
    const seen: any[] = [];
    sa.on('poll.updated', (p: any) => seen.push(p.poll));
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Honest feedback?', options: ['Good', 'Bad'], anonymous: true });
    const opt = message.poll.options[1].id;
    await b.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [opt] });
    await until(() => seen.length > 0);
    expect(seen[0].options[1].count).toBe(1);
    expect(seen[0].options[1].voterIds).toBeUndefined();
    expect(seen[0].myVotes).toBeUndefined();
    const { poll } = await a.ok('GET', `/w/${w}/messages/${message.id}/poll`);
    expect(poll.options.every((o: any) => o.voterIds === undefined)).toBe(true);
    expect(poll.myVotes).toEqual([]);
    const page = await a.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    const m = page.messages.find((x: any) => x.id === message.id);
    expect(JSON.stringify(m.poll)).not.toContain(b.userId);
    // The voter sees their own choice.
    expect((await b.ok('GET', `/w/${w}/messages/${message.id}/poll`)).poll.myVotes).toEqual([opt]);
  });

  it('closed polls reject votes; only the creator or an admin can close', async () => {
    const { a, b, c, w, gen } = await team();
    const { message } = await b.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Ship it?', options: ['Yes', 'No'] });
    const yes = message.poll.options[0].id;
    expect((await c.req('POST', `/w/${w}/messages/${message.id}/poll/close`, { closed: true })).status).toBe(403);
    await b.ok('POST', `/w/${w}/messages/${message.id}/poll/close`, { closed: true });
    const r = await c.req('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [yes] });
    expect(r.status).toBe(403);
    expect(r.body.message).toMatch(/closed/);
    // An admin can reopen.
    await a.ok('POST', `/w/${w}/messages/${message.id}/poll/close`, { closed: false });
    await c.ok('PUT', `/w/${w}/messages/${message.id}/poll/votes`, { optionIds: [yes] });
    // Past the closing time, voting stops by itself.
    const timed = (await a.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Quick?', options: ['A', 'B'], closesAt: new Date(Date.now() + 1500).toISOString() })).message;
    await c.ok('PUT', `/w/${w}/messages/${timed.id}/poll/votes`, { optionIds: [timed.poll.options[0].id] });
    await wait(1600);
    expect((await c.req('PUT', `/w/${w}/messages/${timed.id}/poll/votes`, { optionIds: [timed.poll.options[1].id] })).status).toBe(403);
    expect((await a.req('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'Past?', options: ['A', 'B'], closesAt: new Date(Date.now() - 1000).toISOString() })).status).toBe(400);
  });

  it('works via /poll, in threads and DMs; non-members and other workspaces cannot vote', async () => {
    const { a, b, c, eve, w, we, gen, secret } = await team();
    const r = await a.ok('POST', `/w/${w}/commands`, { channelId: gen.id, text: '/poll "Coffee?" "Yes" "No"' });
    expect(r.ok).toBe(true);
    const page = await a.ok('GET', `/w/${w}/channels/${gen.id}/messages`);
    expect(page.messages.some((m: any) => m.poll?.question === 'Coffee?')).toBe(true);
    const bad = await a.ok('POST', `/w/${w}/commands`, { channelId: gen.id, text: '/poll "Only one?" "A"' });
    expect(bad.ok).toBe(false);
    const root = (await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'thread root' })).message;
    const inThread = (await a.ok('POST', `/w/${w}/channels/${gen.id}/polls`, { question: 'In thread?', options: ['A', 'B'], parentId: root.id })).message;
    expect(inThread.parentId).toBe(root.id);
    const { channel: dm } = await a.ok('POST', `/w/${w}/dms`, { userIds: [b.userId] });
    const dmPoll = (await a.ok('POST', `/w/${w}/channels/${dm.id}/polls`, { question: 'DM?', options: ['A', 'B'] })).message;
    await b.ok('PUT', `/w/${w}/messages/${dmPoll.id}/poll/votes`, { optionIds: [dmPoll.poll.options[0].id] });
    expect((await c.req('GET', `/w/${w}/messages/${dmPoll.id}/poll`)).status).toBe(404);
    expect((await c.req('PUT', `/w/${w}/messages/${dmPoll.id}/poll/votes`, { optionIds: [dmPoll.poll.options[0].id] })).status).toBe(404);
    const priv = (await a.ok('POST', `/w/${w}/channels/${secret.id}/polls`, { question: 'Secret?', options: ['A', 'B'] })).message;
    expect((await c.req('PUT', `/w/${w}/messages/${priv.id}/poll/votes`, { optionIds: [priv.poll.options[0].id] })).status).toBe(404);
    expect((await eve.req('GET', `/w/${w}/messages/${priv.id}/poll`)).status).toBe(404);
    expect((await eve.req('GET', `/w/${we}/messages/${priv.id}/poll`)).status).toBe(404);
    expect((await c.req('POST', `/w/${w}/channels/${secret.id}/polls`, { question: 'x?', options: ['A', 'B'] })).status).toBe(404);
  });
});

// ======================================================================== canvases

function yClient(s: Socket, canvasId: string) {
  const doc = new Y.Doc();
  const errors: string[] = [];
  doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return;
    s.emit('canvas.update', { canvasId, update: u }, (r: any) => !r.ok && errors.push(r.error));
  });
  s.on('canvas.update', (p: any) => p.canvasId === canvasId && Y.applyUpdate(doc, new Uint8Array(p.update), 'remote'));
  const join = (wid: string) =>
    new Promise<any>((resolve) =>
      s.emit('canvas.join', { workspaceId: wid, canvasId, stateVector: Y.encodeStateVector(doc) }, (r: any) => {
        if (r.ok && r.update) Y.applyUpdate(doc, new Uint8Array(r.update), 'remote');
        resolve(r);
      }),
    );
  return { doc, errors, join, frag: doc.getXmlFragment('default') };
}

function para(text: string) {
  const p = new Y.XmlElement('paragraph');
  const t = new Y.XmlText();
  t.insert(0, text);
  p.insert(0, [t]);
  return p;
}

describe('canvases', () => {
  it('channel canvases follow channel visibility: private ones are invisible to non-members, guests and other workspaces', async () => {
    const { a, b, c, g, eve, w, we, gen, secret } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/channels/${secret.id}/canvas`);
    expect(canvas.level).toBe('edit');
    expect((await b.ok('GET', `/w/${w}/canvases/${canvas.id}`)).canvas.level).toBe('edit');
    for (const [who, wid] of [[c, w], [g, w], [eve, w], [eve, we]] as const) {
      expect((await who.req('GET', `/w/${wid}/canvases/${canvas.id}`)).status).toBe(404);
      expect((await who.req('GET', `/w/${wid}/collab/card/canvas/${canvas.id}`)).status).toBe(404);
    }
    expect((await c.req('GET', `/w/${w}/channels/${secret.id}/canvas`)).status).toBe(404);
    // Guests in #general can read its canvas but not edit it.
    const genCanvas = (await a.ok('POST', `/w/${w}/channels/${gen.id}/canvas`)).canvas;
    expect((await g.ok('GET', `/w/${w}/canvases/${genCanvas.id}`)).canvas.level).toBe('view');
    expect((await g.req('PATCH', `/w/${w}/canvases/${genCanvas.id}`, { title: 'x' })).status).toBe(403);
    expect((await g.req('POST', `/w/${w}/channels/${gen.id}/canvas`)).status).toBe(403);
    // Sockets get the same answer.
    const sc = await sock(c.token, w);
    const r = await new Promise<any>((res) => sc.emit('canvas.join', { workspaceId: w, canvasId: canvas.id }, res));
    expect(r.ok).toBe(false);
    const se = await sock(eve.token, we);
    expect((await new Promise<any>((res) => se.emit('canvas.join', { workspaceId: w, canvasId: canvas.id }, res))).ok).toBe(false);
  });

  it('standalone canvases: private by default, shared with people, channels or the workspace (never guests), view vs edit', async () => {
    const { a, b, c, g, eve, w, gen, secret } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/canvases`, { title: 'Plan' });
    expect((await b.req('GET', `/w/${w}/canvases/${canvas.id}`)).status).toBe(404);
    await a.ok('PUT', `/w/${w}/canvases/${canvas.id}/shares`, { shares: [{ principalType: 'user', principalId: b.userId, level: 'view' }] });
    expect((await b.ok('GET', `/w/${w}/canvases/${canvas.id}`)).canvas.level).toBe('view');
    expect((await b.req('PATCH', `/w/${w}/canvases/${canvas.id}`, { title: 'Mine' })).status).toBe(403);
    expect((await b.req('PUT', `/w/${w}/canvases/${canvas.id}/shares`, { shares: [] })).status).toBe(403);
    // Workspace-wide: members yes, guests no.
    await a.ok('PUT', `/w/${w}/canvases/${canvas.id}/shares`, { shares: [{ principalType: 'workspace', principalId: w, level: 'edit' }] });
    expect((await c.ok('GET', `/w/${w}/canvases/${canvas.id}`)).canvas.level).toBe('edit');
    expect((await g.req('GET', `/w/${w}/canvases/${canvas.id}`)).status).toBe(404);
    expect((await eve.req('GET', `/w/${w}/canvases/${canvas.id}`)).status).toBe(404);
    // Channel share: its members (guests read-only).
    await a.ok('PUT', `/w/${w}/canvases/${canvas.id}/shares`, { shares: [{ principalType: 'channel', principalId: gen.id, level: 'edit' }] });
    expect((await g.ok('GET', `/w/${w}/canvases/${canvas.id}`)).canvas.level).toBe('view');
    expect((await c.ok('GET', `/w/${w}/canvases/${canvas.id}`)).canvas.level).toBe('edit');
    // Can't share with a private channel you're not in, or people from another workspace.
    expect((await c.req('POST', `/w/${w}/canvases`, { title: 'x', shares: [{ principalType: 'channel', principalId: secret.id, level: 'view' }] })).status).toBe(400);
    expect((await a.req('PUT', `/w/${w}/canvases/${canvas.id}/shares`, { shares: [{ principalType: 'user', principalId: eve.userId, level: 'view' }] })).status).toBe(400);
    // share-channel: editors can share for viewing; only the owner can grant edit.
    const { canvas: c2 } = await a.ok('POST', `/w/${w}/canvases`, { title: 'Two', shares: [{ principalType: 'user', principalId: b.userId, level: 'edit' }] });
    expect((await b.req('POST', `/w/${w}/canvases/${c2.id}/share-channel`, { channelId: secret.id, level: 'edit' })).status).toBe(403);
    await b.ok('POST', `/w/${w}/canvases/${c2.id}/share-channel`, { channelId: secret.id, level: 'view' });
    // Guests can't create standalone canvases; search respects all of the above.
    expect((await g.req('POST', `/w/${w}/canvases`, { title: 'x' })).status).toBe(403);
    expect((await c.ok('GET', `/w/${w}/collab/search?q=Two`)).hits.some((h: any) => h.id === c2.id)).toBe(false);
    expect((await b.ok('GET', `/w/${w}/collab/search?q=Two`)).hits.some((h: any) => h.id === c2.id)).toBe(true);
    // Delete: owner only.
    expect((await b.req('DELETE', `/w/${w}/canvases/${c2.id}`)).status).toBe(403);
    await a.ok('DELETE', `/w/${w}/canvases/${c2.id}`);
    expect((await b.req('GET', `/w/${w}/canvases/${c2.id}`)).status).toBe(404);
  });

  it('two clients editing at once converge; state persists through compaction; viewers cannot push updates', async () => {
    const { a, b, c, w } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/canvases`, {
      title: 'Live',
      shares: [
        { principalType: 'user', principalId: b.userId, level: 'edit' },
        { principalType: 'user', principalId: c.userId, level: 'view' },
      ],
    });
    const [sa, sb, sc] = await Promise.all([sock(a.token, w), sock(b.token, w), sock(c.token, w)]);
    const A = yClient(sa, canvas.id);
    const B = yClient(sb, canvas.id);
    const C = yClient(sc, canvas.id);
    expect((await A.join(w)).canEdit).toBe(true);
    expect((await B.join(w)).canEdit).toBe(true);
    expect((await C.join(w)).canEdit).toBe(false);
    // Concurrent edits from both editors.
    A.frag.insert(0, [para('From Ada')]);
    B.frag.insert(0, [para('From Bob')]);
    await until(() => A.frag.length === 2 && B.frag.length === 2 && C.frag.length === 2);
    expect(A.frag.toString()).toBe(B.frag.toString());
    expect(C.frag.toString()).toBe(A.frag.toString());
    // Concurrent typing inside the same paragraph.
    ((A.frag.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'A:');
    ((B.frag.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'B:');
    await until(() => A.frag.toString() === B.frag.toString() && A.frag.toString().includes('A:') && A.frag.toString().includes('B:'));
    // A viewer's edit is refused and never reaches others.
    C.frag.insert(0, [para('viewer edit')]);
    await until(() => C.errors.length > 0);
    await wait(150);
    expect(A.frag.toString()).not.toContain('viewer edit');
    await flushCanvases();
    // A late joiner gets everything from the database.
    const sb2 = await sock(b.token, w);
    const B2 = yClient(sb2, canvas.id);
    await B2.join(w);
    expect(B2.frag.toString()).toBe(A.frag.toString());
    const { canvas: fresh } = await a.ok('GET', `/w/${w}/canvases/${canvas.id}`);
    expect(fresh.doc.content).toHaveLength(2);
    expect(JSON.stringify(fresh.doc)).toContain('From Ada');
    // Search sees the text; Markdown export has it.
    expect((await b.ok('GET', `/w/${w}/collab/search?q=Ada`)).hits.some((h: any) => h.id === canvas.id)).toBe(true);
    const md = await a.req('GET', `/w/${w}/canvases/${canvas.id}/markdown`);
    expect(md.status).toBe(200);
    expect(String(md.body)).toContain('# Live');
    expect(String(md.body)).toContain('From Ada');
  });

  it('snapshots versions and restores them for every open client', async () => {
    const { a, b, w } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/canvases`, { title: 'History', shares: [{ principalType: 'user', principalId: b.userId, level: 'edit' }] });
    const [sa, sb] = await Promise.all([sock(a.token, w), sock(b.token, w)]);
    const A = yClient(sa, canvas.id);
    const B = yClient(sb, canvas.id);
    await A.join(w);
    await B.join(w);
    A.frag.insert(0, [para('Version one')]);
    await until(() => B.frag.length === 1);
    await flushCanvases();
    await a.ok('POST', `/w/${w}/canvases/${canvas.id}/versions`);
    const { versions } = await a.ok('GET', `/w/${w}/canvases/${canvas.id}/versions`);
    expect(versions.length).toBeGreaterThanOrEqual(1);
    const v1 = versions.find((v: any) => v.reason === 'manual');
    B.frag.delete(0, 1);
    B.frag.insert(0, [para('Rewritten by Bob')]);
    await until(() => A.frag.toString().includes('Rewritten'));
    await flushCanvases();
    const { doc } = await a.ok('GET', `/w/${w}/canvases/${canvas.id}/versions/${v1.id}`);
    expect(JSON.stringify(doc)).toContain('Version one');
    const r = await b.ok('POST', `/w/${w}/canvases/${canvas.id}/versions/${v1.id}/restore`);
    expect(JSON.stringify(r.canvas.doc)).toContain('Version one');
    expect(JSON.stringify(r.canvas.doc)).not.toContain('Rewritten');
    await until(() => A.frag.toString().includes('Version one') && B.frag.toString().includes('Version one'));
    expect(A.frag.toString()).toBe(B.frag.toString());
    expect(A.frag.toString()).not.toContain('Rewritten');
    // The pre-restore text was kept as a version too.
    const after = (await a.ok('GET', `/w/${w}/canvases/${canvas.id}/versions`)).versions;
    expect(after.some((v: any) => v.reason === 'restore')).toBe(true);
  });

  it('checklists can be ticked without the editor (mobile) and Markdown renders blocks', async () => {
    const { a, b, w, gen } = await team();
    const { canvas } = await a.ok('POST', `/w/${w}/channels/${gen.id}/canvas`);
    const sa = await sock(a.token, w);
    const A = yClient(sa, canvas.id);
    await A.join(w);
    const list = new Y.XmlElement('taskList');
    const item = new Y.XmlElement('taskItem');
    item.setAttribute('checked', false as any);
    item.insert(0, [para('Write tests')]);
    list.insert(0, [item]);
    const h = new Y.XmlElement('heading');
    h.setAttribute('level', 2 as any);
    const ht = new Y.XmlText();
    ht.insert(0, 'Todo', { bold: {} });
    h.insert(0, [ht]);
    A.frag.insert(0, [h, list]);
    await wait(200);
    const r = await b.ok('POST', `/w/${w}/canvases/${canvas.id}/checklist`, { index: 0, checked: true });
    expect(r.item.attrs.checked).toBe(true);
    await until(() => (A.frag.get(1) as Y.XmlElement).get(0) instanceof Y.XmlElement && ((A.frag.get(1) as Y.XmlElement).get(0) as Y.XmlElement).getAttribute('checked') === (true as any));
    const md = canvasToMarkdown(r.doc, 'T');
    expect(md).toContain('## **Todo**');
    expect(md).toContain('- [x] Write tests');
    expect((await b.req('POST', `/w/${w}/canvases/${canvas.id}/checklist`, { index: 5, checked: true })).status).toBe(404);
    await compactCanvas(canvas.id);
  });
});

// ======================================================================== lists

describe('lists', () => {
  it('validates columns and values', () => {
    expect(validateColumns(defaultListColumns())).toBeNull();
    expect(validateColumns([])).toMatch(/at least one/);
    expect(validateColumns([{ id: 'n', name: 'N', type: 'number' }])).toMatch(/first column/);
    expect(validateColumns([{ id: 'a', name: 'A', type: 'text' }, { id: 'a', name: 'B', type: 'text' }])).toMatch(/unique/);
    expect(validateColumns([{ id: 'a', name: 'A', type: 'text' }, { id: 'b', name: 'B', type: 'weird' as any }])).toMatch(/Unknown column type/);
    expect(validateColumns([{ id: 'a', name: 'A', type: 'text' }, { id: 's', name: 'S', type: 'select', options: [{ id: 'x', label: 'X', color: 'neon' }] }])).toMatch(/colour/);
    const sel: ListColumn = { id: 's', name: 'Status', type: 'select', options: [{ id: 'x', label: 'X', color: 'blue' }] };
    expect(validateListValue(sel, 'x')).toEqual({ ok: true, value: 'x' });
    expect(validateListValue(sel, 'nope').ok).toBe(false);
    expect(validateListValue({ id: 'd', name: 'Due', type: 'date' }, '2026-02-30').ok).toBe(false);
    expect(validateListValue({ id: 'd', name: 'Due', type: 'date' }, '2026-02-28').ok).toBe(true);
    expect(validateListValue({ id: 'n', name: 'N', type: 'number' }, '12.5')).toEqual({ ok: true, value: 12.5 });
    expect(validateListValue({ id: 'n', name: 'N', type: 'number' }, 'abc').ok).toBe(false);
    expect(validateListValue({ id: 'c', name: 'C', type: 'checkbox' }, 'yes').ok).toBe(false);
    expect(validateListValue({ id: 'p', name: 'P', type: 'person' }, 'bob').ok).toBe(false);
    expect(validateListValue({ id: 't', name: 'T', type: 'text' }, null)).toEqual({ ok: true, value: null });
  });

  it('rows, column changes, comments, CSV, permissions and realtime', async () => {
    const { a, b, c, g, eve, w, gen } = await team();
    expect((await a.req('POST', `/w/${w}/lists`, { title: 'Bad', columns: [{ id: 'x', name: 'X', type: 'number' }] })).status).toBe(400);
    const { list } = await a.ok('POST', `/w/${w}/lists`, { title: 'Launch tracker', shares: [{ principalType: 'channel', principalId: gen.id, level: 'edit' }] });
    expect(list.columns.map((x: any) => x.id)).toEqual(['name', 'status', 'owner', 'due']);
    const sb = await sock(b.token, w);
    const events: any[] = [];
    sb.on('list.item', (p: any) => events.push(p));
    expect(await new Promise<any>((res) => sb.emit('list.join', { workspaceId: w, listId: list.id }, res))).toEqual({ ok: true });
    const { item } = await a.ok('POST', `/w/${w}/lists/${list.id}/items`, { values: { name: '=HYPERLINK("x")', status: 'doing', owner: b.userId, due: '2026-12-01' } });
    await until(() => events.length === 1);
    expect(events[0].item.id).toBe(item.id);
    expect((await a.req('POST', `/w/${w}/lists/${list.id}/items`, { values: { status: 'bogus' } })).status).toBe(400);
    expect((await a.req('POST', `/w/${w}/lists/${list.id}/items`, { values: { owner: eve.userId } })).status).toBe(400);
    expect((await a.req('POST', `/w/${w}/lists/${list.id}/items`, { values: { nope: 1 } })).status).toBe(400);
    // b edits via the channel share; guest g can read but not edit; c (not in #general? everyone is) edits too.
    const upd = await b.ok('PATCH', `/w/${w}/lists/${list.id}/items/${item.id}`, { values: { status: 'done' } });
    expect(upd.item.values.status).toBe('done');
    expect((await g.ok('GET', `/w/${w}/lists/${list.id}`)).list.level).toBe('view');
    expect((await g.req('PATCH', `/w/${w}/lists/${list.id}/items/${item.id}`, { values: { status: 'todo' } })).status).toBe(403);
    expect((await eve.req('GET', `/w/${w}/lists/${list.id}`)).status).toBe(404);
    // Comments (anyone who can open the list).
    await g.ok('POST', `/w/${w}/lists/${list.id}/items/${item.id}/comments`, { body: 'Looks good' });
    const { comments } = await c.ok('GET', `/w/${w}/lists/${list.id}/items/${item.id}/comments`);
    expect(comments[0].body).toBe('Looks good');
    expect((await a.ok('GET', `/w/${w}/lists/${list.id}`)).items[0].commentCount).toBe(1);
    // Removing a select option clears values that used it.
    const cols = list.columns.map((x: any) => (x.id === 'status' ? { ...x, options: x.options.filter((o: any) => o.id !== 'done') } : x));
    const r = await a.ok('PATCH', `/w/${w}/lists/${list.id}`, { columns: cols });
    expect(r.items[0].values.status).toBeUndefined();
    // CSV neutralises formulas and resolves people.
    const csv = await a.req('GET', `/w/${w}/lists/${list.id}/csv`);
    expect(String(csv.body).split('\r\n')[0]).toBe('Item,Status,Assignee,Due');
    expect(String(csv.body)).toContain(`"'=HYPERLINK(""x"")"`);
    expect(String(csv.body)).toContain('Bob');
    // Search finds rows for people who can see the list only.
    expect((await c.ok('GET', `/w/${w}/collab/search?q=HYPERLINK`)).hits.some((h: any) => h.kind === 'list_item')).toBe(true);
    expect((await eve.req('GET', `/w/${w}/collab/search?q=HYPERLINK`)).status).toBe(404);
    // Only the owner deletes.
    expect((await b.req('DELETE', `/w/${w}/lists/${list.id}`)).status).toBe(403);
    expect((await g.req('POST', `/w/${w}/lists`, { title: 'Guest list' })).status).toBe(403);
    await a.ok('DELETE', `/w/${w}/lists/${list.id}`);
    expect((await b.req('GET', `/w/${w}/lists/${list.id}`)).status).toBe(404);
  });
});

// ======================================================================== bookmarks

describe('channel bookmarks', () => {
  it('members add, edit and reorder; guests read only; managers-only setting; safe links only', async () => {
    const { a, b, c, g, eve, w, gen, secret } = await team();
    const sb = await sock(b.token, w);
    const live: any[] = [];
    sb.on('bookmarks.updated', (p: any) => live.push(p));
    let st = await b.ok('POST', `/w/${w}/channels/${gen.id}/bookmarks`, { kind: 'link', url: 'https://example.com/docs', title: 'Docs', emoji: '📘' });
    expect(st.bookmarks).toHaveLength(1);
    await until(() => live.length === 1);
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://x']) {
      expect((await b.req('POST', `/w/${w}/channels/${gen.id}/bookmarks`, { kind: 'link', url: bad })).status).toBe(400);
    }
    st = await c.ok('POST', `/w/${w}/channels/${gen.id}/bookmarks`, { kind: 'link', url: 'https://www.figma.com/file/x' });
    expect(st.bookmarks[1].title).toBe('figma.com');
    st = await c.ok('PUT', `/w/${w}/channels/${gen.id}/bookmarks/order`, { ids: [st.bookmarks[1].id, st.bookmarks[0].id] });
    expect(st.bookmarks[0].title).toBe('figma.com');
    // Folders.
    const folder = (await a.ok('POST', `/w/${w}/channels/${gen.id}/bookmarks`, { kind: 'folder', title: 'Specs' })).bookmark;
    st = await a.ok('PATCH', `/w/${w}/channels/${gen.id}/bookmarks/${st.bookmarks[0].id}`, { parentId: folder.id });
    expect(st.bookmarks.find((x: any) => x.title === 'figma.com').parentId).toBe(folder.id);
    // Guests see but can't change.
    const gs = await g.ok('GET', `/w/${w}/channels/${gen.id}/bookmarks`);
    expect(gs.bookmarks).toHaveLength(3);
    expect(gs.canEdit).toBe(false);
    expect((await g.req('POST', `/w/${w}/channels/${gen.id}/bookmarks`, { kind: 'link', url: 'https://x.test' })).status).toBe(403);
    // Managers-only.
    expect((await b.req('PUT', `/w/${w}/channels/${gen.id}/bookmarks/policy`, { policy: 'managers' })).status).toBe(403);
    await a.ok('PUT', `/w/${w}/channels/${gen.id}/bookmarks/policy`, { policy: 'managers' });
    expect((await b.req('POST', `/w/${w}/channels/${gen.id}/bookmarks`, { kind: 'link', url: 'https://x.test' })).status).toBe(403);
    expect((await b.ok('GET', `/w/${w}/channels/${gen.id}/bookmarks`)).canEdit).toBe(false);
    await a.ok('POST', `/w/${w}/channels/${gen.id}/bookmarks`, { kind: 'link', url: 'https://x.test' });
    // Private channels: non-members and other workspaces get 404.
    await a.ok('POST', `/w/${w}/channels/${secret.id}/bookmarks`, { kind: 'link', url: 'https://secret.test' });
    expect((await c.req('GET', `/w/${w}/channels/${secret.id}/bookmarks`)).status).toBe(404);
    expect((await eve.req('GET', `/w/${w}/channels/${secret.id}/bookmarks`)).status).toBe(404);
    // Canvases can be bookmarked only by people who can open them; deleting the canvas removes the bookmark.
    const { canvas } = await a.ok('POST', `/w/${w}/canvases`, { title: 'Roadmap' });
    expect((await b.req('POST', `/w/${w}/channels/${secret.id}/bookmarks`, { kind: 'canvas', refId: canvas.id })).status).toBe(404);
    st = await a.ok('POST', `/w/${w}/channels/${secret.id}/bookmarks`, { kind: 'canvas', refId: canvas.id });
    expect(st.bookmarks.find((x: any) => x.kind === 'canvas').title).toBe('Roadmap');
    await a.ok('DELETE', `/w/${w}/canvases/${canvas.id}`);
    expect((await a.ok('GET', `/w/${w}/channels/${secret.id}/bookmarks`)).bookmarks.some((x: any) => x.kind === 'canvas')).toBe(false);
  });
});
