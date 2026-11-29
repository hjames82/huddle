import type { InboxItem } from '@huddle/shared';
import type { Tenant } from '../tenant';

/**
 * Inbox provider registry — how kinds of things get into a person's Today list.
 *
 * A provider is `{ kind, list(t, userId) }`:
 *  - `kind`  a short, unique, url-safe id ('dm', 'mention', 'thread', 'reminder', 'action_item'…).
 *            Item keys are `${kind}:${refId}`, so it must not contain ':'.
 *  - `list`  returns what is waiting for `userId` in the tenant's workspace RIGHT NOW. It must
 *            only return things that person can see (filter by `t.workspace.id` and use the same
 *            visibility rules as the rest of the app); the aggregator trusts it. Keep it fast
 *            (it runs on every Today load) and bounded (return at most ~200 entries).
 *
 * Each entry needs a stable `refId` (e.g. the row id) and an `activityAt`: when a person marks an
 * item Done it stays hidden until a later `activityAt` shows up (so a DM comes back when there's a
 * new message). Snooze hides it until a time. The aggregator handles all of that — providers
 * never see the triage state.
 *
 * Optional hooks:
 *  - `done(t, refIds)` runs when the person marks items Done (e.g. mark as read / complete). It may
 *    return `{ [refId]: data }`; that data is kept with the item's state…
 *  - …and handed to `undo(t, [{ refId, data }])` when the person clicks Undo, so the side effect
 *    can be reverted (e.g. put the read line back). Undo without these hooks just un-hides items.
 *
 * Register at startup, once per kind:
 *
 *   registerInboxProvider({
 *     kind: 'action_item',
 *     async list(t, userId) {
 *       const rows = await q(`SELECT … WHERE workspace_id=$1 AND assignee_id=$2 AND NOT done`, [t.workspace.id, userId]);
 *       return rows.map((r) => ({
 *         refId: r.id, priority: 85, activityAt: r.updated_at, title: 'Action item', subtitle: `From #${r.channel_name}`,
 *         preview: r.text, actorId: r.created_by, channelId: r.channel_id, count: 1, reason: null,
 *         target: { type: 'channel', channelId: r.channel_id, messageId: r.message_id },
 *       }));
 *     },
 *     async done(t, refIds) { … mark them done … },
 *   });
 *
 * Clients show unknown kinds generically (title, subtitle, preview, open target) under "Other".
 */

/** What a provider returns: an item without the key/kind (the aggregator fills those in). */
export type InboxEntry = Omit<InboxItem, 'key' | 'kind' | 'snoozedUntil' | 'returnedFromSnooze'>;

export interface InboxProvider {
  kind: string;
  list(t: Tenant, userId: string): Promise<InboxEntry[]>;
  /** Side effects of Done (mark read, complete…). May return per-item data for `undo`. */
  done?(t: Tenant, refIds: string[]): Promise<void | Record<string, unknown>>;
  /** Revert what `done` did, given the data it returned. */
  undo?(t: Tenant, items: { refId: string; data: unknown }[]): Promise<void>;
}

const providers = new Map<string, InboxProvider>();

export function registerInboxProvider(p: InboxProvider): void {
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(p.kind)) throw new Error(`Invalid inbox kind "${p.kind}"`);
  providers.set(p.kind, p); // re-registering replaces (handy in tests / hot reload)
}

export function unregisterInboxProvider(kind: string): void {
  providers.delete(kind);
}

export function inboxProviders(): InboxProvider[] {
  return [...providers.values()];
}

export function inboxProvider(kind: string): InboxProvider | undefined {
  return providers.get(kind);
}
