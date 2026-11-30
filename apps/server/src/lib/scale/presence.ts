import { randomUUID } from 'node:crypto';
import { redis, redisConfigured, redisNow } from './redis';

/**
 * scale: presence across server instances (REDIS_URL).
 *
 * Each instance keeps its own socket counts (realtime.ts) and mirrors "who is online here" into
 * Redis: a hash per instance (`huddle:presence:i:<id>`, field "<wid>|<uid>") that expires unless
 * the instance keeps beating, plus a sorted set of live instances. Every 10 s an instance reads
 * the others' hashes into a local cache, so `onlineIn()` stays synchronous.
 *
 *  - Someone comes online / goes offline here: the event is sent only when no other instance has
 *    them (the Redis socket adapter delivers it to every instance's clients).
 *  - An instance dies: its hash expires; the first survivor to notice (a SET NX claim) reports its
 *    people offline (those still connected elsewhere stay online).
 */
const PREFIX = 'huddle:presence:';
const INSTANCES = `${PREFIX}instances`;
const BEAT_MS = 10_000;
const DEAD_MS = 35_000;

export const instanceId = randomUUID();
const hashKey = (id: string) => `${PREFIX}i:${id}`;
const field = (wid: string, uid: string) => `${wid}|${uid}`;

/** Other instances' online people: wid → set of uids. */
let remote = new Map<string, Set<string>>();
let timer: NodeJS.Timeout | null = null;

export function remoteOnline(wid: string): Set<string> | undefined {
  return remote.get(wid);
}

/** Is this person online on another instance (fresh read)? */
async function elsewhere(wid: string, uid: string): Promise<boolean> {
  const c = await redis();
  if (!c) return false;
  const ids = (await c.zRangeByScore(INSTANCES, Date.now() - DEAD_MS, '+inf')).filter((i) => i !== instanceId);
  for (const id of ids) if (await c.hExists(hashKey(id), field(wid, uid))) return true;
  return false;
}

/**
 * Record a local transition (online on this instance / no longer). Resolves to whether the
 * workspace should hear about it (always true without Redis).
 */
export async function sharedPresenceChange(wid: string, uid: string, online: boolean): Promise<boolean> {
  if (!redisConfigured()) return true;
  const c = await redis();
  if (!c) return true;
  try {
    if (online) await c.hSet(hashKey(instanceId), field(wid, uid), '1');
    else await c.hDel(hashKey(instanceId), field(wid, uid));
    await c.pExpire(hashKey(instanceId), DEAD_MS * 2);
    const other = await elsewhere(wid, uid);
    if (other) {
      if (!remote.has(wid)) remote.set(wid, new Set());
      remote.get(wid)!.add(uid);
    }
    return !other;
  } catch {
    return true;
  }
}

/** Forget a workspace on this instance (suspension / deletion). */
export async function dropWorkspacePresence(wid: string) {
  remote.delete(wid);
  const c = redisNow();
  if (!c) return;
  const all = await c.hKeys(hashKey(instanceId)).catch(() => [] as string[]);
  const mine = all.filter((f) => f.startsWith(`${wid}|`));
  if (mine.length) await c.hDel(hashKey(instanceId), mine).catch(() => {});
}

/** One beat: announce this instance, refresh the cache, report people of dead instances offline. */
export async function presenceBeat(local: () => Map<string, Map<string, number>>, notify: (wid: string, uid: string, online: boolean) => void) {
  const c = await redis();
  if (!c) return;
  const now = Date.now();
  await c.zAdd(INSTANCES, { score: now, value: instanceId });
  // Re-publish our own set (it may have expired while Redis was down).
  const mine: Record<string, string> = {};
  for (const [wid, m] of local()) for (const uid of m.keys()) mine[field(wid, uid)] = '1';
  const k = hashKey(instanceId);
  const m = c.multi().del(k);
  if (Object.keys(mine).length) m.hSet(k, mine);
  await m.pExpire(k, DEAD_MS * 2).exec();

  const live = (await c.zRangeByScore(INSTANCES, now - DEAD_MS, '+inf')).filter((i) => i !== instanceId);
  const next = new Map<string, Set<string>>();
  for (const id of live) {
    for (const f of await c.hKeys(hashKey(id))) {
      const [wid, uid] = f.split('|');
      if (!wid || !uid) continue;
      if (!next.has(wid)) next.set(wid, new Set());
      next.get(wid)!.add(uid);
    }
  }
  // Instances that stopped beating: one survivor reports their people offline.
  const dead = await c.zRangeByScore(INSTANCES, 0, now - DEAD_MS);
  for (const id of dead) {
    if (id === instanceId) continue;
    const claimed = await c.set(`${PREFIX}reap:${id}`, instanceId, { NX: true, PX: 60_000 });
    if (!claimed) continue;
    const fields = await c.hKeys(hashKey(id)).catch(() => [] as string[]);
    const loc = local();
    for (const f of fields) {
      const [wid, uid] = f.split('|');
      if (wid && uid && !next.get(wid)?.has(uid) && !loc.get(wid)?.has(uid)) notify(wid, uid, false);
    }
    // Hash already expired: fall back to the people we last saw there.
    if (!fields.length)
      for (const [wid, set] of remote) for (const uid of set) if (!next.get(wid)?.has(uid) && !loc.get(wid)?.has(uid)) notify(wid, uid, false);
    await c.del(hashKey(id));
    await c.zRem(INSTANCES, id);
  }
  remote = next;
}

export function startPresenceSync(local: () => Map<string, Map<string, number>>, notify: (wid: string, uid: string, online: boolean) => void) {
  if (!redisConfigured() || timer) return;
  const beat = () => presenceBeat(local, notify).catch(() => {});
  void beat();
  timer = setInterval(beat, BEAT_MS);
  timer.unref?.();
}

export async function stopPresenceSync() {
  if (timer) clearInterval(timer);
  timer = null;
  remote = new Map();
  const c = redisNow();
  if (c) {
    await c.del(hashKey(instanceId)).catch(() => {});
    await c.zRem(INSTANCES, instanceId).catch(() => {});
  }
}
