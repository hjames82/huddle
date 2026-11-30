import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import {
  APP_EVENT_LIST,
  BOT_ONLY_SCOPES,
  BUILTIN_COMMANDS,
  CHANNEL_COLORS,
  canCreateApps,
  installRight,
  isAdmin,
  normalizeScopes,
  PAT_EXPIRY_DAYS,
  SCOPES,
  TOKEN_PREFIX,
  type AuthorizeInfo,
  type IncomingWebhookInfo,
  type InstalledAppRow,
  type PlatformAppsInfo,
  type Scope,
} from '@huddle/shared';
import { one, pool, q, tx } from '../db';
import { config } from '../config';
import { badRequest, forbidden, HttpError, notFound, unauthorized } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { addChannelMembers, loadChannel, requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { requireUser } from '../lib/auth';
import { callAs } from '../lib/internal';
import { toWorkspace } from '../lib/serialize';
import { platformAudit } from '../lib/platform';
import { allowThirdPartyApps, saveSettings } from '../lib/runtimeConfig';
import { requirePlatformAdmin } from './platform';
import { hashSecret, newSecret, safeEqual, secretHint } from '../lib/apps/crypto';
import { appDetail, canManageApp, createBotUser, INSTALL_SELECT, loadManagedApp, newClientSecret, newSigningSecret, toAppSummary, toCommand, toInstallation } from '../lib/apps/model';
import { authenticateApiToken, createPersonalToken, issueBotToken, toTokenInfo, type ApiCaller } from '../lib/apps/tokens';
import { approveInstall, assertInstallable, installApp, uninstallApp } from '../lib/apps/install';
import { ApiError, downloadAs, METHOD_MAP, runMethod } from '../lib/apps/api';
import { openApiDocument } from '../lib/apps/openapi';
import { takeShared, TIER_LIMITS } from '../lib/apps/ratelimit';
import { checkAppUrl, AppUrlError } from '../lib/apps/http';
import { redeliver, sendOnce, toDelivery, kickDeliveries } from '../lib/apps/deliveries';
import { applyAppResponse, consumeResponseUrl, handleBlockAction, parseAppResponse, registerAppCommands } from '../lib/apps/interact';
import { assertOwnerOnlyScopes } from '../lib/apps/install';

export { installAppEventTaps } from '../lib/apps/taps';

registerAppCommands();

const UUID = /^[0-9a-f-]{36}$/;
const idOf = (req: FastifyRequest, key = 'id', what = 'App') => {
  const v = (req.params as Record<string, string>)[key];
  if (!UUID.test(v)) throw notFound(`${what} not found`);
  return v;
};
const IconEmoji = z.string().trim().min(1).max(16).refine((v) => !/[<>&"']/.test(v), 'invalid emoji');
const IconColor = z.string().refine((v) => (CHANNEL_COLORS as readonly string[]).includes(v), 'unsupported colour');
const ScopeList = z.array(z.string()).max(40).transform((l) => normalizeScopes(l));
const AppUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      checkAppUrl(v);
      return true;
    } catch {
      return false;
    }
  }, 'this URL is not allowed (use a public http(s) URL)');
const RedirectUrl = z.string().trim().max(2000).refine((v) => {
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) && !u.hash;
  } catch {
    return false;
  }
}, 'redirect URLs must be https:// (or http://localhost) without a #fragment');
const CommandName = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, 'use letters, numbers, - and _ (no slash)');

function toWebhook(r: any): IncomingWebhookInfo {
  return { id: r.id, appId: r.app_id, appName: r.app_name, channelId: r.channel_id, channelName: r.channel_name, createdBy: r.created_by, createdAt: r.created_at, lastUsedAt: r.last_used_at, hint: r.token_hint };
}
const WEBHOOK_SELECT = `SELECT h.*, a.name AS app_name, c.name AS channel_name FROM app_webhooks h JOIN apps a ON a.id=h.app_id JOIN channels c ON c.id=h.channel_id`;
const webhookUrl = (token: string) => `${config.apiPublicUrl}/api/v1/webhooks/${token}`;

/** Ask the Request URL to echo a challenge (signed like every event). */
async function verifyRequestUrl(app: any, workspaceId: string, url: string) {
  const challenge = randomBytes(24).toString('base64url');
  const r = await sendOnce(app, workspaceId, 'url_verification', 'url_verification', url, { type: 'url_verification', challenge });
  if (!r.ok) return { ok: false, error: r.error ?? 'No response' };
  let echoed = r.body.trim();
  try {
    const j = JSON.parse(echoed);
    echoed = typeof j === 'string' ? j : j?.challenge;
  } catch {
    /* plain text answer */
  }
  return echoed === challenge ? { ok: true, error: null } : { ok: false, error: 'The URL answered, but did not echo the challenge' };
}

// =================================================================== /api/w/:wid (members)

