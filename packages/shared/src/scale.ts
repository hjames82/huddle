/**
 * scale: storage drivers + quotas, signed file URLs, cursor pagination, search sort, audit export
 * and the Audit Logs API, legal holds.
 */
import type { SecretStatus, ValueSource } from './platform';

// ---------------------------------------------------------------- storage

export type StorageDriverName = 'local' | 's3';

export interface StorageUsage {
  usedBytes: number;
  /** null = unlimited. */
  quotaBytes: number | null;
  quotaSource: 'workspace' | 'platform' | 'none';
  /** 0–100 (one decimal), null when unlimited. */
  percent: number | null;
}

export interface StorageIntegration {
  driver: StorageDriverName;
  driverSource: ValueSource;
  endpoint: string;
  endpointSource: ValueSource;
  region: string;
  regionSource: ValueSource;
  bucket: string;
  bucketSource: ValueSource;
  accessKeyId: string;
  accessKeyIdSource: ValueSource;
  secretAccessKey: SecretStatus & { source: ValueSource };
  prefix: string;
  prefixSource: ValueSource;
  forcePathStyle: boolean;
  forcePathStyleSource: ValueSource;
  presignedDownloads: boolean;
  presignedDownloadsSource: ValueSource;
  /** Per-workspace quota when a workspace has none of its own (0 = unlimited). */
  defaultQuotaMb: number;
  defaultQuotaMbSource: ValueSource;
  /** Where new files go right now (S3 chosen but incomplete → still local). */
  active: StorageDriverName;
  s3Configured: boolean;
  /** Tracked bytes across all workspaces. */
  usedBytes: number;
}

export type StorageIntegrationPatch = Partial<{
  driver: StorageDriverName | null;
  endpoint: string | null;
  region: string | null;
  bucket: string | null;
  accessKeyId: string | null;
  secretAccessKey: string | null;
  prefix: string | null;
  forcePathStyle: boolean | null;
  presignedDownloads: boolean | null;
  defaultQuotaMb: number | null;
}>;

export interface StorageTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  /** Which step failed (write / read / delete). */
  step?: 'config' | 'write' | 'read' | 'delete';
}

export const S3_PROVIDER_PRESETS = [
  { id: 'spaces', label: 'DigitalOcean Spaces', endpoint: 'https://nyc3.digitaloceanspaces.com', region: 'nyc3', hint: 'Use your Space’s region in the endpoint (nyc3, sfo3, ams3, fra1, sgp1, syd1…).' },
  { id: 'aws', label: 'Amazon S3', endpoint: '', region: 'us-east-1', hint: 'Leave the endpoint empty and set the bucket’s region.' },
  { id: 'minio', label: 'MinIO (self-hosted)', endpoint: 'http://minio:9000', region: 'us-east-1', hint: 'docker compose --profile s3 up -d starts one; turn on path-style URLs.' },
] as const;

/** Content types a browser may render inline (everything else downloads). Matches GET /files/:fid. */
export const INLINE_MIME = /^(image\/(png|jpe?g|gif|webp)|video\/|audio\/)|^application\/pdf$/;

// ---------------------------------------------------------------- signed file URLs

/**
 * File links never carry the session token. The server hands each signed-in device a short-lived
 * file key (GET /api/files/key); the client signs each file's path with it:
 *
 *   <url>?fk=<userId>.<sessionId>.<expires (unix s)>.<HMAC-SHA256(key, path) base64url, 22 chars>
 *
 * The key is HMAC(server secret, user | session | expiry), so the signature is per user, per file
 * and expires with the key (~10 minutes); the server re-checks the session and every permission.
 * Clients refresh the key before it expires (ApiClient.startFileKeys).
 */
export interface FileKey {
  userId: string;
  sessionId: string;
  /** Unix seconds. */
  expiresAt: number;
  /** Hex HMAC key, only ever kept in memory. */
  key: string;
  /** Seconds the key lives (for scheduling the refresh). */
  ttl: number;
}

export const FILE_SIG_PARAM = 'fk';

