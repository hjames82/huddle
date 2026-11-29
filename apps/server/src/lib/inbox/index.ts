import { compareInbox, inboxKey, parseInboxKey, type InboxItem, type InboxUpdatedPayload } from '@huddle/shared';
import { q } from '../../db';
import { emit, rooms } from '../../realtime';
import type { Tenant } from '../tenant';
import { inboxProvider, inboxProviders } from './providers';
import { registerBuiltinInboxProviders } from './builtins';
import { registerActionItemsInboxProvider } from './actionItems';

export { registerInboxProvider, unregisterInboxProvider, type InboxEntry, type InboxProvider } from './providers';

registerBuiltinInboxProviders();
registerActionItemsInboxProvider();

interface StateRow {
  item_key: string;
  done_at: string | null;
  done_activity_at: string | null;
  snoozed_until: string | null;
  returned_at: string | null;
}

/** Everything every provider has for this person, with triage state applied. */
export async function buildInbox(t: Tenant): Promise<{ items: InboxItem[]; snoozed: InboxItem[] }> {
  const lists = await Promise.all(
    inboxProviders().map(async (p) => {
      try {
        const entries = await p.list(t, t.userId);
        return entries.map((e): InboxItem => ({ ...e, kind: p.kind, key: inboxKey(p.kind, e.refId) }));
      } catch (e) {
        // One broken provider must not take the whole list down.
        console.error(`inbox provider "${p.kind}" failed`, e);
        return [];
      }
    }),
  );
  const all = lists.flat();
  const state = all.length
    ? await q<StateRow>(
        `SELECT item_key, done_at, done_activity_at, snoozed_until, returned_at FROM inbox_state
         WHERE workspace_id=$1 AND user_id=$2 AND item_key = ANY($3)`,
        [t.workspace.id, t.userId, all.map((i) => i.key)],
      )
    : [];
  const byKey = new Map(state.map((s) => [s.item_key, s]));
  const now = Date.now();
  const items: InboxItem[] = [];
  const snoozed: InboxItem[] = [];
  for (const item of all) {
    const s = byKey.get(item.key);
    if (s?.snoozed_until && new Date(s.snoozed_until).getTime() > now) {
      snoozed.push({ ...item, snoozedUntil: s.snoozed_until });
      continue;
    }
    // Done until something new happens.
    if (s?.done_at && s.done_activity_at && new Date(item.activityAt).getTime() <= new Date(s.done_activity_at).getTime()) continue;
    if (s?.returned_at && !s.done_at) item.returnedFromSnooze = true;
    items.push(item);
  }
  items.sort(compareInbox);
  snoozed.sort((a, b) => (a.snoozedUntil! < b.snoozedUntil! ? -1 : 1));
  return { items, snoozed };
}

export async function inboxCount(t: Tenant): Promise<number> {
  return (await buildInbox(t)).items.length;
}

function push(t: Tenant, p: Omit<InboxUpdatedPayload, 'workspaceId'>) {
  emit()?.to(rooms.member(t.workspace.id, t.userId)).emit('inbox.updated', { workspaceId: t.workspace.id, ...p });
}

/** Resolve keys to the caller's current items (only things they actually have can be triaged). */
async function current(t: Tenant, keys: string[]) {
  const want = new Set(keys);
  const { items, snoozed } = await buildInbox(t);
  return [...items, ...snoozed].filter((i) => want.has(i.key));
}

export async function markDone(t: Tenant, keys: string[]) {
  const items = await current(t, keys);
  if (!items.length) return [];
  await q(
    `INSERT INTO inbox_state (workspace_id, user_id, item_key, kind, done_at, done_activity_at, snoozed_until, returned_at, updated_at)
     SELECT $1, $2, k, split_part(k, ':', 1), now(), a, NULL, NULL, now() FROM unnest($3::text[], $4::timestamptz[]) AS x(k, a)
     ON CONFLICT (workspace_id, user_id, item_key) DO UPDATE
       SET done_at = now(), done_activity_at = EXCLUDED.done_activity_at, undo_data = NULL, snoozed_until = NULL, returned_at = NULL, updated_at = now()`,
    [t.workspace.id, t.userId, items.map((i) => i.key), items.map((i) => i.activityAt)],
  );
  // Provider side effects (mark read, complete…), grouped by kind; keep what Undo needs.
  const byKind = new Map<string, string[]>();
  for (const i of items) byKind.set(i.kind, [...(byKind.get(i.kind) ?? []), i.refId]);
  const undoKeys: string[] = [];
  const undoData: string[] = [];
  for (const [kind, ids] of byKind) {
    const data = await Promise.resolve(inboxProvider(kind)?.done?.(t, ids)).catch((e) => console.error(`inbox provider "${kind}" done failed`, e));
    if (!data) continue;
    for (const [refId, d] of Object.entries(data)) {
      if (d === undefined || !ids.includes(refId)) continue;
      undoKeys.push(inboxKey(kind, refId));
      undoData.push(JSON.stringify(d));
    }
  }
  if (undoKeys.length) {
    await q(
      `UPDATE inbox_state s SET undo_data = x.d::jsonb FROM unnest($3::text[], $4::text[]) AS x(k, d)
       WHERE s.workspace_id=$1 AND s.user_id=$2 AND s.item_key = x.k`,
      [t.workspace.id, t.userId, undoKeys, undoData],
    );
  }
  push(t, { change: 'done', keys: items.map((i) => i.key) });
  return items.map((i) => i.key);
}

