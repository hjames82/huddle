import { removeWorkspaceFiles } from '../lib/harden/storage';
import { activeDriver } from '../lib/storage';
import { assertNoActiveHolds } from '../lib/scale/holds';
import { cancelWorkspaceBilling } from '../lib/billing';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { readdir, rm, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  ANNOUNCEMENT_MAX,
  aiPerHour,
  aiSummariesAllowed,
  effectiveUploadCap,
  gifSettings,
  HARD_MAX_UPLOAD_MB,
  mailFromProblem,
  NO_SECRET,
  SIGN_IN_METHOD_LABELS,
  SIGN_IN_METHODS,
  APPLE_ID_PATTERN,
  APPLE_TEN_CHAR_PATTERN,
  type Integrations,
  type SignInMethod,
  type PageOf,
  type PlatformAuditEntry,
  type PlatformOverview,
  type PlatformPolicies,
  type PlatformSession,
  type PlatformSiteStatus,
  type PlatformUserDetail,
  type PlatformUserRow,
  type PlatformWorkspaceDetail,
  type PlatformWorkspaceRow,
  type SecretStatus,
  type ValueSource,
  type WorkspaceAiSettings,
  type WorkspaceSettings,
} from '@huddle/shared';
import { config } from '../config';
import { one, q, tx } from '../db';
import { requireUser, revokeSessions } from '../lib/auth';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { toWorkspace } from '../lib/serialize';
import { requireAdmin } from '../lib/tenant';
import { audit } from '../lib/audit';
import { sendMail } from '../lib/mailer';
import { sendVerification } from '../lib/security';
import { hit } from '../lib/ratelimit';
import { connectionCount, emit, evictWorkspace, rooms } from '../realtime';
import { jobStatuses } from '../lib/jobRuns';
import { grantPlatformAdminsFromEnv, platformAudit } from '../lib/platform';
import { passCookie } from '../lib/siteGate';
import { normalizeApplePrivateKey } from '../lib/apple';
import {
  allowServerAnthropicKey,
  appleRuntime,
  apnsRuntime,
  comingSoonRuntime,
  giphyRuntime,
  googleRuntime,
  mailRuntime,
  platformPolicies,
  saveSecrets,
  saveSettings,
  serverAnthropicKeyPresent,
  type SecretKey,
} from '../lib/runtimeConfig';
import { platformSecretStatuses, clearWorkspaceSecret, setWorkspaceSecret, workspaceSecretStatus } from '../lib/secrets';
import { testGiphySearch } from '../lib/giphy';
import { ANTHROPIC_SECRET, claudeConfiguredFor, invalidateWorkspaceClaude, verifyAnthropicKey, workspaceAnthropicKey } from '../lib/ai/claude';
import { aiLimit } from '../lib/ai/summarize';

/**
 * Platform console API (/api/platform/*), for the people who run this install.
 *
 *  - Every route answers 404 to anyone who isn't a platform admin (signed out included), before
 *    the body is even parsed, so the console's existence isn't revealed.
 *  - Every change is written to platform_audit_log.
 *  - Secrets are write-only: responses carry SecretStatus ({ set, last4, updatedAt, updatedBy }).
 *  - Message content is never readable here (privacy); only counts.
 *
 * Also: the announcement banner and platform info for any signed-in person, and the
 * workspace-admin AI settings (/api/w/:wid/ai/*, registered with the tenant routes).
 */

const UUID = /^[0-9a-f-]{36}$/;
const PAGE_SIZE = 25;

declare module 'fastify' {
  interface FastifyRequest {
    platformAdmin?: { userId: string; twoFactorEnabled: boolean };
  }
}

const hidden = () => new HttpError(404, 'not_found', 'Not found');

export async function requirePlatformAdmin(req: FastifyRequest) {
  // Real device sessions only (no internal tokens), and a 404 rather than 401/403 for everyone else.
  if (!req.auth?.sessionId) throw hidden();
  const u = await one(`SELECT is_platform_admin, disabled_at FROM users WHERE id=$1`, [req.auth.userId]);
  if (!u?.is_platform_admin || u.disabled_at) throw hidden();
  req.platformAdmin = { userId: req.auth.userId, twoFactorEnabled: req.auth.twoFactorEnabled };
  if (platformPolicies().require2faForAdmins && !req.auth.twoFactorEnabled && req.routeOptions?.url !== '/api/platform/session')
    throw new HttpError(403, 'platform_2fa_required', 'Turn on two-factor authentication for your account to use the platform console.');
}

const idParam = (req: FastifyRequest, what: string) => {
  const { id } = req.params as { id: string };
  if (!UUID.test(id)) throw notFound(`${what} not found`);
  return id;
};
const page = (v: unknown) => Math.max(1, Math.min(10_000, Number(v) || 1));

// ---------------------------------------------------------------- overview helpers

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgVersion = (() => {
  try {
    return JSON.parse(readFileSync(path.join(here, '..', '..', 'package.json'), 'utf8')).version as string;
  } catch {
    return 'unknown';
  }
})();
const commit = () => (process.env.GIT_COMMIT || process.env.HUDDLE_COMMIT || process.env.SOURCE_COMMIT || '').slice(0, 40) || null;

async function dirSize(dir: string, budget = { files: 200_000 }): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    if (budget.files-- <= 0) break;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p, budget);
    else if (e.isFile()) total += (await stat(p).catch(() => null))?.size ?? 0;
  }
  return total;
}
let storageCache: { at: number; bytes: number } | null = null;
async function storageBytes() {
  if (storageCache && Date.now() - storageCache.at < 5 * 60_000) return storageCache.bytes;
  // scale: with a bucket, the tracked per-workspace usage (listing a bucket is slow and costs requests).
  const bytes =
    activeDriver().name === 's3'
      ? Number((await one(`SELECT COALESCE(sum(storage_bytes),0)::bigint AS b FROM workspaces`))?.b ?? 0)
      : await dirSize(path.resolve(config.uploadDir));
  storageCache = { at: Date.now(), bytes };
  return bytes;
}

// ---------------------------------------------------------------- serializers

