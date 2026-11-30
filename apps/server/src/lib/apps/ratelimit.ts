import type { Tier } from './api';
import { redisConfigured, redisHit } from '../scale/redis';

/**
 * Per-token rate limits for /api/v1, tiered like Slack's (requests per minute, per method):
 *   Tier 1: 5  · Tier 2: 20 · Tier 3: 50 · Tier 4: 100
 *   chat.postMessage: 60 per minute per conversation (about one a second, with short bursts).
 * Incoming webhooks: 60 per minute per webhook. Over the limit: HTTP 429 with Retry-After.
 *
 * Fixed one-minute windows held in memory (per instance), like lib/ratelimit.ts; with several
 * instances move this to Redis (INCR + PEXPIRE on the same keys).
 */
export const TIER_LIMITS: Record<Exclude<Tier, 'post'> | 'post' | 'webhook', number> = { 1: 5, 2: 20, 3: 50, 4: 100, post: 60, webhook: 60 };
const WINDOW_MS = 60_000;

const buckets = new Map<string, { count: number; resetAt: number }>();

/** Count one request; returns seconds to wait when over the limit, else 0. */
export function take(key: string, max: number, now = Date.now()): number {
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + WINDOW_MS };
    buckets.set(key, b);
  }
  b.count++;
  if (buckets.size > 100_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  return b.count > max ? Math.max(1, Math.ceil((b.resetAt - now) / 1000)) : 0;
}

/**
 * scale: like take(), plus the shared count in Redis when REDIS_URL is set (all instances agree).
 * Returns seconds to wait when over the limit, else 0.
 */
export async function takeShared(key: string, max: number, now = Date.now()): Promise<number> {
  const local = take(key, max, now);
  if (local || !redisConfigured()) return local;
  const r = await redisHit(`api:${key}`, WINDOW_MS);
  return r && r.count > max ? Math.max(1, Math.ceil(r.resetMs / 1000)) : 0;
}

/** Tests only. */
export function resetApiRateLimits() {
  buckets.clear();
}
