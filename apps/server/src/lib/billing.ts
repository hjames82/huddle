import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  FREE_MEMBER_LIMIT,
  PLAN_PRICES,
  TRIAL_DAYS,
  planName,
  type BillingInterval,
  type BillingPlan,
  type BillingPlanInfo,
  type BillingStatus,
  type WorkspaceBilling,
} from '@huddle/shared';
import { config } from '../config';
import { one, q } from '../db';
import { HttpError, badRequest, forbidden } from './errors';
import { sendMail } from './mailer';
import { render } from './emails/layout';
import type { Tenant } from './tenant';

/**
 * billing: hosted plans paid through Stripe.
 *
 *  - Checkout:  POST /w/:wid/billing/checkout → a Stripe Checkout session (subscription, 30-day trial,
 *               quantity = billable members). The website calls it right after creating a workspace.
 *  - Portal:    POST /w/:wid/billing/portal   → Stripe's customer portal (card, invoices, cancel).
 *  - Webhooks:  POST /api/billing/stripe-webhook (signed) keeps workspace_billing in step with Stripe.
 *  - Seats:     runBillingSeats (hourly) sets the subscription quantity to the billable member count.
 *  - Email:     receipts and failed-payment notices go to the owners through the server's mailer (Brevo).
 *
 * Talks to the Stripe REST API with fetch (form-encoded), so no SDK is needed. Off unless configured.
 */

type StripeFetch = typeof fetch;
let stripeFetch: StripeFetch = (...a) => fetch(...a);
/** Tests only: answer Stripe calls locally. */
export function setStripeFetch(f: StripeFetch | null) {
  stripeFetch = f ?? ((...a) => fetch(...a));
}

export function billingConfigured(): boolean {
  return !!config.stripe.secretKey && Object.values(config.stripe.prices).some(Boolean);
}

function priceId(plan: BillingPlan, interval: BillingInterval): string {
  if (plan === 'free') return '';
  return config.stripe.prices[`${plan}_${interval}` as keyof typeof config.stripe.prices] || '';
}

/** Which plan and interval a Stripe price id is (null for a price this server doesn't know). */
export function planForPrice(id: string): { plan: Exclude<BillingPlan, 'free'>; interval: BillingInterval } | null {
  for (const [k, v] of Object.entries(config.stripe.prices)) {
    if (v && v === id) {
      const [plan, interval] = k.split('_') as [Exclude<BillingPlan, 'free'>, BillingInterval];
      return { plan, interval };
    }
  }
  return null;
}