function settingsSummary(s: WorkspaceSettings, aiKeySet: boolean): { label: string; value: string }[] {
  const g = gifSettings(s);
  return [
    { label: 'Sign-in methods', value: s.allowedSignInMethods.map((m) => SIGN_IN_METHOD_LABELS[m]).join(', ') },
    { label: 'Two-factor authentication', value: s.require2fa ? 'Required' : 'Optional' },
    { label: 'Allowed email domains', value: s.allowedEmailDomains.length ? s.allowedEmailDomains.join(', ') : 'Any' },
    { label: 'Guests', value: s.allowGuests ? 'Allowed' : 'Off' },
    { label: 'Direct messages', value: s.allowDirectMessages ? 'Allowed' : 'Off' },
    { label: 'Message retention', value: s.messageRetentionDays ? `${s.messageRetentionDays} days` : 'Forever' },
    { label: 'File uploads', value: s.features.fileUploads ? `Up to ${s.maxFileSizeMb} MB` : 'Off' },
    { label: 'GIFs', value: g.enabled ? `On (rating ${g.rating.toUpperCase()})` : 'Off' },
    { label: 'AI summaries', value: !aiSummariesAllowed(s) ? 'Off' : aiKeySet ? `On (${aiPerHour(s)}/person/hour)` : 'No API key' },
  ];
}

const toUserRow = (r: any): PlatformUserRow => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  createdAt: r.created_at,
  workspaces: r.workspaces ?? 0,
  emailVerified: !!r.email_verified_at,
  twoFactorEnabled: !!r.totp_enabled_at,
  disabled: !!r.disabled_at,
  isPlatformAdmin: !!r.is_platform_admin,
  lastSeenAt: r.last_seen_at ?? null,
});

const WS_ROW = `
  SELECT w.id, w.name, w.slug, w.created_at, w.suspended_at, w.suspended_reason,
    (SELECT count(*)::int FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = w.id AND wm.deactivated_at IS NULL AND NOT u.is_bot) AS members,
    (SELECT coalesce(json_agg(json_build_object('id', u.id, 'name', u.display_name, 'email', u.email) ORDER BY u.display_name), '[]')
       FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = w.id AND wm.role = 'owner' AND wm.deactivated_at IS NULL) AS owners,
    GREATEST((SELECT max(m.created_at) FROM messages m WHERE m.workspace_id = w.id),
             (SELECT max(wm.last_seen_at) FROM workspace_members wm WHERE wm.workspace_id = w.id)) AS last_activity
  FROM workspaces w`;

const toWsRow = (r: any): PlatformWorkspaceRow => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  members: r.members,
  owners: r.owners ?? [],
  createdAt: r.created_at,
  lastActivityAt: r.last_activity ? new Date(r.last_activity).toISOString() : null,
  suspended: !!r.suspended_at,
});

async function loadWorkspace(id: string) {
  const w = await one(`SELECT * FROM workspaces WHERE id=$1`, [id]);
  if (!w) throw notFound('Workspace not found');
  return w;
}
async function loadUser(id: string) {
  const u = await one(`SELECT * FROM users WHERE id=$1 AND NOT is_bot`, [id]);
  if (!u) throw notFound('User not found');
  return u;
}

/** Workspaces where this person is the only active owner. */
const soleOwnerOf = (uid: string) =>
  q<{ id: string; name: string }>(
    `SELECT w.id, w.name FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id=$1 AND wm.role='owner' AND wm.deactivated_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = wm.workspace_id AND o.role='owner'
                       AND o.deactivated_at IS NULL AND o.user_id <> $1)
     ORDER BY w.name`,
    [uid],
  );

const activeAdminCount = async () =>
  (await one(`SELECT count(*)::int AS n FROM users WHERE is_platform_admin AND disabled_at IS NULL`)).n as number;

function siteStatus(): PlatformSiteStatus {
  const r = comingSoonRuntime();
  return { offline: r.value, source: r.source, envDefault: config.comingSoon };
}

// ---------------------------------------------------------------- integrations

function withSource(status: SecretStatus | undefined, envPresent: boolean): SecretStatus & { source: ValueSource } {
  if (status?.set) return { ...status, source: 'db' };
  return { ...NO_SECRET, set: envPresent, source: envPresent ? 'env' : 'none' };
}

async function integrations(): Promise<Integrations> {
  const st = await platformSecretStatuses();
  const m = mailRuntime();
  const g = giphyRuntime();
  const goo = googleRuntime();
  return {
    email: {
      active: m.active,
      provider: m.provider,
      providerSource: m.provider ? 'db' : 'none',
      from: m.from.value,
      fromSource: m.from.source,
      brevoApiKey: withSource(st.get('email.brevoApiKey'), !!config.brevoApiKey),
      smtpUrl: withSource(st.get('email.smtpUrl'), !!config.smtpUrl),
      configured: m.active !== 'console',
    },
    giphy: {
      apiKey: withSource(st.get('giphy.apiKey'), !!process.env.GIPHY_API_KEY),
      enabled: g.enabled,
      defaultRating: g.defaultRating,
      configured: !!g.apiKey.value,
    },
    google: {
      clientId: goo.clientId.value,
      clientIdSource: goo.clientId.source,
      clientSecret: withSource(st.get('google.clientSecret'), !!config.google.clientSecret),
      redirectUri: `${config.apiPublicUrl}/api/auth/google/callback`,
      configured: goo.configured,
    },
    apple: appleIntegration(st.get('apple.privateKey')),
    apns: await apnsIntegration(st.get('apns.privateKey')),
    ai: { allowServerKey: allowServerAnthropicKey(), serverKeyPresent: serverAnthropicKeyPresent() },
  };
}

/** signin: Sign in with Apple card. The .p8 key is write-only; its last characters are never shown (they're the PEM footer). */
function appleIntegration(keyStatus: SecretStatus | undefined): Integrations['apple'] {
  const a = appleRuntime();
  const key = withSource(keyStatus, !!config.apple.privateKey);
  return {
    servicesId: a.servicesId.value,
    servicesIdSource: a.servicesId.source,
    teamId: a.teamId.value,
    teamIdSource: a.teamId.source,
    keyId: a.keyId.value,
    keyIdSource: a.keyId.source,
    privateKey: { ...key, last4: null },
    bundleIds: a.bundleIds.value,
    bundleIdsSource: a.bundleIds.source,
    returnUrl: `${config.apiPublicUrl}/api/auth/apple/callback`,
    domain: (() => {
      try {
        return new URL(config.apiPublicUrl).hostname;
      } catch {
        return '';
      }
    })(),
    configured: a.configured,
    nativeConfigured: a.nativeConfigured,
  };
}

