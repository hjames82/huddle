import { createHash } from 'node:crypto';
import { DATAIO_LIMITS, mergeSettings, DEFAULT_WORKSPACE_SETTINGS, type ChannelFeed } from '@huddle/shared';
import { one, q } from '../../db';
import { safeFetch, UnfurlError } from '../unfurl';
import { botPost, defuseTokens } from './post';
import { decodeEntities, htmlToText, linkLabel, truncate } from './text';

/**
 * RSS 2.0 / RSS 1.0 (RDF) / Atom feeds into channels.
 *
 * Fetching uses the link-preview SSRF protections (public addresses only, vetted redirects, size
 * and time limits). Polls are conditional (ETag / Last-Modified); items are remembered by guid
 * (or id, link, or a hash of title+date) so nothing is posted twice, and at most
 * DATAIO_LIMITS.maxFeedItemsPerPoll new items are posted per poll — older new ones are only remembered.
 * Subscribing remembers what's in the feed already, so only items published afterwards are posted.
 */

export interface FeedItem {
  guid: string;
  title: string;
  link: string | null;
  summary: string;
  published: string | null;
}

const MAX_FEED_BYTES = 3 * 1024 * 1024;
const ACCEPT = 'application/rss+xml, application/atom+xml, application/rdf+xml;q=0.9, application/xml;q=0.8, text/xml;q=0.8, */*;q=0.1';

function unwrap(s: string) {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(s);
  return cdata ? cdata[1] : decodeEntities(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
}

function tag(block: string, names: string[]): string | null {
  for (const n of names) {
    const re = new RegExp(`<${n.replace(':', '\\:')}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${n.replace(':', '\\:')}\\s*>)`, 'i');
    const m = re.exec(block);
    if (m && m[1] !== undefined) return unwrap(m[1]).trim();
  }
  return null;
}

function attr(tagText: string, name: string) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tagText);
  return m ? decodeEntities(m[1] ?? m[2] ?? '') : null;
}

function atomLink(block: string): string | null {
  const links = block.match(/<link\b[^>]*>/gi) ?? [];
  const pick = links.find((l) => !attr(l, 'rel') || attr(l, 'rel') === 'alternate') ?? links[0];
  return pick ? attr(pick, 'href') : null;
}

const httpUrl = (u: string | null | undefined, base: string) => {
  if (!u) return null;
  try {
    const x = new URL(u.trim(), base);
    return x.protocol === 'http:' || x.protocol === 'https:' ? x.toString() : null;
  } catch {
    return null;
  }
};

/** Parse RSS or Atom XML. Null when the document isn't a feed. Never expands custom entities. */
export function parseFeed(xmlRaw: string, baseUrl: string): { title: string; items: FeedItem[] } | null {
  const xml = xmlRaw.replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[\s\S]*?(\[[\s\S]*?\])?\s*>/i, '');
  const isAtom = /<feed\b[^>]*>/i.test(xml) && !/<rss\b/i.test(xml);
  const isRss = /<(rss|rdf:RDF)\b/i.test(xml);
  if (!isAtom && !isRss) return null;
  const blocks = xml.match(isAtom ? /<entry\b[^>]*>[\s\S]*?<\/entry\s*>/gi : /<item\b[^>]*>[\s\S]*?<\/item\s*>/gi) ?? [];
  const head = xml.replace(isAtom ? /<entry\b[\s\S]*?<\/entry\s*>/gi : /<item\b[\s\S]*?<\/item\s*>/gi, '');
  const title = truncate(htmlToText(tag(head, ['title']) ?? ''), 200);
  const items: FeedItem[] = [];
  for (const b of blocks.slice(0, 300)) {
    const t = truncate(htmlToText(tag(b, ['title']) ?? ''), 300);
    const link = httpUrl(isAtom ? atomLink(b) : tag(b, ['link']) ?? attr(b.match(/<item\b[^>]*>/i)?.[0] ?? '', 'rdf:about'), baseUrl);
    const rawSummary = tag(b, isAtom ? ['summary', 'content'] : ['description', 'content:encoded', 'summary']) ?? '';
    const published = tag(b, isAtom ? ['published', 'updated'] : ['pubDate', 'dc:date', 'published', 'updated']);
    const date = published && !isNaN(Date.parse(published)) ? new Date(published).toISOString() : null;
    const id = tag(b, isAtom ? ['id'] : ['guid']) || link || createHash('sha256').update(`${t}|${published ?? ''}`).digest('hex');
    if (!t && !link) continue;
    items.push({ guid: id.slice(0, 500), title: t, link, summary: truncate(htmlToText(rawSummary), 300), published: date });
  }
  return { title, items };
}

