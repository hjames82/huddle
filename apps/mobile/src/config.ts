import { kv, KEYS } from './storage';

/**
 * Huddle server address. A build can bake one in (EXPO_PUBLIC_API_URL); people can also set it on
 * the sign-in screen ("Server"), which is saved on the device and wins over the built-in one. That
 * lets one APK/TestFlight build talk to any Huddle server: a laptop on the LAN, staging, production.
 */
const BUILT_IN = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const BUILT_IN_WEB = process.env.EXPO_PUBLIC_WEB_URL?.replace(/\/$/, '');

let current = BUILT_IN;
let custom = false;

/** Base URL of the Huddle server in use. */
export const apiUrl = () => current;
/** Web app origin, used for shareable links. Defaults to the server origin (one host in production). */
export const webUrl = () => (custom || !BUILT_IN_WEB ? current : BUILT_IN_WEB);
/** True when the app has no usable server yet (a build made without a server address). */
export const serverMissing = () => /\.invalid(?::\d+)?$/i.test(current);

/** "192.168.1.20:8080" → "http://192.168.1.20:8080"; "chat.acme.com" → "https://chat.acme.com". */
export function normalizeServerUrl(input: string): string | null {
  let s = input.trim().replace(/\/+$/, '');
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) {
    const host = s.split(/[/:]/)[0];
    const local = /^(localhost|10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host.endsWith('.local') || host.endsWith('.lan');
    s = `${local ? 'http' : 'https'}://${s}`;
  }
  try {
    const u = new URL(s);
    if (!u.hostname) return null;
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '')}`;
  } catch {
    return null;
  }
}

/** Load the saved server address (call before the first request). */
export async function loadServerUrl(): Promise<string> {
  const saved = await kv.get(KEYS.server).catch(() => null);
  if (saved) {
    current = saved;
    custom = true;
  }
  return current;
}

/** Save (or with null, forget) the server address. */
export async function saveServerUrl(url: string | null): Promise<string> {
  await kv.set(KEYS.server, url);
  current = url ?? BUILT_IN;
  custom = !!url;
  return current;
}

/** Checks that a URL answers like a Huddle server (GET /health → {"ok":true}). */
export async function probeServer(url: string, timeoutMs = 8000): Promise<{ ok: true } | { ok: false; reason: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}/health`, { signal: ctl.signal });
    const body = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (res.ok && body?.ok) return { ok: true };
    return { ok: false, reason: `That address answered, but not like a Huddle server (HTTP ${res.status}).` };
  } catch (e) {
    const plain = url.startsWith('http://');
    return {
      ok: false,
      reason: ctl.signal.aborted
        ? 'No answer. Check the address, and that your phone is on the same network as the server.'
        : plain
          ? 'Couldn’t connect. Check the address and port. Plain http:// works only in test builds made with “allow cleartext”.'
          : `Couldn’t connect (${(e as Error).message || 'network error'}).`,
    };
  } finally {
    clearTimeout(timer);
  }
}