/** ios: direct APNs push card. The .p8 key is write-only, like Sign in with Apple's. */
async function apnsIntegration(keyStatus: SecretStatus | undefined): Promise<Integrations['apns']> {
  const a = apnsRuntime();
  const key = withSource(keyStatus, !!process.env.APNS_PRIVATE_KEY);
  const r = await one(`SELECT count(*)::int AS n FROM push_devices WHERE kind='apns'`);
  return {
    teamId: a.teamId.value,
    teamIdSource: a.teamId.source,
    keyId: a.keyId.value,
    keyIdSource: a.keyId.source,
    bundleId: a.bundleId.value,
    bundleIdSource: a.bundleId.source,
    privateKey: { ...key, last4: null },
    configured: a.configured,
    devices: r?.n ?? 0,
  };
}

/** A secret field in a PATCH: a new value, null to clear, or absent to keep. */
const SecretInput = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, `${what} looks too short`)
    .max(max)
    .regex(/^\S+$/, `${what} can’t contain spaces`)
    .nullable()
    .optional();

const IntegrationsPatch = z
  .object({
    email: z
      .object({
        provider: z.enum(['brevo', 'smtp', 'off']).nullable().optional(),
        from: z.string().trim().max(200).nullable().optional(),
        brevoApiKey: SecretInput(10, 400, 'The Brevo API key'),
        smtpUrl: z
          .string()
          .trim()
          .max(1000)
          .regex(/^smtps?:\/\/\S+$/, 'The SMTP URL must look like smtp://user:password@host:587')
          .nullable()
          .optional(),
      })
      .strict()
      .optional(),
    giphy: z
      .object({
        apiKey: SecretInput(10, 200, 'The GIPHY API key'),
        enabled: z.boolean().optional(),
        defaultRating: z.enum(['g', 'pg', 'pg-13', 'r']).optional(),
      })
      .strict()
      .optional(),
    google: z
      .object({
        clientId: z.string().trim().max(300).regex(/^[A-Za-z0-9._-]*$/, 'That doesn’t look like a Google client ID').nullable().optional(),
        clientSecret: SecretInput(8, 300, 'The Google client secret'),
      })
      .strict()
      .optional(),
    apple: z
      .object({
        servicesId: z.string().trim().max(155).regex(APPLE_ID_PATTERN, 'That doesn’t look like a Services ID (e.g. team.broken.web)').or(z.literal('')).nullable().optional(),
        teamId: z.string().trim().toUpperCase().regex(APPLE_TEN_CHAR_PATTERN, 'The Team ID is 10 letters and digits').or(z.literal('')).nullable().optional(),
        keyId: z.string().trim().toUpperCase().regex(APPLE_TEN_CHAR_PATTERN, 'The Key ID is 10 letters and digits').or(z.literal('')).nullable().optional(),
        privateKey: z.string().max(5000).nullable().optional(),
        bundleIds: z.array(z.string().trim().regex(APPLE_ID_PATTERN, 'That doesn’t look like a bundle ID (e.g. team.broken.app)')).max(20).nullable().optional(),
      })
      .strict()
      .optional(),
    apns: z
      .object({
        teamId: z.string().trim().toUpperCase().regex(APPLE_TEN_CHAR_PATTERN, 'The Team ID is 10 letters and digits').or(z.literal('')).nullable().optional(),
        keyId: z.string().trim().toUpperCase().regex(APPLE_TEN_CHAR_PATTERN, 'The Key ID is 10 letters and digits').or(z.literal('')).nullable().optional(),
        bundleId: z.string().trim().regex(APPLE_ID_PATTERN, 'That doesn’t look like a bundle ID (e.g. team.broken.app)').or(z.literal('')).nullable().optional(),
        privateKey: z.string().max(5000).nullable().optional(),
      })
      .strict()
      .optional(),
    ai: z.object({ allowServerKey: z.boolean().optional() }).strict().optional(),
  })
  .strict();

// ---------------------------------------------------------------- policies

const PoliciesPatch = z
  .object({
    workspaceCreation: z.enum(['anyone', 'platform_admins']).optional(),
    openSignup: z.boolean().optional(),
    announcement: z
      .object({ text: z.string().trim().min(1, 'Write the announcement').max(ANNOUNCEMENT_MAX), level: z.enum(['info', 'warning', 'critical']) })
      .strict()
      .nullable()
      .optional(),
    maxUploadMb: z.number().int().min(1).max(HARD_MAX_UPLOAD_MB).nullable().optional(),
    require2faForAdmins: z.boolean().optional(),
    signInMethods: z.array(z.enum(SIGN_IN_METHODS as [SignInMethod, ...SignInMethod[]])).min(1, 'Keep at least one sign-in method').optional(),
  })
  .strict();

// ================================================================ routes

