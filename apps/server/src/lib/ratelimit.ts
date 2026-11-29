import { HttpError } from './errors';

/**
 * Fixed-window rate limits for sign-in, password reset and 2FA, kept in memory.
 * That is enough for one server instance; with several instances behind a load balancer
 * each one counts separately, so move this to Redis (INCR + EXPIRE on the same keys).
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
} satisfies Record<string, Limit>;

/** Count one attempt against `key`; throws 429 once the limit is used up. */
export function hit(key: string, limit: Limit, now = Date.now()) {
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + limit.windowMs };
    buckets.set(key, b);
  }
  b.count++;
  if (b.count > limit.max) {
    const mins = Math.max(1, Math.ceil((b.resetAt - now) / 60_000));
    throw new HttpError(429, 'rate_limited', `Too many attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  // Opportunistic cleanup so the map can't grow without bound.
  if (buckets.size > 50_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
}

/** Forget attempts for a key (e.g. after a successful sign-in). */
export function clear(key: string) {
  buckets.delete(key);
}

/** Tests only. */
export function resetRateLimits() {
  buckets.clear();
}
