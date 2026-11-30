import { ApiClient } from '@huddle/shared';
import { apiUrl, loadServerUrl } from './config';
import { kv, KEYS } from './storage';

let token: string | null = null;

export async function loadToken() {
  api.setBaseUrl(await loadServerUrl());
  token = await kv.get(KEYS.token);
  if (token) await api.startFileKeys(); // scale: signed file URLs need the device's file key
  return token;
}
export async function setToken(t: string | null) {
  token = t;
  await kv.set(KEYS.token, t);
  if (t) await api.startFileKeys();
  else api.stopFileKeys();
}
export const getToken = () => token;

/** One API client for the whole app; the token is read on every request. */
export const api = new ApiClient({ baseUrl: apiUrl(), getToken: async () => token });

export function errorMessage(e: unknown): string {
  const raw = e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : '';
  // Network failures (no route, unknown host, refused): say which server we tried, not a Java stack.
  if (/UnknownHost|Unable to resolve host|Network request failed|fetch failed|ECONNREFUSED|Failed to connect|timed? ?out/i.test(raw))
    return `Can’t reach the Huddle server at ${api.baseUrl.replace(/^https?:\/\//, '')}. Check the server address below and that your phone is on the same network.`;
  if (e && typeof e === 'object' && 'message' in e) return String((e as Error).message);
  return 'Something went wrong';
}
