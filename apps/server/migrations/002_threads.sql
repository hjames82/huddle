-- Threads, sharing and permalinks.

-- A message can quote ("share") another message. No foreign key on purpose: when the
-- original is deleted the share stays and renders as "message unavailable".
ALTER TABLE messages ADD COLUMN shared_message_id uuid;
-- A thread reply that was "also sent to #channel" shows in the channel timeline too.
ALTER TABLE messages ADD COLUMN also_in_channel boolean NOT NULL DEFAULT false;
CREATE INDEX ON messages (channel_id, created_at DESC) WHERE also_in_channel;

-- Per-user thread state: following + where they last read up to.
CREATE TABLE thread_follows (
  thread_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  following boolean NOT NULL DEFAULT true,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, user_id)
);
CREATE INDEX ON thread_follows (workspace_id, user_id) WHERE following;
