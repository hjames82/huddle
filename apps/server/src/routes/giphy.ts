import type { FastifyInstance } from 'fastify';
import type { GifPreview } from '@huddle/shared';
import { one } from '../db';
import { requireUser } from '../lib/auth';
import { notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { resolveTenant } from '../lib/tenant';
import { toUser } from '../lib/serialize';
import { capabilityFor, searchGifs, trendingGifs } from '../lib/giphy';
import { registerCommandProvider, type CommandDef } from '../commands/registry';
import { profileRoutes } from './giphy-profiles';

declare module '../commands/registry' {
  interface CommandResult {
    /** `/giphy` preview: shown only to the sender with Send / Shuffle / Cancel. */
    gif?: GifPreview;
  }
}

const giphyCommand: CommandDef = {
  name: 'giphy',
  usage: '/giphy [search]',
  description: 'Find a GIF and preview it before sending, e.g. /giphy high five',
  source: 'builtin',
  async handler(ctx) {
    const query = ctx.args.replace(/\s+/g, ' ').trim();
    if (!query) return { ok: false, reply: 'Usage: `/giphy high five`' };
    const page = await searchGifs(ctx.t.settings, ctx.t.userId, query, 0, 25);
    if (!page.gifs.length) return { ok: false, reply: `No GIFs found for “${query.slice(0, 50)}”. Try different words.` };
    const gif = page.gifs[Math.floor(Math.random() * page.gifs.length)];
    return { reply: `GIF preview for “${query.slice(0, 50)}”`, gif: { query: query.slice(0, 50), gif } };
  },
};
// Only offered where GIFs are configured and allowed, so it disappears from the menu otherwise.
registerCommandProvider(async (t) => (capabilityFor(t.settings).available ? [giphyCommand] : []));

const Page = z.object({ offset: z.coerce.number().int().min(0).max(4999).default(0), limit: z.coerce.number().int().min(1).max(50).default(24) });

/** GIF search proxy and GIF preferences, plus the enhanced-profile routes. Registered once under /api. */
export async function giphyRoutes(app: FastifyInstance) {
  // ---- account level
  app.put('/me/gif-prefs', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ autoplayGifs: z.boolean() }).strict(), req.body);
    const row = await one(`UPDATE users SET ui_prefs = ui_prefs || jsonb_build_object('autoplayGifs', $2::boolean) WHERE id=$1 RETURNING *`, [uid, b.autoplayGifs]);
    if (!row) throw notFound();
    return { user: toUser(row) };
  });

  // ---- workspace level (membership checked by resolveTenant)
  await app.register(
    async (w) => {
      w.decorateRequest('tenant', null as any);
      w.addHook('preHandler', resolveTenant);

      w.get('/gifs/config', async (req) => ({ capability: capabilityFor(req.tenant.settings) }));

      w.get('/gifs/search', async (req) => {
        const t = req.tenant;
        const b = parse(Page.extend({ q: z.string().max(200).default('') }), req.query);
        return searchGifs(t.settings, t.userId, b.q, b.offset, b.limit);
      });

      w.get('/gifs/trending', async (req) => {
        const t = req.tenant;
        const b = parse(Page, req.query);
        return trendingGifs(t.settings, t.userId, b.offset, b.limit);
      });

      await w.register(profileRoutes);
    },
    { prefix: '/w/:wid' },
  );
}