export async function appsTenantRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- build apps
  app.get('/apps', async (req) => {
    const t = req.tenant;
    const rows = await q(`SELECT * FROM apps WHERE workspace_id=$1 ORDER BY lower(name)`, [t.workspace.id]);
    return { apps: rows.filter((r) => canManageApp(t, r)).map((r) => toAppSummary(r, true)), canCreate: canCreateApps(t.role, t.settings) };
  });

  /** Apps installed (active) in this workspace — any member can see the list. */
  app.get('/apps/directory', async (req) => {
    const t = req.tenant;
    const rows = await q(
      `SELECT a.*, i.id AS inst_id, i.scopes AS inst_scopes, i.created_at AS inst_created_at FROM app_installations i JOIN apps a ON a.id=i.app_id
       WHERE i.workspace_id=$1 AND i.status='active' ORDER BY lower(a.name)`,
      [t.workspace.id],
    );
    const third = allowThirdPartyApps();
    return {
      apps: rows
        .filter((r) => third || r.workspace_id === t.workspace.id)
        .map((r) => ({ ...toAppSummary(r, canManageApp(t, r)), scopes: normalizeScopes(r.inst_scopes), installedAt: r.inst_created_at })),
    };
  });

  app.post('/apps', async (req) => {
    const t = req.tenant;
    if (!canCreateApps(t.role, t.settings)) throw forbidden('Only admins can create apps in this workspace');
    const b = parse(
      z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().max(500).default(''), iconEmoji: IconEmoji.nullable().optional(), iconColor: IconColor.nullable().optional() }).strict(),
      req.body,
    );
    const count = await one(`SELECT count(*)::int AS n FROM apps WHERE workspace_id=$1`, [t.workspace.id]);
    if (count.n >= 200) throw badRequest('This workspace has reached the limit of 200 apps');
    const client = newClientSecret();
    const out = await tx(async (c) => {
      const botId = await createBotUser(c, b.name);
      const id = (await one(`SELECT gen_random_uuid() AS id`, [], c)).id;
      const signing = newSigningSecret(id);
      const row = await one(
        `INSERT INTO apps (id, workspace_id, name, description, icon_emoji, icon_color, created_by, bot_user_id, client_id, client_secret_hash, client_secret_hint, signing_secret, signing_secret_hint, bot_scopes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [id, t.workspace.id, b.name, b.description, b.iconEmoji ?? '🤖', b.iconColor ?? null, t.userId, botId, `${Date.now().toString(36)}.${randomBytes(9).toString('hex')}`, client.hash, client.hint, signing.sealed, signing.hint, ['chat:write', 'channels:read']],
        c,
      );
      await audit(t.workspace.id, t.userId, 'app.created', { type: 'app', id }, { name: b.name }, c);
      return { row, signing: signing.secret };
    });
    return { app: await appDetail(t, out.row), clientSecret: client.secret, signingSecret: out.signing };
  });

  app.get('/apps/:id', async (req) => {
    const t = req.tenant;
    return { app: await appDetail(t, await loadManagedApp(t, idOf(req))) };
  });

  app.patch('/apps/:id', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const b = parse(
      z
        .object({
          name: z.string().trim().min(1).max(60),
          description: z.string().trim().max(500),
          iconEmoji: IconEmoji.nullable(),
          iconColor: IconColor.nullable(),
          botScopes: ScopeList,
          redirectUrls: z.array(RedirectUrl).max(10),
          distributed: z.boolean(),
          interactivityUrl: AppUrl.nullable(),
          eventTypes: z.array(z.enum(APP_EVENT_LIST as [string, ...string[]])).max(APP_EVENT_LIST.length),
        })
        .partial()
        .strict(),
      req.body,
    );
    const set = (v: unknown) => v !== undefined;
    await q(
      `UPDATE apps SET name=COALESCE($2,name), description=COALESCE($3,description),
         icon_emoji=CASE WHEN $4 THEN $5 ELSE icon_emoji END, icon_color=CASE WHEN $6 THEN $7 ELSE icon_color END,
         bot_scopes=COALESCE($8,bot_scopes), redirect_urls=COALESCE($9,redirect_urls), distributed=COALESCE($10,distributed),
         interactivity_url=CASE WHEN $11 THEN $12 ELSE interactivity_url END, event_types=COALESCE($13,event_types), updated_at=now()
       WHERE id=$1`,
      [a.id, b.name ?? null, b.description ?? null, set(b.iconEmoji), b.iconEmoji ?? null, set(b.iconColor), b.iconColor ?? null, b.botScopes ?? null, b.redirectUrls ?? null, b.distributed ?? null, set(b.interactivityUrl), b.interactivityUrl || null, b.eventTypes ?? null],
    );
    if (b.name) await q(`UPDATE users SET display_name=$2 WHERE id=$1`, [a.bot_user_id, b.name]);
    await audit(t.workspace.id, t.userId, 'app.updated', { type: 'app', id: a.id }, { fields: Object.keys(b) });
    return { app: await appDetail(t, await one(`SELECT * FROM apps WHERE id=$1`, [a.id])) };
  });

  app.delete('/apps/:id', async (req, reply) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const installs = await q(`SELECT id, workspace_id FROM app_installations WHERE app_id=$1`, [a.id]);
    for (const i of installs) await uninstallApp(i.workspace_id, t.userId, i.id);
    await q(`DELETE FROM apps WHERE id=$1`, [a.id]); // the bot user stays so its messages keep an author
    await audit(t.workspace.id, t.userId, 'app.deleted', { type: 'app', id: a.id }, { name: a.name });
    reply.code(204);
  });

  /** Event Request URL: verified with a challenge before it is saved (null clears it). */
  app.put('/apps/:id/events/url', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const b = parse(z.object({ url: AppUrl.nullable() }).strict(), req.body);
    if (!b.url) {
      await q(`UPDATE apps SET event_request_url=NULL, event_url_verified_at=NULL WHERE id=$1`, [a.id]);
    } else {
      const v = await verifyRequestUrl(a, t.workspace.id, b.url);
      if (!v.ok) throw badRequest(`Your URL didn’t respond with the challenge: ${v.error}`, 'url_verification_failed');
      await q(`UPDATE apps SET event_request_url=$2, event_url_verified_at=now(), events_disabled_at=NULL, event_failures=0, updated_at=now() WHERE id=$1`, [a.id, b.url]);
      // Re-point anything still queued at the new URL.
      await q(`UPDATE app_deliveries SET url=$2 WHERE app_id=$1 AND kind='event' AND status IN ('pending','retrying')`, [a.id, b.url]);
      kickDeliveries();
    }
    await audit(t.workspace.id, t.userId, 'app.events_url_changed', { type: 'app', id: a.id }, { url: b.url });
    return { app: await appDetail(t, await one(`SELECT * FROM apps WHERE id=$1`, [a.id])) };
  });

  app.post('/apps/:id/secrets/:which', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const { which } = req.params as { which: string };
    if (which === 'client') {
      const s = newClientSecret();
      await q(`UPDATE apps SET client_secret_hash=$2, client_secret_hint=$3, updated_at=now() WHERE id=$1`, [a.id, s.hash, s.hint]);
      await audit(t.workspace.id, t.userId, 'app.client_secret_regenerated', { type: 'app', id: a.id }, {});
      return { secret: s.secret, hint: s.hint };
    }
    if (which === 'signing') {
      const s = newSigningSecret(a.id);
      await q(`UPDATE apps SET signing_secret=$2, signing_secret_hint=$3, updated_at=now() WHERE id=$1`, [a.id, s.sealed, s.hint]);
      await audit(t.workspace.id, t.userId, 'app.signing_secret_regenerated', { type: 'app', id: a.id }, {});
      return { secret: s.secret, hint: s.hint };
    }
    throw notFound();
  });

  /** Install the app in this workspace (the workspace it was built in). Returns the bot token once. */
  app.post('/apps/:id/install', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const r = await installApp({ workspaceId: t.workspace.id, userId: t.userId, role: t.role, settings: t.settings }, a, a.bot_scopes);
    return r.status === 'active' ? { status: 'active', installation: r.installation, botToken: r.botToken } : { status: 'pending', installation: r.installation };
  });

  /** New bot token for this workspace's installation (the old one stops working). */
  app.post('/apps/:id/token', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const inst = await one(`SELECT * FROM app_installations WHERE app_id=$1 AND workspace_id=$2 AND status='active'`, [a.id, t.workspace.id]);
    if (!inst) throw badRequest('Install the app first');
    const botToken = await issueBotToken(pool, inst, a.bot_user_id);
    await audit(t.workspace.id, t.userId, 'app.token_regenerated', { type: 'app', id: a.id }, {});
    return { botToken };
  });

  // ---- slash commands
  app.post('/apps/:id/commands', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const b = parse(z.object({ command: CommandName, url: AppUrl, description: z.string().trim().max(140).default(''), usageHint: z.string().trim().max(80).default('') }).strict(), req.body);
    if (BUILTIN_COMMANDS.some((c) => c.name === b.command)) throw badRequest(`/${b.command} is a built-in command`);
    const n = await one(`SELECT count(*)::int AS n FROM app_commands WHERE app_id=$1`, [a.id]);
    if (n.n >= 25) throw badRequest('An app can have up to 25 commands');
    const row = await one(
      `INSERT INTO app_commands (app_id, command, url, description, usage_hint) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (app_id, command) DO NOTHING RETURNING *`,
      [a.id, b.command, b.url, b.description, b.usageHint],
    );
    if (!row) throw badRequest(`This app already has /${b.command}`);
    return { command: toCommand(row) };
  });
  app.patch('/apps/:id/commands/:cmd', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const cmd = idOf(req, 'cmd', 'Command');
    const b = parse(z.object({ url: AppUrl, description: z.string().trim().max(140), usageHint: z.string().trim().max(80) }).partial().strict(), req.body);
    const row = await one(
      `UPDATE app_commands SET url=COALESCE($3,url), description=COALESCE($4,description), usage_hint=COALESCE($5,usage_hint) WHERE id=$1 AND app_id=$2 RETURNING *`,
      [cmd, a.id, b.url ?? null, b.description ?? null, b.usageHint ?? null],
    );
    if (!row) throw notFound('Command not found');
    return { command: toCommand(row) };
  });
  app.delete('/apps/:id/commands/:cmd', async (req, reply) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    await q(`DELETE FROM app_commands WHERE id=$1 AND app_id=$2`, [idOf(req, 'cmd', 'Command'), a.id]);
    reply.code(204);
  });

  // ---- delivery log
  app.get('/apps/:id/deliveries', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const rows = await q(`SELECT * FROM app_deliveries WHERE app_id=$1 ORDER BY created_at DESC LIMIT 100`, [a.id]);
    return { deliveries: rows.map(toDelivery) };
  });
  app.post('/apps/:id/deliveries/:did/redeliver', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    if (!a.event_request_url) throw badRequest('Set a Request URL first');
    const row = await redeliver(a.id, idOf(req, 'did', 'Delivery'));
    if (!row) throw notFound('Only event deliveries can be sent again');
    kickDeliveries();
    return { delivery: toDelivery(row) };
  });

  // ---- incoming webhooks
  app.get('/apps/:id/webhooks', async (req) => {
    const t = req.tenant;
    const a = await loadManagedApp(t, idOf(req));
    const rows = await q(`${WEBHOOK_SELECT} WHERE h.app_id=$1 AND h.workspace_id=$2 AND h.revoked_at IS NULL ORDER BY h.created_at DESC`, [a.id, t.workspace.id]);
    return { webhooks: rows.map(toWebhook) };
  });

  /** Create a webhook that posts into a channel as the app. The URL is shown once. */
  app.post('/webhooks', async (req) => {
    const t = req.tenant;
    const b = parse(z.object({ appId: z.string().uuid(), channelId: z.string().uuid() }).strict(), req.body);
    if (t.role === 'guest') throw forbidden();
    const { channel } = await loadChannel(t, b.channelId, { requireMember: true });
    if (channel.isArchived) throw badRequest('This channel is archived');
    const inst = await one(
      `SELECT i.*, a.name, a.bot_user_id, a.workspace_id AS app_workspace_id, a.created_by FROM app_installations i JOIN apps a ON a.id=i.app_id
       WHERE i.app_id=$1 AND i.workspace_id=$2 AND i.status='active'`,
      [b.appId, t.workspace.id],
    );
    if (!inst) throw notFound('App not found');
    if (!inst.scopes.includes('incoming-webhook')) throw badRequest(`${inst.name} doesn’t have the incoming-webhook permission`, 'missing_scope');
    const token = newSecret(TOKEN_PREFIX.webhook);
    const row = await tx(async (c) => {
      // The app joins the channel so its posts show who sent them and it can see the channel.
      await addChannelMembers(c, t.workspace.id, channel.id, [inst.bot_user_id]);
      const r = await one(
        `INSERT INTO app_webhooks (app_id, installation_id, workspace_id, channel_id, token_hash, token_hint, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [b.appId, inst.id, t.workspace.id, channel.id, hashSecret(token), secretHint(token), t.userId],
        c,
      );
      await audit(t.workspace.id, t.userId, 'app.webhook_created', { type: 'channel', id: channel.id }, { appId: b.appId, app: inst.name }, c);
      return r;
    });
    const w = await one(`${WEBHOOK_SELECT} WHERE h.id=$1`, [row.id]);
    return { webhook: toWebhook(w), url: webhookUrl(token) };
  });

  app.get('/channels/:cid/webhooks', async (req) => {
    const t = req.tenant;
    const { channel } = await loadChannel(t, idOf(req, 'cid', 'Channel'));
    if (t.role === 'guest') return { webhooks: [] };
    const rows = await q(`${WEBHOOK_SELECT} WHERE h.workspace_id=$1 AND h.channel_id=$2 AND h.revoked_at IS NULL ORDER BY h.created_at DESC`, [t.workspace.id, channel.id]);
    return { webhooks: rows.map(toWebhook) };
  });

  app.delete('/webhooks/:id', async (req, reply) => {
    const t = req.tenant;
    const id = idOf(req, 'id', 'Webhook');
    const w = await one(`SELECT h.*, a.workspace_id AS app_workspace_id, a.created_by AS app_created_by FROM app_webhooks h JOIN apps a ON a.id=h.app_id WHERE h.id=$1 AND h.workspace_id=$2 AND h.revoked_at IS NULL`, [id, t.workspace.id]);
    if (!w) throw notFound('Webhook not found');
    await loadChannel(t, w.channel_id); // you can only see webhooks of channels you can see
    const manager = canManageApp(t, { workspace_id: w.app_workspace_id, created_by: w.app_created_by });
    if (!(isAdmin(t.role) || w.created_by === t.userId || manager)) throw forbidden('Only the person who added it, the app’s developers or an admin can remove this webhook');
    await q(`UPDATE app_webhooks SET revoked_at=now() WHERE id=$1`, [id]);
    await audit(t.workspace.id, t.userId, 'app.webhook_revoked', { type: 'channel', id: w.channel_id }, { webhookId: id, appId: w.app_id });
    reply.code(204);
  });

  // ---------------------------------------------------------------- interactions (clicks from clients)
  app.post('/apps/actions', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({ messageId: z.string().uuid().optional(), ephemeralId: z.string().uuid().optional(), actionId: z.string().min(1).max(255), blockId: z.string().max(255).nullish(), value: z.string().max(2000).nullish() }).strict(),
      req.body,
    );
    return handleBlockAction(app, t, b);
  });

  // ---------------------------------------------------------------- personal access tokens
  app.get('/tokens', async (req) => {
    const t = req.tenant;
    const rows = await q(`SELECT * FROM api_tokens WHERE workspace_id=$1 AND user_id=$2 AND kind='user' AND revoked_at IS NULL AND mcp_grant_id IS NULL ORDER BY created_at DESC`, [t.workspace.id, t.userId]);
    return { tokens: rows.map(toTokenInfo) };
  });
  app.post('/tokens', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({ name: z.string().trim().min(1).max(80), scopes: ScopeList, expiresInDays: z.number().int().refine((v) => (PAT_EXPIRY_DAYS as readonly number[]).includes(v), 'pick 7, 30, 90 or 365 days') }).strict(),
      req.body,
    );
    const scopes = b.scopes.filter((s) => !BOT_ONLY_SCOPES.includes(s));
    if (!scopes.length) throw badRequest('Pick at least one permission');
    assertOwnerOnlyScopes(t.role, scopes, 'yes'); // scale: auditlogs:read is for owners
    const n = await one(`SELECT count(*)::int AS n FROM api_tokens WHERE workspace_id=$1 AND user_id=$2 AND kind='user' AND revoked_at IS NULL`, [t.workspace.id, t.userId]);
    if (n.n >= 50) throw badRequest('You can have up to 50 tokens; revoke some first');
    const r = await createPersonalToken(t.workspace.id, t.userId, b.name, scopes, b.expiresInDays);
    await audit(t.workspace.id, t.userId, 'api_token.created', { type: 'api_token', id: r.info.id }, { name: b.name, scopes, expiresAt: r.info.expiresAt });
    return { token: r.token, info: r.info };
  });
  app.delete('/tokens/:id', async (req, reply) => {
    const t = req.tenant;
    const id = idOf(req, 'id', 'Token');
    // Your own tokens; admins can revoke anyone's personal token in this workspace.
    const row = await one(
      `UPDATE api_tokens SET revoked_at=now() WHERE id=$1 AND workspace_id=$2 AND kind='user' AND revoked_at IS NULL AND (user_id=$3 OR $4) RETURNING id, user_id`,
      [id, t.workspace.id, t.userId, isAdmin(t.role)],
    );
    if (!row) throw notFound('Token not found');
    await audit(t.workspace.id, t.userId, 'api_token.revoked', { type: 'api_token', id }, { userId: row.user_id });
    reply.code(204);
  });

  // ---------------------------------------------------------------- Admin → Apps
  app.get('/admin/apps', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const rows = await q(`${INSTALL_SELECT} WHERE i.workspace_id=$1 ORDER BY i.status = 'pending' DESC, i.created_at DESC`, [t.workspace.id]);
    const apps = rows.length ? new Map((await q(`SELECT * FROM apps WHERE id = ANY($1)`, [rows.map((r) => r.app_id)])).map((a) => [a.id, a])) : new Map();
    const out: InstalledAppRow[] = rows
      .filter((r) => apps.has(r.app_id))
      .map((r) => {
        const a = apps.get(r.app_id);
        return { app: toAppSummary(a, canManageApp(t, a)), installation: toInstallation(r), external: a.workspace_id !== t.workspace.id };
      });
    const tokens = await q(
      `SELECT t.*, u.display_name AS user_name FROM api_tokens t JOIN users u ON u.id=t.user_id
       WHERE t.workspace_id=$1 AND t.kind='user' AND t.revoked_at IS NULL AND t.mcp_grant_id IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) ORDER BY t.created_at DESC LIMIT 200`,
      [t.workspace.id],
    );
    return { apps: out, personalTokens: tokens.map((r) => ({ ...toTokenInfo(r), userId: r.user_id, userName: r.user_name })), thirdPartyAllowed: allowThirdPartyApps() };
  });

  /** Approve a pending install, or turn an app off / on again. */
  app.patch('/admin/apps/:id', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const id = idOf(req);
    const b = parse(z.object({ status: z.enum(['active', 'disabled']) }).strict(), req.body);
    const cur = await one(`SELECT i.*, a.name FROM app_installations i JOIN apps a ON a.id=i.app_id WHERE i.id=$1 AND i.workspace_id=$2`, [id, t.workspace.id]);
    if (!cur) throw notFound('App not found');
    if (b.status === 'active') {
      const { app: a } = await approveInstall(t.workspace.id, t.userId, id);
      await audit(t.workspace.id, t.userId, cur.status === 'pending' ? 'app.install_approved' : 'app.enabled', { type: 'app', id: a.id }, { name: a.name });
    } else {
      await q(`UPDATE app_installations SET status='disabled', updated_at=now() WHERE id=$1`, [id]);
      await audit(t.workspace.id, t.userId, cur.status === 'pending' ? 'app.install_denied' : 'app.disabled', { type: 'app', id: cur.app_id }, { name: cur.name });
    }
    return { installation: toInstallation(await one(`${INSTALL_SELECT} WHERE i.id=$1`, [id])) };
  });

  app.delete('/admin/apps/:id', async (req, reply) => {
    const t = req.tenant;
    requireAdmin(t);
    await uninstallApp(t.workspace.id, t.userId, idOf(req));
    reply.code(204);
  });
}

