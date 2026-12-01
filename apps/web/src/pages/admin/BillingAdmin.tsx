import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { TRIAL_DAYS, billingActive, planName, type BillingInterval, type WorkspaceBilling } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../../components/ui/Button';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { SettingRow } from '../../components/ui/Field';

const STATUS: Record<string, string> = {
  trialing: 'Free trial',
  active: 'Active',
  past_due: 'Payment failed',
  unpaid: 'Unpaid',
  canceled: 'Canceled',
  incomplete: 'Waiting for payment',
  incomplete_expired: 'Checkout expired',
  paused: 'Paused',
};
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : '');

/** billing: Admin → Billing. Plan, seats and the way into Stripe Checkout and the customer portal. */
export function BillingAdmin() {
  const { wid } = useWorkspace();
  const [params] = useSearchParams();
  const [b, setB] = useState<WorkspaceBilling | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [interval, setPeriod] = useState<BillingInterval>('year');

  useEffect(() => {
    api.billing(wid).then((r) => setB(r.billing), (e) => setErr(errMsg(e)));
  }, [wid]);

  async function go(key: string, fn: () => Promise<{ url: string }>) {
    setBusy(key);
    setErr(null);
    try {
      window.location.href = (await fn()).url;
    } catch (e) {
      setErr(errMsg(e));
      setBusy(null);
    }
  }

  if (!b) return err ? <div className="error-box">{err}</div> : <p className="muted">Loading…</p>;
  if (!b.configured) {
    return (
      <div className="policies">
        <div className="inline-notice" role="status">
          <Icon name="info" /> This server doesn’t charge for Broken, so every feature is on. The people who run it can turn on paid plans by adding Stripe keys (see DEPLOY.md → Billing).
        </div>
      </div>
    );
  }

  const paid = b.plan !== 'free' && billingActive(b.status);
  const checkout = params.get('checkout');
  return (
    <div className="policies">
      {checkout === 'success' && (
        <div className="inline-notice" role="status">
          <Icon name="checkCircle" /> Thanks! Your plan is being set up. It can take a few seconds to show here.
        </div>
      )}
      {checkout === 'canceled' && (
        <div className="inline-notice" role="status">
          <Icon name="info" /> Checkout was canceled. Nothing was charged.
        </div>
      )}
      {err && <div className="error-box">{err}</div>}

      <section className="card policy-group">
        <div className="integration-head">
          <h3>
            {planName(b.plan)} plan {b.status !== 'none' && <Tag tone={b.status === 'past_due' || b.status === 'unpaid' ? 'danger' : 'accent'}>{STATUS[b.status] ?? b.status}</Tag>}
          </h3>
        </div>
        <p className="muted">
          {b.billableMembers} billable {b.billableMembers === 1 ? 'member' : 'members'} (owners, admins and members). Guests and bots are free.
          {paid && b.seats !== b.billableMembers && ` Stripe is billing ${b.seats}; seats update within the hour.`}
        </p>
        {paid && b.status === 'trialing' && b.trialEndsAt && <p>Your free trial ends on {day(b.trialEndsAt)}. Add a card before then to keep {planName(b.plan)}.</p>}
        {paid && b.status !== 'trialing' && b.currentPeriodEnd && (
          <p>
            {b.cancelAtPeriodEnd ? 'Ends' : 'Renews'} on {day(b.currentPeriodEnd)}, billed {b.interval === 'year' ? 'yearly' : 'monthly'}.
          </p>
        )}
        {b.status === 'past_due' && <p className="error-text">The last payment failed. Update your card to keep your plan.</p>}
        {b.canManage && b.status !== 'none' && (
          <Button icon="external" disabled={!!busy} onClick={() => go('portal', () => api.billingPortal(wid))}>
            {busy === 'portal' ? 'Opening Stripe…' : 'Manage billing'}
          </Button>
        )}
        {!b.canManage && <p className="muted">Only workspace owners can change billing.</p>}
      </section>

      {!paid && (
        <section className="card policy-group">
          <div className="integration-head">
            <h3>Choose a plan</h3>
            <div className="row gap-sm" role="group" aria-label="Billing period">
              <Button size="sm" variant={interval === 'year' ? 'primary' : 'secondary'} onClick={() => setPeriod('year')}>Yearly</Button>
              <Button size="sm" variant={interval === 'month' ? 'primary' : 'secondary'} onClick={() => setPeriod('month')}>Monthly</Button>
            </div>
          </div>
          {b.plans
            .filter((p) => p.plan !== 'free')
            .map((p) => (
              <SettingRow
                key={p.plan}
                title={`${p.name} · $${p.perMember[interval]} per member / month${interval === 'year' ? ', billed yearly' : ''}`}
                description={
                  <>
                    {p.plan === 'business' ? 'Everything in Pro, plus SAML/OIDC single sign-on, SCIM and retention policies.' : 'Unlimited members, bigger huddles, unlimited workflows and apps.'} About $
                    {(p.perMember[interval] * Math.max(1, b.billableMembers) * (interval === 'year' ? 12 : 1)).toLocaleString()} {interval === 'year' ? 'a year' : 'a month'} for your team.
                  </>
                }
              >
                <Button
                  variant="primary"
                  disabled={!b.canManage || !p.available[interval] || !!busy}
                  onClick={() => go(p.plan, () => api.billingCheckout(wid, p.plan as 'pro' | 'business', interval))}
                >
                  {busy === p.plan ? 'Opening Stripe…' : b.trialEndsAt ? `Choose ${p.name}` : `Start ${TRIAL_DAYS}-day trial`}
                </Button>
              </SettingRow>
            ))}
          <p className="muted">Payments are handled by Stripe. Receipts are emailed to the workspace owners.</p>
        </section>
      )}
    </div>
  );
}
