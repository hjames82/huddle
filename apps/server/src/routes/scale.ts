import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { AUDIT_LOGS_SCOPE, NO_SECRET, legalHoldProblem, type StorageIntegration, type StorageTestResult } from '@huddle/shared';
import { one, q } from '../db';
import { requireSession } from '../lib/auth';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { hit } from '../lib/ratelimit';
import { platformAudit } from '../lib/platform';
import { saveSecrets, saveSettings } from '../lib/runtimeConfig';
import { platformSecretStatuses } from '../lib/secrets';
import { activeDriver, s3DriverFor } from '../lib/storage';
import { normalizePrefix, storageRuntime } from '../lib/scale/storageConfig';
import { fileKeyFor } from '../lib/scale/signed';
import { storageUsage } from '../lib/scale/quota';
import { pageReq } from '../lib/scale/paginate';
import { auditPage, rangeEnd, toAuditEntry } from '../lib/scale/lists';
import { HOLD_SELECT, holdExport, holdItems, releaseHold, toHold, toHoldItem } from '../lib/scale/holds';
import { ApiError, METHOD_MAP, METHODS, type MethodDef } from '../lib/apps/api';
import { requirePlatformAdmin } from './platform';

/**
 * scale: file keys for signed URLs, storage settings + quotas, audit log export and the Audit
 * Logs API, legal holds.
 *
 *   GET  /api/files/key                                  a device's short-lived file key (signed URLs)
 *   GET  /api/w/:wid/storage                             admins: usage and quota
 *   GET  /api/w/:wid/audit-log/export?format=&from=&to=  owners: CSV / JSON
 *   *    /api/w/:wid/legal-holds[...]                    owners: holds, preserved copies, export
 *   *    /api/platform/storage[...]                      platform admins: File storage card + test
 *   *    /api/platform/workspaces/:id/storage-quota       platform admins: per-workspace quota
 *   GET  /api/platform/workspaces/:id/audit-log/export   platform admins: a workspace's audit log
 *   GET|POST /api/v1/audit.logs                          tokens with auditlogs:read (owner-approved)
 */

const UUID = /^[0-9a-f-]{36}$/;
const requireOwner = (t: Tenant, what = 'do this') => {
  if (t.role !== 'owner') throw forbidden(`Only workspace owners can ${what}`);
};

// ---------------------------------------------------------------- audit export

const ExportQ = z.object({
  format: z.enum(['csv', 'json']).default('csv'),
  from: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  to: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
});
/** Rows per export (a year of a busy workspace fits; narrow the dates for more). */
export const AUDIT_EXPORT_MAX = 200_000;

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  // Cells starting with = + - @ could run as formulas in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

async function* auditRows(workspaceId: string, from: string | null, to: string | null) {
  let cursor: unknown[] | null = null;
  let n = 0;
  for (;;) {
    const page = await auditPage(workspaceId, { limit: 1000, cursor }, { from: from ?? undefined, to: to ?? undefined });
    for (const e of page.entries) {
      if (n++ >= AUDIT_EXPORT_MAX) return;
      yield e;
    }
    if (!page.nextCursor) return;
    cursor = JSON.parse(Buffer.from(page.nextCursor, 'base64url').toString('utf8'));
  }
}

