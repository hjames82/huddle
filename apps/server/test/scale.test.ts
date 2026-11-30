import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import http from 'node:http';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { createHash, createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { hmacSha256, sha256, signFileUrl, utf8, base64url, highlightParts } from '@huddle/shared';
import { one, pool, q } from '../src/db';
import { config } from '../src/config';
import { setup, signup, workspaceWith, type Client } from './helpers';
import { startFakeS3, type FakeS3 } from './fixtures/fakeS3';
import { LocalDriver, S3Driver, StorageLimitError } from '../src/lib/scale/drivers';
import { activeDriver, storage } from '../src/lib/storage';
import { signPath } from '../src/lib/scale/signed';
import { runTextExtraction } from '../src/lib/scale/extract';
import { runRetention } from '../src/jobs';
import { runStorageGc } from '../src/lib/harden/storage';
import { audit } from '../src/lib/audit';
import { hit, resetRateLimits } from '../src/lib/ratelimit';
import { redis, setRedisUrlForTests } from '../src/lib/scale/redis';
import { presenceBeat, remoteOnline } from '../src/lib/scale/presence';
import { ZipWriter } from '../src/lib/dataio/zip';
import { sniffMime, effectiveMime } from '../src/lib/scale/sniff';
import { testStorage } from '../src/routes/scale';

let app: FastifyInstance;
let s3: FakeS3;
beforeAll(async () => {
  app = await setup();
  s3 = await startFakeS3();
});
afterAll(async () => {
  useLocal();
  await s3.close();
  await setRedisUrlForTests(null);
  await app.close();
  await pool.end();
});

const S3_ENV = ['STORAGE_DRIVER', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_FORCE_PATH_STYLE', 'S3_PRESIGNED_DOWNLOADS', 'S3_PREFIX', 'S3_REGION'];
function useS3(extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    STORAGE_DRIVER: 's3',
    S3_ENDPOINT: s3.url,
    S3_BUCKET: s3.bucket,
    S3_ACCESS_KEY_ID: 'test-key',
    S3_SECRET_ACCESS_KEY: 'test-secret-value',
    S3_FORCE_PATH_STYLE: '1',
    S3_REGION: 'us-east-1',
    ...extra,
  });
}
function useLocal() {
  for (const k of S3_ENV) delete process.env[k];
}
afterEach(() => useLocal());

