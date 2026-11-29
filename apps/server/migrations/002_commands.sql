-- Drafts, scheduled messages, reminders, built-in bots, Do Not Disturb / away, status expiry.

-- Bots (e.g. Huddlebot) are users that can't sign in. Later phases can add more.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_bot boolean NOT NULL DEFAULT false;
-- IANA zone used to interpret "tomorrow at 9am" etc. (added only if another feature hasn't already).
ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone text;

ALTER TABLE workspace_members
  ADD COLUMN status_expires_at timestamptz,
  ADD COLUMN manual_away boolean NOT NULL DEFAULT false,
  ADD COLUMN dnd_until timestamptz,
  ADD COLUMN dnd_schedule jsonb;
CREATE INDEX ON workspace_members (status_expires_at) WHERE status_expires_at IS NOT NULL;
CREATE INDEX ON workspace_members (dnd_until) WHERE dnd_until IS NOT NULL;

-- Any status change that doesn't set its own expiry clears a stale one, whichever route made it.
CREATE FUNCTION workspace_members_status_expiry() RETURNS trigger AS $$
BEGIN
  IF (NEW.status_text IS DISTINCT FROM OLD.status_text OR NEW.status_emoji IS DISTINCT FROM OLD.status_emoji)
     AND NEW.status_expires_at IS NOT DISTINCT FROM OLD.status_expires_at THEN
    NEW.status_expires_at := NULL;
  END IF;
  IF NEW.status_text = '' AND NEW.status_emoji = '' THEN
    NEW.status_expires_at := NULL;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER workspace_members_status_expiry BEFORE UPDATE ON workspace_members
  FOR EACH ROW EXECUTE FUNCTION workspace_members_status_expiry();

-- Unsent composer text, one per (person, channel, thread). Follows the person across devices.
CREATE TABLE drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES messages(id) ON DELETE CASCADE,
  body text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX drafts_key ON drafts (user_id, channel_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX ON drafts (workspace_id, user_id, updated_at DESC);

CREATE TABLE scheduled_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES messages(id) ON DELETE CASCADE,
  body text NOT NULL,
  attachment_ids uuid[] NOT NULL DEFAULT '{}',
  send_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  error text,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  attempted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON scheduled_messages (send_at) WHERE status = 'pending';
CREATE INDEX ON scheduled_messages (workspace_id, user_id, status);

CREATE TABLE reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text text NOT NULL,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  channel_id uuid REFERENCES channels(id) ON DELETE SET NULL,
  remind_at timestamptz NOT NULL,
  recurrence jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','fired','completed')),
  bot_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  fired_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON reminders (remind_at) WHERE status = 'pending';
CREATE INDEX ON reminders (workspace_id, user_id, status);
