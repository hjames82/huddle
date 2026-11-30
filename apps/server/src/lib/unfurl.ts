import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';
import { extractUrls, MAX_LINK_PREVIEWS, parseCollabLink, parsePermalink, type LinkPreview } from '@huddle/shared';
import { one, q } from '../db';
import { hydrateMessages } from './serialize';
import { emit, rooms } from '../realtime';

/**
 * Link previews ("unfurls").
 *
 * After a message is saved and broadcast, up to 3 of its URLs are fetched in the background and
 * their OpenGraph / Twitter / <title> metadata is stored; clients get a `message.updated`.
 *
 * Fetching arbitrary URLs from the server is an SSRF risk, so every request:
 *   - is http(s) only, on a standard port, without credentials in the URL;
 *   - resolves DNS itself and refuses private, loopback, link-local, metadata, multicast and other
 *     non-public IPv4/IPv6 ranges, then connects to exactly the vetted address (no rebinding);
 *   - follows at most 3 redirects, re-checking each hop;
 *   - has a 5 second overall deadline, reads at most 1 MB (after decompression), and only
 *     accepts text/html.
 */

export const UNFURL_LIMITS = { timeoutMs: 5000, maxBytes: 1024 * 1024, maxRedirects: 3 };
const ALLOWED_PORTS = new Set(['', '80', '443', '8080', '8443']);
const USER_AGENT = 'HuddleBot/1.0 (+link previews)';

// Separate lists: a BlockList also matches IPv4 addresses against IPv6 (mapped) rules.
const blockV4 = new net.BlockList();
const blockV6 = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT (and some cloud metadata, e.g. 100.100.100.200)
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, incl. 169.254.169.254 metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
] as const)
  blockV4.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 96], // unspecified, loopback, IPv4-compatible
  ['::ffff:0:0', 96], // IPv4-mapped
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (can embed private IPv4)
  ['fc00::', 7], // unique local (incl. fd00:ec2::254 metadata)
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local
  ['ff00::', 8], // multicast
] as const)
  blockV6.addSubnet(a, p, 'ipv6');

/** True for any address a link preview must never reach. */
export function isBlockedIp(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').split('%')[0];
  const v = net.isIP(ip);
  if (v === 4) return blockV4.check(ip, 'ipv4');
  if (v === 6) return blockV6.check(ip, 'ipv6');
  return true;
}

/** Hosts tests may reach (e.g. a local fixture server). Never honoured outside NODE_ENV=test. */
function testAllowed(hostname: string): boolean {
  if (process.env.NODE_ENV !== 'test') return false;
  const list = (process.env.UNFURL_TEST_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.includes(hostname);
}

export class UnfurlError extends Error {}

export function vetUrl(u: URL): { host: string; allowAny: boolean } {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UnfurlError('unsupported protocol');
  if (u.username || u.password) throw new UnfurlError('credentials in URL');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const allowAny = testAllowed(host);
  if (!allowAny) {
    if (!ALLOWED_PORTS.has(u.port)) throw new UnfurlError('port not allowed');
    if (net.isIP(host) && isBlockedIp(host)) throw new UnfurlError('address not allowed');
    if (!host.includes('.') && !net.isIP(host)) throw new UnfurlError('host not allowed');
  }
  return { host, allowAny };
}

type LookupCb = (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

/** dns.lookup that fails closed if *any* resolved address is non-public. */
export function guardedLookup(allowAny: boolean) {
  return (hostname: string, options: dns.LookupOptions, cb: LookupCb) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!allowAny && (addrs.length === 0 || addrs.some((a) => isBlockedIp(a.address)))) {
        return cb(Object.assign(new UnfurlError(`refusing to connect to ${hostname}`), { code: 'EBLOCKED' }));
      }
      const list = options.family ? addrs.filter((a) => a.family === options.family) : addrs;
      if (!list.length) return cb(Object.assign(new Error('no address'), { code: 'ENOTFOUND' }));
      if (options.all) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

interface Hop {
  status: number;
  headers: http.IncomingHttpHeaders;
  res: http.IncomingMessage;
}

function requestOnce(u: URL, deadline: number, signal: AbortSignal, extraHeaders: Record<string, string> = {}): Promise<Hop> {
  const { allowAny } = vetUrl(u);
  const mod = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      u,
      {
        method: 'GET',
        agent: false,
        lookup: guardedLookup(allowAny) as unknown as net.LookupFunction,
        timeout: Math.max(1, deadline - Date.now()),
        signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'Accept-Encoding': 'gzip, deflate, br',
          'Accept-Language': 'en',
          ...extraHeaders,
        },
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, res }),
    );
    req.on('timeout', () => req.destroy(new UnfurlError('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function readBody(res: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
  let stream: Readable = res;
  if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
  else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
  else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const b = chunk as Buffer;
      const room = maxBytes - size;
      chunks.push(b.length > room ? b.subarray(0, room) : b);
      size += Math.min(b.length, room);
      if (size >= maxBytes) break; // enough for <head>; stop downloading
    }
  } catch (e) {
    if (!size) throw e;
  } finally {
    res.destroy();
    if (stream !== res) stream.destroy();
  }
  return Buffer.concat(chunks);
}

