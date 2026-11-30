import type { FastifyInstance } from 'fastify';
import { MAX_SNOOZE_DAYS, safeTz, snoozePresetTime, type InboxResponse } from '@huddle/shared';
import { one } from '../db';
import { badRequest } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { buildInbox, markDone, restore, snooze } from '../lib/inbox';
import { aiCapability, summarize } from '../lib/ai/summarize';
import { fillSharedPreviews } from '../lib/chan';

const Keys = z.array(z.string().min(3).max(200).regex(/^[a-z][a-z0-9_-]*:[A-Za-z0-9_.:-]+$/)).min(1).max(100);

/** Today inbox (triage) and AI catch-up. Everything is per caller; nothing here is shared. */
export async function inboxRoutes(app: FastifyInstance) {
  app.get('/inbox', async (req): Promise<InboxResponse> => {
    const t = req.tenant;
    const { items, snoozed } = await buildInbox(t);
    return { items: await fillSharedPreviews(t, items), snoozed, ai: await aiCapability(t) }; // chan: shared quotes
  });

  app.get('/inbox/count', async (req) => ({ count: (await buildInbox(req.tenant)).items.length }));

  app.post('/inbox/done', async (req) => {
    const { keys } = parse(z.object({ keys: Keys }).strict(), req.body);
    return { ok: true as const, keys: await markDone(req.tenant, keys) };
  });

  app.post('/inbox/snooze', async (req) => {
    const t = req.tenant;
    const b = parse(
      z
        .object({
          keys: Keys,
          preset: z.enum(['1h', '3h', 'tomorrow', 'next_week']).optional(),
          until: z.string().datetime({ offset: true }).optional(),
        })
        .strict()
        .refine((x) => !!x.preset !== !!x.until, 'Give a preset or a time'),
      req.body,
    );
    let until: Date;
    if (b.preset) {
      // Presets are in the person's own time zone ("tomorrow 9am" where they are).
      const u = await one(`SELECT timezone FROM users WHERE id=$1`, [t.userId]);
      until = snoozePresetTime(b.preset, new Date(), safeTz(u?.timezone));
    } else {
      until = new Date(b.until!);
      if (until.getTime() <= Date.now() + 30_000) throw badRequest('Pick a time in the future');
      if (until.getTime() > Date.now() + MAX_SNOOZE_DAYS * 86_400_000) throw badRequest(`You can snooze for up to ${MAX_SNOOZE_DAYS} days`);
    }
    const keys = await snooze(t, b.keys, until);
    return { snoozedUntil: until.toISOString(), keys };
  });

  app.post('/inbox/restore', async (req) => {
    const { keys } = parse(z.object({ keys: Keys }).strict(), req.body);
    await restore(req.tenant, keys);
    return { ok: true as const };
  });

  // ---- AI catch-up
  app.get('/ai', async (req) => aiCapability(req.tenant));

  app.post('/ai/summarize', async (req) => {
    const b = parse(
      z.discriminatedUnion('scope', [
        z.object({ scope: z.literal('channel'), channelId: z.string().uuid() }).strict(),
        z.object({ scope: z.literal('thread'), threadId: z.string().uuid() }).strict(),
        z.object({ scope: z.literal('today') }).strict(),
      ]),
      req.body,
    );
    return summarize(req.tenant, b);
  });
}
