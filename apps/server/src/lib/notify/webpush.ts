import webpush from 'web-push';
import { one, q } from '../../db';
import { config } from '../../config';
import { notifyConfig } from './config';

/**
 * Browser push (Web Push + VAPID). Keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, or are
 * generated once and stored in the database, so it works with no configuration and keeps
 * working across restarts and server instances. `webPushTransport.send` is swapped in tests.
 */
export const webPushTransport = {
  send: (sub: webpush.PushSubscription, payload: string, opts: webpush.RequestOptions) => webpush.sendNotification(sub, payload, opts),
};

interface Vapid {
  publicKey: string;
  privateKey: string;
}
let cached: Vapid | null = null;

export async function vapidKeys(): Promise<Vapid> {
  if (notifyConfig.vapidPublicKey && notifyConfig.vapidPrivateKey) {
    return { publicKey: notifyConfig.vapidPublicKey, privateKey: notifyConfig.vapidPrivateKey };
  }
  if (cached) return cached;
  let row = await one<{ value: Vapid }>(`SELECT value FROM notify_server_keys WHERE name='vapid'`);
  if (!row) {
    const k = webpush.generateVAPIDKeys();
    // Another instance may have raced us; whoever inserted first wins.
    await q(`INSERT INTO notify_server_keys (name, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [k]);
    row = await one<{ value: Vapid }>(`SELECT value FROM notify_server_keys WHERE name='vapid'`);
  }
  cached = row!.value;
  return cached;
}

/** For tests (the database is reset between files). */
export function resetVapidCache() {
  cached = null;
}

function subject() {
  if (notifyConfig.vapidSubject) return notifyConfig.vapidSubject;
  return /^https:\/\//.test(config.appUrl) ? config.appUrl : 'mailto:notifications@huddle.invalid';
}

/** Well-known browser push services. Endpoints anywhere else are refused (no SSRF via push). */
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
];

export function allowedEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const host = u.hostname.toLowerCase();
  return [...PUSH_HOSTS, ...notifyConfig.webPushExtraHosts].some((h) => (h.startsWith('.') ? host.endsWith(h) : host === h));
}

/** Send a JSON payload to every browser this person subscribed. Returns how many accepted it. */
export async function sendWebPush(userId: string, payload: unknown): Promise<number> {
  if (notifyConfig.pushDisabled) return 0;
  const subs = await q<{ id: string; endpoint: string; p256dh: string; auth: string }>(
    `SELECT id, endpoint, p256dh, auth FROM web_push_subscriptions WHERE user_id=$1`,
    [userId],
  );
  if (!subs.length) return 0;
  const keys = await vapidKeys();
  const body = JSON.stringify(payload);
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      if (!allowedEndpoint(s.endpoint)) return;
      try {
        await webPushTransport.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          vapidDetails: { subject: subject(), publicKey: keys.publicKey, privateKey: keys.privateKey },
          TTL: 60 * 60,
          urgency: 'high',
          timeout: 10_000,
        });
        sent++;
      } catch (e: any) {
        // 404/410: the browser unsubscribed or the subscription expired.
        if (e?.statusCode === 404 || e?.statusCode === 410) await q(`DELETE FROM web_push_subscriptions WHERE id=$1`, [s.id]);
        else console.error('web push failed', e?.statusCode ?? '', e?.message ?? e);
      }
    }),
  );
  return sent;
}
