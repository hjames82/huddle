import { ApiClient } from '@huddle/shared';

// '' means "same origin" — used by the Docker image, where Caddy serves web + API together.
export const API_URL: string = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:4000';
const KEY = 'huddle.token';

export const tokenStore = {
  get: (): string | null => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set: (t: string | null) => {
    try {
      if (t) localStorage.setItem(KEY, t);
      else localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  },
};

export const api = new ApiClient({ baseUrl: API_URL, getToken: () => tokenStore.get() });

/** A client pinned to one token (e.g. to finish requests for a session that is signing out). */
export const apiWithToken = (token: string | null) => new ApiClient({ baseUrl: API_URL, getToken: () => token });

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
