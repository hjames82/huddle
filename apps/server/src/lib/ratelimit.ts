import { HttpError } from './errors';
import { redisClear, redisConfigured, redisHit } from './scale/redis';

/**
 * Fixed-window rate limits for sign-in, password reset, 2FA, uploads and more.
 *
 * scale: with REDIS_URL set the windows are counted in Redis (SET NX PX + INCR on the same keys),
 * so every server instance agrees. This instance's own count is still kept and checked first
 * (synchronously), so a caller that doesn't await `hit` keeps the per-instance behaviour; callers
 * that `await hit(...)` also get the shared count. If Redis is down, memory alone decides.
 */

const buckets = new Map<string, { count: number; resetAt: number }>();

export interface Limit {
  /** Requests allowed per window. */
  max: number;
  windowMs: number;
}

export const LIMITS = {
  loginPerAccount: { max: 10, windowMs: 15 * 60_000 },
  loginPerIp: { max: 100, windowMs: 15 * 60_000 },
  resetPerAccount: { max: 3, windowMs: 60 * 60_000 },
  resetPerIp: { max: 20, windowMs: 60 * 60_000 },
  twoFactorPerAccount: { max: 10, windowMs: 15 * 60_000 },
  emailPerAccount: { max: 5, windowMs: 60 * 60_000 },
  // ---- abuse limits on endpoints that create accounts, send email or are costly
  /** New accounts from one address (REGISTER_LIMIT_PER_IP overrides; the tests raise it). */
  registerPerIp: { max: Number(process.env.REGISTER_LIMIT_PER_IP) || 20, windowMs: 60 * 60_000 },
  /** Invites (people and clients) one person sends in one workspace. */
  invitesPerUser: { max: 100, windowMs: 60 * 60_000 },
  /** Invites to one email address in one workspace (re-sends included): no mail-bombing. */
  invitesPerAddress: { max: 5, windowMs: 24 * 60 * 60_000 },
  /** Unknown / expired invite tokens tried from one address (guessing). */
  inviteMissPerIp: { max: 30, windowMs: 15 * 60_000 },
  /** Searches by one person (search-as-you-type stays well under). */
  searchPerUser: { max: 300, windowMs: 60_000 },
  /** Stripe checkout / portal sessions one person opens per workspace. */
  billingPerUser: { max: 20, windowMs: 60 * 60_000 },
  /** New workspaces by one person. */
  workspacesPerUser: { max: 30, windowMs: 60 * 60_000 },
} satisfies Record<string, Limit>;

const limited = (resetAt: number, now: number) => {
  const mins = Math.max(1, Math.ceil((resetAt - now) / 60_000));
  return new HttpError(429, 'rate_limited', `Too many attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
};

/**
 * Count one attempt against `key`; throws 429 once the limit is used up. Throws synchronously on
 * this instance's count; the returned promise also rejects when the shared (Redis) count is over.
 */
export function hit(key: string, limit: Limit, now = Date.now()): Promise<void> {
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + limit.windowMs };
    buckets.set(key, b);
  }
  b.count++;
  if (b.count > limit.max) throw limited(b.resetAt, now);
  // Opportunistic cleanup so the map can't grow without bound.
  if (buckets.size > 50_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  if (!redisConfigured()) return Promise.resolve();
  const shared = redisHit(key, limit.windowMs).then((r) => {
    if (r && r.count > limit.max) throw limited(now + r.resetMs, now);
  });
  shared.catch(() => {}); // callers that don't await never see an unhandled rejection
  return shared;
}

/** Forget attempts for a key (e.g. after a successful sign-in). */
export function clear(key: string): Promise<void> {
  buckets.delete(key);
  return redisConfigured() ? redisClear(key) : Promise.resolve();
}

/** Tests only. */
export function resetRateLimits() {
  buckets.clear();
}
