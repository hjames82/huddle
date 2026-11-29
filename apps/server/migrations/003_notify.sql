-- Notifications: preferences, push devices (Expo + web push), email digests.

-- Per-channel notification level gains 'default' (= follow the person's workspace preference).
-- Rows that still had the old implicit 'all' default now follow the preference instead.
ALTER TABLE channel_members DROP CONSTRAINT IF EXISTS channel_members_notify_check;
ALTER TABLE channel_members ALTER COLUMN notify SET DEFAULT 'default';
UPDATE channel_members SET notify = 'default' WHERE notify = 'all';
ALTER TABLE channel_members ADD CONSTRAINT channel_members_notify_check CHECK (notify IN ('default','all','mentions','none'));

-- One row per (workspace, person). Created when someone joins, using the workspace's default level.
CREATE TABLE notification_prefs (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level text NOT NULL DEFAULT 'mentions' CHECK (level IN ('all','mentions','none')),
  thread_replies boolean NOT NULL DEFAULT true,
  keywords text[] NOT NULL DEFAULT '{}',
  sounds boolean NOT NULL DEFAULT true,
  mobile_push boolean NOT NULL DEFAULT true,
  web_push boolean NOT NULL DEFAULT true,
  email_frequency text NOT NULL DEFAULT '15m' CHECK (email_frequency IN ('off','15m','1h','daily')),
  -- Email digest bookkeeping: when the last one went out (at most one per window).
  email_last_sent_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX ON notification_prefs (user_id);
CREATE INDEX ON notification_prefs (email_frequency) WHERE email_frequency <> 'off';

-- New members get the workspace's default level, whichever code path adds them.
CREATE FUNCTION notification_prefs_for_new_member() RETURNS trigger AS $$
BEGIN
  INSERT INTO notification_prefs (workspace_id, user_id, level)
  SELECT NEW.workspace_id, NEW.user_id,
         CASE WHEN w.settings->>'defaultNotifyLevel' IN ('all','mentions','none') THEN w.settings->>'defaultNotifyLevel' ELSE 'mentions' END
  FROM workspaces w WHERE w.id = NEW.workspace_id
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER notification_prefs_for_new_member AFTER INSERT ON workspace_members
  FOR EACH ROW EXECUTE FUNCTION notification_prefs_for_new_member();

-- Existing members keep today's behaviour (mentions & DMs).
INSERT INTO notification_prefs (workspace_id, user_id)
SELECT workspace_id, user_id FROM workspace_members ON CONFLICT DO NOTHING;

-- Last time a person used any client (foreground socket). Drives "missed activity" emails.
CREATE TABLE notify_activity (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_active_at timestamptz NOT NULL DEFAULT now()
);

-- What the decision engine notified each person about (feeds email digests; pruned after 30 days).
CREATE TABLE notify_events (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  reason text NOT NULL,
  emailed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, message_id)
);
CREATE INDEX ON notify_events (workspace_id, user_id, created_at) WHERE emailed_at IS NULL;
CREATE INDEX ON notify_events (created_at);

-- Expo push tokens, one per device. A token moves to whoever signed in on that device last.
CREATE TABLE push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  platform text NOT NULL DEFAULT 'unknown' CHECK (platform IN ('ios','android','web','unknown')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX ON push_devices (user_id);

-- Expo push tickets waiting for their receipt check (invalid tokens are removed then).
CREATE TABLE push_receipts (
  ticket_id text PRIMARY KEY,
  token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON push_receipts (created_at);

-- Browser push subscriptions (Web Push / VAPID).
CREATE TABLE web_push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON web_push_subscriptions (user_id);

-- Server-generated secrets (e.g. VAPID keys when not set in the environment).
CREATE TABLE notify_server_keys (
  name text PRIMARY KEY,
  value jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
