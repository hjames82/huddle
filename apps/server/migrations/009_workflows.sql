-- workflows: Workflow Builder — workflows (draft + published versions), collaborators, the channels a
-- workflow is added to, runs (a Postgres-backed durable queue: claimed with FOR UPDATE SKIP LOCKED),
-- step-level run log, messages posted by workflows (loop protection, buttons), form responses, and
-- write-only secret headers for HTTP request steps (sealed with lib/secrets.ts).

-- The per-workspace "Workflows" app whose bot posts workflow messages (hidden from Apps screens).
ALTER TABLE apps ADD COLUMN IF NOT EXISTS system_kind text;
CREATE UNIQUE INDEX IF NOT EXISTS apps_system_kind_idx ON apps (workspace_id, system_kind) WHERE system_kind IS NOT NULL;

CREATE TABLE IF NOT EXISTS workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon_emoji text,
  owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
  draft jsonb NOT NULL,
  draft_updated_at timestamptz NOT NULL DEFAULT now(),
  published jsonb,
  published_version integer NOT NULL DEFAULT 0,
  published_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz,
  enabled boolean NOT NULL DEFAULT true,
  admin_disabled_at timestamptz,
  admin_disabled_by uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Webhook trigger: the secret URL token, hashed (shown once).
  webhook_token_hash text UNIQUE,
  webhook_token_hint text,
  -- Scheduled trigger: when it fires next (published + enabled only).
  next_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflows_ws_idx ON workflows (workspace_id);
CREATE INDEX IF NOT EXISTS workflows_due_idx ON workflows (next_run_at) WHERE next_run_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS workflow_versions (
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version integer NOT NULL,
  definition jsonb NOT NULL,
  published_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, version)
);

CREATE TABLE IF NOT EXISTS workflow_collaborators (
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, user_id)
);

-- Channel triggers only fire in channels the workflow was added to.
CREATE TABLE IF NOT EXISTS workflow_channels (
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, channel_id)
);
CREATE INDEX IF NOT EXISTS workflow_channels_ch_idx ON workflow_channels (channel_id);

CREATE TABLE IF NOT EXISTS workflow_secrets (
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  step_id text NOT NULL,
  header text NOT NULL, -- lower-case header name
  sealed text NOT NULL,
  hint text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, step_id, header)
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  version integer NOT NULL,
  definition jsonb NOT NULL,
  -- Who the run acts for (the publisher; the editor for test runs).
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  is_test boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('queued','running','waiting','succeeded','failed','cancelled')),
  trigger_type text NOT NULL,
  trigger_data jsonb NOT NULL DEFAULT '{}',
  triggered_by uuid REFERENCES users(id) ON DELETE SET NULL,
  context jsonb NOT NULL DEFAULT '{}',
  stack jsonb NOT NULL DEFAULT '[]',
  waiting jsonb,
  resume_at timestamptz,
  locked_until timestamptz,
  step_count integer NOT NULL DEFAULT 0,
  depth integer NOT NULL DEFAULT 0,
  error text,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS workflow_runs_wf_idx ON workflow_runs (workflow_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_due_idx ON workflow_runs (status, resume_at) WHERE status IN ('queued','waiting','running');
CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_dedupe_idx ON workflow_runs (workflow_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS workflow_run_steps (
  run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id text NOT NULL,
  step_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','waiting','succeeded','failed','skipped')),
  attempts integer NOT NULL DEFAULT 0,
  output jsonb,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms integer,
  PRIMARY KEY (run_id, step_id)
);

-- Messages a workflow posted: loop protection (keyword triggers skip their own workflow's
-- messages) and the Approve / Deny / form buttons.
CREATE TABLE IF NOT EXISTS workflow_messages (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id text NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'message',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, step_id, kind)
);

-- Answers to forms posted in a channel (one per person; answering again updates it).
CREATE TABLE IF NOT EXISTS workflow_form_responses (
  run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  "values" jsonb NOT NULL,
  message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, step_id, user_id)
);
