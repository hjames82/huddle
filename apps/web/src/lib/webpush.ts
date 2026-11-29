import { api } from './api';

/**
 * Browser push: registers /notify-sw.js and keeps this browser's push subscription in sync
 * with the server. Works on localhost and HTTPS (browsers require a secure context).
 */
export function webPushSupported(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
}

let reg: Promise<ServiceWorkerRegistration | null> | null = null;
/** The endpoint last sent to the server (so sign-out can remove it without waiting). */
let knownEndpoint: string | null = null;

export function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!webPushSupported()) return Promise.resolve(null);
  reg ??= navigator.serviceWorker.register('/notify-sw.js', { scope: '/' }).catch(() => null);
  return reg;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function send(sub: PushSubscription) {
  const j = sub.toJSON();
  if (!j.endpoint || !j.keys?.p256dh || !j.keys?.auth) return;
  await api.subscribeWebPush({ endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } });
  knownEndpoint = j.endpoint;
}

/** Is this browser subscribed right now? */
export async function webPushSubscribed(): Promise<boolean> {
  const r = await registration();
  return !!(await r?.pushManager.getSubscription().catch(() => null));
}

/** On startup: re-send an existing subscription so it belongs to whoever is signed in. */
export async function syncWebPush(): Promise<void> {
  const r = await registration();
  const sub = await r?.pushManager.getSubscription().catch(() => null);
  if (sub && Notification.permission === 'granted') await send(sub).catch(() => {});
}

/** Ask for permission (if needed) and subscribe this browser. Returns a problem message, or null when done. */
export async function enableWebPush(): Promise<string | null> {
  if (!webPushSupported()) return 'This browser does not support push notifications here (it needs HTTPS).';
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (perm !== 'granted') return 'Notifications are blocked for this site in your browser settings.';
  const r = await registration();
  if (!r) return 'Could not start the notification service worker.';
  const { publicKey } = await api.webPushKey();
  if (!publicKey) return 'Browser push is turned off on this server.';
  let sub = await r.pushManager.getSubscription();
  // A subscription made for a different server key can't be used; replace it.
  const existing = sub?.options.applicationServerKey;
  if (sub && existing && btoa(String.fromCharCode(...new Uint8Array(existing))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== publicKey) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  try {
    sub ??= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  } catch {
    return 'Your browser could not subscribe to push notifications.';
  }
  await send(sub);
  return null;
}

/** Unsubscribe this browser (server and browser). */
export async function disableWebPush(): Promise<void> {
  const r = await registration();
  const sub = await r?.pushManager.getSubscription().catch(() => null);
  if (!sub) return;
  await api.unsubscribeWebPush(sub.endpoint).catch(() => {});
  await sub.unsubscribe().catch(() => {});
  knownEndpoint = null;
}

/**
 * Called on sign-out, while the session token is still set (the request captures it). Resolves
 * once the server has dropped this browser's subscription, so the session can be revoked after.
 */
export function forgetWebPush(): Promise<void> {
  const done = knownEndpoint ? api.unsubscribeWebPush(knownEndpoint).catch(() => {}) : Promise.resolve();
  knownEndpoint = null;
  registration()
    .then((r) => r?.pushManager.getSubscription())
    .then((s) => s?.unsubscribe())
    .catch(() => {});
  return done;
}