async function sendAuditExport(reply: FastifyReply, workspaceId: string, slug: string, query: unknown) {
  const f = parse(ExportQ, query);
  if (f.from && f.to && Date.parse(f.from) > Date.parse(rangeEnd(f.to)!)) throw badRequest('The start date must be before the end date', 'validation');
  const rows = auditRows(workspaceId, f.from ?? null, f.to ?? null);
  const name = `${slug}-audit-log${f.from ? `-from-${f.from.slice(0, 10)}` : ''}${f.to ? `-to-${f.to.slice(0, 10)}` : ''}.${f.format}`;
  const body =
    f.format === 'csv'
      ? Readable.from(
          (async function* () {
            yield '﻿' + ['time', 'actor_id', 'actor', 'action', 'target_type', 'target_id', 'details'].join(',') + '\n';
            for await (const e of rows)
              yield [new Date(e.createdAt).toISOString(), e.actorId, e.actorName, e.action, e.targetType, e.targetId, e.metadata].map(csvCell).join(',') + '\n';
          })(),
        )
      : Readable.from(
          (async function* () {
            yield `{"workspaceId":${JSON.stringify(workspaceId)},"exportedAt":${JSON.stringify(new Date().toISOString())},"entries":[`;
            let first = true;
            for await (const e of rows) {
              yield (first ? '' : ',') + JSON.stringify(e);
              first = false;
            }
            yield ']}';
          })(),
        );
  return reply
    .header('Content-Type', f.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="${name}"`)
    .header('Cache-Control', 'private, no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .send(body);
}

// ---------------------------------------------------------------- Audit Logs API

/** /api/v1/audit.logs: needs auditlogs:read, granted by an owner who is still an owner. */
const auditLogsMethod: MethodDef = {
  name: 'audit.logs',
  summary: 'The workspace audit log, newest first (an owner must have approved the auditlogs:read scope).',
  scopes: [AUDIT_LOGS_SCOPE],
  tier: 2,
  write: false,
  params: z.object({
    limit: z.coerce.number().int().min(1).max(1000).default(100),
    cursor: z.string().max(500).optional(),
    action: z.string().max(80).optional(),
    oldest: z.string().datetime({ offset: true }).optional(),
    latest: z.string().datetime({ offset: true }).optional(),
  }),
  example: { limit: 50, action: 'member.' },
  async run(ctx) {
    ctx.need(AUDIT_LOGS_SCOPE as any);
    const c = ctx.caller;
    // Personal tokens: the person must be an owner now. Bot tokens: an owner approved (or installed) the app.
    const ok =
      c.kind === 'user'
        ? await one(`SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND role='owner' AND deactivated_at IS NULL`, [ctx.wid, c.userId])
        : await one(
            `SELECT 1 FROM app_installations i JOIN workspace_members wm ON wm.workspace_id = i.workspace_id
               AND wm.user_id = COALESCE(i.approved_by, i.installed_by) AND wm.role = 'owner' AND wm.deactivated_at IS NULL
             WHERE i.id=$1 AND i.workspace_id=$2 AND i.status='active'`,
            [c.installationId, ctx.wid],
          );
    if (!ok) throw new ApiError(403, 'not_owner_approved', 'auditlogs:read must be granted by a workspace owner (re-approve the app as an owner)');
    let cursor: unknown[] | null;
    try {
      cursor = pageReq({ cursor: ctx.params.cursor }, 2).cursor;
    } catch {
      throw new ApiError(400, 'invalid_cursor', 'That cursor is not valid');
    }
    const page = await auditPage(ctx.wid, { limit: ctx.params.limit, cursor }, { action: ctx.params.action, from: ctx.params.oldest, to: ctx.params.latest });
    return { entries: page.entries, responseMetadata: { nextCursor: page.nextCursor ?? '' } };
  },
};
if (!METHOD_MAP.has(auditLogsMethod.name)) {
  METHODS.push(auditLogsMethod);
  METHOD_MAP.set(auditLogsMethod.name, auditLogsMethod);
}

// ---------------------------------------------------------------- legal holds

const HoldIn = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  userIds: z.array(z.string().uuid()).max(500).default([]),
  channelIds: z.array(z.string().uuid()).max(500).default([]),
  startsAt: z.string().datetime({ offset: true }).nullable().optional(),
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
});

async function checkHoldTargets(t: Tenant, userIds: string[], channelIds: string[]) {
  if (userIds.length) {
    const r = await q(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2::uuid[])`, [t.workspace.id, userIds]);
    if (r.length !== new Set(userIds).size) throw badRequest('Some of those people aren’t in this workspace', 'validation');
  }
  if (channelIds.length) {
    const r = await q(`SELECT id FROM channels WHERE workspace_id=$1 AND id = ANY($2::uuid[])`, [t.workspace.id, channelIds]);
    if (r.length !== new Set(channelIds).size) throw badRequest('Some of those channels aren’t in this workspace', 'validation');
  }
}

