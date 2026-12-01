/**
 * Pricing page: plan cards, the yearly/monthly switch, the savings calculator and every price shown on
 * the site, all from config.ts (which reads packages/shared/src/billing.ts).
 */
import { $, call } from './api';
import { COMPETITOR, FREE_MEMBER_LIMIT, PLAN_COPY, SITE, TRIAL_DAYS, money, planName, pricePer, type BillingInterval, type PaidPlan } from './config';

export interface PublicPlans {
  configured: boolean;
  trialDays: number;
  freeMemberLimit: number;
  plans: { plan: string; available: Record<BillingInterval, boolean> }[];
}

let plansPromise: Promise<PublicPlans | null> | null = null;
/** Whether this server sells plans (GET /api/billing/plans). null when the server can't be reached. */
export function serverPlans(): Promise<PublicPlans | null> {
  plansPromise ??= call<PublicPlans>('GET', '/billing/plans', undefined, null).catch(() => null);
  return plansPromise;
}

let interval: BillingInterval = 'year';
let cmp: PaidPlan = 'pro';

function planCard(p: (typeof PLAN_COPY)[number]) {
  const name = p.plan === 'enterprise' ? 'Enterprise' : planName(p.plan);
  let price: string;
  let cta: string;
  if (p.plan === 'free') {
    price = `<div class="price"><b>$0</b><span>up to ${FREE_MEMBER_LIMIT} members</span></div>`;
    cta = `<a class="btn btn-ghost btn-block" href="/start">Start free</a>`;
  } else if (p.plan === 'enterprise') {
    price = `<div class="price"><b style="font-size:30px">Custom</b></div>`;
    cta = `<a class="btn btn-ghost btn-block" href="/contact?topic=sales">Talk to us</a>`;
  } else {
    const c = COMPETITOR[p.plan];
    price =
      `<div class="price"><b>${money(pricePer(p.plan, interval))}</b><span>per member / month${interval === 'year' ? ', billed yearly' : ''}</span></div>` +
      `<span class="vs-slack">${c.label}: ${money(c[interval])}</span>`;
    cta = `<a class="${p.popular ? 'btn btn-primary' : 'btn btn-ghost'} btn-block" href="/checkout?plan=${p.plan}&interval=${interval}" data-checkout="${p.plan}">Start ${TRIAL_DAYS}-day trial</a>`;
  }
  return `<div class="card plan${p.popular ? ' pop' : ''}">${p.popular ? '<span class="tag">Most teams</span>' : ''}<h3>${name}</h3><p class="for">${p.for}</p>${price}${cta}<ul>${p.features.map((f) => `<li>${f}</li>`).join('')}</ul></div>`;
}

function render() {
  $('plans').innerHTML = PLAN_COPY.map(planCard).join('');
  document.querySelectorAll<HTMLButtonElement>('[data-view="pricing"] [data-interval]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.interval === interval)));
  // Prices quoted elsewhere on the site.
  document.querySelectorAll<HTMLElement>('[data-price]').forEach((el) => {
    const [plan, iv] = el.dataset.price!.split(':') as [PaidPlan, BillingInterval];
    el.textContent = money(pricePer(plan, iv));
  });
  document.querySelectorAll<HTMLElement>('[data-competitor]').forEach((el) => {
    const [plan, iv] = el.dataset.competitor!.split(':') as [PaidPlan, BillingInterval];
    el.textContent = money(COMPETITOR[plan][iv]);
  });

  // Savings calculator.
  const n = +$<HTMLInputElement>('saveSeats').value;
  let ours = pricePer(cmp, interval) * n * 12;
  const theirs = COMPETITOR[cmp][interval] * n * 12;
  if (cmp === 'pro' && n <= FREE_MEMBER_LIMIT) ours = 0;
  $('saveSeatsOut').textContent = n.toLocaleString();
  $('saveNum').textContent = '$' + Math.round(theirs - ours).toLocaleString();
  $('savePct').textContent = ours === 0 ? `Teams of ${FREE_MEMBER_LIMIT} or fewer can use Broken Free.` : `That’s ${Math.round((1 - ours / theirs) * 100)}% less than ${COMPETITOR.name}.`;
  $('valSlack').textContent = '$' + Math.round(theirs).toLocaleString() + ' / yr';
  $('valHuddle').textContent = '$' + Math.round(ours).toLocaleString() + ' / yr';
  $('barHuddle').style.width = Math.max(2, (ours / theirs) * 100) + '%';
}

/** Values from config.ts shown in static copy: <span data-cfg="trialDays">. */
export function fillConfig() {
  const values: Record<string, string> = {
    trialDays: String(TRIAL_DAYS),
    freeMemberLimit: String(FREE_MEMBER_LIMIT),
    legalUpdated: SITE.legalUpdated,
    company: SITE.company,
    companyAddress: SITE.companyAddress,
    competitorNote: `${COMPETITOR.name} prices are its published list prices as of ${COMPETITOR.asOf}.`,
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

export function initPricing() {
  document.querySelectorAll<HTMLButtonElement>('[data-view="pricing"] [data-interval]').forEach((b) =>
    b.addEventListener('click', () => {
      interval = b.dataset.interval as BillingInterval;
      render();
    }),
  );
  $('saveSeats').addEventListener('input', render);
  document.querySelectorAll<HTMLButtonElement>('[data-cmp]').forEach((b) =>
    b.addEventListener('click', () => {
      cmp = b.dataset.cmp as PaidPlan;
      document.querySelectorAll('[data-cmp]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
      render();
    }),
  );
  render();
}

/** On the pricing page: say so when this server doesn't sell plans. */
export async function pricingEntered() {
  const p = await serverPlans();
  $('billingOff').hidden = !(p && !p.configured);
}
