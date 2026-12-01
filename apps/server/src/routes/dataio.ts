import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import {
  canExportChannel,
  canSeeContactDetails,
  DELETED_MESSAGE_TEXT,
  DELETED_USER_NAME,
  isReservedEmail,
  canExportDirectMessages,
  canExportWorkspace,
  canImportData,
  canManageChannelEmail,
  canManageFeeds,
  csvRow,
  DATAIO_ACTIVE_STATUSES,
  DATAIO_LIMITS,
  normalizeDomains,
  reactionSummary,
  readableBody,
  type ChannelIntegrations,
  type ExportOptions,
} from '@huddle/shared';
import { one, q, tx } from '../db';
import { config } from '../config';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { loadChannel, requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { toChannel } from '../lib/serialize';
import { registerCommand, type CommandContext } from '../commands/registry';
import { BUILTIN_COMMANDS } from '@huddle/shared';
import { canSeeJob, dataioConfig, dataioStore, emailInAvailable, emitJob, fileSize, JOB_SELECT, loadJob, newJobFile, openJobFile, removeJobFile, toJob } from '../lib/dataio/core';
import { StorageLimitError } from '../lib/scale/drivers';
import { kickDataio } from '../lib/dataio/runner';
import { claimPlaceholder, listPlaceholders } from '../lib/dataio/claim';
import { FeedError, pollFeed, toFeed } from '../lib/dataio/feeds';
import { deliverInbound, newEmailToken, parseInbound, secretMatches, toChannelEmail } from '../lib/dataio/email';

/**
 * dataio routes: Slack import, exports and downloads, imported placeholders, channel CSV,
 * channel integrations (RSS feeds, inbound email) and the inbound email webhook.
 */

const DOWNLOAD_TTL = 5 * 60; // seconds a signed download link works
const id36 = (s: string) => /^[0-9a-f-]{36}$/.test(s);

async function jobFor(t: Tenant, id: string) {
  if (!id36(id)) throw notFound('Not found');
  const row = await one(`${JOB_SELECT} WHERE j.id=$1 AND j.workspace_id=$2`, [id, t.workspace.id]);
  if (!row || !canSeeJob(row, t.userId, t.role)) throw notFound('Not found');
  return row;
}

async function activeJob(workspaceId: string, kind: string, createdBy?: string) {
  return one(
    `SELECT id FROM dataio_jobs WHERE workspace_id=$1 AND kind=$2 AND status = ANY($3) ${createdBy ? 'AND created_by=$4' : ''} LIMIT 1`,
    createdBy ? [workspaceId, kind, DATAIO_ACTIVE_STATUSES, createdBy] : [workspaceId, kind, DATAIO_ACTIVE_STATUSES],
  );
}

/** Channel the caller can see, with the rules for integrations. */
async function integrationChannel(t: Tenant, cid: string) {
  const { row, channel } = await loadChannel(t, cid);
  return { row, channel, feeds: canManageFeeds(t.role, channel, t.settings), email: canManageChannelEmail(t.role, channel, t.settings) };
}

async function integrationsOf(t: Tenant, cid: string): Promise<ChannelIntegrations> {
  const { row, feeds, email } = await integrationChannel(t, cid);
  const [fs, e] = await Promise.all([
    q(`SELECT * FROM dataio_feeds WHERE channel_id=$1 AND workspace_id=$2 ORDER BY created_at`, [cid, t.workspace.id]),
    one(`SELECT * FROM dataio_channel_emails WHERE channel_id=$1 AND workspace_id=$2`, [cid, t.workspace.id]),
  ]);
  // Anyone who can see the channel sees that it has an address; only managers see the address itself.
  const mail = e ? toChannelEmail(e, row.name) : null;
  return {
    feeds: fs.map(toFeed),
    email: mail && !email ? { ...mail, address: null, allowedDomains: [] } : mail,
    emailAvailable: emailInAvailable() && t.settings.emailToChannels,
    canManageFeeds: feeds,
    canManageEmail: email && emailInAvailable(),
  };
}

const ExportBody = z.object({
  channelIds: z.array(z.string().uuid()).max(5000).default([]),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  includeCsv: z.boolean().default(false),
  includeFiles: z.boolean().default(false),
  includeDirectMessages: z.boolean().default(false),
});

export async function dataioRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- jobs
  app.get('/dataio/status', async (req) => {
    const t = req.tenant;
    return {
      emailAvailable: emailInAvailable(),
      inboundDomain: canImportData(t.role) ? dataioConfig.inboundDomain || null : null,
      maxUploadMb: dataioConfig.maxUploadMb,
      exportTtlDays: dataioConfig.exportTtlDays,
    };
  });

  app.get('/dataio/jobs', async (req) => {
    const t = req.tenant;
    const { kind } = parse(z.object({ kind: z.enum(['slack_import', 'workspace_export', 'personal_export']).optional() }), req.query);
    const rows = await q(
      `${JOB_SELECT} WHERE j.workspace_id=$1 AND ($2::text IS NULL OR j.kind=$2)
         AND ((j.kind='personal_export' AND j.created_by=$3) OR (j.kind='slack_import' AND $4) OR (j.kind='workspace_export' AND $5))
       ORDER BY j.created_at DESC LIMIT 50`,
      [t.workspace.id, kind ?? null, t.userId, canImportData(t.role), canExportWorkspace(t.role)],
    );
    return { jobs: rows.map(toJob) };
  });

  app.get('/dataio/jobs/:id', async (req) => ({ job: toJob(await jobFor(req.tenant, (req.params as any).id)) }));

  /** Upload a Slack export ZIP. It's checked in the background; the preview appears on the job. */
  app.post('/dataio/imports', async (req) => {
    const t = req.tenant;
    if (!canImportData(t.role)) throw forbidden('Only workspace admins can import data');
    if (await activeJob(t.workspace.id, 'slack_import')) throw badRequest('An import is already in progress', 'import_running');
    const max = dataioConfig.maxUploadMb * 1024 * 1024;
    const file = await req.file({ limits: { fileSize: max, files: 1 } });
    if (!file) throw badRequest('Choose a Slack export (.zip) to upload');
    const job = await one(
      `INSERT INTO dataio_jobs (workspace_id, kind, status, created_by, filename) VALUES ($1,'slack_import','failed',$2,$3) RETURNING id`,
      [t.workspace.id, t.userId, file.filename.slice(0, 255)],
    );
    const key = await newJobFile('imports', t.workspace.id, job.id);
    try {
      // scale: streamed straight to storage (disk or bucket), stopping at the size limit.
      await dataioStore().put(key, file.file, { maxBytes: max, contentType: 'application/zip' });
      if (file.file.truncated) throw new StorageLimitError(max);
    } catch (e) {
      await removeJobFile(key);
      await q(`DELETE FROM dataio_jobs WHERE id=$1`, [job.id]);
      if (e instanceof StorageLimitError) throw badRequest(`Exports must be smaller than ${dataioConfig.maxUploadMb} MB`, 'file_too_large');
      throw badRequest('The upload failed. Try again.');
    }
    await q(`UPDATE dataio_jobs SET status='pending_analysis', file_key=$2, file_size=$3 WHERE id=$1`, [job.id, key, await fileSize(key)]);
    await audit(t.workspace.id, t.userId, 'dataio.import.uploaded', { type: 'import', id: job.id }, { filename: file.filename });
    kickDataio();
    return { job: toJob(await loadJob(job.id)) };
  });

  app.post('/dataio/imports/:id/start', async (req) => {
    const t = req.tenant;
    if (!canImportData(t.role)) throw forbidden('Only workspace admins can import data');
    const job = await jobFor(t, (req.params as any).id);
    if (job.kind !== 'slack_import') throw notFound('Not found');
    const b = parse(z.object({ downloadFiles: z.boolean().default(false), includeDirectMessages: z.boolean().default(true) }), req.body);
    const r = await one(
      `UPDATE dataio_jobs SET status='queued', options=$2, cursor='{}'::jsonb, report=NULL, progress=NULL WHERE id=$1 AND status='ready' RETURNING id`,
      [job.id, b],
    );
    if (!r) throw badRequest('This import can’t be started now', 'bad_state');
    await audit(t.workspace.id, t.userId, 'dataio.import.started', { type: 'import', id: job.id }, b);
    kickDataio();
    await emitJob(job.id);
    return { job: toJob(await loadJob(job.id)) };
  });

  app.post('/dataio/jobs/:id/cancel', async (req) => {
    const t = req.tenant;
    const job = await jobFor(t, (req.params as any).id);
    if (job.kind !== 'personal_export' && !canImportData(t.role)) throw forbidden();
    await q(
      `UPDATE dataio_jobs SET cancel_requested=true,
         status = CASE WHEN status IN ('ready','queued','pending_analysis') THEN 'canceled' ELSE status END,
         finished_at = CASE WHEN status IN ('ready','queued','pending_analysis') THEN now() ELSE finished_at END
       WHERE id=$1 AND status IN ('pending_analysis','analyzing','ready','queued','running')`,
      [job.id],
    );
    await audit(t.workspace.id, t.userId, `dataio.${job.kind === 'slack_import' ? 'import' : 'export'}.canceled`, { type: 'job', id: job.id });
    await emitJob(job.id);
    return { job: toJob(await loadJob(job.id)) };
  });

  app.delete('/dataio/jobs/:id', async (req, reply) => {
    const t = req.tenant;
    const job = await jobFor(t, (req.params as any).id);
    if (job.kind !== 'personal_export' && !canImportData(t.role)) throw forbidden();
    if (DATAIO_ACTIVE_STATUSES.includes(job.status)) throw badRequest('Cancel the job first');
    await removeJobFile(job.file_key);
    await q(`DELETE FROM dataio_jobs WHERE id=$1`, [job.id]);
    reply.code(204);
  });

  // ---------------------------------------------------------------- exports
  app.post('/dataio/exports', async (req) => {
    const t = req.tenant;
    if (!canExportWorkspace(t.role)) throw forbidden('Only workspace owners can export workspace data'); // harden (P0-15)
    const b = parse(ExportBody, req.body) as ExportOptions;
    if (b.includeDirectMessages && !canExportDirectMessages(t.role)) throw forbidden('Only owners can include direct messages');
    if (b.from && b.to && b.from > b.to) throw badRequest('The start date is after the end date');
    if (b.channelIds.length) {
      const kinds = canExportDirectMessages(t.role) && b.includeDirectMessages ? ['public', 'private', 'dm', 'group_dm'] : ['public', 'private'];
      const ok = await q(`SELECT id FROM channels WHERE workspace_id=$1 AND id = ANY($2) AND kind = ANY($3)`, [t.workspace.id, b.channelIds, kinds]);
      if (ok.length !== new Set(b.channelIds).size) throw badRequest('Some of those channels can’t be exported');
    }
    if (await activeJob(t.workspace.id, 'workspace_export')) throw badRequest('An export is already being prepared', 'export_running');
    const job = await one(
      `INSERT INTO dataio_jobs (workspace_id, kind, status, created_by, options) VALUES ($1,'workspace_export','queued',$2,$3) RETURNING id`,
      [t.workspace.id, t.userId, b],
    );
    await audit(t.workspace.id, t.userId, 'dataio.export.requested', { type: 'export', id: job.id }, {
      channels: b.channelIds.length || 'all',
      from: b.from,
      to: b.to,
      includeDirectMessages: b.includeDirectMessages,
      includeFiles: b.includeFiles,
    });
    kickDataio();
    return { job: toJob(await loadJob(job.id)) };
  });

  /** "Download my data": anyone, for their own data in this workspace. */
  app.post('/dataio/personal-export', async (req) => {
    const t = req.tenant;
    if (await activeJob(t.workspace.id, 'personal_export', t.userId)) throw badRequest('Your archive is already being prepared', 'export_running');
    const job = await one(
      `INSERT INTO dataio_jobs (workspace_id, kind, status, created_by) VALUES ($1,'personal_export','queued',$2) RETURNING id`,
      [t.workspace.id, t.userId],
    );
    await audit(t.workspace.id, t.userId, 'dataio.personal_export.requested', { type: 'user', id: t.userId });
    kickDataio();
    return { job: toJob(await loadJob(job.id)) };
  });

  /** A short-lived link that downloads the archive without an Authorization header (plain <a href>). */
  app.post('/dataio/jobs/:id/download', async (req) => {
    const t = req.tenant;
    const job = await jobFor(t, (req.params as any).id);
    if (job.kind === 'slack_import') throw notFound('Not found');
    // Workspace exports: only admins, and DM-including ones only owners (the same rule as creating them).
    if (job.kind === 'workspace_export' && (!canExportWorkspace(t.role) || (job.options?.includeDirectMessages && !canExportDirectMessages(t.role)))) throw notFound('Not found');
    if (job.kind === 'personal_export' && job.created_by !== t.userId) throw notFound('Not found');
    if (job.status !== 'done' || !job.file_key || (job.expires_at && Date.parse(job.expires_at) < Date.now())) throw badRequest('This download has expired', 'expired');
    const token = jwt.sign({ p: 'dataio-dl', j: job.id, u: t.userId, w: t.workspace.id }, config.jwtSecret, { expiresIn: DOWNLOAD_TTL });
    return { url: `${config.apiPublicUrl}/api/dataio/download?dl=${encodeURIComponent(token)}`, expiresAt: new Date(Date.now() + DOWNLOAD_TTL * 1000).toISOString() };
  });

  // ---------------------------------------------------------------- placeholders
  app.get('/dataio/placeholders', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    return { placeholders: await listPlaceholders(t.workspace.id) };
  });

  app.post('/dataio/placeholders/:uid/claim', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { uid } = req.params as { uid: string };
    const b = parse(z.object({ userId: z.string().uuid() }), req.body);
    if (!id36(uid)) throw notFound('Not found');
    const target = await one(
      `SELECT wm.user_id FROM workspace_members wm JOIN users u ON u.id=wm.user_id
       WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND NOT u.is_bot
         AND NOT EXISTS (SELECT 1 FROM dataio_placeholders p WHERE p.workspace_id=$1 AND p.user_id=$2)`,
      [t.workspace.id, b.userId],
    );
    if (!target) throw badRequest('Choose an active member');
    const ok = await tx((c) => claimPlaceholder(c, t.workspace.id, uid, b.userId));
    if (!ok) throw notFound('Not found');
    await audit(t.workspace.id, t.userId, 'dataio.placeholder.merged', { type: 'user', id: b.userId }, { placeholder: uid });
    return { placeholders: await listPlaceholders(t.workspace.id) };
  });

  // ---------------------------------------------------------------- channel CSV
  app.get('/channels/:cid/export.csv', async (req, reply) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    if (!id36(cid)) throw notFound('Channel not found');
    const ch = await one(`SELECT * FROM channels WHERE id=$1 AND workspace_id=$2`, [cid, t.workspace.id]);
    if (!ch || !canExportChannel(t.role, toChannel(ch))) throw notFound('Channel not found');
    const rows = await q(
      `SELECT m.created_at, m.body, m.parent_id, m.edited_at, m.deleted_at, m.user_id, u.display_name, u.email,
              (SELECT string_agg(a.filename, '; ') FROM attachments a WHERE a.message_id=m.id) AS files,
              (SELECT array_agg(r.emoji ORDER BY r.created_at) FROM reactions r WHERE r.message_id=m.id) AS reactions
       FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.channel_id=$1 AND m.workspace_id=$2 ORDER BY m.created_at LIMIT 200000`,
      [cid, t.workspace.id],
    );
    const [people, chans] = await Promise.all([
      q(`SELECT u.id, u.display_name FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1`, [t.workspace.id]),
      q(`SELECT id, name FROM channels WHERE workspace_id=$1 AND kind IN ('public','private')`, [t.workspace.id]),
    ]);
    const who = new Map(people.map((p) => [p.id as string, p.display_name as string]));
    const where = new Map(chans.map((c) => [c.id as string, c.name as string]));
    let csv = '\uFEFF' + csvRow(['timestamp', 'author', 'author_email', 'text', 'thread_parent', 'edited_at', 'reactions', 'files']);
    for (const r of rows) {
      // harden (P0-9): deleted thread roots are placeholders; deleted accounts show as "Deleted user".
      const text = r.deleted_at ? DELETED_MESSAGE_TEXT : readableBody(r.body, { user: (id) => who.get(id), channel: (id) => where.get(id) });
      const author = r.user_id ? r.display_name ?? '' : DELETED_USER_NAME;
      // Contact details follow showEmailTo for the person exporting; bot / placeholder addresses never show.
      const email = r.email && !isReservedEmail(r.email) && (r.user_id === t.userId || canSeeContactDetails(t.role, t.settings)) ? r.email : '';
      csv += csvRow([r.created_at, author, email, text, r.parent_id ?? '', r.edited_at ?? '', r.deleted_at ? '' : reactionSummary(r.reactions ?? []), r.deleted_at ? '' : r.files ?? '']);
    }
    await audit(t.workspace.id, t.userId, 'dataio.channel.exported', { type: 'channel', id: cid }, { messages: rows.length });
    const name = (ch.kind === 'public' || ch.kind === 'private' ? ch.name : 'conversation').replace(/[^\w-]/g, '_');
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${name}.csv"`);
    return csv;
  });

  // ---------------------------------------------------------------- integrations: feeds + email
  app.get('/channels/:cid/integrations', async (req) => ({ integrations: await integrationsOf(req.tenant, (req.params as any).cid) }));

  app.post('/channels/:cid/feeds', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { feeds } = await integrationChannel(t, cid);
    if (!feeds) throw forbidden(t.settings.channelFeeds ? 'You can’t add feeds to this channel' : 'Feeds are turned off in this workspace');
    const b = parse(z.object({ url: z.string().trim().url().max(2000) }), req.body);
    if (!/^https?:\/\//i.test(b.url)) throw badRequest('Use an http(s) feed address');
    const count = await one(`SELECT count(*)::int n FROM dataio_feeds WHERE channel_id=$1`, [cid]);
    if (count.n >= DATAIO_LIMITS.maxFeedsPerChannel) throw badRequest(`A channel can have up to ${DATAIO_LIMITS.maxFeedsPerChannel} feeds`);
    let row = await one(
      `INSERT INTO dataio_feeds (workspace_id, channel_id, url, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (channel_id, url) DO NOTHING RETURNING *`,
      [t.workspace.id, cid, b.url, t.userId],
    );
    const existed = !row;
    if (!row) row = await one(`SELECT * FROM dataio_feeds WHERE channel_id=$1 AND url=$2`, [cid, b.url]);
    try {
      // First fetch validates the address and remembers what's there, so only newer items are posted.
      await pollFeed(row, { seed: !existed });
    } catch (e) {
      if (!existed) await q(`DELETE FROM dataio_feeds WHERE id=$1`, [row.id]);
      throw badRequest(e instanceof FeedError ? e.message : 'Couldn’t read the feed', 'feed_unreachable');
    }
    const fresh = await one(`SELECT * FROM dataio_feeds WHERE id=$1`, [row.id]);
    if (!existed) await audit(t.workspace.id, t.userId, 'dataio.feed.added', { type: 'channel', id: cid }, { url: b.url });
    return { feed: toFeed(fresh), existed };
  });

  app.delete('/channels/:cid/feeds/:fid', async (req, reply) => {
    const t = req.tenant;
    const { cid, fid } = req.params as { cid: string; fid: string };
    const { feeds } = await integrationChannel(t, cid);
    if (!feeds) throw forbidden();
    if (!id36(fid)) throw notFound('Feed not found');
    const r = await one(`DELETE FROM dataio_feeds WHERE id=$1 AND channel_id=$2 AND workspace_id=$3 RETURNING url`, [fid, cid, t.workspace.id]);
    if (!r) throw notFound('Feed not found');
    await audit(t.workspace.id, t.userId, 'dataio.feed.removed', { type: 'channel', id: cid }, { url: r.url });
    reply.code(204);
  });

  app.put('/channels/:cid/email', async (req) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { row: ch, email } = await integrationChannel(t, cid);
    if (!email) throw forbidden(t.settings.emailToChannels ? 'Only admins can set up channel email' : 'Email to channels is turned off in this workspace');
    if (!emailInAvailable()) throw badRequest('Inbound email isn’t set up on this server', 'email_unavailable');
    const b = parse(z.object({ enabled: z.boolean().optional(), allowedDomains: z.array(z.string().max(253)).max(50).optional(), rotate: z.boolean().optional() }), req.body);
    const domains = b.allowedDomains ? normalizeDomains(b.allowedDomains) : undefined;
    if (domains === null) throw badRequest('Allowed senders must be email domains like example.com');
    const existing = await one(`SELECT * FROM dataio_channel_emails WHERE channel_id=$1 AND workspace_id=$2`, [cid, t.workspace.id]);
    let row;
    if (!existing) {
      row = await one(
        `INSERT INTO dataio_channel_emails (channel_id, workspace_id, token, enabled, allowed_domains, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [cid, t.workspace.id, newEmailToken(), b.enabled ?? true, domains ?? [], t.userId],
      );
      await audit(t.workspace.id, t.userId, 'dataio.channel_email.created', { type: 'channel', id: cid }, { allowedDomains: domains ?? [] });
    } else {
      row = await one(
        `UPDATE dataio_channel_emails SET enabled=COALESCE($2, enabled), allowed_domains=COALESCE($3, allowed_domains), token = CASE WHEN $4 THEN $5 ELSE token END
         WHERE channel_id=$1 RETURNING *`,
        [cid, b.enabled ?? null, domains ?? null, !!b.rotate, newEmailToken()],
      );
      await audit(t.workspace.id, t.userId, 'dataio.channel_email.updated', { type: 'channel', id: cid }, { enabled: row.enabled, allowedDomains: row.allowed_domains, rotated: !!b.rotate });
    }
    return { email: toChannelEmail(row, ch.name) };
  });

  app.delete('/channels/:cid/email', async (req, reply) => {
    const t = req.tenant;
    const { cid } = req.params as { cid: string };
    const { email } = await integrationChannel(t, cid);
    if (!email && !(t.role === 'owner' || t.role === 'admin')) throw forbidden();
    const r = await q(`DELETE FROM dataio_channel_emails WHERE channel_id=$1 AND workspace_id=$2 RETURNING 1`, [cid, t.workspace.id]);
    if (r.length) await audit(t.workspace.id, t.userId, 'dataio.channel_email.removed', { type: 'channel', id: cid });
    reply.code(204);
  });
}

/** Routes outside /w/:wid: signed downloads and the inbound email webhook. */
export async function dataioPublicRoutes(app: FastifyInstance) {
  app.get('/dataio/download', async (req, reply) => {
    // wave7: a purpose-bound download JWT in ?dl= (no "?token=" in any URL since scale's signed file links).
    const { dl: token } = parse(z.object({ dl: z.string().min(10).max(2000) }), req.query);
    let claims: any;
    try {
      claims = jwt.verify(token, config.jwtSecret);
    } catch {
      throw notFound('This download link has expired. Start it again from Broken.');
    }
    if (claims?.p !== 'dataio-dl') throw notFound('Not found');
    const job = await loadJob(claims.j);
    const m = await one(`SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND deactivated_at IS NULL`, [claims.w, claims.u]);
    // Re-check: still a member with the right role, job still downloadable.
    if (!job || !m || job.workspace_id !== claims.w || !canSeeJob(job, claims.u, m.role) || job.status !== 'done' || !job.file_key) throw notFound('Not found');
    if (job.kind === 'workspace_export' && (!canExportWorkspace(m.role) || (job.options?.includeDirectMessages && !canExportDirectMessages(m.role)))) throw notFound('Not found');
    if (job.kind === 'personal_export' && job.created_by !== claims.u) throw notFound('Not found');
    if (job.expires_at && Date.parse(job.expires_at) < Date.now()) throw notFound('This export has expired');
    const ws = await one(`SELECT slug FROM workspaces WHERE id=$1`, [job.workspace_id]);
    const date = String(job.finished_at ?? job.created_at).slice(0, 10);
    const name = job.kind === 'personal_export' ? `${ws?.slug ?? 'broken'}-my-data-${date}.zip` : `${ws?.slug ?? 'broken'}-export-${date}.zip`;
    await audit(job.workspace_id, claims.u, job.kind === 'personal_export' ? 'dataio.personal_export.downloaded' : 'dataio.export.downloaded', { type: 'export', id: job.id });
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Length', String(await fileSize(job.file_key)))
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff');
    return reply.send(await openJobFile(job.file_key));
  });

  // Inbound email: raw MIME (message/rfc822, text/plain) as well as JSON (Brevo, generic).
  await app.register(async (inbound) => {
    inbound.removeAllContentTypeParsers();
    inbound.addContentTypeParser(['message/rfc822', 'text/plain', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: 40 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    inbound.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 40 * 1024 * 1024 }, (_req, body, done) => {
      try {
        done(null, JSON.parse(body as string));
      } catch (e: any) {
        e.statusCode = 400;
        done(e, undefined);
      }
    });
    inbound.post('/inbound/email/:secret', async (req, reply) => {
      const { secret } = req.params as { secret: string };
      if (!secretMatches(secret)) return reply.code(404).send({ code: 'not_found', message: 'Not found' });
      const mails = parseInbound(String(req.headers['content-type'] ?? ''), req.body);
      const results = [];
      for (const m of mails) results.push(...(await deliverInbound(m)));
      // Always 200 for a valid secret, so the provider doesn't retry mail we chose to drop.
      return { ok: true, results };
    });
  });
}

// ---------------------------------------------------------------- /feed

function info(name: string) {
  const c = BUILTIN_COMMANDS.find((x) => x.name === name)!;
  return { name: c.name, usage: c.usage, description: c.description };
}

registerCommand({
  ...info('feed'),
  async handler(ctx: CommandContext) {
    const [sub, ...rest] = ctx.args.split(/\s+/).filter(Boolean);
    const arg = rest.join(' ').replace(/^<|>$/g, '');
    const cid = ctx.channel.id;
    if (!sub || sub === 'help') return { ok: false, reply: 'Usage: `/feed subscribe <url>`, `/feed list` or `/feed unsubscribe <url>`' };
    if (sub === 'subscribe' || sub === 'add') {
      if (!arg) return { ok: false, reply: 'Usage: `/feed subscribe https://example.com/feed.xml`' };
      const r = await ctx.call<{ feed: { title: string }; existed: boolean }>('POST', `/channels/${cid}/feeds`, { url: arg });
      if (!r.ok) return { ok: false, reply: `Couldn’t subscribe: ${r.error}` };
      return { reply: r.body.existed ? `This channel already gets *${r.body.feed.title}*.` : `Subscribed to *${r.body.feed.title}*. New items will be posted here.` };
    }
    const list = await ctx.call<{ integrations: ChannelIntegrations }>('GET', `/channels/${cid}/integrations`);
    if (!list.ok) return { ok: false, reply: list.error };
    const feeds = list.body.integrations.feeds;
    if (sub === 'list') {
      if (!feeds.length) return { reply: 'This channel has no feeds. Add one with `/feed subscribe <url>`.' };
      return { reply: feeds.map((f, i) => `${i + 1}. *${f.title}* — ${f.url}${f.paused ? ' (paused)' : f.lastError ? ` (${f.lastError})` : ''}`).join('\n') };
    }
    if (sub === 'unsubscribe' || sub === 'remove') {
      const f = /^\d+$/.test(arg) ? feeds[Number(arg) - 1] : feeds.find((x) => x.url === arg);
      if (!f) return { ok: false, reply: 'No such feed here. See `/feed list`.' };
      const r = await ctx.call('DELETE', `/channels/${cid}/feeds/${f.id}`);
      if (!r.ok) return { ok: false, reply: `Couldn’t unsubscribe: ${r.error}` };
      return { reply: `Unsubscribed from *${f.title}*.` };
    }
    return { ok: false, reply: 'Usage: `/feed subscribe <url>`, `/feed list` or `/feed unsubscribe <url>`' };
  },
});
