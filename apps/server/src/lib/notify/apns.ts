import http2 from 'node:http2';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { q } from '../../db';
import { apnsRuntime } from '../runtimeConfig';
import { normalizeApplePrivateKey } from '../apple';
import { notifyConfig } from './config';
import type { ExpoMessage } from './expo';

/**
 * ios: Apple Push Notification service, straight from this server (no Expo push service), for iOS
 * apps built in Xcode that register their native device token. Token-based auth: an ES256 JWT
 * signed with the team's .p8 key (Platform admin → Integrations → Push notifications (APNs)).
 *
 * Xcode/Debug builds get sandbox tokens and TestFlight/App Store builds production tokens, and
 * the app can't tell which it is, so an unknown token is tried on production and then on the
 * sandbox; the environment that accepts it is remembered on the device row.
 */

/** A native APNs device token: hex (32 bytes today; Apple says the length may grow). */
export const APNS_TOKEN_RE = /^[0-9a-f]{64,200}$/;
export type ApnsEnv = 'production' | 'sandbox';

export interface ApnsDevice {
  token: string;
  apns_env: ApnsEnv | null;
}

export interface ApnsResponse {
  status: number;
  body: string;
}

const IDLE_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const CONCURRENCY = 50;
const sessions = new Map<string, http2.ClientHttp2Session>();

function session(origin: string): http2.ClientHttp2Session {
  const cur = sessions.get(origin);
  if (cur && !cur.closed && !cur.destroyed) return cur;
  const s = http2.connect(origin);
  sessions.set(origin, s);
  const forget = () => {
    if (sessions.get(origin) === s) sessions.delete(origin);
  };
  s.on('error', (e) => {
    console.error('apns connection error', e.message);
    forget();
  });
  s.on('close', forget);
  s.on('goaway', forget);
  // Apple asks providers to keep connections open; close after a while without pushes.
  s.setTimeout(IDLE_MS, () => s.close());
  s.unref();
  return s;
}

/** Close pooled APNs connections (shutdown and tests). */
export function closeApnsSessions() {
  for (const s of sessions.values()) s.close();
  sessions.clear();
}

/** One HTTP/2 POST to APNs. `send` is swapped out in tests (they run a local HTTP/2 server instead). */
export const apnsTransport = {
  send(origin: string, path: string, headers: Record<string, string>, body: string): Promise<ApnsResponse> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (!settled) {
          settled = true;
          fn();
        }
      };
      let req: http2.ClientHttp2Stream;
      try {
        req = session(origin).request({ ':method': 'POST', ':path': path, 'content-type': 'application/json', ...headers });
      } catch (e) {
        return reject(e);
      }
      let status = 0;
      let data = '';
      req.setEncoding('utf8');
      req.on('response', (h) => (status = Number(h[':status'])));
      req.on('data', (c: string) => (data += c));
      req.on('end', () => done(() => resolve({ status, body: data })));
      req.on('error', (e) => done(() => reject(e)));
      req.on('close', () => done(() => (status ? resolve({ status, body: data }) : reject(new Error('APNs request closed without a response')))));
      req.setTimeout(REQUEST_TIMEOUT_MS, () => {
        done(() => reject(new Error('APNs request timed out')));
        req.close(http2.constants.NGHTTP2_CANCEL);
      });
      req.end(body);
    });
  },
};

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
let jwtCache: { fp: string; token: string; at: number } | null = null;

/** The provider token: reused for 50 minutes (Apple rejects ones older than an hour, and refreshing more than every 20 minutes). */
export function apnsProviderToken(now = Date.now()): string {
  const rt = apnsRuntime();
  const fp = createHash('sha256').update([rt.teamId.value, rt.keyId.value, rt.privateKey.value].join('|')).digest('hex');
  if (jwtCache && jwtCache.fp === fp && now - jwtCache.at < 50 * 60_000) return jwtCache.token;
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: rt.keyId.value }));
  const claims = b64url(JSON.stringify({ iss: rt.teamId.value, iat: Math.floor(now / 1000) }));
  const key = createPrivateKey(normalizeApplePrivateKey(rt.privateKey.value));
  const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  const token = `${head}.${claims}.${b64url(sig)}`;
  jwtCache = { fp, token, at: now };
  return token;
}

/** Tests only. */
export function resetApnsTokenCache() {
  jwtCache = null;
}

