import { createClient } from 'redis';
import { config } from '../../config';

/**
 * scale: one shared Redis connection (when REDIS_URL is set) for the rate limiter, account
 * lockouts and presence, so several server instances agree. Without REDIS_URL — or while Redis is
 * unreachable — everything falls back to per-instance memory, as before.
 */
type Client = ReturnType<typeof createClient>;

let client: Client | null = null;
let connecting: Promise<Client | null> | null = null;
let urlOverride: string | null | undefined;
let warned = 0;
/** After a failed connect, don't try again (and slow requests down) for a while. */
let nextTry = 0;

const url = () => (urlOverride !== undefined ? urlOverride : config.redisUrl);

export const redisConfigured = () => !!url();

/** The connected client, or null (not configured / not reachable right now). */
export async function redis(): Promise<Client | null> {
  if (!url()) return null;
  if (client?.isReady) return client;
  if (connecting) return connecting;
  if (Date.now() < nextTry) return null;
  connecting = (async () => {
    let c: Client | null = null;
    try {
      let ready = false;
      // Before the first connection: give up at once (callers fall back to memory); after: keep reconnecting.
      c = createClient({ url: url()!, socket: { connectTimeout: 2000, reconnectStrategy: (n) => (ready ? Math.min(n * 200, 5000) : new Error('Redis unreachable')) } });
      c.on('ready', () => (ready = true));
      c.on('error', (e) => {
        if (Date.now() - warned > 60_000) {
          warned = Date.now();
          console.error(`[redis] ${e?.message ?? e} — using in-memory limits and presence until it is back`);
        }
      });
      await c.connect();
      client = c;
      return c;
    } catch (e: any) {
      c?.disconnect().catch(() => {});
      nextTry = Date.now() + 10_000;
      if (Date.now() - warned > 60_000) {
        warned = Date.now();
        console.error(`[redis] could not connect: ${e?.message ?? e}`);
      }
      return null;
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

/** Synchronous view: the client if it's connected right now. */
export const redisNow = (): Client | null => (client?.isReady ? client : null);

/** Tests: point at another Redis (or null for none) and drop the connection. */
export async function setRedisUrlForTests(u: string | null | undefined) {
  urlOverride = u;
  nextTry = 0;
  connecting = null;
  const c = client;
  client = null;
  await c?.quit().catch(() => {});
}

export async function closeRedis() {
  const c = client;
  client = null;
  await c?.quit().catch(() => {});
}

export const RL_PREFIX = 'huddle:rl:';

/**
 * One fixed-window hit in Redis. Returns the count in this window and the ms until it resets,
 * or null when Redis isn't available (the caller then uses its in-memory count).
 */
export async function redisHit(key: string, windowMs: number): Promise<{ count: number; resetMs: number } | null> {
  const c = await redis();
  if (!c) return null;
  try {
    const k = RL_PREFIX + key;
    const r = await c.multi().set(k, '0', { PX: windowMs, NX: true }).incr(k).pTTL(k).exec();
    const count = Number(r[1]);
    const ttl = Number(r[2]);
    return { count, resetMs: ttl > 0 ? ttl : windowMs };
  } catch {
    return null;
  }
}

export async function redisClear(key: string) {
  const c = await redis();
  await c?.del(RL_PREFIX + key).catch(() => {});
}
