import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { huddleToSlack, slackToHuddle, senderAllowed, normalizeDomains, csvRow, canManageFeeds } from '@huddle/shared';
import { pool } from '../src/db';
import { resetRateLimits } from '../src/lib/ratelimit';
import { ZipReader, ZipWriter, ZipError } from '../src/lib/dataio/zip';
import { openSlackExport } from '../src/lib/dataio/slackImport';
import { dataioIdle } from '../src/lib/dataio/runner';
import { pollDueFeeds, parseFeed } from '../src/lib/dataio/feeds';
import { parseMime } from '../src/lib/dataio/email';
import { htmlToText } from '../src/lib/dataio/text';
import { unfurlsSettled } from '../src/lib/unfurl';
import { Client, mailbox, setup, signup, workspaceWith } from './helpers';

process.env.UNFURL_DISABLED = '1';
process.env.INBOUND_EMAIL_DOMAIN = 'in.huddle.test';
process.env.INBOUND_EMAIL_SECRET = 'test-inbound-secret-0123456789';

// ---------------------------------------------------------------- helpers

let dir: string;
async function zipOf(files: Record<string, unknown>, name = 'export.zip') {
  const p = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2)}-${name}`);
  const w = await ZipWriter.create(p);
  for (const [k, v] of Object.entries(files)) await w.addBuffer(k, Buffer.isBuffer(v) ? v : typeof v === 'string' ? v : JSON.stringify(v));
  await w.finish();
  return p;
}

/** A raw ZIP with hand-made headers, for archives our writer refuses to produce. */
function rawZip(entries: { name: string; data: Buffer; declaredSize?: number; method?: 0 | 8 }[]) {
  const locals: Buffer[] = [];
  const cds: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const body = method === 8 ? zlib.deflateRawSync(e.data) : e.data;
    const name = Buffer.from(e.name);
    const crc = zlib.crc32(e.data);
    const size = e.declaredSize ?? e.data.length;
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(method, 8);
    l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(body.length, 18);
    l.writeUInt32LE(size, 22);
    l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(off, 42);
    locals.push(l, name, body);
    cds.push(c, name);
    off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(cds);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

async function upload(c: Client, wid: string, file: string, filename = 'slack-export.zip') {
  const data = await readFile(file);
  const boundary = '----dataio' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/zip\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: 'POST',
    url: `/api/w/${wid}/dataio/imports`,
    payload: body,
    headers: { authorization: `Bearer ${c.token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
  });
  return { status: res.statusCode, body: res.json() };
}

async function importZip(c: Client, wid: string, file: string, opts = { downloadFiles: false, includeDirectMessages: true }) {
  const up = await upload(c, wid, file);
  expect(up.status).toBe(200);
  await dataioIdle();
  const { job } = await c.ok('GET', `/w/${wid}/dataio/jobs/${up.body.job.id}`);
  expect(job.status).toBe('ready');
  await c.ok('POST', `/w/${wid}/dataio/imports/${job.id}/start`, opts);
  await dataioIdle();
  return (await c.ok('GET', `/w/${wid}/dataio/jobs/${job.id}`)).job;
}

async function download(c: Client, wid: string, jobId: string) {
  const { url } = await c.ok('POST', `/w/${wid}/dataio/jobs/${jobId}/download`);
  const res = await app.inject({ method: 'GET', url: url.replace(/^https?:\/\/[^/]+/, '') });
  expect(res.statusCode).toBe(200);
  const p = path.join(dir, `dl-${jobId}.zip`);
  await writeFile(p, res.rawPayload);
  return ZipReader.open(p);
}

// ---------------------------------------------------------------- the synthetic Slack export

const T = (sec: number, us = 0) => `${sec}.${String(us).padStart(6, '0')}`;
const D1 = 1672570800; // 2023-01-01 11:00 UTC
const D2 = 1672657200; // 2023-01-02 11:00 UTC

function slackExport(fileUrl: string) {
  return {
    'users.json': [
      { id: 'U1', team_id: 'T1', name: 'ada', real_name: 'Ada Lovelace', profile: { email: 'ada@acme.test', real_name: 'Ada Lovelace' } },
      { id: 'U2', team_id: 'T1', name: 'bob', profile: { email: 'BOB@acme.test', real_name: 'Bob Builder' } },
      { id: 'U3', team_id: 'T1', name: 'grace', profile: { email: 'grace@acme.test', real_name: 'Grace Hopper' } },
      { id: 'U4', team_id: 'T1', name: 'gone', deleted: true, profile: { real_name: 'Former Person' } },
      { id: 'UB', team_id: 'T1', name: 'helper', is_bot: true, profile: { real_name: 'Helper App' } },
    ],
    'channels.json': [
      { id: 'C1', name: 'general', created: D1 - 1000, creator: 'U1', is_general: true, members: ['U1', 'U2', 'U3'], topic: { value: 'Company-wide' }, purpose: { value: 'Everything' } },
      { id: 'C2', name: 'engineering', created: D1 - 900, creator: 'U2', members: ['U1', 'U2'], topic: { value: 'Ship it <#C1|general>' }, purpose: { value: 'Builds &amp; deploys' } },
      { id: 'C3', name: 'old-stuff', created: D1 - 800, creator: 'U1', is_archived: true, members: ['U1'] },
    ],
    'groups.json': [{ id: 'G1', name: 'secret-plans', created: D1 - 700, creator: 'U1', members: ['U1', 'U3'] }],
    'dms.json': [{ id: 'D1', created: D1 - 600, members: ['U1', 'U2'] }],
    'mpims.json': [],
    'general/2023-01-01.json': [
      { type: 'message', subtype: 'channel_join', user: 'U3', text: '<@U3> has joined the channel', ts: T(D1, 50) },
      {
        type: 'message', user: 'U1', ts: T(D1, 100),
        text: 'Hello <@U2>! See <#C2|engineering> and <https://example.com|our site> *bold* _it_ ~st~ `code` &lt;tag&gt; &amp; <!here>',
        reactions: [{ name: 'thumbsup', users: ['U2', 'U3'], count: 2 }, { name: 'partyparrot', users: ['U1'], count: 1 }],
        pinned_to: ['C1'],
      },
      { type: 'message', user: 'U2', text: 'Thread start', ts: T(D1, 200), thread_ts: T(D1, 200), reply_count: 2 },
      { type: 'message', user: 'U3', text: 'reply one', ts: T(D1, 300), thread_ts: T(D1, 200), edited: { user: 'U3', ts: T(D1 + 60) } },
      { type: 'message', subtype: 'bot_message', bot_id: 'B9', username: 'Deploybot', text: 'Deployed v1', ts: T(D1, 400) },
      { type: 'message', user: 'U1', text: 'the report', ts: T(D1, 500), files: [{ id: 'F1', name: 'report.txt', title: 'report.txt', mimetype: 'text/plain', permalink: 'https://acme.slack.com/files/U1/F1/report.txt', url_private: fileUrl }] },
      { type: 'message', user: 'UB', text: '', attachments: [{ fallback: 'Build passed' }], ts: T(D1, 600) },
    ],
    'general/2023-01-02.json': [
      { type: 'message', subtype: 'thread_broadcast', user: 'U2', text: 'broadcast reply', ts: T(D2, 100), thread_ts: T(D1, 200) },
      { type: 'message', user: 'U99', user_profile: { real_name: 'External Person' }, text: 'hi from outside', ts: T(D2, 200) },
    ],
    'engineering/2023-01-01.json': [{ type: 'message', user: 'U2', text: 'eng message by <@U3>', ts: T(D1, 700) }],
    'secret-plans/2023-01-01.json': [{ type: 'message', user: 'U3', text: 'top secret', ts: T(D1, 800) }],
    'D1/2023-01-01.json': [{ type: 'message', user: 'U1', text: 'hi dm', ts: T(D1, 900) }],
    'stray-folder/2023-01-01.json': [{ type: 'message', user: 'U1', text: 'nobody', ts: T(D1, 999) }],
  };
}