async function loadHold(t: Tenant, id: string) {
  if (!UUID.test(id)) throw notFound('Legal hold not found');
  const h = await one(`${HOLD_SELECT} WHERE h.id=$1 AND h.workspace_id=$2`, [id, t.workspace.id]);
  if (!h) throw notFound('Legal hold not found');
  return h;
}

// ---------------------------------------------------------------- storage (platform)

async function storageIntegration(): Promise<StorageIntegration> {
  const rt = storageRuntime();
  const st = (await platformSecretStatuses()).get('storage.secretAccessKey');
  const envSecret = !!process.env.S3_SECRET_ACCESS_KEY;
  const used = await one(`SELECT COALESCE(sum(storage_bytes),0)::bigint AS b FROM workspaces`);
  return {
    driver: rt.driver.value,
    driverSource: rt.driver.source,
    endpoint: rt.endpoint.value,
    endpointSource: rt.endpoint.source,
    region: rt.region.value,
    regionSource: rt.region.source,
    bucket: rt.bucket.value,
    bucketSource: rt.bucket.source,
    accessKeyId: rt.accessKeyId.value,
    accessKeyIdSource: rt.accessKeyId.source,
    secretAccessKey: st?.set ? { ...st, source: 'db' } : { ...NO_SECRET, set: envSecret, source: envSecret ? 'env' : 'none' },
    prefix: rt.prefix.value,
    prefixSource: rt.prefix.source,
    forcePathStyle: rt.forcePathStyle.value,
    forcePathStyleSource: rt.forcePathStyle.source,
    presignedDownloads: rt.presignedDownloads.value,
    presignedDownloadsSource: rt.presignedDownloads.source,
    defaultQuotaMb: rt.defaultQuotaMb.value,
    defaultQuotaMbSource: rt.defaultQuotaMb.source,
    active: activeDriver().name,
    s3Configured: rt.s3Configured,
    usedBytes: Number(used?.b ?? 0),
  };
}

/** Write, read back and delete a probe object with the S3 settings as they are now. */
export async function testStorage(): Promise<StorageTestResult> {
  const rt = storageRuntime();
  if (!rt.s3Configured) return { ok: false, step: 'config', message: 'Set the bucket, access key ID and secret access key first.' };
  const d = s3DriverFor(rt.s3);
  const key = `.huddle-probe/${randomUUID()}`;
  const body = Buffer.from(`huddle storage test ${new Date().toISOString()}`);
  const t0 = Date.now();
  const where = `${rt.s3.endpoint || 'AWS S3'} (bucket ${rt.s3.bucket})`;
  const why = (e: any) => String(e?.name && e?.message ? `${e.name}: ${e.message}` : e?.message ?? e).slice(0, 300);
  try {
    await d.put(key, body, { contentType: 'text/plain' });
  } catch (e) {
    return { ok: false, step: 'write', message: `Couldn’t write to ${where}: ${why(e)}` };
  }
  try {
    const back = await d.read(key);
    if (!back.equals(body)) return { ok: false, step: 'read', message: 'The probe object came back different from what was written.' };
  } catch (e) {
    return { ok: false, step: 'read', message: `Wrote a probe object but couldn’t read it back: ${why(e)}` };
  }
  try {
    await d.remove(key);
  } catch (e) {
    return { ok: false, step: 'delete', message: `Wrote and read a probe object but couldn’t delete it (${key}): ${why(e)}` };
  }
  const ms = Date.now() - t0;
  return { ok: true, latencyMs: ms, message: `Wrote, read and deleted a probe object in ${where} in ${ms} ms.` };
}

