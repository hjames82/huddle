import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** A new high-entropy secret: `<prefix><43 base64url chars>` (256 bits). */
export const newSecret = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;

/** Secrets are random 256-bit values, so a plain SHA-256 is enough to store them safely. */
export const hashSecret = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

/** "hdb_…k3Xz": recognisable without revealing the secret. */
export const secretHint = (v: string) => {
  const i = v.indexOf('_');
  return `${i > 0 ? v.slice(0, i + 1) : ''}…${v.slice(-4)}`;
};

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---------------------------------------------------------------- request signing

/** Requests older (or newer) than this are rejected by verifyRequest. */
export const REPLAY_WINDOW_S = 5 * 60;

/**
 * Sign an outgoing request body the way apps verify it:
 *   X-Huddle-Request-Timestamp: <unix seconds>
 *   X-Huddle-Signature: v0=<hex HMAC-SHA256(signing secret, "v0:<timestamp>:<raw body>")>
 */
export function signRequest(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)) {
  const sig = 'v0=' + createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex');
  return { 'X-Huddle-Request-Timestamp': String(timestamp), 'X-Huddle-Signature': sig };
}

/** What an app (or a test) does to check a request really came from Broken. */
export function verifyRequest(secret: string, headers: { timestamp?: string | null; signature?: string | null }, body: string, nowS = Math.floor(Date.now() / 1000)): boolean {
  const ts = Number(headers.timestamp);
  if (!headers.signature || !Number.isInteger(ts)) return false;
  if (Math.abs(nowS - ts) > REPLAY_WINDOW_S) return false;
  const expected = signRequest(secret, body, ts)['X-Huddle-Signature'];
  return safeEqual(expected, headers.signature);
}
