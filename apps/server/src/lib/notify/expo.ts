import { pool, q } from '../../db';
import { notifyConfig } from './config';

/**
 * Expo push service client (https://docs.expo.dev/push-notifications/sending-notifications/).
 * Sends in batches of 100, stores tickets, checks receipts later and removes tokens that
 * Expo reports as no longer registered. `transport.fetch` is swapped out in tests.
 */
export const pushTransport = { fetch: (input: string, init: RequestInit) => fetch(input, init) };

export interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sound?: 'default' | null;
  badge?: number;
  channelId?: string;
  priority?: 'default' | 'normal' | 'high';
  /** iOS: group notifications from one conversation. */
  threadId?: string;
}

interface Ticket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

export const EXPO_BATCH = 100;
const RECEIPT_BATCH = 1000;
export const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/;

function headers() {
  const h: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (notifyConfig.expoAccessToken) h.Authorization = `Bearer ${notifyConfig.expoAccessToken}`;
  return h;
}

async function removeTokens(tokens: string[]) {
  if (tokens.length) await q(`DELETE FROM push_devices WHERE token = ANY($1)`, [tokens]);
}

/** Send push messages; returns how many Expo accepted. Never throws (failures are logged). */
export async function sendExpoPush(messages: ExpoMessage[]): Promise<number> {
  if (notifyConfig.pushDisabled || !messages.length) return 0;
  let accepted = 0;
  for (let i = 0; i < messages.length; i += EXPO_BATCH) {
    const batch = messages.slice(i, i + EXPO_BATCH);
    try {
      const res = await pushTransport.fetch(notifyConfig.expoPushUrl, { method: 'POST', headers: headers(), body: JSON.stringify(batch) });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(json.data)) {
        console.error('expo push failed', res.status, JSON.stringify(json.errors ?? json).slice(0, 500));
        continue;
      }
      const tickets: Ticket[] = json.data;
      const invalid: string[] = [];
      const ok: { id: string; token: string }[] = [];
      tickets.forEach((t, j) => {
        const token = batch[j]?.to;
        if (!token) return;
        if (t.status === 'ok' && t.id) ok.push({ id: t.id, token });
        else if (t.details?.error === 'DeviceNotRegistered') invalid.push(token);
        else if (t.status === 'error') console.error('expo push ticket error', t.details?.error ?? t.message);
      });
      accepted += ok.length;
      await removeTokens(invalid);
      if (ok.length) {
        await q(
          `INSERT INTO push_receipts (ticket_id, token) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT DO NOTHING`,
          [ok.map((o) => o.id), ok.map((o) => o.token)],
        );
        await q(`UPDATE push_devices SET last_used_at = now() WHERE token = ANY($1)`, [ok.map((o) => o.token)]);
      }
    } catch (e) {
      console.error('expo push failed', (e as Error).message);
    }
  }
  return accepted;
}

/**
 * Check receipts for tickets older than `minAgeMinutes` (Expo recommends waiting ~15 min).
 * Rows are claimed with FOR UPDATE SKIP LOCKED so several instances can run this at once.
 * Returns the number of receipts checked.
 */
export async function checkPushReceipts(minAgeMinutes = 15): Promise<number> {
  if (notifyConfig.pushDisabled) return 0;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const rows = await q<{ ticket_id: string; token: string; stale: boolean }>(
      `SELECT ticket_id, token, created_at < now() - interval '1 day' AS stale FROM push_receipts
       WHERE created_at <= now() - make_interval(mins => $1)
       ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [minAgeMinutes, RECEIPT_BATCH],
      c,
    );
    if (!rows.length) {
      await c.query('COMMIT');
      return 0;
    }
    const res = await pushTransport.fetch(notifyConfig.expoReceiptsUrl, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ ids: rows.map((r) => r.ticket_id) }),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || !json.data || typeof json.data !== 'object') {
      await c.query('ROLLBACK');
      console.error('expo receipts failed', res.status);
      return 0;
    }
    const receipts: Record<string, Ticket> = json.data;
    const done: string[] = [];
    const invalid: string[] = [];
    for (const r of rows) {
      const rec = receipts[r.ticket_id];
      if (!rec) {
        // Not ready yet; give up after a day (Expo keeps receipts for 24h).
        if (r.stale) done.push(r.ticket_id);
        continue;
      }
      done.push(r.ticket_id);
      if (rec.status === 'error') {
        if (rec.details?.error === 'DeviceNotRegistered') invalid.push(r.token);
        else console.error('expo push receipt error', rec.details?.error ?? rec.message);
      }
    }
    if (invalid.length) await q(`DELETE FROM push_devices WHERE token = ANY($1)`, [invalid], c);
    if (done.length) await q(`DELETE FROM push_receipts WHERE ticket_id = ANY($1)`, [done], c);
    await c.query('COMMIT');
    return done.length;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error('expo receipts failed', (e as Error).message);
    return 0;
  } finally {
    c.release();
  }
}
