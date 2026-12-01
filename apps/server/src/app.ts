import Fastify from 'fastify';
import { clientsRoutes } from './routes/clients';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { config } from './config';
import { HttpError } from './lib/errors';
import { resolveTenant } from './lib/tenant';
import { accountRoutes } from './routes/account';
import { workspaceRoutes } from './routes/workspace';
import { channelRoutes } from './routes/channels';
import { messageRoutes } from './routes/messages';
import { threadRoutes } from './routes/threads';
import { commandRoutes } from './routes/commands';
import { peopleRoutes } from './routes/people';
import { composerRoutes } from './routes/composer';
import { authRoutes, authTenantRoutes } from './routes/auth';
import { signinRoutes } from './routes/signin';
import { installAuth } from './lib/auth';
import { notifyRoutes } from './routes/notify';
import { controlRoutes } from './routes/control';
import { actionsRoutes } from './routes/actions';
import { giphyRoutes } from './routes/giphy';
import { inboxRoutes } from './routes/inbox';
import { platformRoutes, platformTenantRoutes } from './routes/platform';
import { reloadRuntimeConfig } from './lib/runtimeConfig';
import { huddleRoutes } from './routes/huddles';
import { billingRoutes } from './routes/billing';
import { hardenRoutes } from './routes/harden';
import { appsPublicRoutes, appsTenantRoutes, installAppEventTaps } from './routes/apps';
import { dataioPublicRoutes, dataioRoutes } from './routes/dataio';
import { collabRoutes } from './routes/collab';
import { mcpRoutes, mcpTenantRoutes } from './routes/mcp';
import { workflowPublicRoutes, workflowTenantRoutes } from './routes/workflows';
import { ssoPublicRoutes, ssoTenantRoutes } from './routes/sso';
import { scimRoutes } from './routes/scim';
import { chanRoutes } from './routes/chan';
import { polishRoutes } from './routes/polish';
import { comingSoonPage, passCookie, siteGateFor, sitePassFor, siteStatusFor } from './lib/siteGate';
import type { SiteGateStatus } from '@huddle/shared';
import { scaleRoutes, scaleTenantRoutes } from './routes/scale';

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1024 * 1024, trustProxy: config.trustProxy }); // harden: TRUST_PROXY
  await app.register(cors, { origin: config.corsOrigins.length ? config.corsOrigins : true });
  await app.register(multipart, { limits: { files: 1, fileSize: 1024 * 1024 * 1024 } });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ code: err.code, message: err.message });
    const status = (err as any).statusCode;
    if (status && status < 500) return reply.code(status).send({ code: (err as any).code ?? 'bad_request', message: err.message });
    // Invalid uuid text in a query → treat as not found rather than 500.
    if ((err as any).code === '22P02') return reply.code(404).send({ code: 'not_found', message: 'Not found' });
    app.log.error(err);
    return reply.code(500).send({ code: 'internal', message: 'Something went wrong' });
  });

  // Console settings (database) over .env; before migrations have run this just keeps the .env.
  await reloadRuntimeConfig().catch(() => {});

  // One plain answer for unknown routes, identical to a hidden one (e.g. /api/platform/* for non-admins).
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ code: 'not_found', message: 'Not found' }));

  installAuth(app); // every request: resolve the bearer token to a live session
  installAppEventTaps(app); // apps: turn successful API calls into Events API events
  app.get('/health', async () => ({ ok: true }));
  // comingsoon: Caddy's forward_auth asks this before serving a website page or file (lib/siteGate.ts). 204
  // lets it through (with X-Site-Page: public, Caddy serves the legal/help page instead); anything else is
  // sent to the visitor as is, so they get the Coming Soon page and never the real one.
  app.get('/api/site-gate', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const d = await siteGateFor(req);
    if (d === 'open') return reply.code(204).send();
    if (d === 'public') return reply.code(204).header('X-Site-Page', 'public').send();
    return reply.code(503).header('Retry-After', '86400').type('text/html; charset=utf-8').send(comingSoonPage());
  });
  // comingsoon: the website's preview banner (shown to platform admins while the website is offline).
  app.get('/api/site-gate/status', async (req, reply): Promise<SiteGateStatus> => {
    reply.header('Cache-Control', 'no-store');
    return siteStatusFor(req.headers.cookie);
  });
  // comingsoon: platform admins who sign in get a pass to preview the offline website (grantSitePass).
  app.addHook('onSend', async (req, reply, payload) => {
    const uid = sitePassFor(req);
    if (uid && reply.statusCode < 300 && !reply.hasHeader('set-cookie')) reply.header('Set-Cookie', passCookie(uid));
    return payload;
  });
  await app.register(mcpRoutes); // mcp: /mcp, /.well-known OAuth metadata, /api/mcp/oauth/*

  await app.register(
    async (api) => {
      await api.register(accountRoutes);
      await api.register(authRoutes); // sign-in, sessions, password, email, 2FA, Google
      await api.register(signinRoutes); // Sign in with Apple, email link/code sign-in, link/unlink providers
      await api.register(peopleRoutes); // profiles + /w/:wid groups, sidebar, search, files
      await api.register(notifyRoutes); // push devices, unsubscribe + /w/:wid notification prefs
      await api.register(giphyRoutes); // GIF prefs + /w/:wid GIF proxy, extended profiles, profile fields
      await api.register(platformRoutes); // platform console (/api/platform/*), announcement banner
      await api.register(huddleRoutes); // huddles: /w/:wid/huddles/*, /platform/livekit*, LiveKit webhook
      await api.register(appsPublicRoutes); // apps: /api/v1 public API, OAuth, webhooks, response URLs, platform apps
      await api.register(dataioPublicRoutes); // dataio: signed export downloads, inbound email webhook
      await api.register(workflowPublicRoutes); // workflows: incoming webhook triggers
      await api.register(ssoPublicRoutes); // sso: SAML/OIDC sign-in, SP metadata, ACS, OIDC callback
      await api.register(billingRoutes); // billing: Stripe webhook + /w/:wid/billing (checkout, portal)
      await api.register(scaleRoutes); // scale: file keys (signed URLs), platform File storage + quotas, audit export
      // Everything under /api/w/:wid is tenant-scoped: membership is checked once, here.
      await api.register(
        async (w) => {
          w.decorateRequest('tenant', null as any);
          w.addHook('preHandler', resolveTenant);
          await w.register(workspaceRoutes);
          await w.register(channelRoutes);
          await w.register(messageRoutes);
          await w.register(threadRoutes);
          await w.register(commandRoutes);
          await w.register(composerRoutes);
          await w.register(authTenantRoutes);
          await w.register(controlRoutes); // presets, requests, guest expiry, retention, health, data
          await w.register(actionsRoutes); // intent tags, action items, read receipts, quiet hours
          await w.register(inboxRoutes); // Today inbox + AI catch-up
          await w.register(platformTenantRoutes); // workspace AI key (Admin → AI)
          await w.register(hardenRoutes); // harden: admin helpers for the security fixes
          await w.register(appsTenantRoutes); // apps: build/install apps, tokens, webhooks, interactions
          await w.register(dataioRoutes); // dataio: Slack import, exports, channel feeds + email
          await w.register(collabRoutes); // polls, canvases, lists, channel bookmarks
          await w.register(mcpTenantRoutes); // mcp: connected apps, connected tools, Ask Broken AI
          await w.register(workflowTenantRoutes); // workflows: Workflow Builder
          await w.register(ssoTenantRoutes); // sso: Admin → Security → Single sign-on, domains, SCIM tokens
          await w.register(chanRoutes); // chan: channel managers, convert channels, guest types, edit history, all unreads
          await w.register(clientsRoutes); // clients: client guests, client channels, client view preview
          await w.register(polishRoutes); // polish: first-run checklist
          await w.register(scaleTenantRoutes); // scale: storage usage, audit log export, legal holds
        },
        { prefix: '/w/:wid' },
      );
    },
    { prefix: '/api' },
  );
  await app.register(scimRoutes, { prefix: '/scim/v2/:wid' }); // sso: SCIM 2.0 provisioning
  return app;
}
