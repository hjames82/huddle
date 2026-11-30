import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

/**
 * A tiny in-process S3-compatible server (path-style) for tests: PutObject, GetObject, HeadObject,
 * DeleteObject, DeleteObjects, ListObjectsV2 and multipart uploads (create / part / complete /
 * abort). Signatures aren't checked. Exposes its state so tests can assert nothing was left behind.
 */
export interface FakeS3 {
  url: string;
  bucket: string;
  objects: Map<string, { body: Buffer; type: string }>;
  uploads: Map<string, { key: string; parts: Map<number, Buffer> }>;
  aborted: number;
  requests: { method: string; path: string }[];
  close(): Promise<void>;
}

const xml = (s: string) => `<?xml version="1.0" encoding="UTF-8"?>${s}`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function startFakeS3(bucket = 'test-bucket'): Promise<FakeS3> {
  const state: Omit<FakeS3, 'url' | 'close'> = { bucket, objects: new Map(), uploads: new Map(), aborted: 0, requests: [] };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body = Buffer.concat(chunks);
    const u = new URL(req.url!, 'http://x');
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    state.requests.push({ method: req.method!, path: u.pathname + u.search });
    if (parts[0] !== bucket) {
      res.writeHead(404, { 'content-type': 'application/xml' }).end(xml('<Error><Code>NoSuchBucket</Code><Message>no bucket</Message></Error>'));
      return;
    }
    const key = parts.slice(1).join('/');
    // aws-chunked bodies (streaming signatures) — strip the chunk framing.
    if (String(req.headers['content-encoding'] ?? '').includes('aws-chunked') || req.headers['x-amz-decoded-content-length']) {
      const out: Buffer[] = [];
      let i = 0;
      while (i < body.length) {
        const nl = body.indexOf('\r\n', i);
        if (nl < 0) break;
        const size = parseInt(body.toString('latin1', i, nl).split(';')[0], 16);
        if (!size) break;
        out.push(body.subarray(nl + 2, nl + 2 + size));
        i = nl + 2 + size + 2;
      }
      body = Buffer.concat(out);
    }
    const q = u.searchParams;
    const notFound = () => res.writeHead(404, { 'content-type': 'application/xml' }).end(xml('<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>'));
    try {
      if (!key && req.method === 'GET' && q.get('list-type') === '2') {
        const prefix = q.get('prefix') ?? '';
        const keys = [...state.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const items = keys.map((k) => `<Contents><Key>${esc(k)}</Key><Size>${state.objects.get(k)!.body.length}</Size></Contents>`).join('');
        res.writeHead(200, { 'content-type': 'application/xml' }).end(xml(`<ListBucketResult><Name>${bucket}</Name><Prefix>${esc(prefix)}</Prefix><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${items}</ListBucketResult>`));
        return;
      }
      if (!key && req.method === 'POST' && q.has('delete')) {
        const keys = [...body.toString('utf8').matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
        for (const k of keys) state.objects.delete(k);
        res.writeHead(200, { 'content-type': 'application/xml' }).end(xml(`<DeleteResult>${keys.map((k) => `<Deleted><Key>${esc(k)}</Key></Deleted>`).join('')}</DeleteResult>`));
        return;
      }
      if (req.method === 'POST' && q.has('uploads')) {
        const id = randomUUID();
        state.uploads.set(id, { key, parts: new Map() });
        res.writeHead(200, { 'content-type': 'application/xml' }).end(xml(`<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${esc(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`));
        return;
      }
      if (req.method === 'PUT' && q.has('uploadId')) {
        const up = state.uploads.get(q.get('uploadId')!);
        if (!up) return void res.writeHead(404, { 'content-type': 'application/xml' }).end(xml('<Error><Code>NoSuchUpload</Code><Message>x</Message></Error>'));
        up.parts.set(Number(q.get('partNumber')), body);
        res.writeHead(200, { etag: `"${randomUUID()}"` }).end();
        return;
      }
      if (req.method === 'POST' && q.has('uploadId')) {
        const id = q.get('uploadId')!;
        const up = state.uploads.get(id);
        if (!up) return void res.writeHead(404, { 'content-type': 'application/xml' }).end(xml('<Error><Code>NoSuchUpload</Code><Message>x</Message></Error>'));
        const nums = [...up.parts.keys()].sort((a, b) => a - b);
        state.objects.set(up.key, { body: Buffer.concat(nums.map((n) => up.parts.get(n)!)), type: 'application/octet-stream' });
        state.uploads.delete(id);
        res.writeHead(200, { 'content-type': 'application/xml' }).end(xml(`<CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${esc(up.key)}</Key><ETag>"x"</ETag></CompleteMultipartUploadResult>`));
        return;
      }
      if (req.method === 'DELETE' && q.has('uploadId')) {
        state.uploads.delete(q.get('uploadId')!);
        state.aborted++;
        res.writeHead(204).end();
        return;
      }
      if (req.method === 'PUT') {
        state.objects.set(key, { body, type: String(req.headers['content-type'] ?? 'application/octet-stream') });
        res.writeHead(200, { etag: '"x"' }).end();
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const o = state.objects.get(key);
        if (!o) {
          if (req.method === 'HEAD') return void res.writeHead(404).end();
          return notFound();
        }
        const type = q.get('response-content-type') ?? o.type;
        const headers: Record<string, string> = { 'content-type': type, 'content-length': String(o.body.length), etag: '"x"' };
        if (q.get('response-content-disposition')) headers['content-disposition'] = q.get('response-content-disposition')!;
        res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : o.body);
        return;
      }
      if (req.method === 'DELETE') {
        state.objects.delete(key);
        res.writeHead(204).end();
        return;
      }
      res.writeHead(400).end();
    } catch (e: any) {
      res.writeHead(500, { 'content-type': 'application/xml' }).end(xml(`<Error><Code>InternalError</Code><Message>${esc(String(e?.message))}</Message></Error>`));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  }) as FakeS3;
}