// ---------------------------------------------------------------- servers

let app: FastifyInstance;
let files: Server;
let filesUrl = '';
let feed: Server;
let feedBase = '';
let feedItems: { guid: string; title: string; date: string }[] = [];
let feedHits: { inm?: string }[] = [];

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'dataio-'));
  files = createServer((req, res) => {
    if (req.url === '/F1') res.writeHead(200, { 'content-type': 'text/plain' }).end('report body');
    else res.writeHead(404).end();
  });
  feed = createServer((req, res) => {
    const etag = `"v${feedItems.length}"`;
    feedHits.push({ inm: req.headers['if-none-match'] as string | undefined });
    if (req.url === '/atom') {
      res.writeHead(200, { 'content-type': 'application/atom+xml' });
      res.end(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom &amp; Co</title>
        <entry><id>urn:a1</id><title type="html">First &lt;b&gt;post&lt;/b&gt;</title><link rel="alternate" href="https://blog.example.com/a1"/><updated>2024-01-01T00:00:00Z</updated><summary>Hi</summary></entry></feed>`);
      return;
    }
    if (req.url === '/notfeed') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>nope</body></html>');
    if (req.headers['if-none-match'] === etag) return void res.writeHead(304).end();
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', etag });
    res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Example News</title><link>https://news.example.com</link>
      ${feedItems
        .map((i) => `<item><title><![CDATA[${i.title}]]></title><link>https://news.example.com/${i.guid}</link><guid>${i.guid}</guid><pubDate>${i.date}</pubDate><description>&lt;p&gt;Summary of ${i.guid} &lt;script&gt;alert(1)&lt;/script&gt;&lt;/p&gt;</description></item>`)
        .join('')}
      </channel></rss>`);
  });
  await new Promise<void>((r) => files.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => feed.listen(0, '127.0.0.1', r));
  filesUrl = `http://localhost:${(files.address() as AddressInfo).port}/F1`;
  feedBase = `http://localhost:${(feed.address() as AddressInfo).port}`;
  // Test-only: the local fixture servers are reachable by host name "localhost" (never 127.0.0.1).
  process.env.UNFURL_TEST_ALLOW_HOSTS = 'localhost';
  process.env.DATAIO_DIR = path.join(dir, 'store');
  app = await setup();
});

afterAll(async () => {
  await dataioIdle();
  await unfurlsSettled();
  await app.close();
  await pool.end();
  await new Promise((r) => files.close(r));
  await new Promise((r) => feed.close(r));
});

beforeEach(() => resetRateLimits());

// ---------------------------------------------------------------- pure helpers

describe('mrkdwn conversion', () => {
  const r = { user: (id: string) => ({ U1: 'u1-uuid', U2: 'u2-uuid' })[id], channel: (id: string) => ({ C1: 'c1-uuid' })[id] };
  it('converts Slack tokens and entities to Huddle markup', () => {
    expect(slackToHuddle('Hi <@U1> and <@U9|zed> in <#C1|general> / <#C9|other>', r)).toBe('Hi <@u1-uuid> and @zed in <#c1-uuid> / #other');
    expect(slackToHuddle('<https://x.com/a?b=1&amp;c=2|Docs> <https://y.com> <mailto:a@b.co|a@b.co>', r)).toBe('[Docs](https://x.com/a?b=1&c=2) https://y.com a@b.co');
    expect(slackToHuddle('<!here> <!channel> <!subteam^S1|@design> <!date^1|Jan 1>', r)).toBe('@here @channel @design Jan 1');
    expect(slackToHuddle('*b* _i_ ~s~ `c` &lt;b&gt; 1 &amp; 2', r)).toBe('*b* _i_ ~s~ `c` <b> 1 & 2');
    // A typed (escaped) token can't become a mention.
    expect(slackToHuddle('&lt;@u1-uuid&gt;', r)).toBe('<\u200b@u1-uuid>');
  });
  it('converts Huddle markup to Slack mrkdwn for exports', () => {
    const id = '11111111-1111-1111-1111-111111111111';
    expect(huddleToSlack(`Hi <@${id}> in <#${id}> see [Docs](https://x.com) 1 < 2 & @here`, { channelName: () => 'general' })).toBe(
      `Hi <@${id}> in <#${id}|general> see <https://x.com|Docs> 1 &lt; 2 &amp; <!here>`,
    );
  });
  it('helpers', () => {
    expect(senderAllowed('a@mail.acme.com', ['acme.com'])).toBe(true);
    expect(senderAllowed('a@evilacme.com', ['acme.com'])).toBe(false);
    expect(normalizeDomains(['@Acme.com', ' x.org '])).toEqual(['acme.com', 'x.org']);
    expect(normalizeDomains(['not a domain'])).toBeNull();
    expect(csvRow(['=cmd()', 'a,b', 'q"x'])).toBe(`'=cmd(),"a,b","q""x"\r\n`);
    expect(canManageFeeds('guest', { kind: 'public', isMember: true, isArchived: false, postingPolicy: 'everyone' })).toBe(false);
    expect(htmlToText('<p>Hi <b>there</b></p><script>alert(1)</script><a href="https://x.com">link</a>')).toBe('Hi there\nlink (https://x.com)');
  });
});

describe('zip safety', () => {
  it('refuses path traversal', async () => {
    for (const name of ['../evil.json', 'a/../../b.json', '/abs.json', 'C:/win.json', 'a\\b.json']) {
      const p = path.join(dir, 'trav.zip');
      await writeFile(p, rawZip([{ name: 'users.json', data: Buffer.from('[]') }, { name, data: Buffer.from('x') }]));
      await expect(ZipReader.open(p)).rejects.toMatchObject({ code: 'unsafe_path' });
    }
  });
  it('refuses zip bombs (absurd ratio, lying sizes, too many files, too big)', async () => {
    const zeros = Buffer.alloc(20 * 1024 * 1024);
    const p = path.join(dir, 'bomb.zip');
    await writeFile(p, rawZip([{ name: 'users.json', data: zeros }]));
    await expect(ZipReader.open(p)).rejects.toMatchObject({ code: 'zip_bomb' });

    // Declares 10 bytes but inflates to 200 KB: stopped while inflating.
    const p2 = path.join(dir, 'liar.zip');
    await writeFile(p2, rawZip([{ name: 'users.json', data: Buffer.alloc(200 * 1024, 32), declaredSize: 10 }]));
    const z = await ZipReader.open(p2);
    await expect(z.read(z.entries[0])).rejects.toBeInstanceOf(ZipError);
    await z.close();

    const p3 = path.join(dir, 'many.zip');
    await writeFile(p3, rawZip(Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.json`, data: Buffer.from('1') }))));
    await expect(ZipReader.open(p3, { maxEntries: 10, maxTotalBytes: 1e9, maxEntryBytes: 1e9, maxRatio: 1000 })).rejects.toMatchObject({ code: 'too_many_entries' });
    await expect(ZipReader.open(p3, { maxEntries: 100, maxTotalBytes: 5, maxEntryBytes: 1e9, maxRatio: 1000 })).rejects.toMatchObject({ code: 'too_large' });
  });
  it('round-trips our own archives and rejects non-zips', async () => {
    const p = await zipOf({ 'a.json': { x: 1 }, 'dir/b.txt': 'hello'.repeat(100) });
    const z = await ZipReader.open(p);
    expect(await z.json('a.json')).toEqual({ x: 1 });
    expect((await z.read(z.get('dir/b.txt')!)).toString()).toBe('hello'.repeat(100));
    await z.close();
    const bad = path.join(dir, 'bad.zip');
    await writeFile(bad, 'not a zip at all, sorry');
    await expect(ZipReader.open(bad)).rejects.toMatchObject({ code: 'not_zip' });
  });
  it('recognises a Slack export, also inside a top-level folder', async () => {
    const files = Object.fromEntries(Object.entries(slackExport('https://x.invalid/f')).map(([k, v]) => [`My Export/${k}`, v]));
    const x = await openSlackExport(await zipOf(files));
    expect(x.users).toHaveLength(5);
    expect(x.conversations.map((c) => c.id)).toEqual(['C1', 'C2', 'C3', 'G1', 'D1']);
    expect(x.days.get('general')).toHaveLength(2);
    await x.zip.close();
    await expect(openSlackExport(await zipOf({ 'readme.txt': 'hi' }))).rejects.toThrow(/Slack export/);
  });
});

// ---------------------------------------------------------------- import

describe('Slack import', () => {
  let ada: Client, bob: Client, carl: Client, wid: string, exportZip: string;
  beforeAll(async () => {
    ada = await signup(app, 'ada@acme.test', 'Ada');
    bob = await signup(app, 'bob@acme.test', 'Bob');
    carl = await signup(app, 'carl@acme.test', 'Carl');
    wid = await workspaceWith(app, ada, [bob, carl]);
    exportZip = await zipOf(slackExport(filesUrl));
  });

  it('only admins can import; other workspaces see nothing', async () => {
    expect((await upload(carl, wid, exportZip)).status).toBe(403);
    const outsider = await signup(app, 'out@else.test');
    const other = await workspaceWith(app, outsider);
    expect((await upload(outsider, wid, exportZip)).status).toBe(404);
    const up = await upload(ada, wid, exportZip);
    expect(up.status).toBe(200);
    await dataioIdle();
    // Cross-tenant: the job id doesn't resolve through another workspace, even for its admin.
    expect((await outsider.req('GET', `/w/${other}/dataio/jobs/${up.body.job.id}`)).status).toBe(404);
    expect((await outsider.req('POST', `/w/${other}/dataio/imports/${up.body.job.id}/start`, {})).status).toBe(404);
    expect((await carl.req('GET', `/w/${wid}/dataio/jobs/${up.body.job.id}`)).status).toBe(404);
    expect((await carl.ok('GET', `/w/${wid}/dataio/jobs`)).jobs).toHaveLength(0);
    // Clean up so the real import below starts fresh.
    await ada.ok('POST', `/w/${wid}/dataio/jobs/${up.body.job.id}/cancel`);
    await ada.ok('DELETE', `/w/${wid}/dataio/jobs/${up.body.job.id}`);
  });

  it('dry run: counts, matched and unmatched people, channel plan', async () => {
    const up = await upload(ada, wid, exportZip);
    await dataioIdle();
    const { job } = await ada.ok('GET', `/w/${wid}/dataio/jobs/${up.body.job.id}`);
    expect(job.status).toBe('ready');
    const p = job.preview;
    expect(p.teamId).toBe('T1');
    expect(p.hasDirectMessages).toBe(true);
    expect(p.users).toMatchObject({ total: 5, matched: 2, placeholders: 2, bots: 2 });
    expect(p.unmatched.map((u: any) => u.name).sort()).toEqual(['Former Person', 'Grace Hopper']);
    const plan = Object.fromEntries(p.channels.map((c: any) => [c.slackId, c.action]));
    expect(plan).toMatchObject({ C1: 'merge', C2: 'create', C3: 'create', G1: 'create', D1: 'create' });
    expect(p.totals).toMatchObject({ messages: 11, threads: 1, replies: 2, reactions: 3, files: 1, pins: 1 });
    expect(p.warnings.join(' ')).toMatch(/stray-folder/);
    await ada.ok('POST', `/w/${wid}/dataio/jobs/${job.id}/cancel`);
    await ada.ok('DELETE', `/w/${wid}/dataio/jobs/${job.id}`);
  });

  it('imports people, channels, messages, threads, edits, reactions, pins, bots, files and DMs', async () => {
    mailbox.length = 0;
    const job = await importZip(ada, wid, exportZip);
    expect(job.status).toBe('done');
    expect(job.report).toMatchObject({ channels: { created: 3, merged: 1, dms: 1 }, users: { matched: 2 }, reactions: 3, pins: 1 });
    expect(job.report.messages.imported).toBe(11);

    const ch = await pool.query(`SELECT * FROM channels WHERE workspace_id=$1`, [wid]);
    const byName = Object.fromEntries(ch.rows.map((r) => [r.name, r]));
    expect(byName.engineering).toMatchObject({ kind: 'public', topic: expect.stringMatching(/^Ship it <#[0-9a-f-]{36}>$/), description: 'Builds & deploys' });
    expect(byName['old-stuff'].is_archived).toBe(true);
    expect(byName['secret-plans'].kind).toBe('private');
    expect(new Date(byName.engineering.created_at).getTime()).toBe((D1 - 900) * 1000);

    const general = byName.general.id;
    const msgs = (await pool.query(`SELECT m.*, u.display_name, u.is_bot FROM messages m JOIN users u ON u.id=m.user_id WHERE m.channel_id=$1 ORDER BY m.created_at`, [general])).rows;
    const hello = msgs.find((m) => m.body.startsWith('Hello'));
    expect(hello.user_id).toBe(ada.userId);
    expect(hello.created_at).toBe(new Date(D1 * 1000).toISOString().replace('.000Z', '.000Z'));
    expect(hello.body).toBe(`Hello <@${bob.userId}>! See <#${byName.engineering.id}> and [our site](https://example.com) *bold* _it_ ~st~ \`code\` <tag> & @here`);
    expect(hello.mentions).toEqual([bob.userId]);
    const reacts = (await pool.query(`SELECT emoji, user_id FROM reactions WHERE message_id=$1`, [hello.id])).rows;
    expect(reacts.map((r) => r.emoji).sort()).toEqual([':partyparrot:', '👍', '👍']);
    expect((await pool.query(`SELECT 1 FROM pins WHERE message_id=$1`, [hello.id])).rowCount).toBe(1);

    const parent = msgs.find((m) => m.body === 'Thread start');
    expect(parent.reply_count).toBe(2);
    const replies = (await pool.query(`SELECT * FROM messages WHERE parent_id=$1 ORDER BY created_at`, [parent.id])).rows;
    expect(replies.map((r) => r.body)).toEqual(['reply one', 'broadcast reply']);
    expect(replies[0].edited_at).toBe(new Date((D1 + 60) * 1000).toISOString());
    expect(replies[1].also_in_channel).toBe(true);
    expect(replies[0].user_id).not.toBe(ada.userId); // Grace's placeholder

    const bot = msgs.find((m) => m.body === 'Deployed v1');
    expect(bot).toMatchObject({ display_name: 'Deploybot', is_bot: true });
    expect(msgs.find((m) => m.body === 'Build passed')).toMatchObject({ display_name: 'Helper App', is_bot: true });
    expect(msgs.find((m) => m.body === 'hi from outside')).toMatchObject({ display_name: 'External Person' });
    // Files stay links unless downloading is chosen.
    expect(msgs.find((m) => m.body.startsWith('the report')).body).toBe('the report\n📎 [report.txt](https://acme.slack.com/files/U1/F1/report.txt)');
    expect(msgs.some((m) => m.body.includes('joined'))).toBe(false);

    // Placeholders: deactivated members that can't sign in.
    const ph = await ada.ok('GET', `/w/${wid}/dataio/placeholders`);
    const grace = ph.placeholders.find((p: any) => p.name === 'Grace Hopper');
    expect(grace).toMatchObject({ email: 'grace@acme.test', isBot: false, claimedAt: null });
    const gm = await pool.query(`SELECT wm.deactivated_at, u.password_hash, u.email FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.user_id=$1`, [grace.userId]);
    expect(gm.rows[0].deactivated_at).not.toBeNull();
    expect(gm.rows[0].password_hash).toBeNull();
    expect(gm.rows[0].email).toMatch(/@imported\.huddle\.invalid$/);
    expect((await new Client(app).req('POST', '/auth/login', { email: gm.rows[0].email, password: '' })).status).toBeGreaterThanOrEqual(400);

    // Private channel: only its imported members; DM between Ada and Bob is the real DM.
    const sp = await pool.query(`SELECT user_id FROM channel_members WHERE channel_id=$1`, [byName['secret-plans'].id]);
    expect(sp.rows.map((r) => r.user_id).sort()).toEqual([ada.userId, grace.userId].sort());
    expect((await bob.req('GET', `/w/${wid}/channels/${byName['secret-plans'].id}/messages`)).status).toBe(404);
    const { channel: dm } = await ada.ok('POST', `/w/${wid}/dms`, { userIds: [bob.userId] });
    const dmMsgs = await bob.ok('GET', `/w/${wid}/channels/${dm.id}/messages`);
    expect(dmMsgs.messages.map((m: any) => m.body)).toContain('hi dm');

    const auditRows = await pool.query(`SELECT action FROM audit_log WHERE workspace_id=$1 AND action LIKE 'dataio.import%'`, [wid]);
    expect(auditRows.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['dataio.import.uploaded', 'dataio.import.started', 'dataio.import.completed']));
  });

  it('re-importing the same export adds nothing (idempotent)', async () => {
    const before = (await pool.query(`SELECT count(*)::int n FROM messages WHERE workspace_id=$1`, [wid])).rows[0].n;
    const chBefore = (await pool.query(`SELECT count(*)::int n FROM channels WHERE workspace_id=$1`, [wid])).rows[0].n;
    const up = await upload(ada, wid, exportZip);
    await dataioIdle();
    const { job: ready } = await ada.ok('GET', `/w/${wid}/dataio/jobs/${up.body.job.id}`);
    expect(ready.preview.users.alreadyImported).toBe(5);
    expect(ready.preview.channels.every((c: any) => c.action === 'existing')).toBe(true);
    await ada.ok('POST', `/w/${wid}/dataio/imports/${ready.id}/start`, { downloadFiles: false, includeDirectMessages: true });
    await dataioIdle();
    const { job } = await ada.ok('GET', `/w/${wid}/dataio/jobs/${ready.id}`);
    expect(job.report.messages).toMatchObject({ imported: 0, skipped: 11 });
    expect(job.report.reactions).toBe(0);
    expect((await pool.query(`SELECT count(*)::int n FROM messages WHERE workspace_id=$1`, [wid])).rows[0].n).toBe(before);
    expect((await pool.query(`SELECT count(*)::int n FROM channels WHERE workspace_id=$1`, [wid])).rows[0].n).toBe(chBefore);
    const parent = await pool.query(`SELECT reply_count FROM messages WHERE workspace_id=$1 AND body='Thread start'`, [wid]);
    expect(parent.rows[0].reply_count).toBe(2);
  });

  it('a placeholder is claimed when that email joins with a confirmed address', async () => {
    const grace = await signup(app, 'grace@acme.test', 'Grace');
    await pool.query(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [grace.userId]);
    const { invite } = await ada.ok('POST', `/w/${wid}/invites`, { role: 'member' });
    await grace.ok('POST', `/invites/${invite.token}/accept`);
    const mine = await pool.query(`SELECT body FROM messages WHERE workspace_id=$1 AND user_id=$2 ORDER BY created_at`, [wid, grace.userId]);
    expect(mine.rows.map((r) => r.body)).toEqual(['reply one', 'top secret']);
    const eng = await pool.query(`SELECT body, mentions FROM messages WHERE workspace_id=$1 AND body LIKE 'eng message%'`, [wid]);
    expect(eng.rows[0].body).toBe(`eng message by <@${grace.userId}>`);
    expect(eng.rows[0].mentions).toEqual([grace.userId]);
    const { placeholders } = await ada.ok('GET', `/w/${wid}/dataio/placeholders`);
    expect(placeholders.find((p: any) => p.name === 'Grace Hopper').claimedBy).toBe(grace.userId);
    // She's now in the private channel she was in on Slack.
    const sp = await pool.query(`SELECT c.id FROM channels c WHERE c.workspace_id=$1 AND c.name='secret-plans'`, [wid]);
    expect((await grace.ok('GET', `/w/${wid}/channels/${sp.rows[0].id}/messages`)).messages[0].body).toBe('top secret');
  });

  it('an unconfirmed sign-up with the same email claims nothing; admins can merge by hand', async () => {
    const w2owner = await signup(app, 'w2@acme.test');
    const w2 = await workspaceWith(app, w2owner);
    await importZip(w2owner, w2, exportZip);
    const fake = await signup(app, 'grace2@acme.test');
    await pool.query(`UPDATE dataio_placeholders SET email='grace2@acme.test' WHERE workspace_id=$1 AND name='Grace Hopper'`, [w2]);
    const { invite } = await w2owner.ok('POST', `/w/${w2}/invites`, { role: 'member' });
    await fake.ok('POST', `/invites/${invite.token}/accept`);
    const n = await pool.query(`SELECT count(*)::int n FROM messages WHERE workspace_id=$1 AND user_id=$2`, [w2, fake.userId]);
    expect(n.rows[0].n).toBe(0);
    const { placeholders } = await w2owner.ok('GET', `/w/${w2}/dataio/placeholders`);
    const g = placeholders.find((p: any) => p.name === 'Grace Hopper');
    // Members can't merge; placeholders from another workspace don't resolve.
    expect((await fake.req('POST', `/w/${w2}/dataio/placeholders/${g.userId}/claim`, { userId: fake.userId })).status).toBe(403);
    expect((await ada.req('POST', `/w/${wid}/dataio/placeholders/${g.userId}/claim`, { userId: ada.userId })).status).toBe(404);
    await w2owner.ok('POST', `/w/${w2}/dataio/placeholders/${g.userId}/claim`, { userId: fake.userId });
    const after = await pool.query(`SELECT count(*)::int n FROM messages WHERE workspace_id=$1 AND user_id=$2`, [w2, fake.userId]);
    expect(after.rows[0].n).toBe(2);
    // Cross-tenant: workspace 1 still has its own, separate copies.
    expect((await pool.query(`SELECT count(*)::int n FROM messages WHERE workspace_id=$1 AND body='top secret'`, [wid])).rows[0].n).toBe(1);
  });

  it('downloads files when an admin opts in and the URL is reachable', async () => {
    const o = await signup(app, 'files@acme.test');
    const w3 = await workspaceWith(app, o);
    const job = await importZip(o, w3, exportZip, { downloadFiles: true, includeDirectMessages: false });
    expect(job.report.files.downloaded).toBe(1);
    expect(job.report.channels.dms).toBe(0);
    const m = await pool.query(`SELECT m.body, a.filename, a.size FROM messages m JOIN attachments a ON a.message_id=m.id WHERE m.workspace_id=$1`, [w3]);
    expect(m.rows[0]).toMatchObject({ body: 'the report', filename: 'report.txt', size: 11 });
    expect((await pool.query(`SELECT count(*)::int n FROM channels WHERE workspace_id=$1 AND kind='dm'`, [w3])).rows[0].n).toBe(0);
  });

  it('fails cleanly on archives that are not Slack exports or are unsafe', async () => {
    const o = await signup(app, 'bad@acme.test');
    const w4 = await workspaceWith(app, o);
    const p = path.join(dir, 'evil.zip');
    await writeFile(p, rawZip([{ name: 'users.json', data: Buffer.from('[]') }, { name: '../../etc/passwd', data: Buffer.from('x') }]));
    const up = await upload(o, w4, p);
    await dataioIdle();
    const { job } = await o.ok('GET', `/w/${w4}/dataio/jobs/${up.body.job.id}`);
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/unsafe file name/);
  });

  // ---------------------------------------------------------------- exports

  describe('exports', () => {
    let admin: Client;
    beforeAll(async () => {
      admin = await signup(app, 'admin@acme.test', 'Admin');
      const { invite } = await ada.ok('POST', `/w/${wid}/invites`, { role: 'admin' });
      await admin.ok('POST', `/invites/${invite.token}/accept`);
    });

    it('members cannot export; admins cannot include DMs; owners can', async () => {
      expect((await carl.req('POST', `/w/${wid}/dataio/exports`, {})).status).toBe(403);
      expect((await admin.req('POST', `/w/${wid}/dataio/exports`, { includeDirectMessages: true })).status).toBe(403);
      mailbox.length = 0;
      const { job } = await ada.ok('POST', `/w/${wid}/dataio/exports`, { includeDirectMessages: true, includeCsv: true });
      await dataioIdle();
      const done = (await ada.ok('GET', `/w/${wid}/dataio/jobs/${job.id}`)).job;
      expect(done.status).toBe('done');
      expect(done.report.messages).toBeGreaterThanOrEqual(11);
      expect(done.expiresAt).toBeTruthy();
      expect(mailbox.some((m) => m.to === 'ada@acme.test' && /export of Acme is ready/.test(m.subject))).toBe(true);

      // The admin can see the job, but not download an export that includes DMs.
      expect((await admin.req('POST', `/w/${wid}/dataio/jobs/${job.id}/download`)).status).toBe(404);
      expect((await carl.req('POST', `/w/${wid}/dataio/jobs/${job.id}/download`)).status).toBe(404);
      const z = await download(ada, wid, job.id);
      const names = z.entries.map((e) => e.name);
      expect(names).toEqual(expect.arrayContaining(['users.json', 'channels.json', 'groups.json', 'dms.json', 'mpims.json', 'general/2023-01-01.json', 'secret-plans/2023-01-01.json', 'csv/general.csv']));
      const day: any[] = (await z.json('general/2023-01-01.json'))!;
      const hello = day.find((m) => m.text.startsWith('Hello'));
      expect(hello.ts).toBe(T(D1, 100));
      expect(hello.text).toMatch(/^Hello <@[0-9a-f-]{36}>! See <#[0-9a-f-]{36}\|engineering> and <https:\/\/example.com\|our site>/);
      expect(hello.reactions.map((r: any) => r.name).sort()).toEqual(['+1', 'partyparrot']);
      expect(hello.pinned_to).toHaveLength(1);
      const reply = day.find((m) => m.text === 'reply one');
      expect(reply.thread_ts).toBe(day.find((m) => m.text === 'Thread start').ts);
      const csv = (await z.read(z.get('csv/general.csv')!)).toString();
      expect(csv).toMatch(/timestamp,channel,author/);
      const users: any[] = (await z.json('users.json'))!;
      expect(users.find((u) => u.profile.email === 'ada@acme.test').is_owner).toBe(true);
      await z.close();

      // Signed links stop working when tampered with, and audit entries are written.
      expect((await app.inject({ method: 'GET', url: '/api/dataio/download?token=abc.def.ghi' })).statusCode).toBe(404);
      const acts = (await pool.query(`SELECT action FROM audit_log WHERE workspace_id=$1 AND action LIKE 'dataio.export%'`, [wid])).rows.map((r) => r.action);
      expect(acts).toEqual(expect.arrayContaining(['dataio.export.requested', 'dataio.export.completed', 'dataio.export.downloaded']));
    });

    it('owner export: channel selection, date range, no DMs; re-imports elsewhere (admins: owner-only, P0-15)', async () => {
      const eng = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1 AND name IN ('general','engineering')`, [wid])).rows.map((r) => r.id);
      // harden (P0-15): workspace exports are owner-only; admins can't start, list or download them.
      const denied = await admin.req('POST', `/w/${wid}/dataio/exports`, { channelIds: eng });
      expect(denied.status).toBe(403);
      const { job } = await ada.ok('POST', `/w/${wid}/dataio/exports`, { channelIds: eng, from: '2023-01-01', to: '2023-01-01', includeFiles: true });
      await dataioIdle();
      expect((await admin.ok('GET', `/w/${wid}/dataio/jobs?kind=workspace_export`)).jobs).toHaveLength(0);
      expect((await admin.req('GET', `/w/${wid}/dataio/jobs/${job.id}`)).status).toBe(404);
      expect((await admin.req('POST', `/w/${wid}/dataio/jobs/${job.id}/download`)).status).toBe(404);
      const z = await download(ada, wid, job.id);
      const names = z.entries.map((e) => e.name);
      expect(names).not.toContain('dms.json');
      expect(names.some((n) => n.startsWith('secret-plans/'))).toBe(false);
      expect(names).toContain('general/2023-01-01.json');
      expect(names).not.toContain('general/2023-01-02.json');
      await z.close();
      // DM channel ids can't be smuggled into an export that doesn't include DMs.
      const dm = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1 AND kind='dm' LIMIT 1`, [wid])).rows[0].id;
      expect((await ada.req('POST', `/w/${wid}/dataio/exports`, { channelIds: [dm] })).status).toBe(400);

      // The Slack-compatible layout imports into another workspace.
      const res = await app.inject({ method: 'GET', url: (await ada.ok('POST', `/w/${wid}/dataio/jobs/${job.id}/download`)).url.replace(/^https?:\/\/[^/]+/, '') });
      const p = path.join(dir, 'roundtrip.zip');
      await writeFile(p, res.rawPayload);
      const o = await signup(app, 'round@else.test');
      const w5 = await workspaceWith(app, o);
      const imported = await importZip(o, w5, p);
      expect(imported.status).toBe('done');
      const bodies = (await pool.query(`SELECT body FROM messages WHERE workspace_id=$1`, [w5])).rows.map((r) => r.body);
      expect(bodies).toContain('Thread start');
      expect(bodies.some((b) => b.startsWith('Hello <@'))).toBe(true);
    });

    it('personal export: own data only, only for yourself', async () => {
      const { job } = await bob.ok('POST', `/w/${wid}/dataio/personal-export`);
      await dataioIdle();
      expect((await ada.req('GET', `/w/${wid}/dataio/jobs/${job.id}`)).status).toBe(404);
      expect((await ada.req('POST', `/w/${wid}/dataio/jobs/${job.id}/download`)).status).toBe(404);
      const z = await download(bob, wid, job.id);
      const profile: any = await z.json('profile.json');
      expect(profile.account.email).toBe('bob@acme.test');
      const msgs: any[] = (await z.json('messages.json'))!;
      expect(msgs.map((m) => m.text).sort()).toEqual(['Thread start', 'broadcast reply', 'eng message by <@' + msgs.find((m) => m.text.startsWith('eng'))!.text.slice(17)].sort());
      expect(msgs.every((m) => m.conversation)).toBe(true);
      expect(z.get('messages.csv')).toBeTruthy();
      await z.close();
    });

    it('channel CSV: public channels for admins; private channels and DMs for owners', async () => {
      const g = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1 AND name='general'`, [wid])).rows[0].id;
      const dm = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1 AND kind='dm' LIMIT 1`, [wid])).rows[0].id;
      const priv = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1 AND kind='private' LIMIT 1`, [wid])).rows[0].id;
      expect((await carl.req('GET', `/w/${wid}/channels/${g}/export.csv`)).status).toBe(404);
      expect((await admin.req('GET', `/w/${wid}/channels/${dm}/export.csv`)).status).toBe(404);
      expect((await admin.req('GET', `/w/${wid}/channels/${priv}/export.csv`)).status).toBe(404);
      expect((await ada.req('GET', `/w/${wid}/channels/${priv}/export.csv`)).status).toBe(200);
      const r = await admin.req('GET', `/w/${wid}/channels/${g}/export.csv`);
      expect(r.status).toBe(200);
      expect(String(r.body)).toMatch(/Thread start/);
      expect(String(r.body)).toMatch(/Hello @Bob! See #engineering/);
      expect((await ada.req('GET', `/w/${wid}/channels/${dm}/export.csv`)).status).toBe(200);
    });
  });
});

// ---------------------------------------------------------------- inbound email

describe('email into channels', () => {
  let owner: Client, member: Client, wid: string, cid: string, address: string;
  const hook = (secret: string, payload: unknown, type = 'application/json') =>
    app.inject({ method: 'POST', url: `/api/inbound/email/${secret}`, payload: typeof payload === 'string' ? payload : JSON.stringify(payload), headers: { 'content-type': type } });
  const SECRET = 'test-inbound-secret-0123456789';

  beforeAll(async () => {
    owner = await signup(app, 'mailowner@acme.test');
    member = await signup(app, 'mailmember@acme.test');
    wid = await workspaceWith(app, owner, [member]);
    cid = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1 AND name='general'`, [wid])).rows[0].id;
  });

  it('is off until an admin enables it; only admins manage addresses', async () => {
    expect((await owner.req('PUT', `/w/${wid}/channels/${cid}/email`, {})).status).toBe(403);
    expect((await member.req('PATCH', `/w/${wid}`, { settings: { emailToChannels: true } })).status).toBe(403);
    await owner.ok('PATCH', `/w/${wid}`, { settings: { emailToChannels: true } });
    expect((await member.req('PUT', `/w/${wid}/channels/${cid}/email`, {})).status).toBe(403);
    const { email } = await owner.ok('PUT', `/w/${wid}/channels/${cid}/email`, { allowedDomains: ['partner.com'] });
    expect(email.address).toMatch(/^general\.[a-z0-9]{10}@in\.huddle\.test$/);
    address = email.address;
    // Members see that there is one, not the address.
    const { integrations } = await member.ok('GET', `/w/${wid}/channels/${cid}/integrations`);
    expect(integrations.email.address).toBeNull();
  });

  it('checks the shared secret', async () => {
    expect((await hook('wrong-secret-wrong-secret-xx', { to: address, from: 'a@partner.com', text: 'x' })).statusCode).toBe(404);
  });

  it('posts sanitized email from allowed senders as the Email bot', async () => {
    const r = await hook(SECRET, {
      from: 'Pat Partner <pat@mail.partner.com>',
      to: [address],
      subject: 'Quarterly <b>numbers</b>',
      text: '', html: '<p>Hi @channel</p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">click</a> <a href="https://partner.com/q3">report</a>',
      attachments: [
        { filename: 'q3.csv', contentType: 'text/csv', content: Buffer.from('a,b').toString('base64') },
        { filename: 'run.exe', contentType: 'application/octet-stream', content: Buffer.from('MZ').toString('base64') },
      ],
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().results[0].status).toBe('posted');
    const m = (await pool.query(`SELECT m.*, u.display_name FROM messages m JOIN users u ON u.id=m.user_id WHERE m.id=$1`, [r.json().results[0].messageId])).rows[0];
    expect(m.display_name).toBe('Email');
    expect(m.body).toMatch(/^📧 \*Quarterly <b>numbers<\/b>\*\nFrom Pat Partner \(pat@mail\.partner\.com\)/);
    expect(m.body).not.toMatch(/<script|onerror|javascript:/);
    expect(m.body).toContain('report (https://partner.com/q3)');
    expect(m.body).toContain('@\u200bchannel');
    expect(m.mentions).toEqual([]);
    expect(m.body).toMatch(/1 attachment was not added \(run\.exe\)/);
    const att = await pool.query(`SELECT filename FROM attachments WHERE message_id=$1`, [m.id]);
    expect(att.rows.map((a) => a.filename)).toEqual(['q3.csv']);
  });

  it('rejects senders outside the allow-list, disabled addresses and unknown addresses', async () => {
    const r = await hook(SECRET, { from: 'evil@spam.example', to: address, text: 'buy now' });
    expect(r.json().results[0]).toMatchObject({ status: 'rejected', reason: 'sender_not_allowed' });
    expect((await hook(SECRET, { from: 'a@partner.com', to: 'general.zzzzzzzzzz@in.huddle.test', text: 'x' })).json().results[0].reason).toBe('unknown_address');
    await owner.ok('PUT', `/w/${wid}/channels/${cid}/email`, { enabled: false });
    expect((await hook(SECRET, { from: 'a@partner.com', to: address, text: 'x' })).json().results[0].reason).toBe('disabled');
    await owner.ok('PUT', `/w/${wid}/channels/${cid}/email`, { enabled: true, allowedDomains: [] });
  });

  it('accepts raw MIME and Brevo inbound parsing payloads', async () => {
    const mime = [
      'From: =?utf-8?B?SsO8cmdlbg==?= <j@x.org>',
      `To: ${address}`,
      'Subject: =?utf-8?Q?Gr=C3=BC=C3=9Fe?=',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: multipart/alternative; boundary="b2"',
      '',
      '--b2',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Hallo Welt =E2=9C=93',
      '--b2',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hallo</p>',
      '--b2--',
      '--b1',
      'Content-Type: text/plain; name="notes.txt"',
      'Content-Disposition: attachment; filename="notes.txt"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('some notes').toString('base64'),
      '--b1--',
      '',
    ].join('\r\n');
    const parsed = parseMime(Buffer.from(mime));
    expect(parsed).toMatchObject({ from: { name: 'Jürgen', address: 'j@x.org' }, subject: 'Grüße', text: 'Hallo Welt ✓' });
    expect(parsed.attachments[0]).toMatchObject({ filename: 'notes.txt' });
    const r = await hook(SECRET, mime, 'message/rfc822');
    expect(r.json().results[0].status).toBe('posted');
    const body = (await pool.query(`SELECT body FROM messages WHERE id=$1`, [r.json().results[0].messageId])).rows[0].body;
    expect(body).toBe('📧 *Grüße*\nFrom Jürgen (j@x.org)\n\nHallo Welt ✓');

    const plain = await hook(SECRET, { from: 'a@b.co', to: address, text: 'ping <@00000000-0000-0000-0000-000000000000> <!here>' });
    const pb = (await pool.query(`SELECT body, mentions FROM messages WHERE id=$1`, [plain.json().results[0].messageId])).rows[0];
    expect(pb.body).toContain('ping <\u200b@00000000-0000-0000-0000-000000000000> <\u200b!here>');
    expect(pb.mentions).toEqual([]);

    const b = await hook(SECRET, { items: [{ From: { Name: 'Bre Vo', Address: 'bre@vo.com' }, To: [{ Address: address }], Subject: 'Via Brevo', RawTextBody: 'Body text', RawHtmlBody: '<p>x</p>', Attachments: [] }] });
    expect(b.json().results[0].status).toBe('posted');
  });

  it('is unavailable without server configuration', async () => {
    const saved = process.env.INBOUND_EMAIL_SECRET;
    delete process.env.INBOUND_EMAIL_SECRET;
    try {
      expect((await hook(SECRET, { from: 'a@b.co', to: address, text: 'x' })).statusCode).toBe(404);
    } finally {
      process.env.INBOUND_EMAIL_SECRET = saved;
    }
  });
});