/** Expo-style message → APNs JSON. `body` holds the data, where expo-notifications reads it for remote notifications. */
export function apnsPayload(m: Omit<ExpoMessage, 'to'>) {
  const aps: Record<string, unknown> = { alert: { title: m.title.slice(0, 200), body: m.body.slice(0, 1000) } };
  if (m.sound) aps.sound = m.sound;
  if (typeof m.badge === 'number') aps.badge = m.badge;
  if (m.threadId) aps['thread-id'] = m.threadId;
  return { aps, body: m.data };
}

const reason = (r: ApnsResponse) => {
  try {
    return String(JSON.parse(r.body).reason ?? '');
  } catch {
    return '';
  }
};

type Outcome = { ok: true; env: ApnsEnv } | { ok: false; remove: boolean };

async function sendOne(d: ApnsDevice, headers: Record<string, string>, body: string, warned: Set<string>): Promise<Outcome> {
  const rt = apnsRuntime();
  const order: ApnsEnv[] = d.apns_env === 'sandbox' ? ['sandbox', 'production'] : ['production', 'sandbox'];
  let badToken = 0;
  for (const env of order) {
    const origin = env === 'production' ? rt.host : rt.sandboxHost;
    let r: ApnsResponse;
    try {
      r = await apnsTransport.send(origin, `/3/device/${d.token}`, headers, body);
    } catch (e) {
      console.error('apns push failed', (e as Error).message);
      return { ok: false, remove: false };
    }
    if (r.status === 200) return { ok: true, env };
    const why = reason(r);
    // The token belongs to the other environment (or is garbage): try the next one.
    if (r.status === 400 && why === 'BadDeviceToken') {
      badToken++;
      continue;
    }
    if (r.status === 410 || (r.status === 400 && why === 'Unregistered')) return { ok: false, remove: true };
    if (r.status === 403 && /ProviderToken/.test(why)) resetApnsTokenCache();
    const key = `${r.status}:${why}`;
    if (!warned.has(key)) {
      warned.add(key);
      const hint =
        why === 'DeviceTokenNotForTopic' || why === 'TopicDisallowed'
          ? ` — the Bundle ID in Platform admin → Integrations → Push notifications (APNs) (now ${rt.bundleId.value}) must match the iOS app's bundle identifier`
          : /ProviderToken/.test(why)
            ? ' — check the Team ID, Key ID and .p8 key (the key needs the Apple Push Notifications service enabled)'
            : '';
      console.error(`apns push rejected: ${r.status} ${why || r.body.slice(0, 200)}${hint}`);
    }
    return { ok: false, remove: false };
  }
  return { ok: false, remove: badToken === order.length };
}

/** Push one notification to APNs devices. Returns how many Apple accepted. Never throws. */
export async function sendApnsPush(devices: ApnsDevice[], m: Omit<ExpoMessage, 'to'>): Promise<number> {
  if (notifyConfig.pushDisabled || !devices.length) return 0;
  const rt = apnsRuntime();
  if (!rt.configured) return 0;
  let auth: string;
  try {
    auth = apnsProviderToken();
  } catch (e) {
    console.error('apns: can’t sign the provider token', (e as Error).message);
    return 0;
  }
  const headers = {
    authorization: `bearer ${auth}`,
    'apns-topic': rt.bundleId.value,
    'apns-push-type': 'alert',
    'apns-priority': m.priority === 'normal' ? '5' : '10',
  };
  const body = JSON.stringify(apnsPayload(m));
  const warned = new Set<string>();
  const remove: string[] = [];
  const envs: Record<ApnsEnv, string[]> = { production: [], sandbox: [] };
  for (let i = 0; i < devices.length; i += CONCURRENCY) {
    const chunk = devices.slice(i, i + CONCURRENCY);
    const results = await Promise.all(chunk.map((d) => sendOne(d, headers, body, warned)));
    results.forEach((r, j) => {
      if (r.ok) envs[r.env].push(chunk[j].token);
      else if (r.remove) remove.push(chunk[j].token);
    });
  }
  try {
    if (remove.length) await q(`DELETE FROM push_devices WHERE kind='apns' AND token = ANY($1)`, [remove]);
    for (const env of ['production', 'sandbox'] as const) {
      if (envs[env].length) await q(`UPDATE push_devices SET apns_env=$2, last_used_at=now() WHERE kind='apns' AND token = ANY($1)`, [envs[env], env]);
    }
  } catch (e) {
    console.error('apns bookkeeping failed', (e as Error).message);
  }
  return envs.production.length + envs.sandbox.length;
}