const Str = (max: number) => z.string().trim().max(max).nullable().optional();
const StoragePatch = z
  .object({
    driver: z.enum(['local', 's3']).nullable().optional(),
    endpoint: Str(500).refine((v) => !v || /^https?:\/\/[^\s/]+(\/\S*)?$/.test(v), 'The endpoint must be an http(s) URL, e.g. https://nyc3.digitaloceanspaces.com'),
    region: Str(64).refine((v) => !v || /^[a-z0-9-]+$/.test(v), 'Regions look like nyc3 or us-east-1'),
    bucket: Str(63).refine((v) => !v || /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(v), 'Bucket names use lowercase letters, numbers, dots and hyphens (3–63 characters)'),
    accessKeyId: Str(200).refine((v) => !v || /^\S+$/.test(v), 'The access key ID can’t contain spaces'),
    secretAccessKey: z.string().trim().min(8, 'The secret looks too short').max(500).regex(/^\S+$/, 'The secret can’t contain spaces').nullable().optional(),
    prefix: Str(200).refine((v) => !v || /^[\w\-./]+$/.test(v), 'Use letters, numbers, - _ . and /'),
    forcePathStyle: z.boolean().nullable().optional(),
    presignedDownloads: z.boolean().nullable().optional(),
    defaultQuotaMb: z.number().int().min(0).max(100_000_000).nullable().optional(),
  })
  .strict();

// ---------------------------------------------------------------- routes

export async function scaleRoutes(app: FastifyInstance) {
  /** A device's file key for signed file URLs (bearer sessions only). */
  app.get('/files/key', async (req, reply) => {
    const s = requireSession(req);
    reply.header('Cache-Control', 'no-store');
    return { fileKey: fileKeyFor(s.userId, s.sessionId) };
  });

  // ---- platform console
  await app.register(
    async (p) => {
      p.addHook('onRequest', requirePlatformAdmin);

      p.get('/storage', async () => storageIntegration());

      p.patch('/storage', async (req) => {
        const b = parse(StoragePatch, req.body);
        if (b.driver === 's3') {
          // Switching on: the settings that will be in effect must be complete.
          const rt = storageRuntime();
          const has = (k: 'bucket' | 'accessKeyId', cur: string) => (b[k] === undefined ? !!cur : !!b[k]);
          const secretSet = b.secretAccessKey === undefined ? rt.secretSet.value : !!b.secretAccessKey;
          if (!has('bucket', rt.bucket.value) || !has('accessKeyId', rt.accessKeyId.value) || !secretSet)
            throw badRequest('Set the bucket, access key ID and secret before switching to S3', 'validation');
        }
        const changed: Record<string, unknown> = {};
        const settings: Parameters<typeof saveSettings>[0] = {};
        for (const k of ['driver', 'endpoint', 'region', 'bucket', 'accessKeyId', 'prefix', 'forcePathStyle', 'presignedDownloads', 'defaultQuotaMb'] as const) {
          const v = b[k];
          if (v === undefined) continue;
          const val = k === 'prefix' && typeof v === 'string' ? normalizePrefix(v) : v;
          (settings as any)[`storage.${k}`] = val === '' ? null : val;
          changed[`storage.${k}`] = val === null || val === '' ? 'reset' : val;
        }
        if (Object.keys(settings).length) await saveSettings(settings, req.auth!.userId);
        if (b.secretAccessKey !== undefined) {
          await saveSecrets({ 'storage.secretAccessKey': b.secretAccessKey || null }, req.auth!.userId);
          changed['storage.secretAccessKey'] = b.secretAccessKey ? 'replaced' : 'cleared'; // never the value
        }
        if (Object.keys(changed).length) await platformAudit(req, 'integrations.updated', null, { changed });
        return storageIntegration();
      });

      p.post('/storage/test', async (req) => {
        await hit(`platform-storage-test:${req.auth!.userId}`, { max: 20, windowMs: 10 * 60_000 });
        const r = await testStorage();
        await platformAudit(req, 'integrations.storage_test', null, { ok: r.ok, step: r.step ?? null });
        return r;
      });

      p.get('/workspaces/:id/storage-quota', async (req) => {
        const { id } = req.params as { id: string };
        if (!UUID.test(id)) throw notFound('Workspace not found');
        const w = await one(`SELECT storage_quota_mb FROM workspaces WHERE id=$1`, [id]);
        if (!w) throw notFound('Workspace not found');
        return { usage: await storageUsage(id), quotaMb: w.storage_quota_mb };
      });

      p.put('/workspaces/:id/storage-quota', async (req) => {
        const { id } = req.params as { id: string };
        if (!UUID.test(id)) throw notFound('Workspace not found');
        const b = parse(z.object({ quotaMb: z.number().int().min(0).max(100_000_000).nullable() }).strict(), req.body);
        const w = await one(`UPDATE workspaces SET storage_quota_mb=$2 WHERE id=$1 RETURNING name, storage_quota_mb`, [id, b.quotaMb]);
        if (!w) throw notFound('Workspace not found');
        await platformAudit(req, 'workspace.storage_quota', { type: 'workspace', id, label: w.name }, { quotaMb: b.quotaMb });
        return { usage: await storageUsage(id), quotaMb: w.storage_quota_mb };
      });

      p.get('/workspaces/:id/audit-log/export', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!UUID.test(id)) throw notFound('Workspace not found');
        const w = await one(`SELECT id, name, slug FROM workspaces WHERE id=$1`, [id]);
        if (!w) throw notFound('Workspace not found');
        await platformAudit(req, 'workspace.audit_exported', { type: 'workspace', id, label: w.name }, { query: req.query });
        return sendAuditExport(reply, id, w.slug, req.query);
      });
    },
    { prefix: '/platform' },
  );
}

