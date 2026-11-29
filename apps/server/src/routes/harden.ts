import type { FastifyInstance } from 'fastify';
import { q } from '../db';
import { notFound } from '../lib/errors';
import { requireAdmin } from '../lib/tenant';

const UUID = /^[0-9a-f-]{36}$/;

/** harden: admin helpers for the security fixes (under /w/:wid). */
export async function hardenRoutes(app: FastifyInstance) {
  /** Admin: the public/private channels someone is in (the "keep these channels" step when making them a guest). */
  app.get('/members/:uid/channels', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { uid } = req.params as { uid: string };
    if (!UUID.test(uid)) throw notFound('Member not found');
    const rows = await q<{ channel_id: string }>(
      `SELECT cm.channel_id FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
       WHERE cm.workspace_id=$1 AND cm.user_id=$2 AND c.kind IN ('public','private')`,
      [t.workspace.id, uid],
    );
    return { channelIds: rows.map((r) => r.channel_id) };
  });
}