export class FeedError extends Error {}

/** Fetch (conditionally) and parse a feed. `notModified` on 304. */
export async function fetchFeed(url: string, cache: { etag?: string | null; lastModified?: string | null } = {}) {
  const headers: Record<string, string> = { Accept: ACCEPT };
  if (cache.etag) headers['If-None-Match'] = cache.etag;
  if (cache.lastModified) headers['If-Modified-Since'] = cache.lastModified;
  let r;
  try {
    r = await safeFetch(url, { headers, maxBytes: MAX_FEED_BYTES, timeoutMs: 10_000 });
  } catch (e) {
    if (e instanceof UnfurlError || (e as any)?.code === 'EBLOCKED') throw new FeedError('That address can’t be reached from the server.');
    throw new FeedError('Couldn’t reach the feed.');
  }
  if (!r) throw new FeedError('The feed is too large.');
  if (r.status === 304) return { notModified: true as const };
  if (r.status !== 200) throw new FeedError(`The feed answered with HTTP ${r.status}.`);
  const charset = /charset=["']?([\w-]+)/i.exec(String(r.headers['content-type'] ?? ''))?.[1] ?? /<\?xml[^>]*encoding=["']([\w-]+)/i.exec(r.body.subarray(0, 200).toString('latin1'))?.[1] ?? 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(charset).decode(r.body);
  } catch {
    text = r.body.toString('utf8');
  }
  const feed = parseFeed(text, r.url);
  if (!feed) throw new FeedError('That address isn’t an RSS or Atom feed.');
  return {
    notModified: false as const,
    feed,
    etag: (r.headers.etag as string | undefined) ?? null,
    lastModified: (r.headers['last-modified'] as string | undefined) ?? null,
  };
}

export function toFeed(r: any): ChannelFeed {
  return {
    id: r.id,
    channelId: r.channel_id,
    url: r.url,
    title: r.title || r.url,
    createdBy: r.created_by,
    createdAt: r.created_at,
    lastPolledAt: r.last_polled_at,
    lastItemAt: r.last_item_at,
    lastError: r.last_error,
    paused: r.paused,
  };
}

function itemBody(feedTitle: string, it: FeedItem) {
  const title = linkLabel(defuseTokens(it.title || it.link || 'New item'), 250);
  const head = it.link ? `*[${title}](${it.link})*` : `*${title}*`;
  const summary = it.summary && it.summary !== it.title ? defuseTokens(it.summary) : '';
  return [head, summary, feedTitle ? `_${defuseTokens(truncate(feedTitle, 120)).replace(/_/g, ' ')}_` : ''].filter(Boolean).join('\n');
}

/** Remember items; returns the ones never seen before (atomic, so concurrent polls can't double-post). */
async function remember(feedId: string, items: FeedItem[]) {
  if (!items.length) return [];
  const rows = await q<{ guid: string }>(
    `INSERT INTO dataio_feed_items (feed_id, guid) SELECT $1, g FROM unnest($2::text[]) g ON CONFLICT DO NOTHING RETURNING guid`,
    [feedId, items.map((i) => i.guid)],
  );
  const fresh = new Set(rows.map((r) => r.guid));
  return items.filter((i) => fresh.has(i.guid));
}