export async function platformRoutes(app: FastifyInstance) {
  // ---- for every signed-in person
  app.get('/announcement', async (req) => {
    const uid = requireUser(req);
    const a = platformPolicies().announcement;
    if (!a) return { announcement: null };
    const u = await one(`SELECT announcement_dismissed FROM users WHERE id=$1`, [uid]);
    return { announcement: u?.announcement_dismissed === a.id ? null : a };
  });

  app.post('/announcement/dismiss', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ id: z.string().max(100) }).strict(), req.body);
    await q(`UPDATE users SET announcement_dismissed=$2 WHERE id=$1`, [uid, b.id]);
    return { ok: true as const };
  });

  app.get('/platform-info', async (req) => {
    const uid = requireUser(req);
    const p = platformPolicies();
    const admin = !!(await one(`SELECT 1 FROM users WHERE id=$1 AND is_platform_admin`, [uid]));
    return { canCreateWorkspaces: p.workspaceCreation === 'anyone' || admin, maxUploadMb: effectiveUploadCap(p) };
  });

  // ---- the console
  await app.register(
    async (p) => {
      // onRequest: runs before the body is parsed, so non-admins can't even probe with bad JSON.
      p.addHook('onRequest', requirePlatformAdmin);

      p.get('/session', async (req, reply): Promise<PlatformSession> => {
        const require2fa = platformPolicies().require2faForAdmins;
        const twoFactorEnabled = req.platformAdmin!.twoFactorEnabled;
        const blocked = require2fa && !twoFactorEnabled;
        // comingsoon: opening the console gives this browser a pass to preview the website while it's offline
        // (issued whether or not it is offline right now, so switching it off later keeps the preview).
        if (!blocked) reply.header('Set-Cookie', passCookie(req.platformAdmin!.userId));
        return { twoFactorEnabled, require2fa, blocked };
      });

      p.get('/overview', async (): Promise<PlatformOverview> => {
        const t0 = Date.now();
        const [counts, migrations, jobs, bytes] = await Promise.all([
          one(`SELECT
              (SELECT count(*)::int FROM workspaces) AS workspaces,
              (SELECT count(*)::int FROM workspaces WHERE suspended_at IS NOT NULL) AS suspended,
              (SELECT count(*)::int FROM users WHERE NOT is_bot) AS users,
              (SELECT count(*)::int FROM users WHERE NOT is_bot AND disabled_at IS NOT NULL) AS disabled,
              (SELECT count(DISTINCT user_id)::int FROM sessions WHERE revoked_at IS NULL AND last_used_at > now() - interval '7 days') AS active7d,
              (SELECT count(*)::int FROM messages WHERE created_at > now() - interval '24 hours') AS m24,
              (SELECT count(*)::int FROM messages WHERE created_at > now() - interval '7 days') AS m7`),
          q(`SELECT name, applied_at FROM schema_migrations ORDER BY name`),
          jobStatuses(),
          storageBytes(),
        ]);
        const latency = Date.now() - t0;
        const m = mailRuntime();
        const g = giphyRuntime();
        return {
          totals: {
            workspaces: counts.workspaces,
            suspendedWorkspaces: counts.suspended,
            users: counts.users,
            disabledUsers: counts.disabled,
            activeUsers7d: counts.active7d,
            messages24h: counts.m24,
            messages7d: counts.m7,
          },
          storageBytes: bytes,
          version: { version: pkgVersion, commit: commit() },
          health: {
            db: { ok: true, latencyMs: latency },
            migrations: migrations.map((r) => ({ name: r.name, appliedAt: r.applied_at })),
            jobs,
            email: { active: m.active, configured: m.active !== 'console' },
            giphy: { configured: !!g.apiKey.value, enabled: g.enabled },
            google: { configured: googleRuntime().configured },
            realtime: { connections: connectionCount() },
          },
        };
      });

      // ---- workspaces
      p.get('/workspaces', async (req): Promise<PageOf<PlatformWorkspaceRow>> => {
        const qy = parse(
          z.object({ q: z.string().trim().max(100).optional(), status: z.enum(['all', 'active', 'suspended']).default('all'), page: z.any().optional() }),
          req.query,
        );
        const pg = page(qy.page);
        const where = `WHERE ($1::text IS NULL OR w.name ILIKE '%' || $1 || '%' OR w.slug ILIKE '%' || $1 || '%')
          AND ($2 = 'all' OR ($2 = 'suspended') = (w.suspended_at IS NOT NULL))`;
        const params = [qy.q || null, qy.status];
        const [rows, total] = await Promise.all([
          q(`${WS_ROW} ${where} ORDER BY w.created_at DESC LIMIT ${PAGE_SIZE} OFFSET ${(pg - 1) * PAGE_SIZE}`, params),
          one(`SELECT count(*)::int AS n FROM workspaces w ${where}`, params),
        ]);
        return { items: rows.map(toWsRow), total: total.n, page: pg, pageSize: PAGE_SIZE };
      });

      p.get('/workspaces/:id', async (req): Promise<{ workspace: PlatformWorkspaceDetail }> => {
        const id = idParam(req, 'Workspace');
        const r = await one(`${WS_ROW} WHERE w.id=$1`, [id]);
        if (!r) throw notFound('Workspace not found');
        const w = toWorkspace(await loadWorkspace(id));
        const [people, chans, m7, key] = await Promise.all([
          q(
            `SELECT u.id, u.display_name, u.email, wm.role, wm.deactivated_at FROM workspace_members wm JOIN users u ON u.id = wm.user_id
             WHERE wm.workspace_id=$1 AND NOT u.is_bot
             ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, u.display_name`,
            [id],
          ),
          one(`SELECT count(*)::int AS n FROM channels WHERE workspace_id=$1 AND kind IN ('public','private') AND NOT is_archived`, [id]),
          one(`SELECT count(*)::int AS n FROM messages WHERE workspace_id=$1 AND created_at > now() - interval '7 days'`, [id]),
          workspaceSecretStatus(id, ANTHROPIC_SECRET),
        ]);
        return {
          workspace: {
            ...toWsRow(r),
            suspendedAt: r.suspended_at,
            suspendedReason: r.suspended_reason,
            channels: chans.n,
            messages7d: m7.n,
            settingsSummary: settingsSummary(w.settings, key.set),
            people: people.map((x) => ({ id: x.id, name: x.display_name, email: x.email, role: x.role, deactivated: !!x.deactivated_at })),
          },
        };
      });

      p.post('/workspaces/:id/suspend', async (req) => {
        const id = idParam(req, 'Workspace');
        const b = parse(z.object({ reason: z.string().trim().min(1, 'Give a reason (shown in the audit log)').max(500) }).strict(), req.body);
        const w = await loadWorkspace(id);
        if (w.suspended_at) throw badRequest('This workspace is already suspended');
        await q(`UPDATE workspaces SET suspended_at=now(), suspended_reason=$2, suspended_by=$3 WHERE id=$1`, [id, b.reason, req.auth!.userId]);
        await platformAudit(req, 'workspace.suspended', { type: 'workspace', id, label: w.name }, { reason: b.reason });
        emit()?.to(rooms.ws(id)).emit('workspace.suspended', { workspaceId: id });
        await evictWorkspace(id);
        return { ok: true as const };
      });

      p.post('/workspaces/:id/unsuspend', async (req) => {
        const id = idParam(req, 'Workspace');
        const w = await loadWorkspace(id);
        if (!w.suspended_at) throw badRequest('This workspace isn’t suspended');
        await q(`UPDATE workspaces SET suspended_at=NULL, suspended_reason=NULL, suspended_by=NULL WHERE id=$1`, [id]);
        await platformAudit(req, 'workspace.unsuspended', { type: 'workspace', id, label: w.name }, { reason: w.suspended_reason });
        return { ok: true as const };
      });

      p.post('/workspaces/:id/transfer-ownership', async (req) => {
        const id = idParam(req, 'Workspace');
        const b = parse(z.object({ userId: z.string().uuid() }).strict(), req.body);
        const w = await loadWorkspace(id);
        const target = await one(
          `SELECT wm.role, wm.deactivated_at, u.display_name, u.email, u.is_bot, u.disabled_at FROM workspace_members wm JOIN users u ON u.id = wm.user_id
           WHERE wm.workspace_id=$1 AND wm.user_id=$2`,
          [id, b.userId],
        );
        if (!target) throw notFound('That person isn’t a member of this workspace');
        if (target.is_bot || target.deactivated_at || target.disabled_at) throw badRequest('Pick an active member');
        if (target.role === 'guest') throw badRequest('Guests can’t own a workspace. Make them a member first.');
        const previous = await tx(async (c) => {
          const prev = await q<{ user_id: string }>(
            `UPDATE workspace_members SET role='admin' WHERE workspace_id=$1 AND role='owner' AND user_id<>$2 RETURNING user_id`,
            [id, b.userId],
            c,
          );
          await q(`UPDATE workspace_members SET role='owner' WHERE workspace_id=$1 AND user_id=$2`, [id, b.userId], c);
          await audit(id, req.auth!.userId, 'member.role_changed', { type: 'user', id: b.userId }, { from: target.role, to: 'owner', by: 'platform admin' }, c);
          return prev.map((x) => x.user_id);
        });
        await platformAudit(req, 'workspace.ownership_transferred', { type: 'workspace', id, label: w.name }, { to: target.email, previousOwners: previous.length });
        emit()?.to(rooms.ws(id)).emit('workspace.updated', { workspaceId: id });
        return { ok: true as const };
      });

      // POST (not DELETE) so the confirmation can travel in a JSON body everywhere.
      p.post('/workspaces/:id/delete', async (req, reply) => {
        const id = idParam(req, 'Workspace');
        const b = parse(z.object({ confirmName: z.string().max(200) }).strict(), req.body);
        const w = await loadWorkspace(id);
        if (b.confirmName.trim() !== w.name) throw badRequest('Type the workspace’s exact name to delete it', 'confirm_mismatch');
        await assertNoActiveHolds(id); // scale: content under legal hold can't be deleted
        await cancelWorkspaceBilling(id); // billing: a deleted workspace is never charged again
        emit()?.to(rooms.ws(id)).emit('workspace.suspended', { workspaceId: id });
        await evictWorkspace(id);
        await q(`DELETE FROM workspaces WHERE id=$1`, [id]);
        // Uploaded files are stored under <UPLOAD_DIR>/<workspace id>/; import/export files under DATAIO_DIR.
        await removeWorkspaceFiles(id);
        storageCache = null;
        await platformAudit(req, 'workspace.deleted', { type: 'workspace', id, label: w.name }, { slug: w.slug });
        reply.code(204);
      });

      // ---- users
      p.get('/users', async (req): Promise<PageOf<PlatformUserRow>> => {
        const qy = parse(
          z.object({ q: z.string().trim().max(200).optional(), filter: z.enum(['all', 'disabled', 'admins', 'unverified']).default('all'), page: z.any().optional() }),
          req.query,
        );
        const pg = page(qy.page);
        const where = `WHERE NOT u.is_bot
          AND ($1::text IS NULL OR u.email ILIKE '%' || $1 || '%' OR u.display_name ILIKE '%' || $1 || '%')
          AND ($2 <> 'disabled' OR u.disabled_at IS NOT NULL)
          AND ($2 <> 'admins' OR u.is_platform_admin)
          AND ($2 <> 'unverified' OR u.email_verified_at IS NULL)`;
        const params = [qy.q || null, qy.filter];
        const [rows, total] = await Promise.all([
          q(
            `SELECT u.*,
               (SELECT count(*)::int FROM workspace_members wm WHERE wm.user_id = u.id AND wm.deactivated_at IS NULL) AS workspaces,
               (SELECT max(s.last_used_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
             FROM users u ${where} ORDER BY u.created_at DESC LIMIT ${PAGE_SIZE} OFFSET ${(pg - 1) * PAGE_SIZE}`,
            params,
          ),
          one(`SELECT count(*)::int AS n FROM users u ${where}`, params),
        ]);
        return { items: rows.map(toUserRow), total: total.n, page: pg, pageSize: PAGE_SIZE };
      });

      p.get('/users/:id', async (req): Promise<{ user: PlatformUserDetail }> => {
        const id = idParam(req, 'User');
        const u = await one(
          `SELECT u.*, (SELECT max(s.last_used_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
           FROM users u WHERE u.id=$1 AND NOT u.is_bot`,
          [id],
        );
        if (!u) throw notFound('User not found');
        const [ms, sessions, sole] = await Promise.all([
          q(
            `SELECT w.id, w.name, wm.role, wm.deactivated_at FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
             WHERE wm.user_id=$1 ORDER BY w.name`,
            [id],
          ),
          one(`SELECT count(*)::int AS n FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND last_used_at > now() - interval '60 days'`, [id]),
          soleOwnerOf(id),
        ]);
        const soleIds = new Set(sole.map((s) => s.id));
        return {
          user: {
            ...toUserRow({ ...u, workspaces: ms.filter((m) => !m.deactivated_at).length }),
            disabledAt: u.disabled_at,
            disabledReason: u.disabled_reason,
            activeSessions: sessions.n,
            hasPassword: !!u.password_hash,
            googleLinked: !!u.google_sub,
            appleLinked: !!u.apple_sub,
            memberships: ms.map((m) => ({ workspaceId: m.id, workspaceName: m.name, role: m.role, deactivated: !!m.deactivated_at, soleOwner: soleIds.has(m.id) })),
            soleOwnerOf: sole,
          },
        };
      });

      const notYourself = (req: FastifyRequest, id: string, what: string) => {
        if (id === req.auth!.userId) throw badRequest(`You can’t ${what} your own account here`);
      };

      p.post('/users/:id/disable', async (req) => {
        const id = idParam(req, 'User');
        const b = parse(z.object({ reason: z.string().trim().max(500).optional() }).strict(), req.body);
        notYourself(req, id, 'disable');
        const u = await loadUser(id);
        if (u.disabled_at) throw badRequest('This account is already disabled');
        await q(`UPDATE users SET disabled_at=now(), disabled_reason=$2 WHERE id=$1`, [id, b.reason || null]);
        // Signed out everywhere; live sockets are dropped with their sessions.
        const revoked = await revokeSessions(id);
        await platformAudit(req, 'user.disabled', { type: 'user', id, label: u.email }, { reason: b.reason || undefined, sessions: revoked });
        return { ok: true as const };
      });

      p.post('/users/:id/enable', async (req) => {
        const id = idParam(req, 'User');
        const u = await loadUser(id);
        if (!u.disabled_at) throw badRequest('This account isn’t disabled');
        await q(`UPDATE users SET disabled_at=NULL, disabled_reason=NULL WHERE id=$1`, [id]);
        await platformAudit(req, 'user.enabled', { type: 'user', id, label: u.email });
        return { ok: true as const };
      });

      p.post('/users/:id/sign-out', async (req) => {
        const id = idParam(req, 'User');
        notYourself(req, id, 'sign out');
        const u = await loadUser(id);
        const revoked = await revokeSessions(id);
        await platformAudit(req, 'user.signed_out', { type: 'user', id, label: u.email }, { sessions: revoked });
        return { ok: true as const, revoked };
      });

      p.post('/users/:id/reset-2fa', async (req) => {
        const id = idParam(req, 'User');
        notYourself(req, id, 'reset two-factor authentication for');
        const u = await loadUser(id);
        if (!u.totp_enabled_at) throw badRequest('Two-factor authentication is already off for this account');
        await tx(async (c) => {
          await q(`UPDATE users SET totp_secret=NULL, totp_pending_secret=NULL, totp_enabled_at=NULL WHERE id=$1`, [id], c);
          await q(`DELETE FROM recovery_codes WHERE user_id=$1`, [id], c);
        });
        // Sessions that passed a 2FA policy shouldn't keep going without it.
        await revokeSessions(id);
        await platformAudit(req, 'user.2fa_reset', { type: 'user', id, label: u.email });
        return { ok: true as const };
      });

      p.post('/users/:id/verify-email', async (req) => {
        const id = idParam(req, 'User');
        const u = await loadUser(id);
        if (u.email_verified_at) throw badRequest('This email is already confirmed');
        await q(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [id]);
        await grantPlatformAdminsFromEnv(id);
        await platformAudit(req, 'user.email_verified', { type: 'user', id, label: u.email });
        return { ok: true as const };
      });

      p.post('/users/:id/resend-verification', async (req) => {
        const id = idParam(req, 'User');
        const u = await loadUser(id);
        if (u.email_verified_at) throw badRequest('This email is already confirmed');
        hit(`platform-verify:${id}`, { max: 5, windowMs: 60 * 60_000 });
        await sendVerification(u, u.email);
        await platformAudit(req, 'user.verification_sent', { type: 'user', id, label: u.email });
        return { ok: true as const };
      });

      p.post('/users/:id/platform-admin', async (req) => {
        const id = idParam(req, 'User');
        const b = parse(z.object({ admin: z.boolean() }).strict(), req.body);
        const u = await loadUser(id);
        if (b.admin === !!u.is_platform_admin) return { ok: true as const };
        if (b.admin) {
          if (u.disabled_at) throw badRequest('Enable this account first');
          await q(`UPDATE users SET is_platform_admin=true WHERE id=$1`, [id]);
          await platformAudit(req, 'platform_admin.granted', { type: 'user', id, label: u.email });
        } else {
          if (id === req.auth!.userId) throw badRequest('You can’t remove your own platform admin access. Ask another platform admin.');
          await tx(async (c) => {
            // Lock admin rows so two admins can't remove each other at the same moment.
            const admins = await q(`SELECT id FROM users WHERE is_platform_admin AND disabled_at IS NULL FOR UPDATE`, [], c);
            if (admins.filter((a) => a.id !== id).length < 1) throw badRequest('There must always be at least one platform admin');
            await q(`UPDATE users SET is_platform_admin=false WHERE id=$1`, [id], c);
          });
          await platformAudit(req, 'platform_admin.revoked', { type: 'user', id, label: u.email });
        }
        return { ok: true as const };
      });

      p.post('/users/:id/delete', async (req, reply) => {
        const id = idParam(req, 'User');
        const b = parse(z.object({ confirmEmail: z.string().max(200) }).strict(), req.body);
        notYourself(req, id, 'delete');
        const u = await loadUser(id);
        if (b.confirmEmail.trim().toLowerCase() !== u.email) throw badRequest('Type the account’s exact email address to delete it', 'confirm_mismatch');
        const sole = await soleOwnerOf(id);
        if (sole.length)
          throw new HttpError(
            409,
            'sole_owner',
            `${u.display_name} is the only owner of ${sole.map((s) => s.name).join(', ')}. Transfer ownership (Workspaces → the workspace → Transfer ownership) or delete ${sole.length === 1 ? 'that workspace' : 'those workspaces'} first.`,
          );
        if (u.is_platform_admin && (await activeAdminCount()) <= 1) throw badRequest('There must always be at least one platform admin');
        await revokeSessions(id);
        await q(`DELETE FROM users WHERE id=$1`, [id]);
        await platformAudit(req, 'user.deleted', { type: 'user', id, label: u.email }, { name: u.display_name });
        reply.code(204);
      });

      // ---- integrations
      p.get('/integrations', async () => integrations());

      p.patch('/integrations', async (req) => {
        const b = parse(IntegrationsPatch, req.body);
        if (b.email?.from) {
          const problem = mailFromProblem(b.email.from);
          if (problem) throw badRequest(`Sender: ${problem}`, 'validation');
        }
        const settings: Parameters<typeof saveSettings>[0] = {};
        const secretPatch: { [K in SecretKey]?: string | null } = {};
        const changed: Record<string, string> = {};
        const setting = <K extends keyof typeof settings>(k: K, v: (typeof settings)[K] | undefined, label: string) => {
          if (v === undefined) return;
          settings[k] = v === '' ? null : v;
          changed[label] = v === null || v === '' ? 'reset' : String(v);
        };
        const secret = (k: SecretKey, v: string | null | undefined) => {
          if (v === undefined) return;
          secretPatch[k] = v;
          changed[k] = v ? 'replaced' : 'cleared'; // never the value
        };
        setting('email.provider', b.email?.provider, 'email.provider');
        setting('email.from', b.email?.from, 'email.from');
        secret('email.brevoApiKey', b.email?.brevoApiKey);
        secret('email.smtpUrl', b.email?.smtpUrl);
        secret('giphy.apiKey', b.giphy?.apiKey);
        setting('giphy.enabled', b.giphy?.enabled, 'giphy.enabled');
        setting('giphy.defaultRating', b.giphy?.defaultRating, 'giphy.defaultRating');
        setting('google.clientId', b.google?.clientId, 'google.clientId');
        secret('google.clientSecret', b.google?.clientSecret);
        // signin: Sign in with Apple
        setting('apple.servicesId', b.apple?.servicesId, 'apple.servicesId');
        setting('apple.teamId', b.apple?.teamId, 'apple.teamId');
        setting('apple.keyId', b.apple?.keyId, 'apple.keyId');
        if (b.apple?.bundleIds !== undefined) {
          const ids = b.apple.bundleIds ? [...new Set(b.apple.bundleIds.filter(Boolean))] : [];
          settings['apple.bundleIds'] = ids.length ? ids : null;
          changed['apple.bundleIds'] = ids.length ? ids.join(', ') : 'reset';
        }
        if (b.apple?.privateKey !== undefined) {
          let key: string | null = null;
          if (b.apple.privateKey?.trim()) {
            try {
              key = normalizeApplePrivateKey(b.apple.privateKey);
            } catch (e: any) {
              throw badRequest(e.message, 'validation');
            }
          }
          secret('apple.privateKey', key);
        }
        // ios: direct APNs push
        setting('apns.teamId', b.apns?.teamId, 'apns.teamId');
        setting('apns.keyId', b.apns?.keyId, 'apns.keyId');
        setting('apns.bundleId', b.apns?.bundleId, 'apns.bundleId');
        if (b.apns?.privateKey !== undefined) {
          let key: string | null = null;
          if (b.apns.privateKey?.trim()) {
            try {
              key = normalizeApplePrivateKey(b.apns.privateKey);
            } catch (e: any) {
              throw badRequest(e.message, 'validation');
            }
          }
          secret('apns.privateKey', key);
        }
        setting('ai.allowServerKey', b.ai?.allowServerKey, 'ai.allowServerKey');
        if (Object.keys(secretPatch).length) await saveSecrets(secretPatch, req.auth!.userId);
        if (Object.keys(settings).length) await saveSettings(settings, req.auth!.userId);
        if (Object.keys(changed).length) await platformAudit(req, 'integrations.updated', null, { changed });
        return integrations();
      });

      p.post('/integrations/email/test', async (req) => {
        const b = parse(z.object({ to: z.string().trim().toLowerCase().email().max(200) }).strict(), req.body);
        hit(`platform-mail-test:${req.auth!.userId}`, { max: 10, windowMs: 10 * 60_000 });
        const m = mailRuntime();
        let result: { ok: boolean; message: string };
        try {
          await sendMail({
            to: b.to,
            subject: 'Broken test email',
            text: `This is a test email from your Broken server (${config.appUrl}).\n\nIf you can read this, email delivery works.`,
          });
          result =
            m.active === 'console'
              ? { ok: true, message: 'Email is off, so the message was written to the server log instead of being sent.' }
              : { ok: true, message: `Sent with ${m.active === 'brevo' ? 'Brevo' : 'SMTP'}. Check the inbox for ${b.to}.` };
        } catch (e: any) {
          result = { ok: false, message: String(e?.message ?? e).slice(0, 500) };
        }
        await platformAudit(req, 'integrations.email_test', null, { to: b.to, provider: m.active, ok: result.ok });
        return result;
      });

      p.post('/integrations/giphy/test', async (req) => {
        const b = parse(z.object({ q: z.string().trim().max(50).default('hello') }).strict(), req.body);
        hit(`platform-giphy-test:${req.auth!.userId}`, { max: 20, windowMs: 10 * 60_000 });
        const r = await testGiphySearch(b.q);
        await platformAudit(req, 'integrations.giphy_test', null, { ok: r.ok });
        return r;
      });

      // ---- policies
      p.get('/policies', async () => platformPolicies());

      p.patch('/policies', async (req): Promise<PlatformPolicies> => {
        const b = parse(PoliciesPatch, req.body);
        const cur = platformPolicies();
        if (b.require2faForAdmins && !req.auth!.twoFactorEnabled)
          throw badRequest('Turn on two-factor authentication for your own account first, or you’d lock yourself out');
        const next: PlatformPolicies = { ...cur };
        const changed: Record<string, unknown> = {};
        if (b.workspaceCreation !== undefined && b.workspaceCreation !== cur.workspaceCreation) changed.workspaceCreation = next.workspaceCreation = b.workspaceCreation;
        if (b.openSignup !== undefined && b.openSignup !== cur.openSignup) changed.openSignup = next.openSignup = b.openSignup;
        if (b.maxUploadMb !== undefined && b.maxUploadMb !== cur.maxUploadMb) changed.maxUploadMb = next.maxUploadMb = b.maxUploadMb;
        if (b.require2faForAdmins !== undefined && b.require2faForAdmins !== cur.require2faForAdmins)
          changed.require2faForAdmins = next.require2faForAdmins = b.require2faForAdmins;
        // signin: "Sign-in methods available on this server". Keep the one this admin is using.
        if (b.signInMethods) {
          const list = SIGN_IN_METHODS.filter((m) => b.signInMethods!.includes(m));
          const mine = req.auth!.method;
          if (mine !== 'internal' && !list.includes(mine))
            throw badRequest(`You signed in with ${SIGN_IN_METHOD_LABELS[mine]}. Keep it available, or you’d lock yourself out.`);
          if (list.join() !== cur.signInMethods.join()) changed.signInMethods = next.signInMethods = list;
        }
        let announcementChanged = false;
        if (b.announcement !== undefined) {
          const same = b.announcement && cur.announcement && b.announcement.text === cur.announcement.text && b.announcement.level === cur.announcement.level;
          if (!same && (b.announcement || cur.announcement)) {
            next.announcement = b.announcement ? { id: randomUUID(), text: b.announcement.text, level: b.announcement.level, updatedAt: new Date().toISOString() } : null;
            changed.announcement = b.announcement ? { text: b.announcement.text, level: b.announcement.level } : 'removed';
            announcementChanged = true;
          }
        }
        if (!Object.keys(changed).length) return cur;
        await saveSettings({ policies: next }, req.auth!.userId);
        await platformAudit(req, 'policies.updated', null, { changed });
        if (announcementChanged) emit()?.emit('platform.announcement', {});
        return platformPolicies();
      });

      // ---- website (comingsoon): Coming Soon on/off at runtime. The console's choice wins over COMING_SOON.
      p.get('/site', async (): Promise<PlatformSiteStatus> => siteStatus());

      p.put('/site', async (req, reply): Promise<PlatformSiteStatus> => {
        // null: back to the server's COMING_SOON setting.
        const b = parse(z.object({ offline: z.boolean().nullable() }).strict(), req.body);
        const before = comingSoonRuntime();
        await saveSettings({ 'site.comingSoon': b.offline }, req.auth!.userId);
        const after = siteStatus();
        await platformAudit(req, 'site.coming_soon_changed', null, {
          from: { offline: before.value, source: before.source },
          to: { offline: after.offline, source: after.source },
        });
        reply.header('Set-Cookie', passCookie(req.auth!.userId)); // this admin keeps previewing it
        return after;
      });

      // ---- audit log
      p.get('/audit', async (req): Promise<{ entries: PlatformAuditEntry[]; actions: string[] }> => {
        const qy = parse(
          z.object({
            action: z.string().max(100).optional(),
            actor: z.string().trim().max(200).optional(),
            q: z.string().trim().max(200).optional(),
            before: z.string().datetime({ offset: true }).optional(),
          }),
          req.query,
        );
        const [rows, actions] = await Promise.all([
          q(
            `SELECT a.*, u.display_name AS actor_name FROM platform_audit_log a LEFT JOIN users u ON u.id = a.actor_id
             WHERE ($1::text IS NULL OR a.action = $1)
               AND ($2::text IS NULL OR a.actor_email ILIKE '%' || $2 || '%' OR u.display_name ILIKE '%' || $2 || '%')
               AND ($3::text IS NULL OR a.target_label ILIKE '%' || $3 || '%' OR a.target_id = $3)
               AND ($4::timestamptz IS NULL OR a.created_at < $4)
             ORDER BY a.created_at DESC LIMIT 100`,
            [qy.action || null, qy.actor || null, qy.q || null, qy.before ?? null],
          ),
          q<{ action: string }>(`SELECT DISTINCT action FROM platform_audit_log ORDER BY action`),
        ]);
        return {
          entries: rows.map((r) => ({
            id: r.id,
            actorId: r.actor_id,
            actorName: r.actor_name ?? null,
            actorEmail: r.actor_email,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            targetLabel: r.target_label,
            metadata: r.metadata ?? {},
            ip: r.ip,
            createdAt: r.created_at,
          })),
          actions: actions.map((a) => a.action),
        };
      });
    },
    { prefix: '/platform' },
  );
}

