import type { FastifyInstance } from 'fastify';
import { signToken, type AppActor } from './auth';

export interface InternalResult<T = any> {
  status: number;
  body: T;
  ok: boolean;
  /** The API's error message when !ok. */
  error: string;
}

/**
 * Call our own REST API as `userId` (in-process, no network). Slash commands and scheduled
 * messages go through the real routes, so every permission check, side effect and realtime
 * event is exactly what the person would get by doing it themselves — and stays that way as
 * those routes evolve.
 */
export async function callAs<T = any>(
  app: FastifyInstance,
  userId: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: unknown,
  /** apps: call as an API token (bot or personal) — see lib/apps/tokens.ts. */
  actor?: AppActor | null,
): Promise<InternalResult<T>> {
  const res = await app.inject({
    method,
    url: `/api${url}`,
    payload: body === undefined ? undefined : (body as any),
    headers: { authorization: `Bearer ${signToken(userId, actor)}` },
  });
  let parsed: any = undefined;
  if (res.body) {
    try {
      parsed = res.json();
    } catch {
      parsed = res.body;
    }
  }
  const ok = res.statusCode < 300;
  return { status: res.statusCode, body: parsed, ok, error: ok ? '' : (parsed?.message ?? `Request failed (${res.statusCode})`) };
}
