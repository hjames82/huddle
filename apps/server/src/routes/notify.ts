import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { isDndActive, MAX_KEYWORDS, MAX_KEYWORD_LENGTH, normalizeKeywords, type NotificationPayload, type PushStatus } from '@huddle/shared';
import { one, q } from '../db';
import { requireUser } from '../lib/auth';
import { badRequest, notFound } from '../lib/errors';
import { resolveTenant } from '../lib/tenant';
import { parse, z } from '../lib/validate';
import { emit, rooms } from '../realtime';
import { badgeCount, deliver, loadPrefs, savePrefs, vapidKeys, verifyUnsubscribeToken } from '../lib/notify';
import { EXPO_TOKEN_RE } from '../lib/notify/expo';
import { APNS_TOKEN_RE } from '../lib/notify/apns';
import { allowedEndpoint } from '../lib/notify/webpush';
import { notifyConfig } from '../lib/notify/config';

const MAX_DEVICES = 20;

const PrefsPatch = z
  .object({
    level: z.enum(['all', 'mentions', 'none']),
    threadReplies: z.boolean(),
    keywords: z.array(z.string().max(MAX_KEYWORD_LENGTH * 2)).max(MAX_KEYWORDS * 2),
    sounds: z.boolean(),
    mobilePush: z.boolean(),
    webPush: z.boolean(),
    email: z.enum(['off', '15m', '1h', 'daily']),
  })
  .partial()
  .strict();

async function pushStatus(userId: string): Promise<PushStatus> {
  const r = await one(
    `SELECT (SELECT count(*) FROM push_devices WHERE user_id=$1) AS devices, (SELECT count(*) FROM web_push_subscriptions WHERE user_id=$1) AS subs`,
    [userId],
  );
  return {
    mobileDevices: Number(r.devices),
    webSubscriptions: Number(r.subs),
    vapidPublicKey: notifyConfig.pushDisabled ? null : (await vapidKeys()).publicKey,
    emailConfigured: notifyConfig.emailConfigured,
  };
}

/** Keep only the newest MAX_DEVICES rows of a per-user device table. */
async function capDevices(table: 'push_devices' | 'web_push_subscriptions', userId: string) {
  await q(
    `DELETE FROM ${table} WHERE user_id=$1 AND id NOT IN (SELECT id FROM ${table} WHERE user_id=$1 ORDER BY created_at DESC LIMIT ${MAX_DEVICES})`,
    [userId],
  );
}