// ---------------------------------------------------------------- feeds

describe('RSS/Atom feeds', () => {
  let owner: Client, member: Client, guest: Client, wid: string, cid: string;
  const posts = async () => (await pool.query(`SELECT m.body FROM messages m JOIN users u ON u.id=m.user_id WHERE m.channel_id=$1 AND u.display_name='Feeds' ORDER BY m.created_at`, [cid])).rows.map((r) => r.body);
  const due = () => pool.query(`UPDATE dataio_feeds SET next_poll_at = now() - interval '1 minute' WHERE channel_id=$1`, [cid]);

  beforeAll(async () => {
    owner = await signup(app, 'feedowner@acme.test');
    member = await signup(app, 'feedmember@acme.test');
    guest = await signup(app, 'feedguest@acme.test');
    wid = await workspaceWith(app, owner, [member]);
    cid = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1 AND name='random'`, [wid])).rows[0].id;
    const { invite } = await owner.ok('POST', `/w/${wid}/invites`, { role: 'guest', channelIds: [cid] });
    await guest.ok('POST', `/invites/${invite.token}/accept`);
    feedItems = [
      { guid: 'a', title: 'Item A', date: 'Mon, 01 Jan 2024 10:00:00 GMT' },
      { guid: 'b', title: 'Item B', date: 'Tue, 02 Jan 2024 10:00:00 GMT' },
    ];
  });

  it('parses RSS and Atom', () => {
    const atom = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title><entry><id>1</id><title>A &amp; B</title><link href="/x"/></entry></feed>', 'https://e.com/feed');
    expect(atom).toEqual({ title: 'T', items: [{ guid: '1', title: 'A & B', link: 'https://e.com/x', summary: '', published: null }] });
    expect(parseFeed('<html></html>', 'https://e.com')).toBeNull();
  });

  it('blocks private addresses (SSRF) and non-feeds; guests cannot add feeds', async () => {
    const port = new URL(feedBase).port;
    for (const url of [`http://127.0.0.1:${port}/rss`, 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.1/feed']) {
      const r = await member.req('POST', `/w/${wid}/channels/${cid}/feeds`, { url });
      expect(r.status).toBe(400);
    }
    expect((await member.req('POST', `/w/${wid}/channels/${cid}/feeds`, { url: `${feedBase}/notfeed` })).body.message).toMatch(/isn’t an RSS or Atom feed/);
    expect((await guest.req('POST', `/w/${wid}/channels/${cid}/feeds`, { url: `${feedBase}/rss` })).status).toBe(403);
    expect((await pool.query(`SELECT count(*)::int n FROM dataio_feeds WHERE channel_id=$1`, [cid])).rows[0].n).toBe(0);
  });

  it('/feed subscribe remembers current items, then posts only new ones, once', async () => {
    const r = await member.ok('POST', `/w/${wid}/commands`, { channelId: cid, text: `/feed subscribe ${feedBase}/rss` });
    expect(r.ephemeral.text).toMatch(/Subscribed to \*Example News\*/);
    expect(await posts()).toEqual([]);

    feedItems.push({ guid: 'c', title: 'Item @channel C', date: 'Wed, 03 Jan 2024 10:00:00 GMT' });
    await due();
    feedHits = [];
    expect(await pollDueFeeds()).toBe(1);
    const p = await posts();
    expect(p).toHaveLength(1);
    expect(p[0]).toBe('*[Item @\u200bchannel C](https://news.example.com/c)*\nSummary of c\n_Example News_');

    // Not modified (ETag) → nothing; due again with same content → still nothing.
    await due();
    feedHits = [];
    expect(await pollDueFeeds()).toBe(0);
    expect(feedHits[0].inm).toBe('"v3"');
    expect(await posts()).toHaveLength(1);

    // Eight new items at once: only the newest five are posted, oldest first.
    for (let i = 0; i < 8; i++) feedItems.push({ guid: `n${i}`, title: `New ${i}`, date: new Date(Date.UTC(2024, 1, 1 + i)).toUTCString() });
    await due();
    expect(await pollDueFeeds()).toBe(5);
    const all = await posts();
    expect(all.slice(1).map((b) => /New (\d)/.exec(b)![1])).toEqual(['3', '4', '5', '6', '7']);
    await due();
    expect(await pollDueFeeds()).toBe(0);

    const list = await member.ok('POST', `/w/${wid}/commands`, { channelId: cid, text: '/feed list' });
    expect(list.ephemeral.text).toMatch(/1\. \*Example News\*/);
  });

  it('feeds can be turned off by admins and removed by members', async () => {
    const { integrations } = await member.ok('GET', `/w/${wid}/channels/${cid}/integrations`);
    expect(integrations.canManageFeeds).toBe(true);
    await owner.ok('PATCH', `/w/${wid}`, { settings: { channelFeeds: false } });
    expect((await member.req('POST', `/w/${wid}/channels/${cid}/feeds`, { url: `${feedBase}/atom` })).status).toBe(403);
    await owner.ok('PATCH', `/w/${wid}`, { settings: { channelFeeds: true } });
    const { feed: atom } = await member.ok('POST', `/w/${wid}/channels/${cid}/feeds`, { url: `${feedBase}/atom` });
    expect(atom.title).toBe('Atom & Co');
    const outsider = await signup(app, 'feedout@else.test');
    await workspaceWith(app, outsider);
    expect((await outsider.req('DELETE', `/w/${wid}/channels/${cid}/feeds/${atom.id}`)).status).toBe(404);
    await member.ok('DELETE', `/w/${wid}/channels/${cid}/feeds/${atom.id}`);
    const r = await member.ok('POST', `/w/${wid}/commands`, { channelId: cid, text: `/feed unsubscribe ${feedBase}/rss` });
    expect(r.ephemeral.text).toMatch(/Unsubscribed/);
  });
});
