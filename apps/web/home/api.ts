/**
 * The website's small API client. Same endpoints and the same browser storage as the web app
 * (apps/web/src/lib/api.ts): a session saved here is the app's session, and the other way round.
 */
const meta = document.querySelector<HTMLMetaElement>('meta[name="broken:api"]')?.content ?? '';
// Vite replaces %VITE_API_URL% at build time; unset in dev means the same default as src/lib/api.ts.
const origin = meta.startsWith('%') ? 'http://localhost:4000' : meta;
export const API = origin.replace(/\/$/, '') + '/api';

const TOKEN_KEY = 'huddle.token';
const LAST_WS_KEY = 'huddle.lastWorkspace';

function read(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function write(k: string, v: string | null) {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
}

export const session = {
  token: () => read(TOKEN_KEY),
  setToken: (t: string | null) => {
    write(TOKEN_KEY, t);
    document.documentElement.classList.toggle('has-session', !!t);
  },
  lastWorkspace: () => read(LAST_WS_KEY),
  setLastWorkspace: (id: string) => write(LAST_WS_KEY, id),
};

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export async function call<T = any>(method: string, path: string, body?: unknown, token: string | null = session.token()): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError('Can’t reach Broken right now. Check your connection and try again.', 0, 'network');
  }
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new ApiError(json.message || json.error || `Something went wrong (${res.status}). Please try again.`, res.status, json.code || json.error);
  return json as T;
}

export interface Me {
  id: string;
  email: string;
  displayName: string;
}
export interface WorkspaceRow {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'member' | 'guest';
}

/** The signed-in person, or null (no session, or an expired one). */
export async function currentUser(): Promise<Me | null> {
  if (!session.token()) return null;
  try {
    return (await call<{ user: Me }>('GET', '/me')).user;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) document.documentElement.classList.remove('has-session');
    return null;
  }
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