/** Registered with the tenant routes (/api/w/:wid). */
export async function scaleTenantRoutes(app: FastifyInstance) {
  app.get('/storage', async (req) => {
    requireAdmin(req.tenant);
    return { usage: await storageUsage(req.tenant.workspace.id) };
  });

  app.get('/audit-log/export', async (req: FastifyRequest, reply) => {
    const t = req.tenant;
    requireOwner(t, 'export the audit log');
    await hit(`audit-export:${t.workspace.id}`, { max: 30, windowMs: 60 * 60_000 });
    const f = parse(ExportQ, req.query);
    await audit(t.workspace.id, t.userId, 'audit_log.exported', null, { format: f.format, from: f.from ?? null, to: f.to ?? null });
    return sendAuditExport(reply, t.workspace.id, t.workspace.slug, req.query);
  });

  // ---- legal holds (owners)
  app.get('/legal-holds', async (req) => {
    requireOwner(req.tenant, 'manage legal holds');
    const rows = await q(`${HOLD_SELECT} WHERE h.workspace_id=$1 ORDER BY h.released_at IS NOT NULL, h.created_at DESC`, [req.tenant.workspace.id]);
    return { holds: rows.map(toHold) };
  });

  app.post('/legal-holds', async (req) => {
    const t = req.tenant;
    requireOwner(t, 'place legal holds');
    const b = parse(HoldIn, req.body);
    const problem = legalHoldProblem(b);
    if (problem) throw badRequest(problem, 'validation');
    await checkHoldTargets(t, b.userIds, b.channelIds);
    const n = await one(`SELECT count(*)::int AS n FROM legal_holds WHERE workspace_id=$1 AND released_at IS NULL`, [t.workspace.id]);
    if (n.n >= 100) throw badRequest('A workspace can have up to 100 active holds');
    const row = await one(
      `INSERT INTO legal_holds (workspace_id, name, description, user_ids, channel_ids, starts_at, ends_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [t.workspace.id, b.name, b.description, [...new Set(b.userIds)], [...new Set(b.channelIds)], b.startsAt ?? null, b.endsAt ?? null, t.userId],
    );
    await audit(t.workspace.id, t.userId, 'legal_hold.created', { type: 'legal_hold', id: row.id }, {
      name: b.name,
      users: b.userIds.length,
      channels: b.channelIds.length,
      startsAt: b.startsAt ?? null,
      endsAt: b.endsAt ?? null,
    });
    return { hold: toHold(await loadHold(t, row.id)) };
  });

  app.patch('/legal-holds/:id', async (req) => {
    const t = req.tenant;
    requireOwner(t, 'manage legal holds');
    const h = await loadHold(t, (req.params as any).id);
    if (h.released_at) throw badRequest('This hold was released; place a new one instead', 'released');
    const b = parse(HoldIn.partial().strict(), req.body);
    const next = {
      name: b.name ?? h.name,
      userIds: b.userIds ?? h.user_ids,
      channelIds: b.channelIds ?? h.channel_ids,
      startsAt: b.startsAt === undefined ? h.starts_at : b.startsAt,
      endsAt: b.endsAt === undefined ? h.ends_at : b.endsAt,
    };
    const problem = legalHoldProblem({ ...next, startsAt: next.startsAt ? new Date(next.startsAt).toISOString() : null, endsAt: next.endsAt ? new Date(next.endsAt).toISOString() : null });
    if (problem) throw badRequest(problem, 'validation');
    // Widening only: copies captured under the old scope must stay covered, so people / channels can be added, not removed.
    const removedUsers = (h.user_ids as string[]).filter((u) => !next.userIds.includes(u));
    const removedChannels = (h.channel_ids as string[]).filter((c) => !next.channelIds.includes(c));
    if (removedUsers.length || removedChannels.length || (b.startsAt !== undefined && h.starts_at && (!b.startsAt || Date.parse(b.startsAt) > Date.parse(h.starts_at))) || (b.endsAt !== undefined && h.ends_at === null && b.endsAt !== null) || (b.endsAt && h.ends_at && Date.parse(b.endsAt) < Date.parse(h.ends_at)))
      throw badRequest('A hold can only be widened. To narrow it, place a new hold and release this one.', 'narrowing');
    await checkHoldTargets(t, next.userIds, next.channelIds);
    await q(`UPDATE legal_holds SET name=$3, description=COALESCE($4, description), user_ids=$5, channel_ids=$6, starts_at=$7, ends_at=$8 WHERE id=$1 AND workspace_id=$2`, [
      h.id,
      t.workspace.id,
      next.name,
      b.description ?? null,
      [...new Set(next.userIds)],
      [...new Set(next.channelIds)],
      next.startsAt,
      next.endsAt,
    ]);
    await audit(t.workspace.id, t.userId, 'legal_hold.updated', { type: 'legal_hold', id: h.id }, { name: next.name, users: next.userIds.length, channels: next.channelIds.length });
    return { hold: toHold(await loadHold(t, h.id)) };
  });

  app.post('/legal-holds/:id/release', async (req) => {
    const t = req.tenant;
    requireOwner(t, 'release legal holds');
    const h = await loadHold(t, (req.params as any).id);
    if (h.released_at) throw badRequest('This hold was already released', 'released');
    const r = await releaseHold(t.workspace.id, h.id, t.userId);
    if (!r) throw new HttpError(409, 'conflict', 'This hold was just released');
    await audit(t.workspace.id, t.userId, 'legal_hold.released', { type: 'legal_hold', id: h.id }, { name: h.name, removedCopies: r.removed });
    return { hold: toHold(await loadHold(t, h.id)), removedCopies: r.removed };
  });

  app.get('/legal-holds/:id/items', async (req) => {
    const t = req.tenant;
    requireOwner(t, 'view legal holds');
    const h = await loadHold(t, (req.params as any).id);
    const pg = pageReq(req.query, 1);
    const after = pg.cursor ? String(pg.cursor[0]) : null;
    if (after && !/^\d+$/.test(after)) throw badRequest('That cursor is not valid', 'invalid_cursor');
    const limit = pg.limit ?? 50;
    const { rows, more } = await holdItems(h, limit, after);
    return {
      items: rows.map(toHoldItem),
      nextCursor: more ? Buffer.from(JSON.stringify([String(rows[rows.length - 1].id)])).toString('base64url') : null,
    };
  });

  app.get('/legal-holds/:id/export', async (req, reply) => {
    const t = req.tenant;
    requireOwner(t, 'export legal holds');
    const h = await loadHold(t, (req.params as any).id);
    await audit(t.workspace.id, t.userId, 'legal_hold.exported', { type: 'legal_hold', id: h.id }, { name: h.name });
    const safe = String(h.name).replace(/[^\w.-]+/g, '-').slice(0, 60) || 'hold';
    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="legal-hold-${safe}.json"`)
      .header('Cache-Control', 'private, no-store')
      .send(Readable.from(holdExport(h)));
  });
}

export { toAuditEntry };