// ================================================================ workspace AI settings (/api/w/:wid/ai/*)

async function aiSettings(wid: string, settings: WorkspaceSettings, t: Parameters<typeof aiLimit>[0]): Promise<WorkspaceAiSettings> {
  const [key, k, configured] = await Promise.all([workspaceSecretStatus(wid, ANTHROPIC_SECRET), workspaceAnthropicKey(wid), claudeConfiguredFor(wid)]);
  return { key, keySource: k.source, aiSummaries: aiSummariesAllowed(settings), perHour: aiLimit(t), configured };
}

const AnthropicKey = z
  .string()
  .trim()
  .min(20, 'That doesn’t look like an Anthropic API key')
  .max(400)
  .regex(/^[A-Za-z0-9_-]+$/, 'That doesn’t look like an Anthropic API key');

/** Workspace admins only; members never see or use the key directly. */
export async function platformTenantRoutes(app: FastifyInstance) {
  app.get('/ai/settings', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    return aiSettings(t.workspace.id, t.settings, t);
  });

  app.put('/ai/key', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    if (t.role !== 'owner') throw forbidden('Only workspace owners can change the AI key'); // harden (P0-15)
    const b = parse(z.object({ apiKey: AnthropicKey.nullable() }).strict(), req.body);
    if (b.apiKey) await setWorkspaceSecret(t.workspace.id, ANTHROPIC_SECRET, b.apiKey, t.userId);
    else await clearWorkspaceSecret(t.workspace.id, ANTHROPIC_SECRET);
    invalidateWorkspaceClaude(t.workspace.id);
    await audit(t.workspace.id, t.userId, b.apiKey ? 'ai.key_set' : 'ai.key_cleared', { type: 'workspace', id: t.workspace.id });
    emit()?.to(rooms.ws(t.workspace.id)).emit('workspace.updated', { workspaceId: t.workspace.id });
    return aiSettings(t.workspace.id, t.settings, t);
  });

  app.post('/ai/verify', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const b = parse(z.object({ apiKey: AnthropicKey.optional() }).strict(), req.body);
    hit(`ai-verify:${t.workspace.id}`, { max: 10, windowMs: 60_000 });
    const key = b.apiKey ?? (await workspaceAnthropicKey(t.workspace.id)).key;
    if (!key) return { ok: false, message: 'No API key is saved for this workspace yet.' };
    return verifyAnthropicKey(key);
  });
}

/** Startup: PLATFORM_ADMIN_EMAILS for accounts that already exist. */
export async function bootstrapPlatformAdmins() {
  const n = await grantPlatformAdminsFromEnv();
  if (n) console.log(`platform: granted platform admin to ${n} account(s) from PLATFORM_ADMIN_EMAILS`);
}
