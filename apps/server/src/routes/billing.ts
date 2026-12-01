import type { FastifyInstance } from 'fastify';
import { config } from '../config';
import { HttpError } from '../lib/errors';
import { hit, LIMITS } from '../lib/ratelimit';
import { tracked } from '../lib/jobRuns';
import { resolveTenant } from '../lib/tenant';
import { parse, z } from '../lib/validate';
import { confirmCheckout, getBilling, handleStripeEvent, openPortal, publicPlans, startCheckout, verifyStripeSignature } from '../lib/billing';

/**
 * billing: Stripe plans. Registered once under /api:
 *   /billing/stripe-webhook        Stripe → us, signed with STRIPE_WEBHOOK_SECRET
 *   /billing/plans                  public: is billing on, prices, trial length (the website's pricing/checkout)
 *   /w/:wid/billing                 members read the plan; owners start checkout or open the portal
 */
export async function billingRoutes(app: FastifyInstance) {
  // The signature covers the exact bytes, so the webhook gets its own raw-body parser.
  await app.register(async (hook) => {
    hook.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, body));
    hook.post('/billing/stripe-webhook', async (req) => {
      const body = typeof req.body === 'string' ? req.body : '';
      if (!verifyStripeSignature(body, req.headers['stripe-signature'] as string | undefined, config.stripe.webhookSecret)) {
        throw new HttpError(400, 'bad_signature', 'Invalid Stripe signature');
      }
      const result = await tracked('stripe_webhook', () => handleStripeEvent(JSON.parse(body)));
      return { received: true, result };
    });
  });

  app.get('/billing/plans', async () => publicPlans());

  await app.register(
    async (w) => {
      w.decorateRequest('tenant', null as any);
      w.addHook('preHandler', resolveTenant);
      w.get('/billing', async (req) => ({ billing: await getBilling(req.tenant) }));
      w.post('/billing/checkout', async (req) => {
        const b = parse(z.object({ plan: z.enum(['pro', 'business']), interval: z.enum(['month', 'year']).default('year') }), req.body);
        await hit(`billing:${req.tenant.workspace.id}:${req.tenant.userId}`, LIMITS.billingPerUser);
        return startCheckout(req.tenant, b.plan, b.interval);
      });
      w.get('/billing/checkout/:sessionId', async (req) => confirmCheckout(req.tenant, (req.params as { sessionId: string }).sessionId));
      w.post('/billing/portal', async (req) => {
        await hit(`billing:${req.tenant.workspace.id}:${req.tenant.userId}`, LIMITS.billingPerUser);
        return openPortal(req.tenant);
      });
    },
    { prefix: '/w/:wid' },
  );
}
