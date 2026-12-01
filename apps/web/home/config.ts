/**
 * Everything on the website that the owner is likely to change, in one place.
 *
 * Prices: the per-member list prices, the free plan's member limit and the trial length come from
 * packages/shared/src/billing.ts (PLAN_PRICES, FREE_MEMBER_LIMIT, TRIAL_DAYS), the same numbers the
 * server and Admin → Billing use. Stripe's price objects decide what is actually charged, so change both.
 * Plan names come from planName() there too. The rest of the plan copy (who it's for, what's included)
 * is in plans.ts (only the website's own pages load it; public.html, the help and legal pages, doesn't).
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

const usd = (n: number) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** Fill the [data-cfg] values and [data-mail] links in the page from SITE (index.html and public.html). */
export function fillConfig() {
  const values: Record<string, string> = {
    trialDays: String(TRIAL_DAYS),
    freeMemberLimit: String(FREE_MEMBER_LIMIT),
    legalUpdated: SITE.legalUpdated,
    company: SITE.company,
    companyAddress: SITE.companyAddress,
    // Home page "fair pricing" example bill: 24 members on Pro, billed yearly.
    proYear: usd(PLAN_PRICES.pro.year),
    proTeam: usd(PLAN_PRICES.pro.year * 24),
  };
  document.querySelectorAll<HTMLElement>('[data-cfg]').forEach((el) => {
    const v = values[el.dataset.cfg!];
    if (v != null) el.textContent = v;
  });
  document.querySelectorAll<HTMLAnchorElement>('a[data-mail]').forEach((a) => {
    const addr = SITE[a.dataset.mail as 'supportEmail' | 'privacyEmail' | 'legalEmail'];
    a.href = `mailto:${addr}${a.dataset.subject ? `?subject=${encodeURIComponent(a.dataset.subject)}` : ''}`;
    if (a.textContent?.includes('@')) a.textContent = addr;
  });
  const year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());
}