/** Nested params → Stripe's form encoding (a[b][0][c]=x). */
export function formEncode(params: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') out.push(...formEncode(v as Record<string, unknown>, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

export async function stripe<T = any>(method: 'GET' | 'POST', path: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!config.stripe.secretKey) throw new HttpError(404, 'billing_not_configured', 'Billing isn’t set up on this server');
  const body = formEncode(params).join('&');
  const url = `${config.stripe.apiUrl}${path}${method === 'GET' && body ? `?${body}` : ''}`;
  const res = await stripeFetch(url, {
    method,
    headers: { Authorization: `Bearer ${config.stripe.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': '2024-06-20' },
    body: method === 'POST' ? body : undefined,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('stripe error', res.status, json?.error?.message);
    throw new HttpError(502, 'billing_error', 'Stripe didn’t accept that request. Please try again in a moment.');
  }
  return json as T;
}

/**
 * Stripe-Signature check: "t=<unix>,v1=<hex hmac of `${t}.${body}`>", within 5 minutes.
 * https://docs.stripe.com/webhooks#verify-manually
 */
export function verifyStripeSignature(body: string, header: string | undefined, secret: string, now = Date.now(), toleranceSec = 300): boolean {
  if (!header || !secret) return false;
  const parts = header.split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(now / 1000 - Number(t)) > toleranceSec) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'));
  return sigs.some((s) => {
    const b = Buffer.from(s ?? '');
    return b.length === expected.length && timingSafeEqual(b, expected);
  });
}

/** Owners, admins and members who aren't deactivated or bots. Guests are free. */
export async function billableMembers(wid: string): Promise<number> {
  const r = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id=$1 AND wm.deactivated_at IS NULL AND wm.role <> 'guest' AND NOT u.is_bot`,
    [wid],
  );
  return r?.n ?? 0;
}

function plansInfo(): BillingPlanInfo[] {
  const free: BillingPlanInfo = { plan: 'free', name: 'Free', perMember: { month: 0, year: 0 }, memberLimit: FREE_MEMBER_LIMIT, available: { month: true, year: true } };
  return [
    free,
    ...(['pro', 'business'] as const).map((p) => ({
      plan: p,
      name: planName(p),
      perMember: PLAN_PRICES[p],
      memberLimit: null,
      available: { month: !!priceId(p, 'month'), year: !!priceId(p, 'year') },
    })),
  ];
}

export async function getBilling(t: Tenant): Promise<WorkspaceBilling> {
  const row = await one(`SELECT * FROM workspace_billing WHERE workspace_id=$1`, [t.workspace.id]);
  return {
    configured: billingConfigured(),
    plan: (row?.plan as BillingPlan) ?? 'free',
    interval: row?.billing_interval ?? null,
    status: (row?.status as BillingStatus) ?? 'none',
    seats: row?.seats ?? 0,
    billableMembers: await billableMembers(t.workspace.id),
    trialEndsAt: row?.trial_ends_at ? new Date(row.trial_ends_at).toISOString() : null,
    currentPeriodEnd: row?.current_period_end ? new Date(row.current_period_end).toISOString() : null,
    cancelAtPeriodEnd: !!row?.cancel_at_period_end,
    canManage: t.role === 'owner',
    plans: plansInfo(),
  };
}

function requireBillingOwner(t: Tenant) {
  if (!billingConfigured()) throw new HttpError(404, 'billing_not_configured', 'Billing isn’t set up on this server');
  if (t.role !== 'owner') throw forbidden('Only workspace owners can change billing');
}

async function ensureCustomer(t: Tenant): Promise<string> {
  const row = await one(`SELECT stripe_customer_id FROM workspace_billing WHERE workspace_id=$1`, [t.workspace.id]);
  if (row?.stripe_customer_id) return row.stripe_customer_id;
  const owner = await one(`SELECT email, display_name FROM users WHERE id=$1`, [t.userId]);
  const c = await stripe<{ id: string }>('POST', '/v1/customers', {
    name: t.workspace.name,
    email: owner?.email,
    metadata: { workspace_id: t.workspace.id },
  });
  await q(
    `INSERT INTO workspace_billing (workspace_id, stripe_customer_id) VALUES ($1,$2)
     ON CONFLICT (workspace_id) DO UPDATE SET stripe_customer_id = COALESCE(workspace_billing.stripe_customer_id, EXCLUDED.stripe_customer_id), updated_at=now()`,
    [t.workspace.id, c.id],
  );
  return (await one(`SELECT stripe_customer_id FROM workspace_billing WHERE workspace_id=$1`, [t.workspace.id]))!.stripe_customer_id;
}

export async function startCheckout(t: Tenant, plan: BillingPlan, interval: BillingInterval): Promise<{ url: string }> {
  requireBillingOwner(t);
  const price = priceId(plan, interval);
  if (!price) throw badRequest('That plan isn’t available on this server', 'plan_unavailable');
  const current = await one(`SELECT status, stripe_subscription_id FROM workspace_billing WHERE workspace_id=$1`, [t.workspace.id]);
  if (current?.stripe_subscription_id && ['trialing', 'active', 'past_due'].includes(current.status)) {
    throw new HttpError(409, 'already_subscribed', 'This workspace already has a plan. Change it from Manage billing.');
  }
  const customer = await ensureCustomer(t);
  const seats = Math.max(1, await billableMembers(t.workspace.id));
  const base = `${config.appUrl}/w/${t.workspace.id}/admin/billing`;
  const hadTrial = await one(`SELECT 1 FROM workspace_billing WHERE workspace_id=$1 AND trial_ends_at IS NOT NULL`, [t.workspace.id]);
  const s = await stripe<{ url: string }>('POST', '/v1/checkout/sessions', {
    mode: 'subscription',
    customer,
    client_reference_id: t.workspace.id,
    line_items: { 0: { price, quantity: seats } },
    subscription_data: { metadata: { workspace_id: t.workspace.id }, ...(hadTrial ? {} : { trial_period_days: TRIAL_DAYS }) },
    metadata: { workspace_id: t.workspace.id },
    allow_promotion_codes: 'true',
    success_url: `${base}?checkout=success`,
    cancel_url: `${base}?checkout=canceled`,
  });
  return { url: s.url };
}

export async function openPortal(t: Tenant): Promise<{ url: string }> {
  requireBillingOwner(t);
  const row = await one(`SELECT stripe_customer_id FROM workspace_billing WHERE workspace_id=$1`, [t.workspace.id]);
  if (!row?.stripe_customer_id) throw badRequest('Choose a plan first', 'no_customer');
  const s = await stripe<{ url: string }>('POST', '/v1/billing_portal/sessions', {
    customer: row.stripe_customer_id,
    return_url: `${config.appUrl}/w/${t.workspace.id}/admin/billing`,
  });
  return { url: s.url };
}

const ts = (n: number | null | undefined) => (n ? new Date(n * 1000) : null);

/** Copy a Stripe subscription onto its workspace. */
export async function applySubscription(sub: any): Promise<string | null> {
  const wid: string | null =
    sub?.metadata?.workspace_id ?? (await one(`SELECT workspace_id FROM workspace_billing WHERE stripe_customer_id=$1`, [sub?.customer]))?.workspace_id ?? null;
  if (!wid) return null;
  const item = sub.items?.data?.[0];
  const known = item?.price?.id ? planForPrice(item.price.id) : null;
  const ended = sub.status === 'canceled' || sub.status === 'incomplete_expired';
  await q(
    `INSERT INTO workspace_billing (workspace_id, plan, billing_interval, status, stripe_customer_id, stripe_subscription_id, stripe_item_id,
                                    seats, trial_ends_at, current_period_end, cancel_at_period_end, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now())
     ON CONFLICT (workspace_id) DO UPDATE SET plan=EXCLUDED.plan, billing_interval=EXCLUDED.billing_interval, status=EXCLUDED.status,
       stripe_customer_id=COALESCE(EXCLUDED.stripe_customer_id, workspace_billing.stripe_customer_id),
       stripe_subscription_id=EXCLUDED.stripe_subscription_id, stripe_item_id=EXCLUDED.stripe_item_id, seats=EXCLUDED.seats,
       trial_ends_at=COALESCE(EXCLUDED.trial_ends_at, workspace_billing.trial_ends_at),
       current_period_end=EXCLUDED.current_period_end, cancel_at_period_end=EXCLUDED.cancel_at_period_end, updated_at=now()`,
    [
      wid,
      ended || !known ? 'free' : known.plan,
      known?.interval ?? null,
      sub.status,
      sub.customer ?? null,
      ended ? null : sub.id,
      ended ? null : item?.id ?? null,
      ended ? 0 : item?.quantity ?? 0,
      ts(sub.trial_end),
      ts(sub.current_period_end ?? item?.current_period_end),
      !!sub.cancel_at_period_end,
    ],
  );
  return wid;
}

async function ownerEmails(wid: string): Promise<{ email: string; name: string }[]> {
  return q(
    `SELECT u.email, u.display_name AS name FROM workspace_members wm JOIN users u ON u.id=wm.user_id
     WHERE wm.workspace_id=$1 AND wm.role='owner' AND wm.deactivated_at IS NULL`,
    [wid],
  );
}

const money = (cents: number, cur: string) => `${(cents / 100).toLocaleString('en-US', { style: 'currency', currency: (cur || 'usd').toUpperCase() })}`;

async function emailOwners(wid: string, build: (o: { email: string; name: string }, ws: string) => Parameters<typeof render>[0]) {
  const ws = (await one(`SELECT name FROM workspaces WHERE id=$1`, [wid]))?.name ?? 'your workspace';
  for (const o of await ownerEmails(wid)) await sendMail(render(build(o, ws))).catch((e) => console.error('billing email failed', e));
}

/** Apply one verified Stripe event. Returns what it did (for logs and tests). */
export async function handleStripeEvent(ev: any): Promise<string> {
  const fresh = await one(`INSERT INTO stripe_events (id, type) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [ev.id, ev.type]);
  if (!fresh) return 'duplicate';
  const o = ev.data?.object ?? {};
  switch (ev.type) {
    case 'checkout.session.completed': {
      if (!o.subscription) return 'ignored';
      const sub = await stripe('GET', `/v1/subscriptions/${o.subscription}`);
      if (!sub.metadata?.workspace_id && o.client_reference_id) sub.metadata = { ...(sub.metadata ?? {}), workspace_id: o.client_reference_id };
      return (await applySubscription(sub)) ? 'subscription_saved' : 'unknown_workspace';
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return (await applySubscription(o)) ? 'subscription_saved' : 'unknown_workspace';
    case 'invoice.paid': {
      if (!o.amount_paid) return 'ignored'; // $0 trial invoices
      const wid = (await one(`SELECT workspace_id FROM workspace_billing WHERE stripe_customer_id=$1`, [o.customer]))?.workspace_id;
      if (!wid) return 'unknown_workspace';
      await emailOwners(wid, (to, ws) => ({
        to: to.email,
        subject: `Receipt for ${ws} on Huddle: ${money(o.amount_paid, o.currency)}`,
        heading: `Thanks, we received ${money(o.amount_paid, o.currency)}`,
        paragraphs: [`Hi ${to.name},`, `This pays for ${ws}'s Huddle plan. Your invoice and receipt are on Stripe.`],
        button: o.hosted_invoice_url ? { label: 'View receipt', url: o.hosted_invoice_url } : undefined,
        footer: 'Owners can update the card or download invoices from Admin → Billing.',
      }));
      return 'receipt_sent';
    }
    case 'invoice.payment_failed': {
      const wid = (await one(`SELECT workspace_id FROM workspace_billing WHERE stripe_customer_id=$1`, [o.customer]))?.workspace_id;
      if (!wid) return 'unknown_workspace';
      await emailOwners(wid, (to, ws) => ({
        to: to.email,
        subject: `Payment failed for ${ws} on Huddle`,
        heading: 'We couldn’t take your payment',
        paragraphs: [`Hi ${to.name},`, `The card on file for ${ws} was declined. Update it so your plan keeps working. Stripe will try again over the next few days.`],
        button: { label: 'Update payment method', url: `${config.appUrl}/w/${wid}/admin/billing` },
      }));
      return 'payment_failed_sent';
    }
    default:
      return 'ignored';
  }
}

/** Hourly: keep each live subscription's quantity equal to the billable member count (prorated). */
export async function runBillingSeats(): Promise<number> {
  if (!billingConfigured()) return 0;
  const rows = await q(
    `SELECT workspace_id, stripe_subscription_id, stripe_item_id, seats FROM workspace_billing
     WHERE stripe_item_id IS NOT NULL AND status IN ('trialing','active','past_due')`,
  );
  let changed = 0;
  for (const r of rows) {
    const n = Math.max(1, await billableMembers(r.workspace_id));
    if (n === r.seats) continue;
    try {
      await stripe('POST', `/v1/subscription_items/${r.stripe_item_id}`, { quantity: n, proration_behavior: 'create_prorations' });
      await q(`UPDATE workspace_billing SET seats=$2, updated_at=now() WHERE workspace_id=$1`, [r.workspace_id, n]);
      changed++;
    } catch (e) {
      console.error('billing seat sync failed', r.workspace_id, e);
    }
  }
  return changed;
}
