-- apps: developer platform — apps with bot users, OAuth installs, bot & personal API tokens,
-- incoming webhooks, the Events API delivery queue, app slash commands, interactive messages.
-- Every secret is stored hashed (SHA-256 of a high-entropy random token) except the signing
-- secret, which the server needs in clear to sign requests: it is sealed with lib/secrets.ts.

CREATE TABLE IF NOT EXISTS apps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The workspace the app was built in (its developers are that workspace's admins + the creator).
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon_emoji text,
  icon_color text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  bot_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id text NOT NULL UNIQUE,
  client_secret_hash text NOT NULL,
  client_secret_hint text NOT NULL,
  signing_secret text NOT NULL,
  signing_secret_hint text NOT NULL,
  bot_scopes text[] NOT NULL DEFAULT '{}',
  redirect_urls text[] NOT NULL DEFAULT '{}',
  -- Installable in other workspaces through OAuth.
  distributed boolean NOT NULL DEFAULT false,
  event_request_url text,
  event_url_verified_at timestamptz,
  event_types text[] NOT NULL DEFAULT '{}',
  events_disabled_at timestamptz,
  event_failures integer NOT NULL DEFAULT 0,
  interactivity_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS apps_workspace_idx ON apps (workspace_id);

CREATE TABLE IF NOT EXISTS app_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  command text NOT NULL,
  url text NOT NULL,
  description text NOT NULL DEFAULT '',
  usage_hint text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, command)
);

CREATE TABLE IF NOT EXISTS app_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('active','pending','disabled')),
  scopes text[] NOT NULL DEFAULT '{}',
  installed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  last_activity_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, workspace_id)
);
CREATE INDEX IF NOT EXISTS app_installations_ws_idx ON app_installations (workspace_id);

-- Bot tokens (hdb_) and personal access tokens (hdp_).
CREATE TABLE IF NOT EXISTS api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('bot','user')),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- The user the token acts as: the app's bot user, or the person.
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id uuid REFERENCES apps(id) ON DELETE CASCADE,
  installation_id uuid REFERENCES app_installations(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  token_hash text NOT NULL UNIQUE,
  token_hint text NOT NULL,
  scopes text[] NOT NULL DEFAULT '{}',
  expires_at timestamptz,
  last_used_at timestamptz,
  last_used_ip text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_tokens_user_idx ON api_tokens (user_id, workspace_id);
CREATE INDEX IF NOT EXISTS api_tokens_install_idx ON api_tokens (installation_id);

-- OAuth 2.0 authorization codes (single use, 10 minutes).
CREATE TABLE IF NOT EXISTS app_oauth_codes (
  code_hash text PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL REFERENCES app_installations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scopes text[] NOT NULL,
  redirect_uri text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL REFERENCES app_installations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  token_hint text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_webhooks_channel_idx ON app_webhooks (workspace_id, channel_id);

-- Outgoing requests to apps: Events API (queued, retried), URL verification, slash commands
-- and interactions (sent once, logged for the delivery log).
CREATE TABLE IF NOT EXISTS app_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('event','url_verification','command','interaction')),
  event_type text NOT NULL,
  url text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','retrying','succeeded','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  locked_until timestamptz,
  last_status integer,
  last_error text,
  response_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS app_deliveries_due_idx ON app_deliveries (next_attempt_at) WHERE status IN ('pending','retrying');
CREATE INDEX IF NOT EXISTS app_deliveries_app_idx ON app_deliveries (app_id, created_at DESC);

-- response_url tokens (30 minutes, up to 5 uses) for slash commands and interactions.
CREATE TABLE IF NOT EXISTS app_response_urls (
  token_hash text PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id uuid,
  message_id uuid,
  ephemeral_id uuid,
  uses integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);

-- Ephemeral app replies (only the recipient sees them); kept briefly so their buttons work.
CREATE TABLE IF NOT EXISTS app_ephemerals (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id uuid,
  text text NOT NULL,
  blocks jsonb,
  expires_at timestamptz NOT NULL
);

-- Idempotency-Key for chat.postMessage (24 hours).
CREATE TABLE IF NOT EXISTS api_idempotency (
  token_id uuid NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  key text NOT NULL,
  method text NOT NULL,
  status integer NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (token_id, key)
);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS blocks jsonb;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS app_id uuid REFERENCES apps(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS app_profile jsonb;
