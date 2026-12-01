import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createHmac } from 'node:crypto';
import { pool, q } from '../src/db';
import { config } from '../src/config';
import { formEncode, runBillingSeats, setStripeFetch, verifyStripeSignature } from '../src/lib/billing';
import { Client, mailbox, setup, signup, workspaceWith } from './helpers';

// billing: a fake Stripe API. Records every call; answers with just enough of each object.
const calls: { method: string; path: string; body: URLSearchParams }[] = [];
const subscriptions = new Map<string, any>();
const sessions = new Map<string, string>(); // checkout session id → status
const sessionInfo = new Map<string, Record<string, unknown>>(); // extra fields a session read returns
let failSubscriptionFetch = false;
const WH_SECRET = 'whsec_test_123';

function fakeStripe(): typeof fetch {
  return (async (input: any, init: any = {}) => {
    const u = new URL(String(input));
    const body = new URLSearchParams(init.body ?? u.search.slice(1));
    calls.push({ method: init.method, path: u.pathname, body });
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/v1/customers') return ok({ id: 'cus_1' });
    if (u.pathname === '/v1/checkout/sessions') {
      const id = `cs_${sessions.size + 1}`;
      sessions.set(id, 'open');
      return ok({ id, url: `https://checkout.stripe.test/${id}` });
    }
    const cs = u.pathname.match(/^\/v1\/checkout\/sessions\/(cs_\d+)(\/expire)?$/);
    if (cs) {
      if (cs[2]) sessions.set(cs[1], 'expired');
      return ok({ id: cs[1], status: sessions.get(cs[1]), ...(sessionInfo.get(cs[1]) ?? {}) });
    }
    if (failSubscriptionFetch && u.pathname.startsWith('/v1/subscriptions/')) return new Response('{"error":{"message":"boom"}}', { status: 500 });
    if (u.pathname === '/v1/billing_portal/sessions') return ok({ url: 'https://billing.stripe.test/p_1' });
    if (u.pathname.startsWith('/v1/subscriptions/')) return ok(subscriptions.get(u.pathname.split('/').pop()!));
    if (u.pathname.startsWith('/v1/subscription_items/')) return ok({ id: u.pathname.split('/').pop(), quantity: Number(body.get('quantity')) });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

function signed(event: object) {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', WH_SECRET).update(`${t}.${body}`).digest('hex');
  return { body, header: `t=${t},v1=${v1}` };
}

let app: FastifyInstance;
let owner: Client;
let member: Client;
let guest: Client;
let wid: string;
const saved = JSON.parse(JSON.stringify(config.stripe));

async function webhook(event: object, header?: string) {
  const s = signed(event);
  const res = await app.inject({
    method: 'POST',
    url: '/api/billing/stripe-webhook',
    payload: s.body,
    headers: { 'content-type': 'application/json', 'stripe-signature': header ?? s.header },
  });
  return { status: res.statusCode, body: res.json() };
}

function configure() {
  config.stripe.secretKey = 'sk_test_1';
  config.stripe.webhookSecret = WH_SECRET;
  config.stripe.apiUrl = 'https://api.stripe.test';
  config.stripe.prices = { pro_month: 'price_pro_m', pro_year: 'price_pro_y', business_month: 'price_biz_m', business_year: 'price_biz_y' };
}

beforeAll(async () => {
  app = await setup();
  setStripeFetch(fakeStripe());
});
afterAll(async () => {
  Object.assign(config.stripe, saved);
  setStripeFetch(null);
  await app.close();
  await pool.end();
});
beforeEach(async () => {
  calls.length = 0;
  subscriptions.clear();
  sessions.clear();
  sessionInfo.clear();
  failSubscriptionFetch = false;
  mailbox.length = 0;
  Object.assign(config.stripe, JSON.parse(JSON.stringify(saved)));
  await q(`TRUNCATE users, workspaces, stripe_events RESTART IDENTITY CASCADE`);
  owner = await signup(app, 'owner@acme.test');
  member = await signup(app, 'member@acme.test');
  guest = await signup(app, 'guest@acme.test');
  wid = await workspaceWith(app, owner, [member]);
  const { channels } = await owner.ok('GET', `/w/${wid}/channels`);
  const { invite } = await owner.ok('POST', `/w/${wid}/invites`, { role: 'guest', channelIds: [channels[0].id] });
  await guest.ok('POST', `/invites/${invite.token}/accept`);
  mailbox.length = 0; // sign-up confirmation emails
});

describe('billing', () => {
  it('is off without Stripe keys: everyone sees Free and checkout is not found', async () => {
    const { billing } = await member.ok('GET', `/w/${wid}/billing`);
    expect(billing).toMatchObject({ configured: false, plan: 'free', status: 'none', billableMembers: 2, canManage: false });
    const r = await owner.req('POST', `/w/${wid}/billing/checkout`, { plan: 'pro', interval: 'year' });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('billing_not_configured');
    expect(calls).toHaveLength(0);
  });

  it('lets only owners start checkout, billing owners and members but not guests', async () => {
    configure();
    expect((await member.req('POST', `/w/${wid}/billing/checkout`, { plan: 'pro' })).status).toBe(403);
    const r = await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'pro', interval: 'year' });
    expect(r.url).toBe('https://checkout.stripe.test/cs_1');
    const cs = calls.find((c) => c.path === '/v1/checkout/sessions')!;
    expect(cs.body.get('line_items[0][price]')).toBe('price_pro_y');
    expect(cs.body.get('line_items[0][quantity]')).toBe('2'); // owner + member; the guest is free
    expect(cs.body.get('subscription_data[trial_period_days]')).toBe('30');
    expect(cs.body.get('client_reference_id')).toBe(wid);
    // Stripe sends the owner back to the website's checkout pages, which confirm the session.
    expect(cs.body.get('success_url')).toBe(`${config.appUrl.replace(/\/$/, '')}/checkout/success?workspace=${wid}&session_id={CHECKOUT_SESSION_ID}`);
    expect(cs.body.get('cancel_url')).toBe(`${config.appUrl.replace(/\/$/, '')}/checkout/cancel?workspace=${wid}`);
    expect(calls.filter((c) => c.path === '/v1/customers')).toHaveLength(1);
    // A second checkout reuses the Stripe customer and expires the first session, so only one can be paid.
    const again = await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'business', interval: 'month' });
    expect(again.url).toBe('https://checkout.stripe.test/cs_2');
    expect(calls.filter((c) => c.path === '/v1/customers')).toHaveLength(1);
    expect(sessions.get('cs_1')).toBe('expired');
    // Once a session has been paid, starting another is refused until the subscription arrives.
    sessions.set('cs_2', 'complete');
    expect((await owner.req('POST', `/w/${wid}/billing/checkout`, { plan: 'pro' })).status).toBe(409);
  });

  it('rejects webhooks with a bad signature', async () => {
    configure();
    expect(verifyStripeSignature('{}', 't=1,v1=abc', WH_SECRET)).toBe(false);
    const r = await webhook({ id: 'evt_bad', type: 'invoice.paid', data: { object: {} } }, 't=1,v1=deadbeef');
    expect(r.status).toBe(400);
  });

  it('applies checkout and subscription events once, then downgrades on cancel', async () => {
    configure();
    await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'pro', interval: 'year' });
    const trialEnd = Math.floor(Date.now() / 1000) + 30 * 86400;
    subscriptions.set('sub_1', {
      id: 'sub_1', customer: 'cus_1', status: 'trialing', metadata: {}, trial_end: trialEnd, current_period_end: trialEnd, cancel_at_period_end: false,
      items: { data: [{ id: 'si_1', quantity: 2, price: { id: 'price_pro_y' } }] },
    });
    const ev = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { subscription: 'sub_1', client_reference_id: wid } } };
    expect((await webhook(ev)).body.result).toBe('subscription_saved');
    expect((await webhook(ev)).body.result).toBe('duplicate');

    const { billing } = await owner.ok('GET', `/w/${wid}/billing`);
    expect(billing).toMatchObject({ configured: true, plan: 'pro', interval: 'year', status: 'trialing', seats: 2, canManage: true });
    expect(billing.trialEndsAt).toBeTruthy();
    // Already subscribed: another checkout is refused; the portal opens instead.
    expect((await owner.req('POST', `/w/${wid}/billing/checkout`, { plan: 'business' })).status).toBe(409);
    expect((await owner.ok('POST', `/w/${wid}/billing/portal`)).url).toBe('https://billing.stripe.test/p_1');

    // A late "updated" event carrying the old trialing payload must not undo the cancellation.
    const stale = { ...subscriptions.get('sub_1') };
    subscriptions.set('sub_1', { ...stale, status: 'canceled' });
    await webhook({ id: 'evt_2', type: 'customer.subscription.deleted', data: { object: subscriptions.get('sub_1') } });
    await webhook({ id: 'evt_2b', type: 'customer.subscription.updated', data: { object: stale } });
    const after = (await owner.ok('GET', `/w/${wid}/billing`)).billing;
    expect(after).toMatchObject({ plan: 'free', status: 'canceled', seats: 0 });
    // A workspace that already had a trial doesn't get another one.
    calls.length = 0;
    await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'pro', interval: 'month' });
    expect(calls.find((c) => c.path === '/v1/checkout/sessions')!.body.get('subscription_data[trial_period_days]')).toBeNull();
  });

  it('emails owners receipts and failed-payment notices', async () => {
    configure();
    await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'pro', interval: 'month' });
    await webhook({ id: 'evt_3', type: 'invoice.paid', data: { object: { customer: 'cus_1', amount_paid: 500, currency: 'usd', hosted_invoice_url: 'https://invoice.stripe.test/i_1' } } });
    await webhook({ id: 'evt_4', type: 'invoice.payment_failed', data: { object: { customer: 'cus_1' } } });
    expect(mailbox.map((m) => [m.to, m.subject])).toEqual([
      ['owner@acme.test', 'Receipt for Acme on Broken: $5.00'],
      ['owner@acme.test', 'Payment failed for Acme on Broken'],
    ]);
    // $0 trial invoices send nothing.
    await webhook({ id: 'evt_5', type: 'invoice.paid', data: { object: { customer: 'cus_1', amount_paid: 0, currency: 'usd' } } });
    expect(mailbox).toHaveLength(2);
  });

  it('keeps the seat count in step with billable members', async () => {
    configure();
    await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'business', interval: 'year' });
    subscriptions.set('sub_2', { id: 'sub_2', customer: 'cus_1', status: 'active', metadata: { workspace_id: wid }, current_period_end: 2000000000, items: { data: [{ id: 'si_2', quantity: 2, price: { id: 'price_biz_y' } }] } });
    await webhook({ id: 'evt_6', type: 'customer.subscription.created', data: { object: subscriptions.get('sub_2') } });
    expect(await runBillingSeats()).toBe(0);
    const extra = await signup(app, 'new@acme.test');
    const { invite } = await owner.ok('POST', `/w/${wid}/invites`, { role: 'member' });
    await extra.ok('POST', `/invites/${invite.token}/accept`);
    expect(await runBillingSeats()).toBe(1);
    const call = calls.find((c) => c.path === '/v1/subscription_items/si_2')!;
    expect(call.body.get('quantity')).toBe('3');
    expect((await owner.ok('GET', `/w/${wid}/billing`)).billing.seats).toBe(3);
  });

  it('retries an event whose work failed, and ignores old subscriptions once a new one is live', async () => {
    configure();
    await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'pro', interval: 'year' });
    const live = { id: 'sub_new', customer: 'cus_1', status: 'active', metadata: { workspace_id: wid }, current_period_end: 2000000000, items: { data: [{ id: 'si_n', quantity: 2, price: { id: 'price_pro_y' } }] } };
    subscriptions.set('sub_new', live);
    const ev = { id: 'evt_r', type: 'customer.subscription.created', data: { object: live } };
    failSubscriptionFetch = true;
    expect((await webhook(ev)).status).toBe(502); // Stripe error → 5xx, so Stripe retries
    failSubscriptionFetch = false;
    expect((await webhook(ev)).body.result).toBe('subscription_saved'); // Stripe's retry is applied, not "duplicate"
    // A late event from an older, canceled subscription doesn't touch the live one.
    subscriptions.set('sub_old', { id: 'sub_old', customer: 'cus_1', status: 'canceled', metadata: { workspace_id: wid }, items: { data: [] } });
    expect((await webhook({ id: 'evt_o', type: 'customer.subscription.deleted', data: { object: { id: 'sub_old' } } })).body.result).toBe('superseded');
    expect((await owner.ok('GET', `/w/${wid}/billing`)).billing).toMatchObject({ plan: 'pro', status: 'active', seats: 2 });
  });

  it('publishes plans and prices without sign-in, and says when billing is off', async () => {
    const off = await app.inject({ method: 'GET', url: '/api/billing/plans' });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ configured: false, trialDays: 30, freeMemberLimit: 15 });
    configure();
    config.stripe.prices.business_month = '';
    const on = (await app.inject({ method: 'GET', url: '/api/billing/plans' })).json();
    expect(on.configured).toBe(true);
    expect(on.plans.find((p: any) => p.plan === 'business').available).toEqual({ month: false, year: true });
    expect(on.plans.find((p: any) => p.plan === 'pro').perMember).toEqual({ month: 2.5, year: 2 });
  });

  it('confirms a completed checkout at once for the success page, and only for its own workspace', async () => {
    expect((await owner.req('GET', `/w/${wid}/billing/checkout/cs_1`)).status).toBe(404); // billing off
    configure();
    await owner.ok('POST', `/w/${wid}/billing/checkout`, { plan: 'pro', interval: 'month' });
    // Still open (the owner came back without paying): nothing changes.
    sessionInfo.set('cs_1', { client_reference_id: wid });
    expect(await owner.ok('GET', `/w/${wid}/billing/checkout/cs_1`)).toMatchObject({ status: 'open', billing: { plan: 'free', status: 'none' } });
    expect((await member.req('GET', `/w/${wid}/billing/checkout/cs_1`)).status).toBe(403);
    expect((await owner.req('GET', `/w/${wid}/billing/checkout/not-a-session`)).status).toBe(400);
    // Paid: applied from Stripe's copy of the subscription before any webhook arrives.
    sessions.set('cs_1', 'complete');
    sessionInfo.set('cs_1', { client_reference_id: wid, subscription: 'sub_9' });
    subscriptions.set('sub_9', { id: 'sub_9', customer: 'cus_1', status: 'trialing', metadata: {}, trial_end: 2000000000, current_period_end: 2000000000, items: { data: [{ id: 'si_9', quantity: 2, price: { id: 'price_pro_m' } }] } });
    expect(await owner.ok('GET', `/w/${wid}/billing/checkout/cs_1`)).toMatchObject({ status: 'complete', billing: { plan: 'pro', interval: 'month', status: 'trialing', seats: 2 } });
    // The webhook for the same checkout later is harmless.
    expect((await webhook({ id: 'evt_c', type: 'checkout.session.completed', data: { object: { id: 'cs_1', subscription: 'sub_9', client_reference_id: wid } } })).body.result).toBe('subscription_saved');
    // A session that belongs to another workspace reads as not found.
    const other = await workspaceWith(app, owner, []);
    expect((await owner.req('GET', `/w/${other}/billing/checkout/cs_1`)).status).toBe(404);
  });

  it('form-encodes nested params the way Stripe expects', () => {
    expect(formEncode({ a: 1, b: { c: 'x y', d: { 0: { e: 2 } } }, skip: undefined })).toEqual(['a=1', 'b%5Bc%5D=x%20y', 'b%5Bd%5D%5B0%5D%5Be%5D=2']);
  });
});
