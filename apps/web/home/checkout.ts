/**
 * Checkout: /checkout?plan=pro|business&interval=year|month[&workspace=<id>]
 *   1. plan and billing period → 2. signed in? (else create an account at /start or sign in at /signin and
 *   come back) → 3. pick or create a workspace you own → 4. POST /w/:wid/billing/checkout → Stripe Checkout.
 * Stripe returns to /checkout/success?workspace=…&session_id=… or /checkout/cancel?workspace=….
 * When the server has no Stripe keys, it says so and offers the free plan instead.
 */
import { $, ApiError, call, currentUser, esc, session, type Me, type WorkspaceRow } from './api';
import { TRIAL_DAYS, planName, type BillingInterval } from './config';
import { money, pricePer, type PaidPlan } from './plans';
import { serverPlans, type PublicPlans } from './pricing';

interface Billing {
  configured: boolean;
  plan: string;
  status: string;
  interval: string | null;
  billableMembers: number;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  canManage: boolean;
}

const LIVE = ['trialing', 'active', 'past_due'];
let plan: PaidPlan = 'pro';
let interval: BillingInterval = 'year';
let wid: string | null = null;
let me: Me | null = null;
let server: PublicPlans | null = null;
let billing: Billing | null = null;
let workspaces: WorkspaceRow[] = [];
let wired = false;

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : '');
const available = (p: PaidPlan, iv: BillingInterval) => !server || server.plans.find((x) => x.plan === p)?.available[iv] !== false;
const selfUrl = () => `/checkout?plan=${plan}&interval=${interval}${wid ? `&workspace=${encodeURIComponent(wid)}` : ''}`;

function setStep(id: string, state: 'current' | 'done' | 'locked' | '') {
  const el = $(id);
  el.classList.remove('current', 'done', 'locked');
  if (state) el.classList.add(state);
  el.querySelector('.n')!.textContent = state === 'done' ? '✓' : id.slice(-1);
}

