-- platform: platform admins, account disable, workspace suspension, encrypted runtime settings,
-- per-workspace secrets (Anthropic key), platform audit log and background job tracking.

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_platform_admin boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_reason text;
-- Id of the platform announcement this person dismissed (they see it again when it changes).
ALTER TABLE users ADD COLUMN IF NOT EXISTS announcement_dismissed text;
CREATE INDEX IF NOT EXISTS users_platform_admin_idx ON users (id) WHERE is_platform_admin;

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS suspended_at timestamptz;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS suspended_reason text;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS suspended_by uuid REFERENCES users(id) ON DELETE SET NULL;

-- Non-secret runtime settings (email provider, sender, policies…). Values override the .env.
CREATE TABLE IF NOT EXISTS platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Secrets (API keys, SMTP URL): AES-256-GCM ciphertext only, see src/lib/secrets.ts.
CREATE TABLE IF NOT EXISTS platform_secrets (
  key text PRIMARY KEY,
  ciphertext text NOT NULL,
  last4 text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspace_secrets (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key text NOT NULL,
  ciphertext text NOT NULL,
  last4 text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, key)
);

CREATE TABLE IF NOT EXISTS platform_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Kept so entries stay readable after the actor's account is deleted.
  actor_email text,
  action text NOT NULL,
  target_type text,
  target_id text,
  target_label text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_audit_created_idx ON platform_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS platform_audit_action_idx ON platform_audit_log (action, created_at DESC);

-- Last run of each background job (any server instance).
CREATE TABLE IF NOT EXISTS job_runs (
  name text PRIMARY KEY,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_ok boolean,
  last_error text
);