function multipart(name: string, type: string, content: Buffer | string) {
  const boundary = '----scaletest';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`),
    Buffer.isBuffer(content) ? content : Buffer.from(content),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
async function upload(c: Client, w: string, name: string, type: string, content: Buffer | string) {
  const mp = multipart(name, type, content);
  const r = await app.inject({ method: 'POST', url: `/api/w/${w}/files`, payload: mp.payload, headers: { ...mp.headers, authorization: `Bearer ${c.token}` } });
  return { status: r.statusCode, body: r.json() };
}
const general = async (c: Client, w: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === 'general');
async function fileKey(c: Client) {
  return (await c.ok('GET', '/files/key')).fileKey;
}
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

/** A one-page PDF with the given text (offsets computed so pdf.js reads it without repair). */
function makePdf(text: string): Buffer {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function makeDocx(text: string): Promise<Buffer> {
  const p = path.join(os.tmpdir(), `scale-${Date.now()}.docx`);
  const zip = await ZipWriter.create(p);
  await zip.addBuffer(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  await zip.addBuffer(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  await zip.addBuffer(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  await zip.finish();
  const buf = await readFile(p);
  rmSync(p, { force: true });
  return buf;
}

// ======================================================================== storage drivers

describe('scale: storage drivers', () => {
  it('S3 driver: put / get / head / list / remove / removePrefix against an S3-compatible server', async () => {
    const d = new S3Driver({ endpoint: s3.url, region: 'us-east-1', bucket: s3.bucket, accessKeyId: 'k', secretAccessKey: 's', prefix: 'pre/', forcePathStyle: true });
    await d.put('w1/a', Buffer.from('hello'));
    await d.put('w1/b', Readable.from([Buffer.from('stream'), Buffer.from('ed')]));
    await d.put('w2/c', Buffer.from('other'));
    expect(s3.objects.has('pre/w1/a')).toBe(true);
    expect((await d.read('w1/b')).toString()).toBe('streamed');
    expect(await d.head('w1/a')).toEqual({ size: 5 });
    expect(await d.head('nope')).toBeNull();
    const listed: string[] = [];
    for await (const o of d.list('w1/')) listed.push(o.key);
    expect(listed.sort()).toEqual(['w1/a', 'w1/b']);
    await expect(d.get('missing')).rejects.toMatchObject({ code: 'ENOENT' });
    await d.removePrefix('w1/');
    expect([...s3.objects.keys()].filter((k) => k.startsWith('pre/w1/'))).toEqual([]);
    expect(s3.objects.has('pre/w2/c')).toBe(true);
    await d.remove('w2/c');
    expect(s3.objects.has('pre/w2/c')).toBe(false);
    const url = await d.presignGet('x', { expiresIn: 60, contentType: 'image/png' });
    expect(url).toMatch(/X-Amz-Signature=/);
    expect(url).toMatch(/response-content-type=image%2Fpng/);
  });

  it('S3 driver: large streams go up as multipart; going over the limit mid-stream aborts and leaves nothing', async () => {
    const d = new S3Driver({ endpoint: s3.url, region: 'us-east-1', bucket: s3.bucket, accessKeyId: 'k', secretAccessKey: 's', prefix: '', forcePathStyle: true });
    const mb = Buffer.alloc(1024 * 1024, 7);
    const big = () => Readable.from(Array.from({ length: 18 }, () => mb));
    const { size } = await d.put('big/ok', big());
    expect(size).toBe(18 * 1024 * 1024);
    expect(s3.objects.get('big/ok')!.body.length).toBe(18 * 1024 * 1024);
    expect(s3.requests.some((r) => r.method === 'POST' && r.path.includes('uploads'))).toBe(true);
    const abortedBefore = s3.aborted;
    await expect(d.put('big/over', big(), { maxBytes: 12 * 1024 * 1024 })).rejects.toBeInstanceOf(StorageLimitError);
    expect(s3.objects.has('big/over')).toBe(false);
    expect(s3.uploads.size).toBe(0);
    expect(s3.aborted).toBeGreaterThan(abortedBefore);
    // A source that fails halfway (client went away) also aborts.
    const failing = new Readable({
      read() {
        this.push(mb);
        if (++(this as any).n > 10) this.destroy(new Error('client aborted'));
      },
    });
    (failing as any).n = 0;
    await expect(d.put('big/broken', failing)).rejects.toThrow(/client aborted/);
    expect(s3.objects.has('big/broken')).toBe(false);
    expect(s3.uploads.size).toBe(0);
  });

  it('local driver: writes are atomic and failed writes leave no partial file', async () => {
    const root = path.join(os.tmpdir(), `scale-local-${Date.now()}`);
    const d = new LocalDriver(root);
    await d.put('w/a', Buffer.from('abc'));
    expect((await d.read('w/a')).toString()).toBe('abc');
    await expect(d.put('w/b', Readable.from([Buffer.alloc(10), Buffer.alloc(10)]), { maxBytes: 15 })).rejects.toBeInstanceOf(StorageLimitError);
    expect(readdirSync(path.join(root, 'w'))).toEqual(['a']);
    expect(() => d.pathFor('../etc/passwd')).toThrow();
    rmSync(root, { recursive: true, force: true });
  });

  it('sniffs types from the first bytes (claimed media that isn’t media is never rendered)', () => {
    expect(sniffMime(PNG)).toBe('image/png');
    expect(sniffMime(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(effectiveMime('image/png', 'x.png', Buffer.from('<svg onload=alert(1)>'))).toBe('application/octet-stream');
    expect(effectiveMime('text/html', 'x.png', PNG)).toBe('image/png');
    expect(effectiveMime('text/plain', 'notes.txt', Buffer.from('hello'))).toBe('text/plain');
    expect(effectiveMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx', Buffer.from('PK\u0003\u0004'))).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
  });

  it('uploads, downloads and deletes through the S3 driver; the File storage test writes, reads and deletes a probe', async () => {
    const a = await signup(app, 's3a@scale.test');
    const w = await workspaceWith(app, a);
    useS3({ S3_PREFIX: 'huddle/' });
    expect(activeDriver().name).toBe('s3');
    const up = await upload(a, w, 'hello.txt', 'text/plain', 'from the bucket');
    expect(up.status).toBe(200);
    const att = up.body.attachment;
    const key = (await one(`SELECT storage_key FROM attachments WHERE id=$1`, [att.id])).storage_key;
    expect(s3.objects.get(`huddle/${key}`)!.body.toString()).toBe('from the bucket');
    const dl = await app.inject({ url: att.url, headers: { authorization: `Bearer ${a.token}` } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe('from the bucket');
    expect((await testStorage()).ok).toBe(true);
    expect([...s3.objects.keys()].some((k) => k.includes('.huddle-probe'))).toBe(false);
    await a.ok('DELETE', `/w/${w}/files/${att.id}`);
    expect(s3.objects.has(`huddle/${key}`)).toBe(false);
  });

  it('reads files not yet copied to the bucket from local disk (zero-downtime migration)', async () => {
    const a = await signup(app, 'mig@scale.test');
    const w = await workspaceWith(app, a);
    const up = await upload(a, w, 'old.txt', 'text/plain', 'written to disk before the switch');
    useS3();
    const dl = await app.inject({ url: up.body.attachment.url, headers: { authorization: `Bearer ${a.token}` } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe('written to disk before the switch');
  });
});

// ======================================================================== streaming uploads + quota

describe('scale: streaming uploads and quotas (P0-13)', () => {
  it('tracks usage incrementally and enforces the workspace quota with a clear error', async () => {
    const a = await signup(app, 'quota@scale.test');
    const w = await workspaceWith(app, a);
    await q(`UPDATE workspaces SET storage_quota_mb=1 WHERE id=$1`, [w]);
    const half = Buffer.alloc(600 * 1024, 1);
    const first = await upload(a, w, 'one.bin', 'application/octet-stream', half);
    expect(first.status).toBe(200);
    expect((await a.ok('GET', `/w/${w}/storage`)).usage).toMatchObject({ usedBytes: half.length, quotaBytes: 1024 * 1024, quotaSource: 'workspace' });
    const second = await upload(a, w, 'two.bin', 'application/octet-stream', half);
    expect(second.status).toBe(413);
    expect(second.body.code).toBe('storage_quota_exceeded');
    expect(second.body.message).toMatch(/1 MB of file storage/);
    expect((await one(`SELECT count(*)::int AS n FROM attachments WHERE workspace_id=$1`, [w])).n).toBe(1);
    expect(readdirSync(path.resolve(config.uploadDir, w))).toHaveLength(1); // the over-quota bytes were removed
    await a.ok('DELETE', `/w/${w}/files/${first.body.attachment.id}`);
    expect((await a.ok('GET', `/w/${w}/storage`)).usage.usedBytes).toBe(0);
    expect((await upload(a, w, 'two.bin', 'application/octet-stream', half)).status).toBe(200);
    // Members don't see the admin storage panel.
    const m = await signup(app, 'quota-m@scale.test');
    const { invite } = await a.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await m.ok('POST', `/invites/${invite.token}/accept`);
    expect((await m.req('GET', `/w/${w}/storage`)).status).toBe(403);
  });

  it('enforces the per-file limit while streaming, and stores the sniffed type', async () => {
    const a = await signup(app, 'limit@scale.test');
    const w = await workspaceWith(app, a);
    await a.ok('PATCH', `/w/${w}`, { settings: { maxFileSizeMb: 1 } });
    const r = await upload(a, w, 'big.bin', 'application/octet-stream', Buffer.alloc(1024 * 1024 + 10));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('file_too_large');
    expect(existsSync(path.resolve(config.uploadDir, w)) ? readdirSync(path.resolve(config.uploadDir, w)) : []).toEqual([]);
    const fake = await upload(a, w, 'evil.png', 'image/png', '<svg onload=alert(1)></svg>');
    expect(fake.body.attachment.mimeType).toBe('application/octet-stream');
    const real = await upload(a, w, 'pixel.dat', 'application/octet-stream', PNG);
    expect(real.body.attachment.mimeType).toBe('image/png');
  });

  it('cleans up when the client aborts an upload mid-stream (local disk and S3)', async () => {
    const a = await signup(app, 'abort@scale.test');
    const w = await workspaceWith(app, a);
    const server = http.createServer((req, res) => app.routing(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const abortUpload = (bytes: number) =>
      new Promise<void>((resolve) => {
        const boundary = '----abort';
        const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/w/${w}/files`, headers: { authorization: `Bearer ${a.token}`, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': String(bytes * 4) } });
        req.on('error', () => resolve());
        req.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`);
        req.write(Buffer.alloc(bytes, 3), () =>
          setTimeout(() => {
            req.destroy();
            setTimeout(resolve, 400);
          }, 200),
        );
      });
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
      return ok();
    };
    await abortUpload(2 * 1024 * 1024);
    const dir = path.resolve(config.uploadDir, w);
    expect(await until(() => (existsSync(dir) ? readdirSync(dir) : []).length === 0)).toBe(true);
    useS3();
    const before = s3.aborted;
    await abortUpload(12 * 1024 * 1024);
    expect(await until(() => s3.aborted > before && s3.uploads.size === 0)).toBe(true);
    expect([...s3.objects.keys()].some((k) => k.startsWith(`${w}/`))).toBe(false);
    expect((await one(`SELECT count(*)::int AS n FROM attachments WHERE workspace_id=$1`, [w])).n).toBe(0);
    await new Promise<void>((r) => server.close(() => r()));
  });
});

// ======================================================================== signed file URLs

describe('scale: signed file URLs', () => {
  it('shared HMAC-SHA256 matches node:crypto', () => {
    for (const s of ['', 'abc', 'x'.repeat(200), 'héllo wörld ✓ 😀']) {
      expect(Buffer.from(sha256(utf8(s))).toString('hex')).toBe(createHash('sha256').update(s).digest('hex'));
      expect(base64url(hmacSha256(utf8('k3y'), utf8(s)))).toBe(createHmac('sha256', 'k3y').update(s).digest('base64url'));
    }
    expect(highlightParts('Deployment done', ['deplo'])).toEqual([
      { text: 'Deplo', hit: true },
      { text: 'yment done', hit: false },
    ]);
  });

  it('opens files with a per-user, per-file signature; rejects expired, tampered, cross-user and revoked; no ?token=', async () => {
    const a = await signup(app, 'sig-a@scale.test');
    const b = await signup(app, 'sig-b@scale.test');
    const out = await signup(app, 'sig-out@scale.test');
    const w = await workspaceWith(app, a, [b]);
    await workspaceWith(app, out);
    const gen = await general(a, w);
    const up = await upload(a, w, 'pic.png', 'image/png', PNG);
    await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'pic', attachmentIds: [up.body.attachment.id] });
    const url: string = up.body.attachment.url;
    const kb = await fileKey(b);
    expect(kb.ttl).toBeGreaterThanOrEqual(300);
    const signed = signFileUrl(kb, url);
    const ok = await app.inject({ url: signed });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.headers['referrer-policy']).toBe('no-referrer');
    // The session token never works in a URL any more.
    expect((await app.inject({ url: `${url}?token=${b.token}` })).statusCode).toBe(401);
    // Tampered signature / other file / other user's id with b's signature / expired.
    const fk = new URL(`http://x${signed}`).searchParams.get('fk')!;
    const [uid, sid, exp, sig] = fk.split('.');
    const bad = (v: string) => app.inject({ url: `${url}?fk=${v}` });
    expect((await bad(`${uid}.${sid}.${exp}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`)).statusCode).toBe(401);
    expect((await bad(`${a.userId}.${sid}.${exp}.${sig}`)).statusCode).toBe(401);
    expect((await bad(`${uid}.${sid}.${Number(exp) + 60}.${sig}`)).statusCode).toBe(401);
    const other = await upload(a, w, 'other.png', 'image/png', PNG);
    expect((await app.inject({ url: `${other.body.attachment.url}?fk=${fk}` })).statusCode).toBe(401);
    const expired = signPath(b.userId, sid, url, Date.now() - 11 * 60_000);
    expect((await bad(expired)).statusCode).toBe(401);
    // Same checks as a bearer token: an outsider's valid signature still can't see the file.
    const ko = await fileKey(out);
    expect((await app.inject({ url: signFileUrl(ko, url) })).statusCode).toBe(404);
    // Only GET on file routes: a signature doesn't authenticate anything else.
    expect((await app.inject({ url: signFileUrl(kb, `/api/w/${w}/channels`) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: signFileUrl(kb, url) })).statusCode).toBe(401);
    // Signing out kills the signature.
    await b.ok('POST', '/auth/logout');
    expect((await app.inject({ url: signed })).statusCode).toBe(401);
  });

  it('avatars, emoji and banners load via signed URLs; S3 can redirect to a presigned GET', async () => {
    const a = await signup(app, 'sig-av@scale.test');
    const w = await workspaceWith(app, a);
    const mp = multipart('me.png', 'image/png', PNG);
    const av = await app.inject({ method: 'POST', url: '/api/me/avatar', payload: mp.payload, headers: { ...mp.headers, authorization: `Bearer ${a.token}` } });
    const k = await fileKey(a);
    const avatarUrl: string = av.json().user.avatarUrl;
    expect((await app.inject({ url: signFileUrl(k, avatarUrl) })).statusCode).toBe(200);

    useS3({ S3_PRESIGNED_DOWNLOADS: '1' });
    const up = await upload(a, w, 'doc.pdf', 'application/pdf', makePdf('Hello'));
    const r = await app.inject({ url: signFileUrl(k, up.body.attachment.url) });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(new RegExp(`^${s3.url}/${s3.bucket}/`));
    expect(r.headers.location).toMatch(/X-Amz-Expires=300/);
    const direct = await fetch(String(r.headers.location));
    expect(direct.headers.get('content-type')).toBe('application/pdf');
    expect((await direct.arrayBuffer()).byteLength).toBeGreaterThan(100);
    // Bearer callers (API, apps) always get the bytes from us.
    const bearer = await app.inject({ url: up.body.attachment.url, headers: { authorization: `Bearer ${a.token}` } });
    expect(bearer.statusCode).toBe(200);
  });
});

