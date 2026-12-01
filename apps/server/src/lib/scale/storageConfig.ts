import type { ValueSource } from '@huddle/shared';
import { secretValue, settingValue } from '../runtimeConfig';

/**
 * scale: where file bytes live. Platform console values (Integrations → File storage) win over the
 * .env, like every other integration:
 *
 *   STORAGE_DRIVER=local|s3     (default local: UPLOAD_DIR on this server's disk)
 *   S3_ENDPOINT                 https://nyc3.digitaloceanspaces.com, http://minio:9000, empty for AWS
 *   S3_REGION                   us-east-1 (Spaces accepts any region; use the one in the endpoint)
 *   S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
 *   S3_PREFIX                   optional key prefix, e.g. "broken/"
 *   S3_FORCE_PATH_STYLE=1       bucket in the path (MinIO); default: on for custom endpoints other than Spaces/AWS
 *   S3_PRESIGNED_DOWNLOADS=1    downloads redirect to short-lived presigned URLs on the bucket
 *   STORAGE_DEFAULT_QUOTA_MB    per-workspace quota when the console sets none (0 / unset = unlimited)
 *
 * Read on every call (not at import) so tests and the console can change them without a restart.
 */
export type StorageDriverName = 'local' | 's3';

export interface S3Settings {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  forcePathStyle: boolean;
}

export interface StorageRuntime {
  driver: { value: StorageDriverName; source: ValueSource };
  endpoint: { value: string; source: ValueSource };
  region: { value: string; source: ValueSource };
  bucket: { value: string; source: ValueSource };
  accessKeyId: { value: string; source: ValueSource };
  secretSet: { value: boolean; source: ValueSource };
  prefix: { value: string; source: ValueSource };
  forcePathStyle: { value: boolean; source: ValueSource };
  presignedDownloads: { value: boolean; source: ValueSource };
  defaultQuotaMb: { value: number; source: ValueSource };
  s3: S3Settings;
  /** The S3 settings are complete (bucket + both keys). */
  s3Configured: boolean;
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
function str(db: unknown, env: string | undefined, fallback = ''): { value: string; source: ValueSource } {
  if (nonEmpty(db)) return { value: db.trim(), source: 'db' };
  if (nonEmpty(env)) return { value: env.trim(), source: 'env' };
  return { value: fallback, source: 'none' };
}
const envBool = (v: string | undefined) => (v === undefined || v === '' ? undefined : /^(1|true|yes|on)$/i.test(v));
function bool(db: unknown, env: string | undefined, fallback: boolean): { value: boolean; source: ValueSource } {
  if (typeof db === 'boolean') return { value: db, source: 'db' };
  const e = envBool(env);
  if (e !== undefined) return { value: e, source: 'env' };
  return { value: fallback, source: 'none' };
}

/** Normalise a key prefix: no leading slash, one trailing slash (or empty). */
export const normalizePrefix = (p: string) => {
  const t = p.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  return t ? `${t}/` : '';
};

/** Path-style addressing by default for custom endpoints (MinIO, Ceph…); Spaces and AWS use virtual hosts. */
export const defaultPathStyle = (endpoint: string) => !!endpoint && !/\.(digitaloceanspaces|amazonaws)\.com/i.test(endpoint);

export function storageRuntime(): StorageRuntime {
  const env = process.env;
  const drv = str(settingValue('storage.driver'), env.STORAGE_DRIVER, 'local');
  const driver = { value: (drv.value === 's3' ? 's3' : 'local') as StorageDriverName, source: drv.source };
  const endpoint = str(settingValue('storage.endpoint'), env.S3_ENDPOINT);
  const region = str(settingValue('storage.region'), env.S3_REGION, 'us-east-1');
  const bucket = str(settingValue('storage.bucket'), env.S3_BUCKET);
  const accessKeyId = str(settingValue('storage.accessKeyId'), env.S3_ACCESS_KEY_ID);
  const secret = str(secretValue('storage.secretAccessKey'), env.S3_SECRET_ACCESS_KEY);
  const prefix = str(settingValue('storage.prefix'), env.S3_PREFIX);
  const forcePathStyle = bool(settingValue('storage.forcePathStyle'), env.S3_FORCE_PATH_STYLE, defaultPathStyle(endpoint.value));
  const presignedDownloads = bool(settingValue('storage.presignedDownloads'), env.S3_PRESIGNED_DOWNLOADS, false);
  const dbQuota = settingValue('storage.defaultQuotaMb');
  const envQuota = Number(env.STORAGE_DEFAULT_QUOTA_MB);
  const defaultQuotaMb =
    typeof dbQuota === 'number' && dbQuota >= 0
      ? { value: dbQuota, source: 'db' as ValueSource }
      : Number.isFinite(envQuota) && envQuota > 0
        ? { value: envQuota, source: 'env' as ValueSource }
        : { value: 0, source: 'none' as ValueSource };
  const s3: S3Settings = {
    endpoint: endpoint.value,
    region: region.value,
    bucket: bucket.value,
    accessKeyId: accessKeyId.value,
    secretAccessKey: secret.value,
    prefix: normalizePrefix(prefix.value),
    forcePathStyle: forcePathStyle.value,
  };
  return {
    driver,
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretSet: { value: !!secret.value, source: secret.source },
    prefix,
    forcePathStyle,
    presignedDownloads,
    defaultQuotaMb,
    s3,
    s3Configured: !!(s3.bucket && s3.accessKeyId && s3.secretAccessKey),
  };
}
