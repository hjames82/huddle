import { PassThrough, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { LocalDriver, S3Driver, StorageNotFoundError, type PutOptions, type StorageDriver } from './scale/drivers';
import { storageRuntime, type S3Settings } from './scale/storageConfig';

/**
 * File storage (scale). Every user of file bytes goes through this module: attachments, avatars,
 * profile banners, custom emoji, canvas files, clips, imports/exports and storage GC.
 *
 * The driver follows the platform console / .env (lib/scale/storageConfig.ts): local disk
 * (UPLOAD_DIR) or an S3-compatible bucket. Keys are namespaced per workspace ("<wid>/<uuid>").
 * While files are being copied to a bucket (scripts/migrate-storage.sh) a key that isn't in the
 * bucket yet is still read from local disk, so switching drivers doesn't break old links.
 */

let local: LocalDriver | null = null;
let s3: { sig: string; driver: S3Driver } | null = null;

export function localDriver(): LocalDriver {
  if (!local || local.root !== new LocalDriver(config.uploadDir).root) local = new LocalDriver(config.uploadDir);
  return local;
}

export function s3DriverFor(s: S3Settings, extraPrefix = ''): S3Driver {
  return new S3Driver({ ...s, prefix: s.prefix + extraPrefix });
}

/** The driver new files go to. */
export function activeDriver(): StorageDriver {
  const rt = storageRuntime();
  if (rt.driver.value !== 's3' || !rt.s3Configured) return localDriver();
  const sig = JSON.stringify(rt.s3);
  if (s3?.sig !== sig) s3 = { sig, driver: new S3Driver(rt.s3) };
  return s3.driver;
}

/** Downloads may redirect to presigned bucket URLs (console setting, S3 only). */
export const presignedDownloadsOn = () => activeDriver().name === 's3' && storageRuntime().presignedDownloads.value;

async function withLocalFallback<T>(fn: (d: StorageDriver) => Promise<T>): Promise<T> {
  const d = activeDriver();
  try {
    return await fn(d);
  } catch (e) {
    if (d.name === 's3' && e instanceof StorageNotFoundError && (await localDriver().head(keyOf(e)).catch(() => null))) return fn(localDriver());
    throw e;
  }
}
const keyOf = (e: StorageNotFoundError) => e.message.replace(/^no such key: /, '');

export const newKey = (workspaceId: string) => `${workspaceId}/${randomUUID()}`;

export const storage = {
  /** Store bytes under a new key in the workspace's namespace. */
  async put(workspaceId: string, data: Buffer, opts: PutOptions = {}): Promise<string> {
    const key = newKey(workspaceId);
    await activeDriver().put(key, data, opts);
    return key;
  },
  /** Stream bytes to a new key without buffering; enforces opts.maxBytes mid-stream (nothing is left behind on failure). */
  async putStream(workspaceId: string, body: Readable, opts: PutOptions = {}): Promise<{ key: string; size: number }> {
    const key = newKey(workspaceId);
    const { size } = await activeDriver().put(key, body, opts);
    return { key, size };
  },
  /** A readable stream of the bytes; rejects with StorageNotFoundError (code ENOENT) for a missing key. */
  open(key: string): Promise<Readable> {
    return withLocalFallback((d) => d.get(key));
  },
  /** Like open(), but returns the stream right away (errors surface on the stream). */
  stream(key: string): Readable {
    const out = new PassThrough();
    storage.open(key).then(
      (s) => pipeline(s, out).catch((e) => out.destroy(e)),
      (e) => out.destroy(e),
    );
    return out;
  },
  read(key: string): Promise<Buffer> {
    return withLocalFallback((d) => d.read(key));
  },
  async remove(key: string) {
    await activeDriver().remove(key);
    // Bytes not yet copied to the bucket (or left on disk after a migration) go too.
    if (activeDriver().name === 's3') await localDriver().remove(key).catch(() => {});
  },
  /** Everything under a workspace's namespace (workspace deletion). */
  async removePrefix(prefix: string) {
    if (!/^[0-9a-f-]{36}\/$/.test(prefix)) throw new Error('bad storage prefix');
    await localDriver().removePrefix(prefix).catch(() => {});
    if (activeDriver().name === 's3') await activeDriver().removePrefix(prefix);
  },
  /** A presigned GET URL for the key (null when the active driver can't make one). */
  async presign(key: string, o: { expiresIn: number; contentType?: string; disposition?: string }): Promise<string | null> {
    const d = activeDriver();
    if (!d.presignGet) return null;
    // Not copied to the bucket yet: serve it ourselves.
    if (!(await d.head(key).catch(() => null))) return null;
    return d.presignGet(key, o);
  },
};
