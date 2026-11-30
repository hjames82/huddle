import { badRequest } from '../errors';

/**
 * scale (P1-2): keyset ("cursor") pagination shared by the list endpoints.
 *
 * A cursor is the sort key of the last row on the page (base64url JSON), so pages stay stable
 * while rows are added or removed — nothing is skipped or repeated, unlike OFFSET. Endpoints only
 * paginate when the caller sends `limit` (or `cursor`); without them they answer as they always
 * did, so older clients keep working.
 */
export interface PageReq {
  limit: number | null;
  cursor: unknown[] | null;
}

export function encodeCursor(v: unknown[]): string {
  return Buffer.from(JSON.stringify(v)).toString('base64url');
}

export function decodeCursor(raw: unknown, len: number): unknown[] | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.length > 1000) throw badRequest('That cursor is not valid', 'invalid_cursor');
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (Array.isArray(v) && v.length === len && v.every((x) => x === null || ['string', 'number', 'boolean'].includes(typeof x))) return v;
  } catch {
    /* fall through */
  }
  throw badRequest('That cursor is not valid', 'invalid_cursor');
}

/** Read `limit` / `cursor` from a query string (limit is clamped to 1..max). */
export function pageReq(query: unknown, cursorLen: number, max = 200): PageReq {
  const qy = (query ?? {}) as Record<string, unknown>;
  const cursor = decodeCursor(qy.cursor, cursorLen);
  const n = qy.limit === undefined || qy.limit === '' ? null : Number(qy.limit);
  if (n !== null && (!Number.isFinite(n) || n < 1)) throw badRequest('limit must be a positive number', 'validation');
  const limit = n === null ? (cursor ? 50 : null) : Math.min(max, Math.floor(n));
  return { limit, cursor };
}

/** A timestamp column as exact text (microseconds; JS Dates would round them). */
export const exactTs = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * Split `limit + 1` rows into the page and the next cursor.
 * `key` returns the row's sort key, in the same order as the ORDER BY.
 */
export function pageOf<T>(rows: T[], limit: number, key: (r: T) => unknown[]): { rows: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { rows, nextCursor: null };
  const page = rows.slice(0, limit);
  return { rows: page, nextCursor: encodeCursor(key(page[page.length - 1])) };
}
