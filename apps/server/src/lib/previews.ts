import type { LinkPreview } from '@huddle/shared';
import { q, type Queryable } from '../db';

/** Visible (not dismissed) link previews for a batch of messages, in body order. */
export async function previewsFor(messageIds: string[], db?: Queryable): Promise<Map<string, LinkPreview[]>> {
  const map = new Map<string, LinkPreview[]>();
  if (messageIds.length === 0) return map;
  const rows = await q(
    `SELECT * FROM link_previews WHERE message_id = ANY($1) AND NOT dismissed ORDER BY position, created_at`,
    [messageIds],
    db,
  );
  for (const r of rows) {
    if (!map.has(r.message_id)) map.set(r.message_id, []);
    map.get(r.message_id)!.push({ url: r.url, title: r.title, description: r.description, imageUrl: r.image_url, siteName: r.site_name });
  }
  return map;
}
