/**
 * Everything on the website that the owner is likely to change, in one place.
 *
 * Prices: the per-member list prices, the free plan's member limit and the trial length come from
 * packages/shared/src/billing.ts (PLAN_PRICES, FREE_MEMBER_LIMIT, TRIAL_DAYS), the same numbers the
 * server and Admin → Billing use. Stripe's price objects decide what is actually charged, so change both.
 * Plan names come from planName() there too. The rest of the plan copy (who it's for, what's included)
 * is here.
 */
import { FREE_MEMBER_LIMIT, PLAN_PRICES, TRIAL_DAYS, planName, type BillingInterval, type BillingPlan } from '../../../packages/shared/src/billing';

export { FREE_MEMBER_LIMIT, PLAN_PRICES, TRIAL_DAYS, planName };
export type { BillingInterval, BillingPlan };

export const SITE = {
  name: 'Broken',
  domain: 'broken.team',
  url: 'https://broken.team',
  /** PLACEHOLDER: the owner should confirm these addresses exist (or change them). */
  supportEmail: 'support@broken.team',
  privacyEmail: 'privacy@broken.team',
  legalEmail: 'legal@broken.team',
  /** PLACEHOLDER: the legal entity that offers the service, and where. Shown on the legal pages. */
  company: 'Broken (operator name to be confirmed)',
  companyAddress: 'Postal address to be added',
  /** Date the current Terms / Privacy text takes effect. */
  legalUpdated: 'December 1, 2026',
  github: 'https://github.com/hjames82/huddle',
  /** Store links: null until the apps are published (the site then says "Coming soon"). */
  appStoreUrl: null as string | null,
  testFlightUrl: null as string | null,
  playStoreUrl: null as string | null,
};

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