function renderPlans() {
  document.querySelectorAll<HTMLButtonElement>('#coInterval [data-interval]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.interval === interval)));
  $('coPlans').innerHTML = (['pro', 'business'] as const)
    .map((p) => {
      const ok = available(p, interval);
      return `<label class="plan-opt${ok ? '' : ' unavailable'}"><input type="radio" name="coPlan" value="${p}"${p === plan ? ' checked' : ''}${ok ? '' : ' disabled'}>
        <b>${planName(p)}</b><span class="amt">${money(pricePer(p, interval))}</span><span>per member / month${interval === 'year' ? ', billed yearly' : ''}</span>
        <span>${p === 'pro' ? 'Unlimited members, bigger huddles, unlimited workflows and apps.' : 'Everything in Pro, plus SSO, SCIM and retention policies.'}</span>${ok ? '' : '<span><b>Not offered on this server.</b></span>'}</label>`;
    })
    .join('');
  renderSummary();
}

function renderSummary() {
  const per = pricePer(plan, interval);
  const seats = billing ? Math.max(1, billing.billableMembers) : null;
  const hadTrial = !!billing?.trialEndsAt;
  $('sumPlan').textContent = planName(plan);
  $('sumPer').textContent = `${money(per)} / member / month`;
  $('sumSeats').textContent = seats == null ? 'Pick a workspace' : String(seats);
  $('sumInterval').textContent = interval === 'year' ? 'Yearly' : 'Monthly';
  $('sumTotalLabel').textContent = interval === 'year' ? 'Estimated per year' : 'Estimated per month';
  $('sumTotal').textContent = seats == null ? '–' : money(Math.round(per * seats * (interval === 'year' ? 12 : 1) * 100) / 100);
  $('sumToday').textContent = hadTrial ? 'Shown on the next page' : '$0.00';
  $('sumNote').textContent = hadTrial
    ? 'This workspace has had a free trial before, so the plan starts right away.'
    : `${TRIAL_DAYS}-day free trial. You won’t be charged until it ends, and you can cancel before then.`;
}

function renderAccount() {
  const box = $('coAccount');
  const next = encodeURIComponent(selfUrl());
  if (me) {
    box.innerHTML = `<p>Signed in as <b>${esc(me.displayName)}</b> <span class="muted">(${esc(me.email)})</span>. <a class="textlink" href="#" id="coSignOut">Use another account</a></p>`;
    $('coSignOut').addEventListener('click', (e) => {
      e.preventDefault();
      call('POST', '/auth/logout').catch(() => {});
      session.setToken(null);
      me = null;
      workspaces = [];
      billing = null;
      void refresh();
    });
    setStep('coStep2', 'done');
  } else {
    const start = `/start?plan=${plan}&interval=${interval}`;
    box.innerHTML = `<p class="muted">Create an account and a workspace first, or sign in if you already use Broken. You’ll come straight back here.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><a class="btn btn-primary" href="${start}">Create an account</a><a class="btn btn-ghost" href="/signin?next=${next}">Sign in</a></div>`;
    setStep('coStep2', 'current');
  }
}

function renderWorkspaces() {
  const list = $('coWorkspaces');
  if (!me) {
    setStep('coStep3', 'locked');
    list.innerHTML = '';
    return;
  }
  if (!workspaces.length) {
    list.innerHTML = '<p class="muted">You aren’t in any workspace yet. Create one below.</p>';
    $<HTMLDetailsElement>('coNewWs').open = true;
  } else {
    list.innerHTML = workspaces
      .map((w) => {
        const owner = w.role === 'owner';
        return `<label class="ws-opt${owner ? '' : ' disabled'}"><input type="radio" name="coWs" value="${esc(w.id)}"${w.id === wid ? ' checked' : ''}${owner ? '' : ' disabled'}>
          <span class="av" aria-hidden="true">${esc(w.name.charAt(0).toUpperCase())}</span>
          <span><b>${esc(w.name)}</b><small>${owner ? 'Owner' : `${w.role.charAt(0).toUpperCase() + w.role.slice(1)} · only owners can change billing`}</small></span></label>`;
      })
      .join('');
  }
  setStep('coStep3', wid ? 'done' : 'current');
}

function renderPay() {
  const note = $('coWsNote');
  note.hidden = true;
  const btn = $<HTMLButtonElement>('coPay');
  let ready = !!(me && wid && server?.configured && available(plan, interval));
  if (billing && LIVE.includes(billing.status) && billing.plan !== 'free') {
    ready = false;
    note.hidden = false;
    note.innerHTML = `This workspace is already on <b>${esc(planName(billing.plan as PaidPlan))}</b>${billing.status === 'trialing' && billing.trialEndsAt ? ` (trial until ${day(billing.trialEndsAt)})` : ''}. Change plan or billing period from <a href="/w/${encodeURIComponent(wid!)}/admin/billing">Admin → Billing → Manage billing</a>.`;
  }
  btn.disabled = !ready;
  setStep('coStep4', ready ? 'current' : 'locked');
}

async function loadBilling() {
  billing = null;
  if (!wid || !me) return;
  try {
    billing = (await call<{ billing: Billing }>('GET', `/w/${encodeURIComponent(wid)}/billing`)).billing;
  } catch {
    billing = null;
  }
}

function off(msg: string) {
  const box = $('coOff');
  box.hidden = false;
  box.innerHTML = msg;
}

async function refresh() {
  server = await serverPlans();
  $('coOff').hidden = true;
  if (!server) off('We can’t reach the Broken server right now, so checkout isn’t available. Please try again in a moment.');
  else if (!server.configured) {
    off(`<b>Billing isn’t enabled on this server</b>, so there’s nothing to buy: every workspace gets every feature for free. <a href="/start">Start free</a> or <a href="/help/billing-not-enabled">learn more</a>.`);
  }
  if (!available(plan, interval)) {
    const other: BillingInterval = interval === 'year' ? 'month' : 'year';
    if (available(plan, other)) interval = other;
  }
  renderPlans();
  me = await currentUser();
  renderAccount();
  if (me) {
    try {
      workspaces = (await call<{ workspaces: WorkspaceRow[] }>('GET', '/workspaces')).workspaces;
    } catch {
      workspaces = [];
    }
    if (!wid || !workspaces.some((w) => w.id === wid && w.role === 'owner')) {
      const owned = workspaces.filter((w) => w.role === 'owner');
      const last = session.lastWorkspace();
      wid = owned.find((w) => w.id === last)?.id ?? (owned.length === 1 ? owned[0].id : null);
    }
    await loadBilling();
  }
  renderWorkspaces();
  renderSummary();
  renderPay();
}

function wire() {
  document.querySelectorAll<HTMLButtonElement>('#coInterval [data-interval]').forEach((b) =>
    b.addEventListener('click', () => {
      interval = b.dataset.interval as BillingInterval;
      if (!available(plan, interval)) plan = plan === 'pro' ? 'business' : 'pro';
      history.replaceState(null, '', selfUrl());
      renderPlans();
      renderPay();
    }),
  );
  $('coPlans').addEventListener('change', (e) => {
    plan = (e.target as HTMLInputElement).value as PaidPlan;
    history.replaceState(null, '', selfUrl());
    renderSummary();
    renderPay();
  });
  $('coWorkspaces').addEventListener('change', async (e) => {
    wid = (e.target as HTMLInputElement).value;
    history.replaceState(null, '', selfUrl());
    setStep('coStep3', 'done');
    await loadBilling();
    renderSummary();
    renderPay();
  });
  $('coWsCreate').addEventListener('click', async () => {
    const name = $<HTMLInputElement>('coWsName').value.trim();
    const b = $<HTMLButtonElement>('coWsCreate');
    if (!name) return $('coWsName').focus();
    b.disabled = true;
    try {
      const r = await call<{ workspace: WorkspaceRow }>('POST', '/workspaces', { name });
      workspaces.push({ ...r.workspace, role: 'owner' });
      wid = r.workspace.id;
      session.setLastWorkspace(wid);
      $<HTMLDetailsElement>('coNewWs').open = false;
      $<HTMLInputElement>('coWsName').value = '';
      history.replaceState(null, '', selfUrl());
      await loadBilling();
      renderWorkspaces();
      renderSummary();
      renderPay();
    } catch (e) {
      $('coWsNote').hidden = false;
      $('coWsNote').textContent = (e as Error).message;
    } finally {
      b.disabled = false;
    }
  });
  $('coPay').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('coPay');
    const errBox = $('coError');
    errBox.hidden = true;
    if (!wid) return;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner" aria-hidden="true"></span> Opening Stripe…';
    try {
      const r = await call<{ url: string }>('POST', `/w/${encodeURIComponent(wid)}/billing/checkout`, { plan, interval });
      location.assign(r.url);
    } catch (e) {
      const x = e as ApiError;
      btn.disabled = false;
      btn.textContent = 'Continue to secure payment';
      errBox.hidden = false;
      if (x.code === 'billing_not_configured') {
        errBox.innerHTML = 'Billing isn’t enabled on this server, so there’s nothing to pay: your workspace already has every feature. <a href="/workspaces">Open Broken</a>';
      } else if (x.code === 'already_subscribed') {
        errBox.innerHTML = `${esc(x.message)} <a href="/w/${encodeURIComponent(wid)}/admin/billing">Open Admin → Billing</a>`;
      } else errBox.textContent = x.message;
    }
  });
}

