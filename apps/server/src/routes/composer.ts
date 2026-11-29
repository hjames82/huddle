import type { FastifyInstance } from 'fastify';
import {
  canAddCustomEmoji,
  canDeleteCustomEmoji,
  canRemoveLinkPreview,
  CUSTOM_EMOJI_MAX_BYTES,
  CUSTOM_EMOJI_NAME_RE,
  isStandardEmojiName,
  type CustomEmoji,
} from '@huddle/shared';
import { one, q } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { loadMessage } from '../lib/tenant';
import { audit } from '../lib/audit';
import { storage } from '../lib/storage';
import { broadcastMessage } from '../lib/unfurl';
import { emit, rooms } from '../realtime';

const MAX_CUSTOM_EMOJI = 5000;

const toCustomEmoji = (r: any): CustomEmoji => ({
  id: r.id,
  workspaceId: r.workspace_id,
  name: r.name,
  url: `/api/w/${r.workspace_id}/custom-emoji/${r.id}/image`,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

/** Identify the image type from its bytes — never trust the client's content type. */
function sniffImage(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export async function composerRoutes(app: FastifyInstance) {
  // ---- custom emoji
  app.get('/custom-emoji', async (req) => {
    const t = req.tenant;
    const rows = await q(`SELECT * FROM custom_emoji WHERE workspace_id=$1 ORDER BY name`, [t.workspace.id]);
    return { emoji: rows.map(toCustomEmoji) };
  });

  app.post('/custom-emoji', async (req) => {
    const t = req.tenant;
    if (!canAddCustomEmoji(t.role, t.settings)) throw forbidden('Only admins can add emoji in this workspace');
    const file = await req.file({ limits: { fileSize: CUSTOM_EMOJI_MAX_BYTES, fields: 5 } });
    if (!file) throw badRequest('No image');
    const rawName = (file.fields.name as { value?: unknown } | undefined)?.value;
    const name = String(rawName ?? '').trim().toLowerCase().replace(/^:|:$/g, '');
    const tooBig = () => badRequest('Emoji images must be 256 KB or smaller', 'file_too_large');
    const buf = await file.toBuffer().catch(() => {
      throw tooBig();
    });
    if (file.file.truncated) throw tooBig();
    if (!CUSTOM_EMOJI_NAME_RE.test(name)) throw badRequest('Names can use lowercase letters, numbers, - and _ (up to 30 characters)', 'validation');
    if (isStandardEmojiName(name)) throw conflict(`:${name}: is already a standard emoji`);
    const mime = sniffImage(buf);
    if (!mime) throw badRequest('Use a PNG, GIF, JPEG or WebP image', 'unsupported_type');
    const count = await one(`SELECT count(*)::int AS n FROM custom_emoji WHERE workspace_id=$1`, [t.workspace.id]);
    if (count.n >= MAX_CUSTOM_EMOJI) throw badRequest('This workspace has reached the custom emoji limit');
    if (await one(`SELECT 1 FROM custom_emoji WHERE workspace_id=$1 AND name=$2`, [t.workspace.id, name])) {
      throw conflict(`:${name}: already exists`);
    }
    const key = await storage.put(t.workspace.id, buf);
    const row = await one(
      `INSERT INTO custom_emoji (workspace_id, name, mime_type, size, storage_key, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (workspace_id, name) DO NOTHING RETURNING *`,
      [t.workspace.id, name, mime, buf.length, key, t.userId],
    );
    if (!row) {
      await storage.remove(key);
      throw conflict(`:${name}: already exists`);
    }
    await audit(t.workspace.id, t.userId, 'emoji.added', { type: 'emoji', id: row.id }, { name });
    emit()?.to(rooms.ws(t.workspace.id)).emit('emoji.updated', { workspaceId: t.workspace.id });
    return { emoji: toCustomEmoji(row) };
  });

  app.delete('/custom-emoji/:id', async (req, reply) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const row = await one(`SELECT * FROM custom_emoji WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
    if (!row) throw notFound('Emoji not found');
    if (!canDeleteCustomEmoji(t.role, t.userId, { createdBy: row.created_by })) throw forbidden('You can only remove emoji you added');
    await q(`DELETE FROM custom_emoji WHERE id=$1`, [id]);
    await storage.remove(row.storage_key);
    await audit(t.workspace.id, t.userId, 'emoji.removed', { type: 'emoji', id }, { name: row.name, addedBy: row.created_by });
    emit()?.to(rooms.ws(t.workspace.id)).emit('emoji.updated', { workspaceId: t.workspace.id });
    reply.code(204);
  });

  app.get('/custom-emoji/:id/image', async (req, reply) => {
    const t = req.tenant;
    const { id } = req.params as { id: string };
    const row = await one(`SELECT * FROM custom_emoji WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
    if (!row) throw notFound('Emoji not found');
    reply
      .header('Content-Type', row.mime_type)
      .header('Content-Disposition', `inline; filename="${row.name}"`)
      .header('Cache-Control', 'private, max-age=86400, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'");
    return reply.send(storage.stream(row.storage_key));
  });

  // ---- link previews
  app.post('/messages/:mid/previews/remove', async (req) => {
    const t = req.tenant;
    const { mid } = req.params as { mid: string };
    const { msg } = await loadMessage(t, mid);
    if (!canRemoveLinkPreview(t.userId, { userId: msg.user_id })) throw forbidden('Only the author can remove a preview');
    const { url } = parse(z.object({ url: z.string().min(1).max(4000) }), req.body);
    const r = await q(`UPDATE link_previews SET dismissed=true WHERE message_id=$1 AND url=$2 AND NOT dismissed RETURNING 1`, [mid, url]);
    if (!r.length) throw notFound('Preview not found');
    // The author is the caller, so the hydrated copy (incl. `saved`) is theirs.
    return { message: await broadcastMessage(t.workspace.id, mid) };
  });
}