export async function snooze(t: Tenant, keys: string[], until: Date) {
  const items = await current(t, keys);
  if (!items.length) return [];
  await q(
    `INSERT INTO inbox_state (workspace_id, user_id, item_key, kind, snoozed_until, updated_at)
     SELECT $1, $2, k, split_part(k, ':', 1), $4, now() FROM unnest($3::text[]) AS k
     ON CONFLICT (workspace_id, user_id, item_key) DO UPDATE
       SET snoozed_until = $4, returned_at = NULL, done_at = NULL, done_activity_at = NULL, undo_data = NULL, updated_at = now()`,
    [t.workspace.id, t.userId, items.map((i) => i.key), until.toISOString()],
  );
  push(t, { change: 'snoozed', keys: items.map((i) => i.key), snoozedUntil: until.toISOString() });
  return items.map((i) => i.key);
}

/**
 * Undo Done / Snooze: forget the triage state, and revert what Done did (e.g. put the read line
 * back) for providers that support it — as long as nothing moved it again in the meantime.
 */
export async function restore(t: Tenant, keys: string[]) {
  const valid = keys.filter((k) => parseInboxKey(k));
  if (!valid.length) return;
  const rows = await q<{ item_key: string; kind: string; undo_data: unknown }>(
    `DELETE FROM inbox_state WHERE workspace_id=$1 AND user_id=$2 AND item_key = ANY($3) RETURNING item_key, kind, undo_data`,
    [t.workspace.id, t.userId, valid],
  );
  const byKind = new Map<string, { refId: string; data: unknown }[]>();
  for (const r of rows) {
    if (r.undo_data == null) continue;
    const refId = parseInboxKey(r.item_key)!.refId;
    byKind.set(r.kind, [...(byKind.get(r.kind) ?? []), { refId, data: r.undo_data }]);
  }
  for (const [kind, list] of byKind) {
    await Promise.resolve(inboxProvider(kind)?.undo?.(t, list)).catch((e) => console.error(`inbox provider "${kind}" undo failed`, e));
  }
  push(t, { change: 'restored', keys: valid });
}

/**
 * Snoozes that ran out: mark them returned and tell the person's devices. Safe to run on several
 * instances at once (each row is claimed by exactly one UPDATE).
 */
export async function runInboxSnoozes(limit = 500): Promise<number> {
  const rows = await q<{ workspace_id: string; user_id: string; item_key: string }>(
    `UPDATE inbox_state s SET snoozed_until = NULL, returned_at = now(), updated_at = now()
     FROM (SELECT workspace_id, user_id, item_key FROM inbox_state WHERE snoozed_until <= now() ORDER BY snoozed_until LIMIT $1 FOR UPDATE SKIP LOCKED) d
     WHERE s.workspace_id = d.workspace_id AND s.user_id = d.user_id AND s.item_key = d.item_key
     RETURNING s.workspace_id, s.user_id, s.item_key`,
    [limit],
  );
  const groups = new Map<string, { wid: string; uid: string; keys: string[] }>();
  for (const r of rows) {
    const k = `${r.workspace_id}:${r.user_id}`;
    if (!groups.has(k)) groups.set(k, { wid: r.workspace_id, uid: r.user_id, keys: [] });
    groups.get(k)!.keys.push(r.item_key);
  }
  for (const g of groups.values()) emit()?.to(rooms.member(g.wid, g.uid)).emit('inbox.updated', { workspaceId: g.wid, change: 'returned', keys: g.keys });
  // Old rows for items that are long gone.
  await q(`DELETE FROM inbox_state WHERE snoozed_until IS NULL AND updated_at < now() - interval '60 days'`);
  return rows.length;
}
