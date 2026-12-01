import type { DeliveryInfo, DeliveryKind } from '@huddle/shared';
import { one, q } from '../../db';
import { audit } from '../audit';
import { botSay } from '../bots';
import { signRequest } from './crypto';
import { postJson } from './http';
import { signingSecretOf } from './model';

/**
 * Outgoing requests to apps, all signed with the app's signing secret and logged in
 * app_deliveries (the delivery log shows the last 100 per app).
 *
 * Events API: queued. A delivery is tried right away and, when the app doesn't answer 2xx within
 * 3 seconds, retried with exponential backoff (1 min, then 4 min): 3 attempts in all, like Slack.
 * Retries carry X-Huddle-Retry-Num / X-Huddle-Retry-Reason. After DISABLE_AFTER deliveries in a row
 * fail every attempt, the app's events are switched off and its developers get a Brokenbot DM;
 * saving the Request URL again (which re-verifies it) switches them back on.
 *
 * URL verification, slash commands and interactions are sent once (people are waiting) and logged.
 */

export const DELIVERY = {
  timeoutMs: 3000,
  maxAttempts: 3,
  baseDelayMs: 60_000,
  /** Consecutive fully-failed deliveries before events are turned off. */
  disableAfter: 10,
  batch: 25,
};

/** Delay before retry n (n = attempts made so far, 1-based): 1 min, 4 min, 16 min… */
export const retryDelayMs = (attempts: number) => DELIVERY.baseDelayMs * 4 ** (attempts - 1);

export const toDelivery = (r: any): DeliveryInfo => ({
  id: r.id,
  kind: r.kind,
  eventType: r.event_type,
  workspaceId: r.workspace_id,
  status: r.status,
  attempts: r.attempts,
  lastStatus: r.last_status,
  lastError: r.last_error,
  responseMs: r.response_ms,
  nextAttemptAt: r.status === 'pending' || r.status === 'retrying' ? r.next_attempt_at : null,
  createdAt: r.created_at,
  deliveredAt: r.delivered_at,
  payload: r.payload,
});

let inflight: Promise<unknown> | null = null;
let again = false;

/** Run the queue soon (after an event is published); never two runs at once per instance. */
export function kickDeliveries() {
  if (inflight) {
    again = true;
    return;
  }
  inflight = (async () => {
    do {
      again = false;
      await runAppDeliveries().catch((e) => console.error('[apps] delivery run failed', e));
    } while (again);
  })().finally(() => (inflight = null));
}

/** Tests: wait for the background run started by kickDeliveries. */
export async function settleDeliveries() {
  while (inflight) await inflight;
}

export async function enqueueDelivery(appId: string, workspaceId: string, eventType: string, url: string, payload: unknown) {
  await q(
    `INSERT INTO app_deliveries (app_id, workspace_id, kind, event_type, url, payload, status, next_attempt_at)
     VALUES ($1,$2,'event',$3,$4,$5,'pending',now())`,
    [appId, workspaceId, eventType, url, JSON.stringify(payload)],
  );
}

