import type { FastifyInstance } from 'fastify';
import { scopeHuddles } from '../lib/clients/huddles';
import { huddleSettings, liveKitUrlProblem, MAX_HUDDLE_PARTICIPANTS, NO_SECRET, type LiveKitIntegration, type LiveKitTestResult } from '@huddle/shared';
import { config } from '../config';
import { one, q } from '../db';
import { badRequest, forbidden } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { loadChannel, requireAdmin, resolveTenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { emit, rooms } from '../realtime';
import { hit } from '../lib/ratelimit';
import { platformAudit } from '../lib/platform';
import { livekitRuntime, saveSecrets, saveSettings } from '../lib/runtimeConfig';
import { platformSecretStatuses } from '../lib/secrets';
import { tracked } from '../lib/jobRuns';
import { requirePlatformAdmin } from './platform';
import {
  capabilityFor,
  endWorkspaceHuddles,
  handleWebhook,
  joinHuddle,
  loadHuddle,
  markLeft,
  ring,
  roomApi,
  startOrJoin,
  toHuddle,
  toHuddles,
} from '../lib/huddles';

/**
 * huddles: REST API. Registered once under /api:
 *   /w/:wid/huddles/*, /w/:wid/channels/:cid/huddle   members (resolveTenant), see lib/huddles.ts
 *   /platform/livekit*                                 platform admins (Integrations card)
 *   /huddles/livekit-webhook                           LiveKit → us, signed with the API secret
 */
export async function huddleRoutes(app: FastifyInstance) {
  // ---- LiveKit webhook. Needs the raw body (the signature covers its sha256), so it gets its own parser.
  await app.register(async (hook) => {
    hook.addContentTypeParser(['application/webhook+json', 'application/json'], { parseAs: 'string' }, (_req, body, done) => done(null, body));
    hook.post('/huddles/livekit-webhook', async (req) => {
      const body = typeof req.body === 'string' ? req.body : '';
      const auth = (req.headers.authorization as string | undefined) ?? (req.headers.authorize as string | undefined);
      // job_runs keeps the last delivery for Platform → Overview / Integrations (and its error, e.g. a bad signature).
      const result = await tracked('livekit_webhook', () => handleWebhook(body, auth));
      return { ok: true, result };
    });
  });

  // ---- workspace members
  await app.register(
    async (w) => {
      w.decorateRequest('tenant', null as any);
      w.addHook('preHandler', resolveTenant);

      w.get('/huddles/config', async (req) => ({ capability: capabilityFor(req.tenant.settings) }));

      // Live huddles in conversations you can see (members, or public channels for non-guests).
      w.get('/huddles', async (req) => {
        const t = req.tenant;
        const rows = await q(
          `SELECT h.* FROM huddles h JOIN channels c ON c.id = h.channel_id
           WHERE h.workspace_id=$1 AND h.ended_at IS NULL
             AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2)
                  OR (c.kind='public' AND $3::text <> 'guest'))
           ORDER BY h.started_at`,
          [t.workspace.id, t.userId, t.role],
        );
        return { huddles: await scopeHuddles(t, await toHuddles(rows)) }; // clients
      });

      w.get('/huddles/:hid', async (req) => {
        const { row } = await loadHuddle(req.tenant, (req.params as { hid: string }).hid);
        return { huddle: (await scopeHuddles(req.tenant, [await toHuddle(row)]))[0] };
      });

      w.get('/channels/:cid/huddle', async (req) => {
        const t = req.tenant;
        const { cid } = req.params as { cid: string };
        await loadChannel(t, cid);
        const row = await one(`SELECT * FROM huddles WHERE channel_id=$1 AND workspace_id=$2 AND ended_at IS NULL`, [cid, t.workspace.id]);
        return { huddle: row ? (await scopeHuddles(t, [await toHuddle(row)]))[0] : null };
      });

      w.post('/channels/:cid/huddle', async (req) => {
        hit(`huddle-join:${req.tenant.userId}`, { max: 30, windowMs: 60_000 });
        return startOrJoin(req.tenant, (req.params as { cid: string }).cid);
      });

      w.post('/huddles/:hid/join', async (req) => {
        hit(`huddle-join:${req.tenant.userId}`, { max: 30, windowMs: 60_000 });
        return joinHuddle(req.tenant, (req.params as { hid: string }).hid);
      });

      w.post('/huddles/:hid/leave', async (req) => {
        const t = req.tenant;
        const { row } = await loadHuddle(t, (req.params as { hid: string }).hid);
        const after = await markLeft(row.id, t.userId);
        emit()?.to(rooms.user(t.userId)).emit('huddle.ring.ended', { workspaceId: t.workspace.id, huddleId: row.id });
        return { huddle: after ?? (await toHuddle((await one(`SELECT * FROM huddles WHERE id=$1`, [row.id])) ?? row)) };
      });

      w.post('/huddles/:hid/invite', async (req) => {
        const t = req.tenant;
        const b = parse(z.object({ userIds: z.array(z.string().uuid()).min(1).max(50) }).strict(), req.body);
        const { row, channel } = await loadHuddle(t, (req.params as { hid: string }).hid);
        if (row.ended_at) throw badRequest('This huddle has ended', 'huddle_ended');
        if (!channel.isMember) throw forbidden('Join the conversation first');
        if (!capabilityFor(t.settings).available) throw forbidden('Huddles are turned off in this workspace');
        hit(`huddle-invite:${t.userId}`, { max: 30, windowMs: 60_000 });
        // Only people who can see the conversation: its members, or (public channels) anyone but guests.
        const ok = await q<{ user_id: string }>(
          `SELECT wm.user_id FROM workspace_members wm
           WHERE wm.workspace_id=$1 AND wm.user_id = ANY($2) AND wm.deactivated_at IS NULL
             AND (EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=$3 AND cm.user_id=wm.user_id)
                  OR ($4::text = 'public' AND wm.role <> 'guest'))`,
          [t.workspace.id, b.userIds, channel.id, channel.kind],
        );
        const allowed = ok.map((o) => o.user_id);
        const r = await ring(t, row, channel, allowed);
        return { rung: r.rung, skipped: [...r.skipped, ...b.userIds.filter((u) => !allowed.includes(u))] };
      });

      w.post('/huddles/:hid/decline', async (req, reply) => {
        const t = req.tenant;
        const { row } = await loadHuddle(t, (req.params as { hid: string }).hid);
        // Your other devices stop ringing; the caller sees "declined".
        emit()?.to(rooms.user(t.userId)).emit('huddle.ring.ended', { workspaceId: t.workspace.id, huddleId: row.id });
        emit()?.to(rooms.ch(row.channel_id)).emit('huddle.ring.ended', { workspaceId: t.workspace.id, huddleId: row.id, declinedBy: t.userId });
        reply.code(204);
      });

      // Admin → Huddles. Turning them off ends every live huddle (and disconnects everyone).
      w.put('/huddles/settings', async (req) => {
        const t = req.tenant;
        requireAdmin(t);
        const b = parse(z.object({ enabled: z.boolean(), maxParticipants: z.number().int().min(2).max(MAX_HUDDLE_PARTICIPANTS) }).strict(), req.body);
        const before = huddleSettings(t.settings);
        const row = await one(
          `UPDATE workspaces SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('huddles', $2::jsonb) WHERE id=$1 RETURNING settings`,
          [t.workspace.id, JSON.stringify(b)],
        );
        const settings = huddleSettings(row.settings);
        const ended = !settings.enabled ? await endWorkspaceHuddles(t.workspace.id) : 0;
        await audit(t.workspace.id, t.userId, 'settings.updated', { type: 'workspace', id: t.workspace.id }, { settings: { huddles: settings }, before: { huddles: before }, endedHuddles: ended });
        emit()?.to(rooms.ws(t.workspace.id)).emit('workspace.updated', { workspaceId: t.workspace.id });
        return { settings, capability: capabilityFor({ ...t.settings, huddles: settings }), ended };
      });
    },
    { prefix: '/w/:wid' },
  );

  // ---- platform console: Integrations → Huddles (LiveKit)
  await app.register(
    async (p) => {
      p.addHook('onRequest', requirePlatformAdmin);

      p.get('/livekit', async () => livekitIntegration());

      p.patch('/livekit', async (req) => {
        const b = parse(
          z
            .object({
              url: z.string().trim().max(500).nullable().optional(),
              apiUrl: z.string().trim().max(500).regex(/^(https?:\/\/\S+)?$/, 'The API URL must start with http:// or https://').nullable().optional(),
              apiKey: z.string().trim().max(200).regex(/^\S*$/, 'The API key can’t contain spaces').nullable().optional(),
              apiSecret: z.string().trim().min(16, 'The API secret looks too short').max(500).regex(/^\S+$/, 'The API secret can’t contain spaces').nullable().optional(),
            })
            .strict(),
          req.body,
        );
        if (b.url) {
          const problem = liveKitUrlProblem(b.url);
          if (problem) throw badRequest(problem, 'validation');
        }
        const changed: Record<string, string> = {};
        const settings: Parameters<typeof saveSettings>[0] = {};
        for (const k of ['url', 'apiUrl', 'apiKey'] as const) {
          const v = b[k];
          if (v === undefined) continue;
          settings[`livekit.${k}`] = v ? v : null;
          changed[`livekit.${k}`] = v || 'reset';
        }
        if (Object.keys(settings).length) await saveSettings(settings, req.auth!.userId);
        if (b.apiSecret !== undefined) {
          await saveSecrets({ 'livekit.apiSecret': b.apiSecret || null }, req.auth!.userId);
          changed['livekit.apiSecret'] = b.apiSecret ? 'replaced' : 'cleared'; // never the value
        }
        if (Object.keys(changed).length) await platformAudit(req, 'integrations.updated', null, { changed });
        return livekitIntegration();
      });

      p.post('/livekit/test', async (req): Promise<LiveKitTestResult> => {
        hit(`platform-livekit-test:${req.auth!.userId}`, { max: 20, windowMs: 10 * 60_000 });
        const api = roomApi();
        let result: LiveKitTestResult;
        if (!api) result = { ok: false, message: 'Set the LiveKit URL, API key and API secret first.' };
        else {
          const t0 = Date.now();
          try {
            const rooms = await withTimeout(api.listRooms(), 8000);
            const ms = Date.now() - t0;
            result = { ok: true, latencyMs: ms, message: `Connected to LiveKit in ${ms} ms (${rooms.length} active ${rooms.length === 1 ? 'room' : 'rooms'}). The key and secret were accepted.` };
          } catch (e: any) {
            const msg = String(e?.message ?? e).slice(0, 300);
            result = {
              ok: false,
              message: /401|unauthori|invalid token|signature/i.test(msg)
                ? `LiveKit refused the API key or secret (${msg}).`
                : `Couldn’t reach LiveKit at ${livekitRuntime().apiUrl.value}: ${msg}`,
            };
          }
        }
        await platformAudit(req, 'integrations.livekit_test', null, { ok: result.ok });
        return result;
      });
    },
    { prefix: '/platform' },
  );
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no answer within ${ms / 1000}s`)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

async function livekitIntegration(): Promise<LiveKitIntegration> {
  const rt = livekitRuntime();
  const st = (await platformSecretStatuses()).get('livekit.apiSecret');
  const envSecret = !!process.env.LIVEKIT_API_SECRET;
  const apiSecret = st?.set ? { ...st, source: 'db' as const } : { ...NO_SECRET, set: envSecret, source: envSecret ? ('env' as const) : ('none' as const) };
  const hook = await one(`SELECT last_finished_at FROM job_runs WHERE name='livekit_webhook' AND last_ok`).catch(() => null);
  return {
    url: rt.url.value,
    urlSource: rt.url.source,
    apiUrl: rt.apiUrl.value,
    apiUrlSource: rt.apiUrl.source,
    apiKey: rt.apiKey.value,
    apiKeySource: rt.apiKey.source,
    apiSecret,
    webhookUrl: `${config.apiPublicUrl}/api/huddles/livekit-webhook`,
    lastWebhookAt: hook?.last_finished_at ?? null,
    configured: rt.configured,
  };
}
