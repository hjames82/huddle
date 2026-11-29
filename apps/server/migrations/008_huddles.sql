-- huddles: live audio/video calls in a channel or DM, carried by a self-hosted LiveKit server.
-- The LiveKit room name is the huddle id. State is kept from LiveKit webhooks, from what
-- clients report (join / leave) and from a 15-second reconcile poll of LiveKit's API.

CREATE TABLE IF NOT EXISTS huddles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  started_by uuid REFERENCES users(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- The "huddle" message in the channel; its thread is the huddle's chat.
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  -- Most people in it at once.
  peak_participants integer NOT NULL DEFAULT 0
);
-- At most one live huddle per conversation.
CREATE UNIQUE INDEX IF NOT EXISTS huddles_one_live ON huddles (channel_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS huddles_live ON huddles (workspace_id) WHERE ended_at IS NULL;

-- Everyone who was in a huddle. left_at IS NULL = in it right now.
CREATE TABLE IF NOT EXISTS huddle_participants (
  huddle_id uuid NOT NULL REFERENCES huddles(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  first_joined_at timestamptz NOT NULL DEFAULT now(),
  last_joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  -- LiveKit participant sid of the current connection (so a late "left" from an old device is ignored).
  livekit_sid text,
  PRIMARY KEY (huddle_id, user_id)
);
CREATE INDEX IF NOT EXISTS huddle_participants_user ON huddle_participants (user_id) WHERE left_at IS NULL;

-- The huddle a message announces (rendered as a huddle card instead of plain text).
ALTER TABLE messages ADD COLUMN IF NOT EXISTS huddle_id uuid REFERENCES huddles(id) ON DELETE SET NULL;
