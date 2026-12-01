-- billing: hosted plans paid through Stripe (see lib/billing.ts). One row per workspace that has
-- ever started checkout; a workspace with no row is on Free. Unused when Stripe isn't configured.

CREATE TABLE IF NOT EXISTS workspace_billing (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'free',
  billing_interval text,
  status text NOT NULL DEFAULT 'none',
  stripe_customer_id text UNIQUE,
  stripe_subscription_id text UNIQUE,
  stripe_item_id text,
  seats integer NOT NULL DEFAULT 0,
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  -- The last Checkout session started; expired before a new one so only one can ever complete.
  checkout_session_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Stripe retries webhooks; each event is applied once. Rows are written in the same transaction as
-- the event's work, so a failed attempt leaves no row and Stripe's retry runs it again.
CREATE TABLE IF NOT EXISTS stripe_events (
  id text PRIMARY KEY,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
