import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PassThrough, Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { S3Settings } from './storageConfig';

/**
 * scale: storage drivers. Keys are opaque, '/'-separated paths ("<workspace id>/<uuid>").
 * Two implementations behind one interface:
 *   LocalDriver  files under a directory (UPLOAD_DIR); writes go to a temp file and are renamed,
 *                so a failed or aborted upload never leaves a half-written key behind.
 *   S3Driver     any S3-compatible bucket (DigitalOcean Spaces, AWS S3, MinIO) through the AWS SDK v3;
 *                streams of unknown length go up as multipart uploads (@aws-sdk/lib-storage), which
 *                the SDK aborts (deleting the uploaded parts) when the source stream fails.
 */

export interface PutOptions {
  contentType?: string;
  /** Stop with StorageLimitError after this many bytes (the partial object is cleaned up). */
  maxBytes?: number;
  /** Called with the first bytes (up to 4 KB) as soon as they arrive (type sniffing). */
  onHead?: (head: Buffer) => void;
  /** Called as bytes arrive (progress / accounting). */
  onBytes?: (total: number) => void;
}

export interface PresignOptions {
  expiresIn: number;
  contentType?: string;
  disposition?: string;
}

export interface StorageDriver {
  readonly name: 'local' | 's3';
  put(key: string, body: Buffer | Readable, opts?: PutOptions): Promise<{ size: number }>;
  get(key: string): Promise<Readable>;
  read(key: string): Promise<Buffer>;
  head(key: string): Promise<{ size: number } | null>;
  remove(key: string): Promise<void>;
  /** Remove every key under a prefix ("<workspace id>/"). */
  removePrefix(prefix: string): Promise<void>;
  list(prefix?: string): AsyncIterable<{ key: string; size: number }>;
  /** A URL the client can GET directly (S3 only). */
  presignGet?(key: string, o: PresignOptions): Promise<string>;
}

export class StorageLimitError extends Error {
  constructor(public limit: number) {
    super(`limit of ${limit} bytes exceeded`);
  }
}
export class StorageNotFoundError extends Error {
  code = 'ENOENT';
  constructor(key: string) {
    super(`no such key: ${key}`);
  }
}

const HEAD_BYTES = 4096;

/** Counts bytes, enforces a limit mid-stream and reports the first bytes. */
export class Meter extends Transform {
  bytes = 0;
  private head: Buffer[] = [];
  private headLen = 0;
  private headSent = false;
  constructor(private o: PutOptions = {}) {
    super();
  }
  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    this.bytes += chunk.length;
    if (this.o.maxBytes !== undefined && this.bytes > this.o.maxBytes) return cb(new StorageLimitError(this.o.maxBytes));
    if (!this.headSent) {
      this.head.push(chunk);
      this.headLen += chunk.length;
      if (this.headLen >= HEAD_BYTES) this.flushHead();
    }
    this.o.onBytes?.(this.bytes);
    cb(null, chunk);
  }
  _flush(cb: TransformCallback) {
    this.flushHead();
    cb();
  }
  private flushHead() {
    if (this.headSent) return;
    this.headSent = true;
    this.o.onHead?.(Buffer.concat(this.head).subarray(0, HEAD_BYTES));
    this.head = [];
  }
}

const asStream = (b: Buffer | Readable) => (Buffer.isBuffer(b) ? Readable.from([b]) : b);

// ---------------------------------------------------------------- local disk