export async function notifyRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- devices (per account, not per workspace)
  app.post('/notify/push-tokens', async (req, reply) => {
    const uid = requireUser(req);
    const b = parse(
      z
        .object({
          token: z.string().trim().max(260),
          platform: z.enum(['ios', 'android', 'web', 'unknown']).default('unknown'),
          // ios: 'apns' = a native APNs device token (hex) from an app built without Expo's services.
          kind: z.enum(['expo', 'apns']).default('expo'),
        })
        .strict()
        .superRefine((v, ctx) => {
          if (v.kind === 'expo' && !EXPO_TOKEN_RE.test(v.token)) ctx.addIssue({ code: 'custom', path: ['token'], message: 'not an Expo push token' });
          if (v.kind === 'apns' && !APNS_TOKEN_RE.test(v.token.toLowerCase())) ctx.addIssue({ code: 'custom', path: ['token'], message: 'not an APNs device token' });
          if (v.kind === 'apns' && v.platform !== 'ios') ctx.addIssue({ code: 'custom', path: ['platform'], message: 'APNs tokens are for iOS' });
        }),
      req.body,
    );
    const token = b.kind === 'apns' ? b.token.toLowerCase() : b.token;
    // A device belongs to whoever signed in on it most recently.
    await q(
      `INSERT INTO push_devices (user_id, token, platform, kind) VALUES ($1,$2,$3,$4)
       ON CONFLICT (token) DO UPDATE SET user_id=EXCLUDED.user_id, platform=EXCLUDED.platform, kind=EXCLUDED.kind, created_at=CASE WHEN push_devices.user_id = EXCLUDED.user_id THEN push_devices.created_at ELSE now() END`,
      [uid, token, b.platform, b.kind],
    );
    await capDevices('push_devices', uid);
    reply.code(204);
  });

  app.delete('/notify/push-tokens', async (req, reply) => {
    const uid = requireUser(req);
    const b = parse(z.object({ token: z.string().max(260) }), req.body);
    await q(`DELETE FROM push_devices WHERE user_id=$1 AND (token=$2 OR (kind='apns' AND token=lower($2)))`, [uid, b.token]);
    reply.code(204);
  });

  app.get('/notify/badge', async (req) => {
    const uid = requireUser(req);
    return { count: await badgeCount(uid) };
  });

  app.get('/notify/web-push/key', async (req) => {
    requireUser(req);
    return { publicKey: notifyConfig.pushDisabled ? null : (await vapidKeys()).publicKey };
  });

  app.post('/notify/web-push/subscriptions', async (req, reply) => {
    const uid = requireUser(req);
    const b = parse(
      z.object({
        endpoint: z.string().url().max(1000),
        keys: z.object({ p256dh: z.string().min(16).max(200).regex(/^[A-Za-z0-9_=-]+$/), auth: z.string().min(8).max(100).regex(/^[A-Za-z0-9_=-]+$/) }),
        expirationTime: z.number().nullable().optional(),
      }),
      req.body,
    );
    if (!allowedEndpoint(b.endpoint)) throw badRequest('That push service is not supported', 'unsupported_push_service');
    await q(
      `INSERT INTO web_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, user_agent=EXCLUDED.user_agent`,
      [uid, b.endpoint, b.keys.p256dh, b.keys.auth, String(req.headers['user-agent'] ?? '').slice(0, 300)],
    );
    await capDevices('web_push_subscriptions', uid);
    reply.code(204);
  });

  app.delete('/notify/web-push/subscriptions', async (req, reply) => {
    const uid = requireUser(req);
    const b = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    await q(`DELETE FROM web_push_subscriptions WHERE user_id=$1 AND endpoint=$2`, [uid, b.endpoint]);
    reply.code(204);
  });

  // ---------------------------------------------------------------- email unsubscribe (token is the credential)
  async function unsubTarget(token: string) {
    const t = verifyUnsubscribeToken(token);
    if (!t) throw notFound('This link is invalid or has expired');
    const r = await one(
      `SELECT w.name AS workspace_name, u.email, np.email_frequency FROM notification_prefs np
       JOIN workspaces w ON w.id=np.workspace_id JOIN users u ON u.id=np.user_id
       WHERE np.workspace_id=$1 AND np.user_id=$2`,
      [t.workspaceId, t.userId],
    );
    if (!r) throw notFound('This link is invalid or has expired');
    return { ...t, row: r };
  }
  app.get('/notify/unsubscribe', async (req) => {
    const { token } = parse(z.object({ token: z.string().max(2000) }), req.query);
    const { row } = await unsubTarget(token);
    return { workspaceName: row.workspace_name, email: row.email, frequency: row.email_frequency };
  });
  app.post('/notify/unsubscribe', async (req) => {
    const { token } = parse(z.object({ token: z.string().max(2000) }), req.body);
    const t = await unsubTarget(token);
    await q(`UPDATE notification_prefs SET email_frequency='off', updated_at=now() WHERE workspace_id=$1 AND user_id=$2`, [t.workspaceId, t.userId]);
    const prefs = await loadPrefs(t.workspaceId, t.userId);
    emit()?.to(rooms.user(t.userId)).emit('notify.prefs', { workspaceId: t.workspaceId, prefs });
    return { workspaceName: t.row.workspace_name };
  });

  // ---------------------------------------------------------------- per-workspace preferences
  await app.register(
    async (w) => {
      w.decorateRequest('tenant', null as any);
      w.addHook('preHandler', resolveTenant);

      w.get('/notify/prefs', async (req) => {
        const t = req.tenant;
        return { prefs: await loadPrefs(t.workspace.id, t.userId), push: await pushStatus(t.userId) };
      });

      w.patch('/notify/prefs', async (req) => {
        const t = req.tenant;
        const b = parse(PrefsPatch, req.body);
        const cur = await loadPrefs(t.workspace.id, t.userId);
        const prefs = await savePrefs(t.workspace.id, t.userId, {
          ...cur,
          ...b,
          ...(b.keywords ? { keywords: normalizeKeywords(b.keywords) } : {}),
        });
        emit()?.to(rooms.user(t.userId)).emit('notify.prefs', { workspaceId: t.workspace.id, prefs });
        return { prefs };
      });

      /** "Send test notification": goes to every enabled channel, even if you're looking at Broken right now. */
      w.post('/notify/test', async (req) => {
        const t = req.tenant;
        const prefs = await loadPrefs(t.workspace.id, t.userId);
        const member = await one(`SELECT dnd_until, dnd_schedule FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, t.userId]);
        const ch = await one(
          `SELECT c.id FROM channels c JOIN channel_members cm ON cm.channel_id=c.id AND cm.user_id=$2
           WHERE c.workspace_id=$1 AND NOT c.is_archived ORDER BY (c.kind IN ('dm','group_dm')) , c.is_default DESC, c.created_at LIMIT 1`,
          [t.workspace.id, t.userId],
        );
        const payload: NotificationPayload = {
          id: `test-${randomUUID()}`,
          workspaceId: t.workspace.id,
          workspaceName: t.workspace.name,
          channelId: ch?.id ?? '',
          messageId: null,
          parentId: null,
          reason: 'test',
          title: 'Broken',
          body: 'This is a test notification. If you can see it, notifications are working!',
          path: ch ? `/w/${t.workspace.id}/c/${ch.id}` : `/w/${t.workspace.id}`,
          sound: prefs.sounds,
        };
        const r = await deliver(t.userId, payload, prefs, { force: true });
        return { ...r, paused: isDndActive({ dndUntil: member?.dnd_until, dndSchedule: member?.dnd_schedule }) };
      });
    },
    { prefix: '/w/:wid' },
  );
}
