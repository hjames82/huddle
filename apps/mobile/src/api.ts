import { ApiClient } from '@huddle/shared';
import { API_URL } from './config';
import { kv, KEYS } from './storage';

let token: string | null = null;

export async function loadToken() {
  token = await kv.get(KEYS.token);
  return token;
}
export async function setToken(t: string | null) {
  token = t;
  await kv.set(KEYS.token, t);
}
export const getToken = () => token;

/** One API client for the whole app; the token is read on every request. */
export const api = new ApiClient({ baseUrl: API_URL, getToken: async () => token });

export function errorMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as Error).message);
  return 'Something went wrong';
}