async function send(app: any, url: string, payload: unknown, extra: Record<string, string> = {}, timeoutMs = DELIVERY.timeoutMs) {
  const secret = signingSecretOf(app);
  if (!secret) return { ok: false, status: null as number | null, body: '', ms: null as number | null, error: 'Signing secret is unreadable; regenerate it' };
  const body = JSON.stringify(payload);
  try {
    const r = await postJson(url, body, { ...signRequest(secret, body), ...extra }, timeoutMs);
    const ok = r.status >= 200 && r.status < 300;
    return { ok, status: r.status as number | null, body: r.body, contentType: r.contentType, ms: r.ms as number | null, error: ok ? null : `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, status: null, body: '', ms: null, error: String((e as Error)?.message ?? e).slice(0, 300) };
  }
}

/** Process due Events API deliveries. `now` is injectable for tests. Returns how many were attempted. */
export async function runAppDeliveries(now = new Date()): Promise<number> {
  const rows = await q(
    `WITH due AS (
       SELECT id FROM app_deliveries
       WHERE status IN ('pending','retrying') AND next_attempt_at <= $1::timestamptz + interval '500 milliseconds' AND (locked_until IS NULL OR locked_until < $1)
       ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED)
     UPDATE app_deliveries d SET locked_until = $1::timestamptz + interval '1 minute' FROM due WHERE d.id = due.id
     RETURNING d.*`,
    [now, DELIVERY.batch],
  );
  for (const d of rows) {
    const app = await one(`SELECT * FROM apps WHERE id=$1`, [d.app_id]);
    const inst = await one(`SELECT status FROM app_installations WHERE app_id=$1 AND workspace_id=$2`, [d.app_id, d.workspace_id]);
    if (!app || app.events_disabled_at || inst?.status !== 'active') {
      await q(`UPDATE app_deliveries SET status='failed', last_error=$2, locked_until=NULL WHERE id=$1`, [d.id, !inst || inst.status !== 'active' ? 'App is not installed' : 'Events are turned off for this app']);
      continue;
    }
    const attempt = d.attempts + 1;
    const extra: Record<string, string> = attempt > 1 ? { 'X-Huddle-Retry-Num': String(attempt - 1), 'X-Huddle-Retry-Reason': d.last_status ? 'http_error' : 'timeout_or_connection' } : {};
    const r = await send(app, d.url, d.payload, extra);
    if (r.ok) {
      await q(`UPDATE app_deliveries SET status='succeeded', attempts=$2, last_status=$3, last_error=NULL, response_ms=$4, delivered_at=now(), locked_until=NULL WHERE id=$1`, [d.id, attempt, r.status, r.ms]);
      if (app.event_failures) await q(`UPDATE apps SET event_failures=0 WHERE id=$1`, [app.id]);
      continue;
    }
    if (attempt < DELIVERY.maxAttempts) {
      await q(
        `UPDATE app_deliveries SET status='retrying', attempts=$2, last_status=$3, last_error=$4, response_ms=$5, next_attempt_at=$6, locked_until=NULL WHERE id=$1`,
        [d.id, attempt, r.status, r.error, r.ms, new Date(now.getTime() + retryDelayMs(attempt))],
      );
      continue;
    }
    await q(`UPDATE app_deliveries SET status='failed', attempts=$2, last_status=$3, last_error=$4, response_ms=$5, locked_until=NULL WHERE id=$1`, [d.id, attempt, r.status, r.error, r.ms]);
    const f = await one(`UPDATE apps SET event_failures = event_failures + 1 WHERE id=$1 RETURNING event_failures, events_disabled_at`, [app.id]);
    if (f && !f.events_disabled_at && f.event_failures >= DELIVERY.disableAfter) await disableEvents(app);
  }
  return rows.length;
}

async function disableEvents(app: any) {
  await q(`UPDATE apps SET events_disabled_at=now() WHERE id=$1`, [app.id]);
  await audit(app.workspace_id, null, 'app.events_disabled', { type: 'app', id: app.id }, { name: app.name, reason: 'delivery_failures', failures: DELIVERY.disableAfter });
  const people = await q<{ user_id: string }>(
    `SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND deactivated_at IS NULL AND (role IN ('owner','admin') OR user_id=$2) LIMIT 20`,
    [app.workspace_id, app.created_by],
  );
  const text = `Events for the app **${app.name}** were turned off: its Request URL failed ${DELIVERY.disableAfter} deliveries in a row. Fix the URL, then save it again in the app's Event subscriptions to turn events back on.`;
  for (const p of people) await botSay(app.workspace_id, p.user_id, text, { mention: false }).catch(() => {});
}

/** Send one request now (no retries) and log it. Used for URL checks, slash commands and interactions. */
export async function sendOnce(app: any, workspaceId: string, kind: Exclude<DeliveryKind, 'event'>, eventType: string, url: string, payload: unknown, timeoutMs = DELIVERY.timeoutMs) {
  const r = await send(app, url, payload, {}, timeoutMs);
  await q(
    `INSERT INTO app_deliveries (app_id, workspace_id, kind, event_type, url, payload, status, attempts, last_status, last_error, response_ms, delivered_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10, CASE WHEN $7='succeeded' THEN now() END)`,
    [app.id, workspaceId, kind, eventType, url, JSON.stringify(payload), r.ok ? 'succeeded' : 'failed', r.status, r.error, r.ms],
  );
  return r;
}

/** Queue a fresh copy of a logged event delivery. */
export async function redeliver(appId: string, deliveryId: string) {
  return one(
    `INSERT INTO app_deliveries (app_id, workspace_id, kind, event_type, url, payload, status, next_attempt_at)
     SELECT d.app_id, d.workspace_id, 'event', d.event_type, COALESCE(a.event_request_url, d.url), d.payload, 'pending', now()
     FROM app_deliveries d JOIN apps a ON a.id = d.app_id WHERE d.id=$1 AND d.app_id=$2 AND d.kind='event' RETURNING *`,
    [deliveryId, appId],
  );
}