/** The path the signature covers: the pathname only (no query, no origin). */
export function fileSigPath(url: string): string {
  const noOrigin = url.replace(/^[a-z]+:\/\/[^/]+/i, '');
  const q = noOrigin.search(/[?#]/);
  return q === -1 ? noOrigin : noOrigin.slice(0, q);
}

export function signFilePath(k: Pick<FileKey, 'userId' | 'sessionId' | 'expiresAt' | 'key'>, path: string): string {
  const sig = base64url(hmacSha256(utf8(k.key), utf8(fileSigPath(path)))).slice(0, 22);
  return `${k.userId}.${k.sessionId}.${k.expiresAt}.${sig}`;
}

/** Add the signature to an /api/… URL (keeps its existing query, e.g. ?v=). */
export function signFileUrl(k: FileKey | null, url: string): string {
  if (!k) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${FILE_SIG_PARAM}=${signFilePath(k, url)}`;
}

// Small synchronous SHA-256 / HMAC (Web Crypto is async, and <img src> needs a URL right away).
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
  0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
  0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256(data: Uint8Array): Uint8Array {
  const len = data.length;
  const blocks = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(blocks);
  buf.set(data);
  buf[len] = 0x80;
  const bits = len * 8;
  const dv = new DataView(buf.buffer);
  dv.setUint32(blocks - 8, Math.floor(bits / 0x100000000));
  dv.setUint32(blocks - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < blocks; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15],
        b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]);
  return out;
}

export function hmacSha256(key: Uint8Array, msg: Uint8Array): Uint8Array {
  let k = key.length > 64 ? sha256(key) : key;
  const pad = new Uint8Array(64);
  pad.set(k);
  const inner = new Uint8Array(64 + msg.length);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    inner[i] = pad[i] ^ 0x36;
    outer[i] = pad[i] ^ 0x5c;
  }
  inner.set(msg, 64);
  outer.set(sha256(inner), 64);
  k = sha256(outer);
  return k;
}

export function utf8(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d < 0xe000) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function base64url(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    if (i + 1 < b.length) s += B64[(n >> 6) & 63];
    if (i + 2 < b.length) s += B64[n & 63];
  }
  return s;
}

// ---------------------------------------------------------------- pagination

/**
 * Cursor pagination (P1-2). Endpoints that take `limit` (and `cursor`) return a page with
 * `nextCursor` (null on the last page). Without `limit` they answer exactly as before (the whole
 * list or their old fixed size), so existing callers keep working.
 */
export interface PageParams {
  limit?: number;
  cursor?: string | null;
}
export interface Paged {
  nextCursor: string | null;
}

// ---------------------------------------------------------------- search

export type SearchSort = 'relevance' | 'newest' | 'oldest';
export const SEARCH_SORTS: { id: SearchSort; label: string }[] = [
  { id: 'relevance', label: 'Most relevant' },
  { id: 'newest', label: 'Newest' },
  { id: 'oldest', label: 'Oldest' },
];

/** Split text into plain and highlighted parts for the search terms (case-insensitive, partial words). */
export function highlightParts(text: string, terms: string[]): { text: string; hit: boolean }[] {
  const words = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2))].sort((a, b) => b.length - a.length);
  if (!words.length || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

/** A file-content match shown under a file search result. */
export interface FileTextMatch {
  /** ~200 characters around the first match. */
  snippet: string;
}

// ---------------------------------------------------------------- audit export + API

export type AuditExportFormat = 'csv' | 'json';
export const AUDIT_LOGS_SCOPE = 'auditlogs:read';

// ---------------------------------------------------------------- legal holds

export interface LegalHold {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  userIds: string[];
  channelIds: string[];
  startsAt: string | null;
  endsAt: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  releasedAt: string | null;
  releasedBy: string | null;
  /** Preserved copies (edits / deletions) this hold covers. */
  preservedCount: number;
}

export interface LegalHoldInput {
  name: string;
  description?: string;
  userIds: string[];
  channelIds: string[];
  startsAt?: string | null;
  endsAt?: string | null;
}

export interface LegalHoldItem {
  id: string;
  messageId: string;
  channelId: string | null;
  userId: string | null;
  parentId: string | null;
  event: 'edited' | 'deleted' | 'file_deleted' | 'user_removed';
  body: string;
  attachments: { id: string; filename: string; mimeType: string; size: number }[];
  messageCreatedAt: string;
  capturedAt: string;
}

export const LEGAL_HOLD_EVENT_LABELS: Record<LegalHoldItem['event'], string> = {
  edited: 'Edited (earlier version)',
  deleted: 'Deleted',
  file_deleted: 'File removed',
  user_removed: 'Author account deleted',
};

export function legalHoldProblem(h: Partial<LegalHoldInput>): string | null {
  if (!h.name?.trim()) return 'Give the hold a name';
  if (!(h.userIds?.length || h.channelIds?.length)) return 'Pick at least one person or channel';
  if (h.startsAt && h.endsAt && Date.parse(h.startsAt) > Date.parse(h.endsAt)) return 'The start date must be before the end date';
  return null;
}