/**
 * Fetch a page's HTML with all SSRF protections. Returns null for non-HTML or error responses.
 * Throws UnfurlError for refused destinations.
 */
export async function safeFetchHtml(url: string, limits = UNFURL_LIMITS): Promise<{ url: string; html: string } | null> {
  const deadline = Date.now() + limits.timeoutMs;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new UnfurlError('timeout')), limits.timeoutMs);
  try {
    let current = new URL(url);
    for (let hop = 0; ; hop++) {
      const { status, headers, res } = await requestOnce(current, deadline, ac.signal);
      if ([301, 302, 303, 307, 308].includes(status)) {
        res.destroy();
        if (hop >= limits.maxRedirects) throw new UnfurlError('too many redirects');
        if (!headers.location) return null;
        current = new URL(headers.location, current);
        continue;
      }
      const type = String(headers['content-type'] ?? '').toLowerCase();
      if (status < 200 || status >= 300 || !/^(text\/html|application\/xhtml\+xml)\b/.test(type)) {
        res.destroy();
        return null;
      }
      const buf = await readBody(res, limits.maxBytes);
      if (ac.signal.aborted) throw new UnfurlError('timeout');
      const charset = /charset=["']?([\w-]+)/.exec(type)?.[1] ?? 'utf-8';
      let html: string;
      try {
        html = new TextDecoder(charset).decode(buf);
      } catch {
        html = new TextDecoder('utf-8').decode(buf);
      }
      return { url: current.toString(), html };
    }
  } finally {
    clearTimeout(timer);
  }
}

// ---- dataio: the same SSRF protections for feeds and file downloads.
export interface SafeResponse {
  url: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/**
 * GET a URL with every protection above (public addresses only, vetted ports, re-checked redirects,
 * deadline, size cap). `accept` filters content types; a 304 is returned as-is (empty body) so callers
 * can use conditional requests. Bodies over `maxBytes` are refused (null), not truncated.
 */
export async function safeFetch(
  url: string,
  o: { headers?: Record<string, string>; accept?: RegExp; maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<SafeResponse | null> {
  const timeoutMs = o.timeoutMs ?? 10_000;
  const maxBytes = o.maxBytes ?? UNFURL_LIMITS.maxBytes;
  const deadline = Date.now() + timeoutMs;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new UnfurlError('timeout')), timeoutMs);
  try {
    let current = new URL(url);
    for (let hop = 0; ; hop++) {
      const { status, headers, res } = await requestOnce(current, deadline, ac.signal, { 'User-Agent': 'HuddleBot/1.0 (+feeds)', ...o.headers });
      if ([301, 302, 303, 307, 308].includes(status)) {
        res.destroy();
        if (hop >= (o.maxRedirects ?? UNFURL_LIMITS.maxRedirects)) throw new UnfurlError('too many redirects');
        if (!headers.location) return null;
        current = new URL(headers.location, current);
        continue;
      }
      if (status === 304) {
        res.destroy();
        return { url: current.toString(), status, headers, body: Buffer.alloc(0) };
      }
      const type = String(headers['content-type'] ?? '').toLowerCase();
      if (status < 200 || status >= 300 || (o.accept && !o.accept.test(type))) {
        res.destroy();
        return { url: current.toString(), status: status >= 200 && status < 300 ? 415 : status, headers, body: Buffer.alloc(0) };
      }
      const declared = Number(headers['content-length'] ?? 0);
      if (declared > maxBytes) {
        res.destroy();
        return null;
      }
      const body = await readBody(res, maxBytes + 1);
      if (ac.signal.aborted) throw new UnfurlError('timeout');
      if (body.length > maxBytes) return null;
      return { url: current.toString(), status, headers, body };
    }
  } finally {
    clearTimeout(timer);
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8}|#39);/gi, (all, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x') || (k.startsWith('#') && k !== '#39')) {
      const cp = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
    }
    return ENTITIES[k] ?? all;
  });
}
const clean = (s: string | undefined, max: number) => {
  const v = decodeEntities(s ?? '').replace(/\s+/g, ' ').trim();
  return v.length > max ? `${v.slice(0, max - 1).trimEnd()}…` : v;
};