/** Poll one feed row now. Posts new items unless `seed` (first subscription). */
export async function pollFeed(feed: any, opts: { seed?: boolean } = {}) {
  try {
    const r = await fetchFeed(feed.url, { etag: feed.etag, lastModified: feed.last_modified });
    if (r.notModified) {
      await q(`UPDATE dataio_feeds SET last_polled_at=now(), next_poll_at=now() + make_interval(mins => $2), last_error=NULL, error_count=0 WHERE id=$1`, [feed.id, DATAIO_LIMITS.feedPollMinutes]);
      return { posted: 0, title: feed.title as string };
    }
    // Unique by guid within one poll too.
    const seen = new Set<string>();
    const items = r.feed.items.filter((i) => !seen.has(i.guid) && seen.add(i.guid));
    const fresh = await remember(feed.id, items);
    let posted = 0;
    const ch = await one(
      `SELECT c.is_archived, w.settings FROM channels c JOIN workspaces w ON w.id=c.workspace_id WHERE c.id=$1 AND c.workspace_id=$2`,
      [feed.channel_id, feed.workspace_id],
    );
    const allowed = ch && !ch.is_archived && mergeSettings(DEFAULT_WORKSPACE_SETTINGS, ch.settings).channelFeeds;
    if (!opts.seed && allowed && fresh.length) {
      // Oldest first, and only the newest few.
      const ordered = [...fresh].sort((a, b) => (a.published ?? '').localeCompare(b.published ?? '')).slice(-DATAIO_LIMITS.maxFeedItemsPerPoll);
      for (const it of ordered) {
        const m = await botPost(feed.workspace_id, feed.channel_id, 'feeds', itemBody(r.feed.title || feed.title, it));
        await q(`UPDATE dataio_feed_items SET message_id=$3 WHERE feed_id=$1 AND guid=$2`, [feed.id, it.guid, m.id]);
        posted++;
      }
    }
    await q(
      `UPDATE dataio_feeds SET title = CASE WHEN $2 <> '' THEN $2 ELSE title END, etag=$3, last_modified=$4, last_polled_at=now(),
         last_item_at = CASE WHEN $5 THEN now() ELSE last_item_at END,
         next_poll_at = now() + make_interval(mins => $6), last_error=NULL, error_count=0, paused=false WHERE id=$1`,
      [feed.id, r.feed.title.slice(0, 200), r.etag, r.lastModified, posted > 0, DATAIO_LIMITS.feedPollMinutes],
    );
    return { posted, title: r.feed.title || feed.title };
  } catch (e: any) {
    const msg = e instanceof FeedError ? e.message : 'Couldn’t read the feed.';
    // Back off: 10 min, 20, 40 … up to 6 hours; pause after 20 failures in a row.
    await q(
      `UPDATE dataio_feeds SET last_polled_at=now(), last_error=$2, error_count=error_count+1,
         next_poll_at = now() + make_interval(mins => LEAST(360, $3 * power(2, LEAST(error_count, 6))::int)),
         paused = error_count + 1 >= 20 WHERE id=$1`,
      [feed.id, msg, DATAIO_LIMITS.feedPollMinutes],
    );
    throw e instanceof FeedError ? e : new FeedError(msg);
  }
}

/** Poll every feed that's due (called each minute; feeds are due every 10 minutes). */
export async function pollDueFeeds(limit = 25) {
  const due = await q(
    `UPDATE dataio_feeds SET next_poll_at = now() + interval '5 minutes'
     WHERE id IN (SELECT id FROM dataio_feeds WHERE NOT paused AND next_poll_at <= now() ORDER BY next_poll_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [limit],
  );
  let posted = 0;
  const queue = [...due];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        posted += await pollFeed(f).then((r) => r.posted, () => 0);
      }
    }),
  );
  return posted;
}
