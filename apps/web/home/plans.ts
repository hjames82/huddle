/**
 * The pricing page's plan copy and the competitor comparison (prices themselves come from config.ts, i.e.
 * packages/shared/src/billing.ts). Kept out of config.ts so the help and legal pages (public.html, shown
 * while the website is offline) don't carry it.
 */
import { PLAN_PRICES, type BillingInterval, type BillingPlan } from './config';

export type PaidPlan = Exclude<BillingPlan, 'free'>;

export interface PlanCopy {
  plan: BillingPlan | 'enterprise';
  /** Short line under the name. */
  for: string;
  features: string[];
  /** Highlighted as the usual choice. */
  popular?: boolean;
}

/** DRAFT plan copy: what each plan includes. Keep in step with what the server actually limits. */
export const PLAN_COPY: PlanCopy[] = [
  {
    plan: 'free',
    for: 'For small teams getting started.',
    features: ['Unlimited message history', 'Huddles for up to 4 people', 'Canvases, lists and polls', '5 workflows and 5 apps', '10 GB of file storage'],
  },
  {
    plan: 'pro',
    popular: true,
    for: 'For growing teams that want everything.',
    features: ['Unlimited members and history', 'Huddles for up to 50 people', 'Unlimited workflows and apps', 'AI catch-up with your own key', '20 GB per member'],
  },
  {
    plan: 'business',
    for: 'For companies with an identity provider.',
    features: ['Everything in Pro', 'SAML and OIDC single sign-on', 'SCIM provisioning', 'Retention, exports and audit log export', 'Priority support'],
  },
  {
    plan: 'enterprise',
    for: 'For large or regulated organizations.',
    features: ['Everything in Business', 'Dedicated server and region', 'Legal holds and data residency', 'Uptime SLA', 'Help with your Slack migration'],
  },
];

/**
 * Slack's published per-member list prices (USD per month) used on the pricing page's comparison.
 * [billed yearly, billed monthly]. Check them before publishing; they change.
 */
export const COMPETITOR = {
  name: 'Slack',
  asOf: 'November 2026',
  pro: { label: 'Slack Pro', year: 7.25, month: 8.75 },
  business: { label: 'Slack Business+', year: 15, month: 18 },
};

/** "$2" or "$2.50". */
export function money(v: number): string {
  return '$' + (v % 1 ? v.toFixed(2) : String(v));
}

/** Per member per month for a plan and billing period. */
export function pricePer(plan: PaidPlan, interval: BillingInterval): number {
  return PLAN_PRICES[plan][interval];
}