// ======================================================================== pagination

describe('scale: cursor pagination (P1-2)', () => {
  it('pages are stable while rows are added: members, audit log, saved, files, browse', async () => {
    const owner = await signup(app, 'pg-owner@scale.test', 'Owner');
    const people: Client[] = [];
    for (let i = 0; i < 9; i++) people.push(await signup(app, `pg-${i}@scale.test`, `Person ${String.fromCharCode(66 + i)}`));
    const w = await workspaceWith(app, owner, people);
    // Without limit: the whole list, as before.
    const all = (await owner.ok('GET', `/w/${w}/members`)).members;
    expect(all).toHaveLength(10);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r: any = await owner.ok('GET', `/w/${w}/members?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...r.members.map((m: any) => m.userId));
      cursor = r.nextCursor;
      // A new person who sorts first joins mid-way: no duplicates, no one skipped.
      if (pages++ === 1) {
        const late = await signup(app, `pg-late@scale.test`, 'Aaron Late');
        const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member' });
        await late.ok('POST', `/invites/${invite.token}/accept`);
      }
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(all.every((m: any) => seen.includes(m.userId))).toBe(true);
    expect((await owner.req('GET', `/w/${w}/members?limit=2&cursor=garbage`)).status).toBe(400);

    // Audit log: 12 entries, pages of 5, new entries arriving don't shift older pages.
    for (let i = 0; i < 12; i++) await audit(w, owner.userId, `scale.test.${i}`, null, {});
    const got: string[] = [];
    cursor = null;
    do {
      const r: any = await owner.ok('GET', `/w/${w}/audit-log?limit=5&action=scale.test${cursor ? `&cursor=${cursor}` : ''}`);
      got.push(...r.entries.map((e: any) => e.action));
      cursor = r.nextCursor;
      await audit(w, owner.userId, 'scale.test.new', null, {});
    } while (cursor);
    expect(got.filter((a) => a !== 'scale.test.new').sort()).toEqual(Array.from({ length: 12 }, (_, i) => `scale.test.${i}`).sort());
    expect(new Set(got.filter((a) => a !== 'scale.test.new')).size).toBe(12);

    // Saved + files + channel members + browse.
    const gen = await general(owner, w);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const f = await upload(owner, w, `f${i}.txt`, 'text/plain', `file ${i}`);
      const { message } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `saved ${i}`, attachmentIds: [f.body.attachment.id] });
      await owner.ok('POST', `/w/${w}/messages/${message.id}/save`);
      ids.push(message.id);
    }
    const collect = async (pathFor: (c: string | null) => string, pick: (r: any) => string[]) => {
      const out: string[] = [];
      let c: string | null = null;
      do {
        const r: any = await owner.ok('GET', pathFor(c));
        out.push(...pick(r));
        c = r.nextCursor;
      } while (c);
      return out;
    };
    const saved = await collect((c) => `/w/${w}/saved?limit=3${c ? `&cursor=${c}` : ''}`, (r) => r.items.map((i: any) => i.message.id));
    expect(saved).toEqual([...ids].reverse());
    const files = await collect((c) => `/w/${w}/files?limit=2${c ? `&cursor=${c}` : ''}`, (r) => r.files.map((f: any) => f.attachment.filename));
    expect(files).toEqual(Array.from({ length: 7 }, (_, i) => `f${6 - i}.txt`));
    const chMembers = await collect((c) => `/w/${w}/channels/${gen.id}/members?limit=4${c ? `&cursor=${c}` : ''}`, (r) => r.userIds);
    expect(new Set(chMembers).size).toBe(chMembers.length);
    expect(chMembers.length).toBe((await owner.ok('GET', `/w/${w}/channels/${gen.id}/members`)).userIds.length);
    for (let i = 0; i < 5; i++) await owner.ok('POST', `/w/${w}/channels`, { name: `browse-${i}`, kind: 'public' });
    const browse = await collect((c) => `/w/${w}/channels/browse?limit=2${c ? `&cursor=${c}` : ''}`, (r) => r.channels.map((x: any) => x.name));
    expect(browse).toEqual((await owner.ok('GET', `/w/${w}/channels/browse`)).channels.map((x: any) => x.name));
    const profiles = await collect((c) => `/w/${w}/profiles?limit=4${c ? `&cursor=${c}` : ''}`, (r) => r.profiles.map((p: any) => p.userId));
    expect(new Set(profiles).size).toBe((await owner.ok('GET', `/w/${w}/profiles`)).profiles.length);
  });
});

// ======================================================================== search

describe('scale: search (P1-3)', () => {
  it('finds partial words with pg_trgm, respects visibility, sorts and pages; the legacy /search shim still works', async () => {
    const a = await signup(app, 'srch-a@scale.test');
    const b = await signup(app, 'srch-b@scale.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);
    const { channel: priv } = await a.ok('POST', `/w/${w}/channels`, { name: 'secret-ops', kind: 'private' });
    const m1 = (await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'The deployment pipeline is green' })).message;
    const m2 = (await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'redeployed the kangaroo service' })).message;
    await a.ok('POST', `/w/${w}/channels/${priv.id}/messages`, { body: 'deployment keys rotate on friday' });
    await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'lunch?' });
    const ids = async (c: Client, query: string, extra = '') => (await c.ok('GET', `/w/${w}/search/messages?q=${encodeURIComponent(query)}${extra}`)).results.map((r: any) => r.message.id);
    // "deplo" matches whole and partial words; b isn't in the private channel.
    expect((await ids(b, 'deplo')).sort()).toEqual([m1.id, m2.id].sort());
    expect(await ids(a, 'deplo')).toHaveLength(3);
    expect(await ids(b, 'kangar')).toEqual([m2.id]);
    expect(await ids(b, 'deplo', '&sort=oldest')).toEqual([m1.id, m2.id]);
    expect(await ids(b, 'deplo', '&sort=newest')).toEqual([m2.id, m1.id]);
    // Paging with limit 1 walks every result once.
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const r: any = await b.ok('GET', `/w/${w}/search/messages?q=deplo&limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      paged.push(...r.results.map((x: any) => x.message.id));
      cursor = r.nextCursor;
    } while (cursor);
    expect(paged.sort()).toEqual([m1.id, m2.id].sort());
    // Legacy endpoint: same engine, same visibility.
    expect((await b.ok('GET', `/w/${w}/search?q=deplo`)).results).toHaveLength(2);
    expect((await b.ok('GET', `/w/${w}/search?q=deplo&channelId=${priv.id}`)).results).toHaveLength(0);
  });

  it('extracts text from PDF, DOCX, TXT and MD attachments in the background and searches it (visibility respected)', async () => {
    const a = await signup(app, 'ext-a@scale.test');
    const b = await signup(app, 'ext-b@scale.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await general(a, w);
    const { channel: priv } = await a.ok('POST', `/w/${w}/channels`, { name: 'board', kind: 'private' });
    const post = async (cid: string, name: string, type: string, data: Buffer | string) => {
      const f = await upload(a, w, name, type, data);
      expect(f.status).toBe(200);
      await a.ok('POST', `/w/${w}/channels/${cid}/messages`, { body: '', attachmentIds: [f.body.attachment.id] });
      return f.body.attachment.id as string;
    };
    const pdf = await post(gen.id, 'report.pdf', 'application/pdf', makePdf('Quarterly wombat projections'));
    const docx = await post(gen.id, 'notes.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', await makeDocx('Platypus migration checklist'));
    const txt = await post(gen.id, 'todo.txt', 'text/plain', 'remember the echidna budget');
    const md = await post(gen.id, 'readme.md', 'text/markdown', '# Numbat handbook');
    await post(priv.id, 'salaries.txt', 'text/plain', 'wombat salaries are confidential');
    for (let i = 0; i < 4 && (await runTextExtraction()) > 0; i++);
    const rows = await q(`SELECT attachment_id, status, content FROM attachment_texts WHERE workspace_id=$1`, [w]);
    expect(rows.every((r) => r.status === 'done')).toBe(true);
    expect(rows.find((r) => r.attachment_id === pdf)!.content).toMatch(/Quarterly wombat projections/);
    expect(rows.find((r) => r.attachment_id === docx)!.content).toMatch(/Platypus migration checklist/);
    const files = async (c: Client, query: string) => (await c.ok('GET', `/w/${w}/search/files?q=${encodeURIComponent(query)}`)).files;
    const hits = await files(b, 'wombat');
    expect(hits.map((f: any) => f.attachment.id)).toEqual([pdf]); // not the private channel's file
    expect(hits[0].textMatch.snippet).toMatch(/wombat/i);
    expect((await files(a, 'wombat')).length).toBe(2);
    expect((await files(b, 'platyp')).map((f: any) => f.attachment.id)).toEqual([docx]);
    expect((await files(b, 'echidna')).map((f: any) => f.attachment.id)).toEqual([txt]);
    expect((await files(b, 'numbat')).map((f: any) => f.attachment.id)).toEqual([md]);
  });
});

// ======================================================================== compliance

describe('scale: audit export and the Audit Logs API (P1-9)', () => {
  it('owners and platform admins export CSV / JSON for a date range; tokens need owner-approved auditlogs:read', async () => {
    const owner = await signup(app, 'aud-owner@scale.test');
    const admin = await signup(app, 'aud-admin@scale.test');
    const w = await workspaceWith(app, owner, [admin], 'admin');
    await audit(w, owner.userId, 'scale.export.old', null, { note: '=cmd()' });
    await q(`UPDATE audit_log SET created_at='2020-01-15T12:00:00Z' WHERE action='scale.export.old'`);
    await audit(w, owner.userId, 'scale.export.new', null, { n: 1 });
    const get = (c: Client, qs: string) => app.inject({ url: `/api/w/${w}/audit-log/export${qs}`, headers: { authorization: `Bearer ${c.token}` } });
    expect((await get(admin, '?format=csv')).statusCode).toBe(403);
    const csv = await get(owner, '?format=csv&from=2020-01-01&to=2020-01-31');
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/attachment; filename=".*audit-log-from-2020-01-01-to-2020-01-31\.csv"/);
    expect(csv.body).toMatch(/scale\.export\.old/);
    expect(csv.body).not.toMatch(/scale\.export\.new/);
    expect(csv.body).toMatch(/"'\{""note"":""=cmd\(\)""\}"|"\{""note"":""=cmd\(\)""\}"/);
    const json = JSON.parse((await get(owner, '?format=json&from=2021-01-01')).body);
    expect(json.entries.map((e: any) => e.action)).toContain('scale.export.new');
    expect(json.entries.map((e: any) => e.action)).not.toContain('scale.export.old');
    expect((await owner.ok('GET', `/w/${w}/audit-log?limit=5`)).entries.some((e: any) => e.action === 'audit_log.exported')).toBe(true);

    // Platform admins.
    const pa = await signup(app, 'aud-pa@scale.test');
    await q(`UPDATE users SET is_platform_admin=true, email_verified_at=now() WHERE id=$1`, [pa.userId]);
    const pr = await app.inject({ url: `/api/platform/workspaces/${w}/audit-log/export?format=json`, headers: { authorization: `Bearer ${pa.token}` } });
    expect(pr.statusCode).toBe(200);
    expect(JSON.parse(pr.body).entries.length).toBeGreaterThan(1);
    expect((await app.inject({ url: `/api/platform/workspaces/${w}/audit-log/export`, headers: { authorization: `Bearer ${owner.token}` } })).statusCode).toBe(404);
    await q(`UPDATE users SET is_platform_admin=false WHERE id=$1`, [pa.userId]);

    // Audit Logs API: only owners can grant the scope; the token works while its owner is an owner.
    expect((await admin.req('POST', `/w/${w}/tokens`, { name: 'siem', scopes: ['auditlogs:read'], expiresInDays: 7 })).status).toBe(403);
    const { token } = await owner.ok('POST', `/w/${w}/tokens`, { name: 'siem', scopes: ['auditlogs:read'], expiresInDays: 7 });
    const api = async (body: Record<string, unknown>) => {
      const r = await app.inject({ method: 'POST', url: '/api/v1/audit.logs', payload: body, headers: { authorization: `Bearer ${token}` } });
      return { status: r.statusCode, body: r.json() };
    };
    const p1 = await api({ limit: 2 });
    expect(p1.status).toBe(200);
    expect(p1.body.entries).toHaveLength(2);
    expect(p1.body.responseMetadata.nextCursor).toBeTruthy();
    const p2 = await api({ limit: 2, cursor: p1.body.responseMetadata.nextCursor });
    expect(p2.body.entries[0].id).not.toBe(p1.body.entries[0].id);
    expect((await api({ action: 'scale.export.old' })).body.entries.map((e: any) => e.action)).toEqual(['scale.export.old']);
    const { token: noScope } = await owner.ok('POST', `/w/${w}/tokens`, { name: 'plain', scopes: ['team:read'], expiresInDays: 7 });
    expect((await app.inject({ method: 'POST', url: '/api/v1/audit.logs', payload: {}, headers: { authorization: `Bearer ${noScope}` } })).json().error).toBe('missing_scope');
    // Demoted owner: the token stops working.
    const second = await signup(app, 'aud-owner2@scale.test');
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member' });
    await second.ok('POST', `/invites/${invite.token}/accept`);
    await q(`UPDATE workspace_members SET role='admin' WHERE workspace_id=$1 AND user_id=$2`, [w, owner.userId]);
    expect((await api({})).body.error).toBe('not_owner_approved');
  });
});

