/**
 * billing: hosted plans paid through Stripe.
 *
 * Billing is off unless the server has Stripe keys (STRIPE_SECRET_KEY + price ids). With it off —
 * the self-hosted default — every workspace has every feature and nothing here is shown.
 */

export type BillingPlan = 'free' | 'pro' | 'business';
export type BillingInterval = 'month' | 'year';
/** Stripe's subscription status, or 'none' when the workspace has never subscribed. */
export type BillingStatus = 'none' | 'trialing' | 'active' | 'past_due' | 'unpaid' | 'canceled' | 'incomplete' | 'incomplete_expired' | 'paused';

export interface BillingPlanInfo {
  plan: BillingPlan;
  name: string;
  /** USD per billable member per month, for each billing interval (yearly is shown per month). */
  perMember: Record<BillingInterval, number>;
  /** Members a workspace can have on this plan; null = no limit. */
  memberLimit: number | null;
  /** Whether this server has a Stripe price for the plan and interval. */
  available: Record<BillingInterval, boolean>;
}

/** List prices. The Stripe price objects are the source of truth for what is charged; these are for display. */
export const PLAN_PRICES: Record<Exclude<BillingPlan, 'free'>, Record<BillingInterval, number>> = {
  pro: { month: 2.5, year: 2 },
  business: { month: 5, year: 4 },
};
export const FREE_MEMBER_LIMIT = 15;
export const TRIAL_DAYS = 30;

export interface WorkspaceBilling {
  /** False when the server has no Stripe keys: the rest of this object is then defaults. */
  configured: boolean;
  plan: BillingPlan;
  interval: BillingInterval | null;
  status: BillingStatus;
  /** Members Stripe is billing for right now (the subscription quantity). */
  seats: number;
  /** Owners, admins and members who aren't deactivated (guests and bots are free). */
  billableMembers: number;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Only owners can change billing. */
  canManage: boolean;
  plans: BillingPlanInfo[];
}

export function planName(p: BillingPlan): string {
  return p === 'free' ? 'Free' : p === 'pro' ? 'Pro' : 'Business';
}

/** Statuses in which the paid plan's features are on. */
export function billingActive(s: BillingStatus): boolean {
  return s === 'trialing' || s === 'active' || s === 'past_due';
}
