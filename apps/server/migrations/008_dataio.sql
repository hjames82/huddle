-- dataio: Slack import, exports, email into channels, RSS/Atom feeds.

-- Background import/export jobs (one table; `kind` tells them apart).
CREATE TABLE IF NOT EXISTS dataio_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('slack_import','workspace_export','personal_export')),
  status text NOT NULL CHECK (status IN ('pending_analysis','analyzing','ready','queued','running','done','failed','canceled','expired')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  filename text,
  -- Source archive (imports) or result archive (exports), relative to the dataio directory.
  file_key text,
  file_size bigint,
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  preview jsonb,
  progress jsonb,
  report jsonb,
  -- Where a resumed job picks up (imports: index of the next message file).
  cursor jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  cancel_requested boolean NOT NULL DEFAULT false,
  heartbeat_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dataio_jobs_ws_idx ON dataio_jobs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS dataio_jobs_pending_idx ON dataio_jobs (created_at) WHERE status IN ('pending_analysis','analyzing','queued','running');

-- Slack id → Huddle id, so re-importing the same export never duplicates anything.
CREATE TABLE IF NOT EXISTS dataio_slack_map (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  team_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('user','bot','channel','message','file')),
  slack_id text NOT NULL,
  huddle_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, team_id, kind, slack_id)
);
CREATE INDEX IF NOT EXISTS dataio_slack_map_huddle_idx ON dataio_slack_map (workspace_id, huddle_id);

-- Imported people with no Huddle member yet: a deactivated account that can't sign in. When someone
-- with that (confirmed) email joins the workspace, or an admin merges it, the history moves to them.
CREATE TABLE IF NOT EXISTS dataio_placeholders (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slack_id text NOT NULL,
  name text NOT NULL,
  email text,
  is_bot boolean NOT NULL DEFAULT false,
  claimed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS dataio_placeholders_email_idx ON dataio_placeholders (workspace_id, lower(email)) WHERE claimed_at IS NULL;

-- RSS/Atom subscriptions.
CREATE TABLE IF NOT EXISTS dataio_feeds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  url text NOT NULL,
  title text NOT NULL DEFAULT '',
  etag text,
  last_modified text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_polled_at timestamptz,
  last_item_at timestamptz,
  next_poll_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  error_count integer NOT NULL DEFAULT 0,
  paused boolean NOT NULL DEFAULT false,
  UNIQUE (channel_id, url)
);
CREATE INDEX IF NOT EXISTS dataio_feeds_due_idx ON dataio_feeds (next_poll_at) WHERE NOT paused;

CREATE TABLE IF NOT EXISTS dataio_feed_items (
  feed_id uuid NOT NULL REFERENCES dataio_feeds(id) ON DELETE CASCADE,
  guid text NOT NULL,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (feed_id, guid)
);

-- Inbound email address per channel: <name>.<token>@<INBOUND_EMAIL_DOMAIN>.
CREATE TABLE IF NOT EXISTS dataio_channel_emails (
  channel_id uuid PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT true,
  allowed_domains text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_received_at timestamptz
);
CREATE INDEX IF NOT EXISTS dataio_channel_emails_ws_idx ON dataio_channel_emails (workspace_id);

-- wave4 (harden P0-7): the Email and Feeds bots are created here, like Huddlebot in 008_harden, never by
-- claiming an existing account (botUserId refuses a non-bot holder). Reserved domain, no password, no sessions.
INSERT INTO users (email, password_hash, display_name, is_bot, email_verified_at) VALUES
  ('email@bots.huddle.invalid', NULL, 'Email', true, now()),
  ('feeds@bots.huddle.invalid', NULL, 'Feeds', true, now())
ON CONFLICT (email) DO NOTHING;