export async function checkoutEntered(params: URLSearchParams) {
  if (!wired) {
    wired = true;
    wire();
  }
  plan = params.get('plan') === 'business' ? 'business' : 'pro';
  interval = params.get('interval') === 'month' ? 'month' : 'year';
  wid = params.get('workspace');
  await refresh();
}

// ---------------------------------------------------------------- /checkout/success and /checkout/cancel

export async function successEntered(params: URLSearchParams) {
  const w = params.get('workspace');
  const sid = params.get('session_id');
  const title = $('okTitle');
  const text = $('okText');
  const acts = $('okActs');
  const icon = $('okIcon');
  icon.classList.remove('warn');
  acts.hidden = true;
  if (w) {
    $<HTMLAnchorElement>('okOpen').href = `/w/${encodeURIComponent(w)}`;
    $<HTMLAnchorElement>('okBilling').href = `/w/${encodeURIComponent(w)}/admin/billing?checkout=success`;
  }
  const done = (t: string, body: string) => {
    title.textContent = t;
    text.innerHTML = body;
    acts.hidden = false;
  };
  // No Stripe on this server (or no session): nothing to confirm, so don't ask.
  if (!w || !sid || !(await serverPlans())?.configured || !(await currentUser())) {
    return done('Thanks! You’re all set', 'Your plan shows in <b>Admin → Billing</b> within a few seconds. Sign in to see it.');
  }
  try {
    const r = await call<{ status: string; billing: Billing }>('GET', `/w/${encodeURIComponent(w)}/billing/checkout/${encodeURIComponent(sid)}`);
    session.setLastWorkspace(w);
    const b = r.billing;
    if (r.status === 'complete') {
      const name = planName(b.plan as PaidPlan);
      done(
        b.plan !== 'free' ? `Welcome to ${name}` : 'Payment received',
        b.status === 'trialing' && b.trialEndsAt
          ? `Your free trial runs until <b>${day(b.trialEndsAt)}</b>. We’ll email the owners a receipt when it turns into a paid plan; cancel any time before then from Admin → Billing.`
          : `Your workspace is on ${esc(name)} now. The receipt is on its way to the workspace owners.`,
      );
    } else if (r.status === 'open') {
      icon.classList.add('warn');
      done('Payment not finished', `Stripe hasn’t completed this checkout yet. <a href="/checkout?workspace=${encodeURIComponent(w)}">Go back to checkout</a> to try again.`);
    } else {
      icon.classList.add('warn');
      done('This checkout expired', `Nothing was charged. <a href="/checkout?workspace=${encodeURIComponent(w)}">Start a new checkout</a>.`);
    }
  } catch (e) {
    const x = e as ApiError;
    done('Thanks! You’re all set', x.status === 403 ? 'Your plan shows in Admin → Billing for the workspace owners.' : 'Your plan shows in <b>Admin → Billing</b> within a few seconds.');
  }
}

export function cancelEntered(params: URLSearchParams) {
  const w = params.get('workspace');
  $<HTMLAnchorElement>('cxRetry').href = w ? `/checkout?workspace=${encodeURIComponent(w)}` : '/checkout';
  $<HTMLAnchorElement>('cxOpen').href = w ? `/w/${encodeURIComponent(w)}/admin/billing?checkout=canceled` : '/workspaces';
}