describe('scale: legal holds (P1-10)', () => {
  it('keeps immutable copies of edits and deletions, blocks retention and file GC, and releases cleanly', async () => {
    const owner = await signup(app, 'hold-owner@scale.test');
    const mem = await signup(app, 'hold-mem@scale.test');
    const w = await workspaceWith(app, owner, [mem]);
    const gen = await general(owner, w);
    const { channel: other } = await owner.ok('POST', `/w/${w}/channels`, { name: 'random-stuff', kind: 'public' });
    await mem.ok('POST', `/w/${w}/channels/${other.id}/join`);
    // Only owners.
    expect((await mem.req('POST', `/w/${w}/legal-holds`, { name: 'x', userIds: [mem.userId], channelIds: [] })).status).toBe(403);
    expect((await owner.req('POST', `/w/${w}/legal-holds`, { name: 'x', userIds: [], channelIds: [] })).status).toBe(400);
    const { hold } = await owner.ok('POST', `/w/${w}/legal-holds`, { name: 'Case 42', description: 'Litigation', userIds: [mem.userId], channelIds: [] });
    expect(hold).toMatchObject({ name: 'Case 42', userIds: [mem.userId], releasedAt: null });

    const f = await upload(mem, w, 'evidence.txt', 'text/plain', 'the original evidence');
    const held = (await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'version one', attachmentIds: [f.body.attachment.id] })).message;
    const notHeld = (await owner.ok('POST', `/w/${w}/channels/${other.id}/messages`, { body: 'owner chatter' })).message;
    await mem.ok('PATCH', `/w/${w}/messages/${held.id}`, { body: 'version two' });
    const key = (await one(`SELECT storage_key FROM attachments WHERE id=$1`, [f.body.attachment.id])).storage_key;
    await mem.ok('DELETE', `/w/${w}/messages/${held.id}`);
    const items = (await owner.ok('GET', `/w/${w}/legal-holds/${hold.id}/items`)).items;
    expect(items.map((i: any) => [i.event, i.body])).toEqual([
      ['deleted', 'version two'],
      ['edited', 'version one'],
    ]);
    expect(items[0].attachments[0].filename).toBe('evidence.txt');
    // Copies can't be changed or deleted directly.
    await expect(q(`UPDATE legal_hold_items SET body='tampered' WHERE workspace_id=$1`, [w])).rejects.toThrow(/immutable/);
    await expect(q(`DELETE FROM legal_hold_items WHERE workspace_id=$1`, [w])).rejects.toThrow(/releasing the hold/);
    // The file's bytes survive storage GC while held.
    await runStorageGc({ log: () => {} });
    expect(await storage.read(key).then((b) => b.toString())).toBe('the original evidence');

    // Retention purges the unheld message but not the held person's.
    const kept = (await mem.ok('POST', `/w/${w}/channels/${other.id}/messages`, { body: 'old but held' })).message;
    await q(`UPDATE messages SET created_at = now() - interval '400 days' WHERE id = ANY($1::uuid[])`, [[kept.id, notHeld.id]]);
    await owner.ok('PATCH', `/w/${w}`, { settings: { messageRetentionDays: 30 } });
    await runRetention();
    expect(await one(`SELECT 1 FROM messages WHERE id=$1`, [kept.id])).toBeTruthy();
    expect(await one(`SELECT 1 FROM messages WHERE id=$1`, [notHeld.id])).toBeNull();

    // The workspace can't be deleted while a hold is active.
    expect((await owner.req('DELETE', `/w/${w}`)).status).toBe(409);
    // Export: current messages + preserved copies.
    const exp = await app.inject({ url: `/api/w/${w}/legal-holds/${hold.id}/export`, headers: { authorization: `Bearer ${owner.token}` } });
    const doc = JSON.parse(exp.body);
    expect(doc.messages.map((m: any) => m.body)).toContain('old but held');
    expect(doc.preserved.map((p: any) => p.body)).toEqual(['version two', 'version one']);
    // Narrowing is refused; widening works.
    expect((await owner.req('PATCH', `/w/${w}/legal-holds/${hold.id}`, { userIds: [] })).status).toBe(400);
    expect((await owner.ok('PATCH', `/w/${w}/legal-holds/${hold.id}`, { channelIds: [other.id] })).hold.channelIds).toEqual([other.id]);

    // Release: copies go, the pinned file goes back to GC and is removed.
    const rel = await owner.ok('POST', `/w/${w}/legal-holds/${hold.id}/release`);
    expect(rel.removedCopies).toBe(2);
    expect(rel.hold.releasedAt).toBeTruthy();
    expect((await one(`SELECT count(*)::int AS n FROM legal_hold_files WHERE workspace_id=$1`, [w])).n).toBe(0);
    await runStorageGc({ log: () => {} });
    await expect(storage.read(key)).rejects.toMatchObject({ code: 'ENOENT' });
    await runRetention();
    expect(await one(`SELECT 1 FROM messages WHERE id=$1`, [kept.id])).toBeNull();
    const log = (await owner.ok('GET', `/w/${w}/audit-log?limit=20&action=legal_hold`)).entries.map((e: any) => e.action);
    expect(log).toEqual(expect.arrayContaining(['legal_hold.created', 'legal_hold.updated', 'legal_hold.exported', 'legal_hold.released']));
  });
});