export class LocalDriver implements StorageDriver {
  readonly name = 'local' as const;
  readonly root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
  }
  pathFor(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(this.root + path.sep)) throw new Error('bad storage key');
    return p;
  }
  async put(key: string, body: Buffer | Readable, opts: PutOptions = {}) {
    const p = this.pathFor(key);
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${randomUUID()}.part`;
    const meter = new Meter(opts);
    const out = createWriteStream(tmp);
    try {
      await pipeline(asStream(body), meter, out);
      await rename(tmp, p);
    } catch (e) {
      // The file may still be opening when the source fails: wait for it to close, then remove it.
      if (!out.closed) await new Promise<void>((r) => out.once('close', () => r()));
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    return { size: meter.bytes };
  }
  async get(key: string) {
    const p = this.pathFor(key);
    // Open first so a missing file fails here (a 404), not halfway through the response.
    const st = await stat(p).catch(() => null);
    if (!st?.isFile()) throw new StorageNotFoundError(key);
    return createReadStream(p);
  }
  async read(key: string) {
    return readFile(this.pathFor(key)).catch((e) => {
      throw e?.code === 'ENOENT' ? new StorageNotFoundError(key) : e;
    });
  }
  async head(key: string) {
    const st = await stat(this.pathFor(key)).catch(() => null);
    return st?.isFile() ? { size: st.size } : null;
  }
  async remove(key: string) {
    await rm(this.pathFor(key), { force: true });
  }
  async removePrefix(prefix: string) {
    const dir = path.resolve(this.root, prefix);
    if (!dir.startsWith(this.root + path.sep)) throw new Error('bad storage prefix');
    await rm(dir, { recursive: true, force: true });
  }
  async *list(prefix = ''): AsyncIterable<{ key: string; size: number }> {
    const start = prefix ? path.resolve(this.root, prefix) : this.root;
    const walk = async function* (dir: string): AsyncGenerator<string> {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) yield* walk(p);
        else if (e.isFile() && !e.name.endsWith('.part')) yield p;
      }
    };
    for await (const p of walk(start)) {
      const st = await stat(p).catch(() => null);
      if (st) yield { key: path.relative(this.root, p).split(path.sep).join('/'), size: st.size };
    }
  }
}

// ---------------------------------------------------------------- S3-compatible

/** Below this a stream of known size goes up in one PutObject; above it, as a multipart upload. */
const PART_SIZE = 8 * 1024 * 1024;

export class S3Driver implements StorageDriver {
  readonly name = 's3' as const;
  readonly client: S3Client;
  constructor(readonly s: S3Settings) {
    this.client = new S3Client({
      region: s.region || 'us-east-1',
      endpoint: s.endpoint || undefined,
      forcePathStyle: s.forcePathStyle,
      credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
      // Spaces and MinIO don't all support the newer default checksums on every operation.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 3,
    });
  }
  private k(key: string) {
    if (key.includes('..') || key.startsWith('/')) throw new Error('bad storage key');
    return this.s.prefix + key;
  }
  async put(key: string, body: Buffer | Readable, opts: PutOptions = {}) {
    const meter = new Meter(opts);
    if (Buffer.isBuffer(body) && body.length <= PART_SIZE) {
      if (opts.maxBytes !== undefined && body.length > opts.maxBytes) throw new StorageLimitError(opts.maxBytes);
      opts.onHead?.(body.subarray(0, HEAD_BYTES));
      await this.client.send(new PutObjectCommand({ Bucket: this.s.bucket, Key: this.k(key), Body: body, ContentType: opts.contentType ?? 'application/octet-stream' }));
      opts.onBytes?.(body.length);
      return { size: body.length };
    }
    const pass = new PassThrough();
    const upload = new Upload({
      client: this.client,
      params: { Bucket: this.s.bucket, Key: this.k(key), Body: pass, ContentType: opts.contentType ?? 'application/octet-stream' },
      partSize: PART_SIZE,
      queueSize: 2,
      leavePartsOnError: false, // abort the multipart upload (and its parts) on failure
    });
    const uploading = upload.done();
    // If the bucket fails first, stop reading the source too (otherwise it would stall on backpressure).
    uploading.catch((e) => pass.destroy(e));
    const [fed, up] = await Promise.allSettled([pipeline(asStream(body), meter, pass), uploading]);
    if (fed.status === 'rejected') {
      await upload.abort().catch(() => {});
      // A small upload may already have completed in one request: remove that object.
      if (up.status === 'fulfilled') await this.remove(key).catch(() => {});
      throw fed.reason;
    }
    if (up.status === 'rejected') throw up.reason;
    return { size: meter.bytes };
  }
  async get(key: string): Promise<Readable> {
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.s.bucket, Key: this.k(key) }));
      return r.Body as Readable;
    } catch (e: any) {
      if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) throw new StorageNotFoundError(key);
      throw e;
    }
  }
  async read(key: string) {
    const s = await this.get(key);
    const chunks: Buffer[] = [];
    for await (const c of s) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks);
  }
  async head(key: string) {
    try {
      const r = await this.client.send(new HeadObjectCommand({ Bucket: this.s.bucket, Key: this.k(key) }));
      return { size: Number(r.ContentLength ?? 0) };
    } catch (e: any) {
      if (e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
  }
  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.s.bucket, Key: this.k(key) }));
  }
  async removePrefix(prefix: string) {
    if (!prefix || prefix.includes('..')) throw new Error('bad storage prefix');
    let batch: string[] = [];
    const flush = async () => {
      if (!batch.length) return;
      await this.client.send(new DeleteObjectsCommand({ Bucket: this.s.bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }));
      batch = [];
    };
    for await (const o of this.list(prefix)) {
      batch.push(this.k(o.key));
      if (batch.length >= 1000) await flush();
    }
    await flush();
  }
  async *list(prefix = ''): AsyncIterable<{ key: string; size: number }> {
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListObjectsV2Command({ Bucket: this.s.bucket, Prefix: this.s.prefix + prefix, ContinuationToken: token }));
      for (const o of r.Contents ?? []) if (o.Key) yield { key: o.Key.slice(this.s.prefix.length), size: Number(o.Size ?? 0) };
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
  }
  async presignGet(key: string, o: PresignOptions) {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.s.bucket, Key: this.k(key), ResponseContentType: o.contentType, ResponseContentDisposition: o.disposition }),
      { expiresIn: o.expiresIn },
    );
  }
}