// =================================================================== /api (public API, OAuth, webhooks, platform)

function sendApiError(reply: FastifyReply, e: unknown) {
  if (e instanceof ApiError) return reply.code(e.status).send({ ok: false, error: e.error, message: e.message, ...e.extra });
  if (e instanceof HttpError) return reply.code(e.status).send({ ok: false, error: e.code, message: e.message });
  const status = (e as any)?.statusCode;
  if (status && status < 500) return reply.code(status).send({ ok: false, error: (e as any).code ?? 'bad_request', message: (e as Error).message });
  console.error('[api v1]', e);
  return reply.code(500).send({ ok: false, error: 'internal_error', message: 'Something went wrong' });
}

export async function callerFrom(req: FastifyRequest, audience: 'api' | 'mcp' = 'api'): Promise<ApiCaller> {
  const h = req.headers.authorization ?? '';
  const raw = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!raw) throw new ApiError(401, 'not_authed', 'Send a token: Authorization: Bearer <token>');
  const caller = await authenticateApiToken(raw, req.ip);
  if (!caller) throw new ApiError(401, 'invalid_auth', 'The token is invalid, expired or revoked');
  // mcp: tokens issued to MCP clients over OAuth only work at /mcp (audience-bound).
  if (caller.audience === 'mcp' && audience !== 'mcp') throw new ApiError(401, 'invalid_auth', 'This token can only be used with the MCP endpoint (/mcp)');
  // The token's user must still be an active member of a workspace that isn't suspended.
  const m = await one(
    `SELECT w.suspended_at FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id
     WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL`,
    [caller.workspaceId, caller.userId],
  );
  if (!m) throw new ApiError(401, 'account_inactive', 'The account behind this token is no longer in the workspace');
  if (m.suspended_at) throw new ApiError(403, 'team_suspended', 'This workspace is suspended');
  return caller;
}