// ======================================================================== Redis

describe('scale: Redis rate limits and presence', () => {
  let child: ChildProcess | null = null;
  const port = 6300 + Math.floor(Math.random() * 500);
  const haveRedis = spawnSync('redis-server', ['--version']).status === 0;

  afterAll(async () => {
    await setRedisUrlForTests(null);
    child?.kill();
  });

  it('falls back to in-memory limits without Redis (and when Redis is unreachable)', async () => {
    await setRedisUrlForTests(null);
    resetRateLimits();
    const lim = { max: 2, windowMs: 60_000 };
    await hit('scale:mem', lim);
    await hit('scale:mem', lim);
    expect(() => hit('scale:mem', lim)).toThrow(/Too many attempts/);
    await setRedisUrlForTests('redis://127.0.0.1:1'); // nothing listens there
    resetRateLimits();
    const t0 = Date.now();
    await hit('scale:down', lim);
    await hit('scale:down', lim);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(() => hit('scale:down', lim)).toThrow(/Too many attempts/);
    await setRedisUrlForTests(null);
  });

  it.runIf(haveRedis)('shares limits and presence across instances through a real Redis', async () => {
    child = spawn('redis-server', ['--port', String(port), '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 400));
    await setRedisUrlForTests(`redis://127.0.0.1:${port}`);
    const c = await redis();
    expect(c).toBeTruthy();
    await c!.flushAll();
    resetRateLimits();
    const lim = { max: 3, windowMs: 60_000 };
    await hit('scale:shared', lim);
    await hit('scale:shared', lim);
    resetRateLimits(); // "another instance": its own memory is empty…
    await hit('scale:shared', lim);
    await expect(hit('scale:shared', lim)).rejects.toMatchObject({ status: 429 }); // …but Redis remembers (this instance's count is only 2).
    expect(Number(await c!.get('huddle:rl:scale:shared'))).toBe(4);

    // Presence: another instance's people count as online here; when it dies they go offline once.
    const wid = '00000000-0000-4000-8000-000000000001';
    const uid = '00000000-0000-4000-8000-000000000002';
    await c!.zAdd('huddle:presence:instances', { score: Date.now(), value: 'other-instance' });
    await c!.hSet('huddle:presence:i:other-instance', `${wid}|${uid}`, '1');
    const events: [string, string, boolean][] = [];
    await presenceBeat(() => new Map(), (w, u, on) => events.push([w, u, on]));
    expect([...(remoteOnline(wid) ?? [])]).toEqual([uid]);
    await c!.zAdd('huddle:presence:instances', { score: Date.now() - 120_000, value: 'other-instance' });
    await presenceBeat(() => new Map(), (w, u, on) => events.push([w, u, on]));
    expect(events).toEqual([[wid, uid, false]]);
    expect(remoteOnline(wid)).toBeUndefined();
  });
});
