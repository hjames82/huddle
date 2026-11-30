-- polish: idempotent message sends (client-generated id per sender) and the owners' first-run checklist.

-- A retried send (after a timeout or going offline) carries the same client id, so it can't post twice.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_msg_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS messages_client_msg_id_key
  ON messages (channel_id, user_id, client_msg_id) WHERE client_msg_id IS NOT NULL;

-- First-run checklist per person and workspace: steps ticked by hand and whether it was dismissed.
CREATE TABLE IF NOT EXISTS onboarding_checklists (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticked text[] NOT NULL DEFAULT '{}',
  dismissed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