async function rateLimit(reply: FastifyReply, key: string, max: number) {
  const wait = await takeShared(`api:${key}`, max); // scale: shared across instances with Redis // own bucket map and prefix: never shares keys with lib/ratelimit (harden's acct:* lockouts)
  if (wait) {
    reply.header('Retry-After', String(wait));
    throw new ApiError(429, 'ratelimited', `Too many requests. Try again in ${wait} second${wait === 1 ? '' : 's'}.`);
  }
}

export async function appsPublicRoutes(app: FastifyInstance) {
  // Form posts (curl -d, Slack-style clients) as well as JSON.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 * 1024 }, (_req, body, done) => {
    try {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    } catch (e) {
      done(e as Error, undefined);
    }
  });

  app.get('/v1/openapi.json', async () => openApiDocument());

  app.get('/v1/files.download', async (req, reply) => {
    try {
      const caller = await callerFrom(req);
      if (!caller.scopes.includes('files:read')) throw new ApiError(403, 'missing_scope', 'This token needs the files:read scope');
      await rateLimit(reply, `${caller.tokenId}:files.download`, TIER_LIMITS[3]);
      const id = String((req.query as any)?.file ?? '');
      if (!UUID.test(id)) throw new ApiError(404, 'file_not_found', 'File not found');
      const res = await downloadAs(app, caller, id);
      if (res.statusCode >= 300) throw new ApiError(res.statusCode === 404 ? 404 : res.statusCode, 'file_not_found', 'File not found');
      for (const h of ['content-type', 'content-disposition', 'x-content-type-options', 'content-security-policy']) if (res.headers[h]) reply.header(h, res.headers[h] as string);
      return reply.send(res.rawPayload);
    } catch (e) {
      return sendApiError(reply, e);
    }
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/v1/:method',
    handler: async (req, reply) => {
      try {
        const name = (req.params as { method: string }).method;
        const def = METHOD_MAP.get(name);
        if (!def) throw new ApiError(404, 'unknown_method', `${name} is not a method. See /api/v1/openapi.json`);
        if (def.write && req.method !== 'POST') throw new ApiError(405, 'method_not_allowed', `${name} changes data: use POST`);
        const caller = await callerFrom(req);
        let params: Record<string, unknown> = { ...((req.query as object) ?? {}) };
        if (req.isMultipart?.()) {
          // files.upload with a multipart "file" field (other fields become arguments).
          for await (const part of req.parts()) {
            if (part.type === 'file') {
              const data = await part.toBuffer();
              (req as any).apiFile = { filename: part.filename || 'file', mimeType: part.mimetype || 'application/octet-stream', data };
            } else params[part.fieldname] = part.value;
          }
        } else if (req.body && typeof req.body === 'object') params = { ...params, ...(req.body as object) };
        const channel = typeof params.channel === 'string' ? params.channel : '';
        if (def.tier === 'post') await rateLimit(reply, `${caller.tokenId}:${name}:${channel}`, TIER_LIMITS.post);
        else await rateLimit(reply, `${caller.tokenId}:${name}`, TIER_LIMITS[def.tier]);

        const idemKey = def.write ? String(req.headers['idempotency-key'] ?? '').trim() : '';
        if (idemKey) {
          if (idemKey.length > 200) throw new ApiError(400, 'invalid_idempotency_key', 'Idempotency-Key is too long');
          const prev = await one(`SELECT * FROM api_idempotency WHERE token_id=$1 AND key=$2 AND created_at > now() - interval '24 hours'`, [caller.tokenId, idemKey]);
          if (prev) {
            if (prev.method !== name) throw new ApiError(409, 'idempotency_key_reused', 'This Idempotency-Key was used for another method');
            if (prev.status === 0) throw new ApiError(409, 'request_in_progress', 'A request with this Idempotency-Key is still running');
            reply.header('Idempotent-Replayed', 'true');
            return reply.code(prev.status).send(prev.response);
          }
          await q(`DELETE FROM api_idempotency WHERE token_id=$1 AND key=$2`, [caller.tokenId, idemKey]);
          await q(`INSERT INTO api_idempotency (token_id, key, method, status, response) VALUES ($1,$2,$3,0,'{}') ON CONFLICT DO NOTHING`, [caller.tokenId, idemKey, name]);
        }
        try {
          const result = await runMethod(app, caller, def, params, req);
          const body = { ok: true, ...result };
          if (idemKey) await q(`UPDATE api_idempotency SET status=200, response=$3 WHERE token_id=$1 AND key=$2`, [caller.tokenId, idemKey, JSON.stringify(body)]);
          return reply.send(body);
        } catch (e) {
          // Failed requests can be retried with the same key.
          if (idemKey) await q(`DELETE FROM api_idempotency WHERE token_id=$1 AND key=$2`, [caller.tokenId, idemKey]);
          throw e;
        }
      } catch (e) {
        return sendApiError(reply, e);
      }
    },
  });

  // ---------------------------------------------------------------- response URLs
  app.post('/v1/respond/:token', async (req, reply) => {
    try {
      const ctx = await consumeResponseUrl((req.params as { token: string }).token);
      if (!ctx) throw new ApiError(404, 'expired_url', 'This response URL is unknown, expired or used up');
      const body = req.body && typeof req.body === 'object' ? JSON.stringify(req.body) : String(req.body ?? '');
      const answer = parseAppResponse(body, 'application/json');
      if (!answer) throw new ApiError(400, 'no_text', 'Send { "text": … }');
      return reply.send({ ok: true, ...(await applyAppResponse(app, ctx, answer)) });
    } catch (e) {
      return sendApiError(reply, e);
    }
  });

  // ---------------------------------------------------------------- incoming webhooks
  app.post('/v1/webhooks/:token', async (req, reply) => {
    try {
      const token = (req.params as { token: string }).token;
      if (!/^hdw_[A-Za-z0-9_-]{30,64}$/.test(token)) throw new ApiError(404, 'no_service', 'Unknown webhook');
      const w = await one(
        `SELECT h.*, a.bot_user_id, a.workspace_id AS app_workspace_id, i.scopes, i.status AS inst_status, w.suspended_at
         FROM app_webhooks h JOIN apps a ON a.id=h.app_id JOIN app_installations i ON i.id=h.installation_id JOIN workspaces w ON w.id=h.workspace_id
         WHERE h.token_hash=$1 AND h.revoked_at IS NULL`,
        [hashSecret(token)],
      );
      if (!w || w.inst_status !== 'active' || w.suspended_at || (w.app_workspace_id !== w.workspace_id && !allowThirdPartyApps())) throw new ApiError(404, 'no_service', 'Unknown webhook');
      await rateLimit(reply, `webhook:${w.id}`, TIER_LIMITS.webhook);
      const b = parse(
        z.object({
          text: z.string().trim().min(1).max(40_000),
          blocks: z.unknown().optional(),
          username: z.string().trim().min(1).max(80).optional(),
          iconEmoji: z.string().trim().min(1).max(16).optional(),
          icon_emoji: z.string().trim().min(1).max(16).optional(),
          threadId: z.string().uuid().optional(),
        }),
        req.body,
      );
      const icon = b.iconEmoji ?? b.icon_emoji;
      const actor = { tokenId: `webhook:${w.id}`, appId: w.app_id, installationId: w.installation_id, bot: true };
      const res = await callAs(app, w.bot_user_id, 'POST', `/w/${w.workspace_id}/channels/${w.channel_id}/messages`, {
        body: b.text,
        parentId: b.threadId,
        ...(b.blocks !== undefined ? { blocks: b.blocks } : {}),
        ...(b.username || icon ? { appProfile: { username: b.username, iconEmoji: icon } } : {}),
      }, actor);
      if (!res.ok) throw new ApiError(res.status, res.body?.code ?? 'error', res.error);
      q(`UPDATE app_webhooks SET last_used_at=now() WHERE id=$1`, [w.id]).catch(() => {});
      return reply.send({ ok: true, messageId: res.body.message.id });
    } catch (e) {
      return sendApiError(reply, e);
    }
  });

  // ---------------------------------------------------------------- OAuth 2.0
  const AuthorizeQ = z.object({
    clientId: z.string().min(1).max(200),
    scope: z.string().max(2000).default(''),
    redirectUri: z.string().max(2000).optional(),
    state: z.string().max(500).default(''),
  });

  /** The app behind an authorize request, with the redirect URI checked (exact match). */
  async function authorizeTarget(b: z.infer<typeof AuthorizeQ>) {
    const a = await one(`SELECT a.*, w.name AS ws_name FROM apps a JOIN workspaces w ON w.id=a.workspace_id WHERE a.client_id=$1`, [b.clientId]);
    if (!a) throw notFound('Unknown app (check client_id)');
    const urls: string[] = a.redirect_urls ?? [];
    const redirectUri = b.redirectUri ?? (urls.length === 1 ? urls[0] : '');
    if (!redirectUri || !urls.includes(redirectUri)) throw badRequest('redirect_uri does not match any of the app’s redirect URLs', 'bad_redirect_uri');
    const scopes = normalizeScopes(b.scope);
    const unknown = b.scope.split(/[\s,]+/).filter((s) => s && !(s in SCOPES));
    if (unknown.length) throw badRequest(`Unknown scope: ${unknown.join(', ')}`, 'invalid_scope');
    if (!scopes.length) throw badRequest('Ask for at least one scope', 'invalid_scope');
    return { a, redirectUri, scopes };
  }

  app.get('/oauth/authorize/info', async (req): Promise<AuthorizeInfo> => {
    const uid = requireUser(req);
    const b = parse(AuthorizeQ, req.query);
    const { a, scopes } = await authorizeTarget(b);
    const rows = await q(
      `SELECT w.*, wm.role, i.status AS inst_status FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id
       LEFT JOIN app_installations i ON i.workspace_id=w.id AND i.app_id=$2
       WHERE wm.user_id=$1 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL ORDER BY w.name`,
      [uid, a.id],
    );
    const workspaces = rows
      .filter((r) => r.id === a.workspace_id || a.distributed)
      .map((r) => {
        const s = toWorkspace(r).settings;
        let right = installRight(r.role, s);
        let reason: string | undefined;
        if (r.id !== a.workspace_id && !allowThirdPartyApps()) (right = 'no'), (reason = 'Apps from other workspaces are turned off on this server');
        else if (right === 'no') reason = 'Only admins can install apps here';
        else if (r.inst_status === 'disabled' && !isAdmin(r.role)) (right = 'no'), (reason = 'An admin turned this app off here');
        return { id: r.id, name: r.name, right, installed: r.inst_status === 'active', ...(reason ? { reason } : {}) };
      });
    return {
      app: { id: a.id, name: a.name, description: a.description, iconEmoji: a.icon_emoji, iconColor: a.icon_color, workspaceName: a.ws_name },
      scopes: scopes.map((s) => ({ scope: s, description: SCOPES[s] })),
      workspaces,
    };
  });

  /** The person allows (or denies) the app. Returns where to send the browser next. */
  app.post('/oauth/authorize', async (req) => {
    const uid = requireUser(req);
    if (!req.auth?.sessionId) throw unauthorized();
    const b = parse(AuthorizeQ.extend({ workspaceId: z.string().uuid(), decision: z.enum(['allow', 'deny']).default('allow') }), req.body);
    const { a, redirectUri, scopes } = await authorizeTarget(b);
    const back = (p: Record<string, string>) => {
      const u = new URL(redirectUri);
      for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
      if (b.state) u.searchParams.set('state', b.state);
      return u.toString();
    };
    if (b.decision === 'deny') return { redirect: back({ error: 'access_denied' }) };
    const m = await one(
      `SELECT w.*, wm.role FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND w.suspended_at IS NULL`,
      [b.workspaceId, uid],
    );
    if (!m) throw notFound('Workspace not found');
    assertInstallable(a, m.id);
    const r = await installApp({ workspaceId: m.id, userId: uid, role: m.role, settings: toWorkspace(m).settings }, a, scopes, { issueToken: false });
    if (r.status === 'pending') return { pending: true };
    const code = newSecret('hdc_');
    await q(
      `INSERT INTO app_oauth_codes (code_hash, app_id, workspace_id, installation_id, user_id, scopes, redirect_uri, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '10 minutes')`,
      [hashSecret(code), a.id, m.id, r.installation.id, uid, r.installation.scopes, redirectUri],
    );
    return { redirect: back({ code }) };
  });

  /** Code → bot token. client_secret_basic or client_secret_post; JSON or form body. */
  app.post('/oauth/token', async (req, reply) => {
    try {
      const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, string>;
      const get = (...k: string[]) => k.map((x) => raw[x]).find((v) => typeof v === 'string' && v) ?? '';
      let clientId = get('clientId', 'client_id');
      let clientSecret = get('clientSecret', 'client_secret');
      const basic = /^Basic (.+)$/i.exec(req.headers.authorization ?? '');
      if (basic) {
        const [id, ...rest] = Buffer.from(basic[1], 'base64').toString('utf8').split(':');
        clientId = decodeURIComponent(id);
        clientSecret = decodeURIComponent(rest.join(':'));
      }
      const grant = get('grantType', 'grant_type') || 'authorization_code';
      if (grant !== 'authorization_code') throw new ApiError(400, 'unsupported_grant_type', 'Only authorization_code is supported');
      const code = get('code');
      const redirectUri = get('redirectUri', 'redirect_uri');
      if (!clientId || !clientSecret) throw new ApiError(401, 'invalid_client', 'client_id and client_secret are required');
      const a = await one(`SELECT * FROM apps WHERE client_id=$1`, [clientId]);
      if (!a || !safeEqual(hashSecret(clientSecret), a.client_secret_hash)) throw new ApiError(401, 'invalid_client', 'Unknown client or wrong client_secret');
      if (!code) throw new ApiError(400, 'invalid_grant', 'code is required');
      // Single use: the first exchange marks the code used.
      const c = await one(
        `UPDATE app_oauth_codes SET used_at=now() WHERE code_hash=$1 AND used_at IS NULL AND expires_at > now() AND app_id=$2 RETURNING *`,
        [hashSecret(code), a.id],
      );
      if (!c) throw new ApiError(400, 'invalid_grant', 'The code is invalid, expired or already used');
      if (c.redirect_uri !== redirectUri) throw new ApiError(400, 'invalid_grant', 'redirect_uri must match the one used to get the code');
      const inst = await one(`SELECT * FROM app_installations WHERE id=$1 AND status='active'`, [c.installation_id]);
      if (!inst) throw new ApiError(400, 'invalid_grant', 'The installation is no longer active');
      const token = await issueBotToken(pool, inst, a.bot_user_id);
      const w = await one(`SELECT id, name FROM workspaces WHERE id=$1`, [inst.workspace_id]);
      reply.header('Cache-Control', 'no-store');
      return reply.send({ ok: true, accessToken: token, access_token: token, tokenType: 'bot', token_type: 'bearer', scope: inst.scopes.join(','), appId: a.id, botUserId: a.bot_user_id, workspace: { id: w.id, name: w.name } });
    } catch (e) {
      return sendApiError(reply, e);
    }
  });

  // ---------------------------------------------------------------- platform console
  app.get('/platform/apps', { preHandler: requirePlatformAdmin }, async (): Promise<PlatformAppsInfo> => {
    const r = await one(`SELECT (SELECT count(*)::int FROM apps) AS apps, (SELECT count(*)::int FROM app_installations WHERE status='active') AS installations`);
    return { allowThirdPartyApps: allowThirdPartyApps(), apps: r.apps, installations: r.installations };
  });
  app.patch('/platform/apps', { preHandler: requirePlatformAdmin }, async (req): Promise<PlatformAppsInfo> => {
    const b = parse(z.object({ allowThirdPartyApps: z.boolean() }).strict(), req.body);
    await saveSettings({ 'apps.allowThirdParty': b.allowThirdPartyApps }, req.auth!.userId);
    await platformAudit(req, 'apps.third_party_changed', null, { allowThirdPartyApps: b.allowThirdPartyApps });
    const r = await one(`SELECT (SELECT count(*)::int FROM apps) AS apps, (SELECT count(*)::int FROM app_installations WHERE status='active') AS installations`);
    return { allowThirdPartyApps: allowThirdPartyApps(), apps: r.apps, installations: r.installations };
  });
}

export type { Tenant, Scope };
