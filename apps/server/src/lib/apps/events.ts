import { randomBytes } from 'node:crypto';
import { APP_EVENT_TYPES, type AppEventType, type EventEnvelope } from '@huddle/shared';
import { q } from '../../db';
import { allowThirdPartyApps } from '../runtimeConfig';
import { enqueueDelivery, kickDeliveries } from './deliveries';

/**
 * The event bus behind the Events API.
 *
 * publishEvent() is called by the event taps (lib/apps/taps.ts) after a successful API call. It
 * hands the event to in-process listeners first (onAppEvent — the hook for Workflow Builder
 * triggers or an MCP server's notifications) and then queues one signed delivery per installed
 * app that subscribed to the event type, holds the scope it needs, and whose bot can see it:
 * channel events only reach apps whose bot is a member of that channel (public channel
 * creation reaches every app with channels:read). An app never receives events caused by its own bot.
 */

export interface PublishedEvent {
  workspaceId: string;
  type: AppEventType | 'message' | 'app_mention';
  /** The conversation the event happened in (null for workspace-level events like user_change). */
  channelId: string | null;
  channelKind: 'public' | 'private' | 'dm' | 'group_dm' | null;
  /** Who caused it. */
  actorId: string | null;
  /** For messages: who was mentioned (app_mention). */
  mentions?: string[];
  /** The event body apps receive (`event` in the envelope; `type` is added). */
  event: Record<string, unknown>;
}

type Listener = (e: PublishedEvent) => void | Promise<void>;
const listeners = new Set<Listener>();

/** Subscribe to every event published in any workspace. Returns an unsubscribe function. */
export function onAppEvent(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const messageSubscription = (kind: PublishedEvent['channelKind']): AppEventType =>
  kind === 'public' ? 'message.channels' : kind === 'private' ? 'message.groups' : 'message.im';

export async function publishEvent(e: PublishedEvent) {
  for (const fn of listeners) {
    try {
      await fn(e);
    } catch (err) {
      console.error('[apps] event listener failed', err);
    }
  }
  const installs = await q(
    `SELECT a.id, a.workspace_id AS app_workspace_id, a.bot_user_id, a.event_request_url, a.event_types, i.scopes
     FROM app_installations i JOIN apps a ON a.id = i.app_id
     WHERE i.workspace_id=$1 AND i.status='active' AND a.event_request_url IS NOT NULL
       AND a.event_url_verified_at IS NOT NULL AND a.events_disabled_at IS NULL AND cardinality(a.event_types) > 0`,
    [e.workspaceId],
  );
  if (!installs.length) return;
  const thirdParty = allowThirdPartyApps();
  const members = e.channelId
    ? new Set((await q(`SELECT user_id FROM channel_members WHERE channel_id=$1 AND user_id = ANY($2)`, [e.channelId, installs.map((i) => i.bot_user_id)])).map((r) => r.user_id))
    : new Set<string>();
  let queued = 0;
  for (const a of installs) {
    if (!thirdParty && a.app_workspace_id !== e.workspaceId) continue;
    if (e.actorId && e.actorId === a.bot_user_id) continue;
    const scopes: string[] = a.scopes ?? [];
    const subs: string[] = a.event_types ?? [];
    const visible = !e.channelId || members.has(a.bot_user_id) || (e.type === 'channel_created' && e.channelKind === 'public');
    if (!visible) continue;
    const types: { sub: AppEventType; type: string }[] = [];
    if (e.type === 'message') {
      types.push({ sub: messageSubscription(e.channelKind), type: 'message' });
      if (e.mentions?.includes(a.bot_user_id)) types.push({ sub: 'app_mention', type: 'app_mention' });
    } else types.push({ sub: e.type as AppEventType, type: e.type });
    for (const { sub, type } of types) {
      if (!subs.includes(sub)) continue;
      const need = APP_EVENT_TYPES[sub].scope;
      if (need && !scopes.includes(need)) continue;
      const envelope: EventEnvelope = {
        type: 'event_callback',
        appId: a.id,
        workspaceId: e.workspaceId,
        eventId: `Ev${randomBytes(10).toString('hex')}`,
        eventTime: Math.floor(Date.now() / 1000),
        event: { ...e.event, type },
      };
      await enqueueDelivery(a.id, e.workspaceId, sub, a.event_request_url, envelope);
      queued++;
    }
  }
  if (queued) kickDeliveries();
}
