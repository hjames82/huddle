import { gifCapability, gifProblem, gifSettings, type Gif, type GifCapability, type GifPage, type GifRating, type WorkspaceSettings } from '@huddle/shared';
import { HttpError, badRequest, forbidden } from './errors';
import { hit } from './ratelimit';
import { giphyRuntime } from './runtimeConfig';

/**
 * Server-side GIPHY proxy. The API key (Platform console → Integrations, else GIPHY_API_KEY)
 * never leaves the server: clients call
 * /api/w/:wid/gifs/* and get back only the few fields we store. Results are cached briefly and
 * every person is rate-limited, so a busy workspace stays inside GIPHY's free-key limits.
 *
 * The key is read from the runtime config on every call, so changing it applies without a restart.
 */
export const giphyKey = () => giphyRuntime().apiKey.value;
const giphyBase = () => (process.env.GIPHY_API_URL || 'https://api.giphy.com').replace(/\/$/, '');

export const GIF_RATE_LIMIT = { max: 60, windowMs: 60_000 };
const CACHE_TTL = 5 * 60_000;
const CACHE_MAX = 500;

const pages = new Map<string, { at: number; page: GifPage }>();
/** GIFs our proxy has returned recently, by id: the canonical version a message may store. */
const known = new Map<string, { at: number; gif: Gif }>();

/** "Configured" = there is a key and a platform admin hasn't switched GIFs off for the whole install. */
export function capabilityFor(s: WorkspaceSettings): GifCapability {
  const g = giphyRuntime();
  return gifCapability(s, !!g.apiKey.value && g.enabled);
}

export function requireGifs(s: WorkspaceSettings) {
  const c = capabilityFor(s);
  if (!c.configured) throw new HttpError(404, 'gifs_unavailable', 'GIFs are not set up on this server');
  if (!c.enabled) throw forbidden('GIFs are turned off in this workspace');
}

/** Tests only. */
export function resetGifCache() {
  pages.clear();
  known.clear();
}

/** GIPHY's JSON → our Gif, or null when anything looks off (wrong host, missing rendition…). */
export function fromGiphy(d: any): Gif | null {
  const fh = d?.images?.fixed_height;
  const still = d?.images?.fixed_height_still;
  if (!fh || !still) return null;
  const g: Gif = {
    id: String(d.id ?? ''),
    title: String(d.title ?? '').slice(0, 200),
    url: String(fh.url ?? ''),
    stillUrl: String(still.url ?? ''),
    width: Number(fh.width),
    height: Number(fh.height),
  };
  return gifProblem(g) ? null : g;
}

function remember(gifs: Gif[]) {
  const now = Date.now();
  for (const g of gifs) known.set(g.id, { at: now, gif: g });
  if (known.size > CACHE_MAX * 25) for (const [k, v] of known) if (now - v.at > CACHE_TTL * 6) known.delete(k);
}

async function fetchPage(kind: 'search' | 'trending', params: { q?: string; offset: number; limit: number; rating: GifRating }): Promise<GifPage> {
  const key = `${kind}|${(params.q ?? '').toLowerCase()}|${params.rating}|${params.offset}|${params.limit}`;
  const c = pages.get(key);
  if (c && Date.now() - c.at < CACHE_TTL) return c.page;
  const u = new URL(`${giphyBase()}/v1/gifs/${kind}`);
  u.searchParams.set('api_key', giphyKey());
  if (params.q) u.searchParams.set('q', params.q);
  u.searchParams.set('limit', String(params.limit));
  u.searchParams.set('offset', String(params.offset));
  u.searchParams.set('rating', params.rating);
  u.searchParams.set('lang', 'en');
  u.searchParams.set('bundle', 'messaging_non_clips');
  let res: Response;
  try {
    res = await fetch(u, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
  } catch {
    throw new HttpError(502, 'giphy_unreachable', 'GIPHY isn’t responding right now. Try again in a moment.');
  }
  if (res.status === 429) throw new HttpError(503, 'giphy_busy', 'GIPHY is busy right now. Try again in a minute.');
  if (!res.ok) throw new HttpError(502, 'giphy_error', 'GIPHY couldn’t be searched right now.');
  const body: any = await res.json().catch(() => null);
  const gifs = (Array.isArray(body?.data) ? body.data : []).map(fromGiphy).filter((g: Gif | null): g is Gif => !!g);
  const total = Number(body?.pagination?.total_count ?? 0);
  const got = Number(body?.pagination?.count ?? body?.data?.length ?? 0);
  const nextOffset = params.offset + got;
  const page: GifPage = { gifs, next: got > 0 && nextOffset < Math.min(total || nextOffset + 1, 4999) ? nextOffset : null };
  remember(gifs);
  pages.set(key, { at: Date.now(), page });
  if (pages.size > CACHE_MAX) pages.delete(pages.keys().next().value!);
  return page;
}

export async function searchGifs(s: WorkspaceSettings, userId: string, q: string, offset = 0, limit = 24): Promise<GifPage> {
  requireGifs(s);
  const query = q.replace(/\s+/g, ' ').trim().slice(0, 50);
  if (!query) throw badRequest('Type something to search for');
  hit(`gifs:${userId}`, GIF_RATE_LIMIT);
  return fetchPage('search', { q: query, offset, limit, rating: gifSettings(s).rating });
}

export async function trendingGifs(s: WorkspaceSettings, userId: string, offset = 0, limit = 24): Promise<GifPage> {
  requireGifs(s);
  hit(`gifs:${userId}`, GIF_RATE_LIMIT);
  return fetchPage('trending', { offset, limit, rating: gifSettings(s).rating });
}

/**
 * Validate a GIF a client wants to post. GIFs our proxy returned are replaced by our own copy
 * (so a client can't rewrite the title or swap the URL); anything else must still be a well-formed
 * GIPHY media reference. Arbitrary URLs are always rejected.
 */
export function validateGif(s: WorkspaceSettings, input: unknown): Gif {
  requireGifs(s);
  const p = gifProblem(input);
  if (p) throw badRequest(p, 'invalid_gif');
  const g = input as Gif;
  const k = known.get(g.id);
  if (k) return k.gif;
  return { id: g.id, title: g.title.trim(), url: g.url, stillUrl: g.stillUrl, width: g.width, height: g.height };
}

/** Platform console "Test search": one uncached request with the current key. Never throws. */
export async function testGiphySearch(q: string): Promise<{ ok: boolean; message: string; count?: number }> {
  const key = giphyKey();
  if (!key) return { ok: false, message: 'No GIPHY API key is set.' };
  const u = new URL(`${giphyBase()}/v1/gifs/search`);
  u.searchParams.set('api_key', key);
  u.searchParams.set('q', q.trim().slice(0, 50) || 'hello');
  u.searchParams.set('limit', '5');
  u.searchParams.set('rating', 'g');
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
    if (res.status === 401 || res.status === 403) return { ok: false, message: `GIPHY rejected the API key (HTTP ${res.status}).` };
    if (res.status === 429) return { ok: false, message: 'GIPHY says this key is over its rate limit (HTTP 429).' };
    if (!res.ok) return { ok: false, message: `GIPHY returned HTTP ${res.status}.` };
    const body: any = await res.json().catch(() => null);
    const count = (Array.isArray(body?.data) ? body.data : []).map(fromGiphy).filter(Boolean).length;
    return { ok: true, message: `GIPHY answered with ${count} GIF${count === 1 ? '' : 's'}.`, count };
  } catch {
    return { ok: false, message: 'Could not reach GIPHY from the server.' };
  }
}