/** Extract preview metadata from HTML. Null when the page has neither a title nor a description. */
export function parseMeta(html: string, pageUrl: string): LinkPreview | null {
  const end = html.search(/<\/head\s*>/i);
  const head = end === -1 ? html : html.slice(0, end);
  const meta = new Map<string, string>();
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs: Record<string, string> = {};
    for (const a of tag.matchAll(/([a-z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
    }
    const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (key && attrs.content !== undefined && !meta.has(key)) meta.set(key, attrs.content);
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  const title = clean(meta.get('og:title') ?? meta.get('twitter:title') ?? titleTag, 200);
  const description = clean(meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description'), 400);
  if (!title && !description) return null;
  const page = new URL(pageUrl);
  let imageUrl: string | null = null;
  const img = meta.get('og:image:secure_url') ?? meta.get('og:image') ?? meta.get('og:image:url') ?? meta.get('twitter:image') ?? meta.get('twitter:image:src');
  if (img) {
    try {
      const u = new URL(decodeEntities(img.trim()), page);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && u.toString().length <= 2000) imageUrl = u.toString();
    } catch {
      /* ignore bad image URLs */
    }
  }
  const siteName = clean(meta.get('og:site_name') ?? meta.get('application-name'), 80) || page.hostname.replace(/^www\./, '');
  return { url: pageUrl, title, description, imageUrl, siteName };
}

/** Fetch + parse one URL; null on any failure (previews are best-effort). */
export async function fetchPreview(url: string): Promise<LinkPreview | null> {
  try {
    const r = await safeFetchHtml(url);
    if (!r) return null;
    const p = parseMeta(r.html, r.url);
    return p ? { ...p, url } : null;
  } catch {
    return null;
  }
}

// Keep the number of concurrent outbound fetches bounded.
const MAX_CONCURRENT = 8;
let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

const inflight = new Set<Promise<void>>();
/** Resolves when all background unfurls have finished (tests, graceful shutdown). */
export async function unfurlsSettled() {
  while (inflight.size) await Promise.allSettled([...inflight]);
}

/**
 * Bring a message's previews in line with its body: drop previews for URLs that are gone,
 * fetch new ones, and broadcast `message.updated` if anything changed. Runs in the background.
 */
export function scheduleUnfurl(workspaceId: string, messageId: string, body: string) {
  if (process.env.UNFURL_DISABLED === '1') return;
  // Message permalinks are shown as quotes (threads feature), not fetched as web pages.
  const urls = extractUrls(body)
    .filter((u) => !parsePermalink(u) && !parseCollabLink(u)) // collab: canvas/list links render as cards
    .slice(0, MAX_LINK_PREVIEWS);
  // Start a moment later so the author's own HTTP response (which carries the message without
  // previews) reaches their client before the `message.updated` that adds them.
  const delay = Number(process.env.UNFURL_DELAY_MS ?? 750);
  const p = new Promise((r) => setTimeout(r, delay))
    .then(() => syncPreviews(workspaceId, messageId, urls))
    .catch(() => {})
    .finally(() => inflight.delete(p));
  inflight.add(p);
}

async function syncPreviews(workspaceId: string, messageId: string, urls: string[]) {
  const removed = await q(`DELETE FROM link_previews WHERE message_id=$1 AND NOT (url = ANY($2)) RETURNING url`, [messageId, urls]);
  const have = new Set((await q(`SELECT url FROM link_previews WHERE message_id=$1`, [messageId])).map((r) => r.url));
  const todo = urls.filter((u) => !have.has(u));
  let added = 0;
  await Promise.all(
    todo.map(async (url) => {
      // Reuse a recent preview of the same URL in this workspace instead of fetching again.
      const cached = await one(
        `SELECT title, description, image_url, site_name FROM link_previews
         WHERE workspace_id=$1 AND url=$2 AND created_at > now() - interval '1 hour' ORDER BY created_at DESC LIMIT 1`,
        [workspaceId, url],
      );
      const p: LinkPreview | null = cached
        ? { url, title: cached.title, description: cached.description, imageUrl: cached.image_url, siteName: cached.site_name }
        : await limited(() => fetchPreview(url));
      if (!p) return;
      const r = await q(
        `INSERT INTO link_previews (message_id, workspace_id, url, position, title, description, image_url, site_name)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE EXISTS (SELECT 1 FROM messages WHERE id=$1 AND workspace_id=$2)
         ON CONFLICT DO NOTHING RETURNING 1`,
        [messageId, workspaceId, url, urls.indexOf(url), p.title, p.description, p.imageUrl, p.siteName],
      );
      added += r.length;
    }),
  );
  if (added || removed.length) await broadcastMessage(workspaceId, messageId);
}

export async function broadcastMessage(workspaceId: string, messageId: string) {
  const row = await one(`SELECT * FROM messages WHERE id=$1 AND workspace_id=$2`, [messageId, workspaceId]);
  if (!row) return null;
  const [message] = await hydrateMessages([row], row.user_id, undefined, { raw: true });
  emit()?.to(rooms.ch(row.channel_id)).emit('message.updated', { message: { ...message, saved: undefined } });
  return message;
}
