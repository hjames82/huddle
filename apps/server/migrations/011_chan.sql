-- chan: channel managers, single-channel guests and message edit history.

-- Per-channel role. Channel managers can rename the channel, edit its description, set who
-- can post, manage bookmarks, remove people and archive it. A channel's creator is its first manager.
ALTER TABLE channel_members ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member';
ALTER TABLE channel_members DROP CONSTRAINT IF EXISTS channel_members_role_check;
ALTER TABLE channel_members ADD CONSTRAINT channel_members_role_check CHECK (role IN ('member','manager'));
UPDATE channel_members cm SET role = 'manager'
  FROM channels c
 WHERE c.id = cm.channel_id AND c.created_by = cm.user_id AND c.kind IN ('public','private');
CREATE INDEX IF NOT EXISTS channel_members_managers ON channel_members (channel_id) WHERE role = 'manager';

-- Guest type: multi-channel guests (any number of channels they're added to) or single-channel
-- guests (exactly one public/private channel; DMs with people in it are fine).
ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS guest_kind text NOT NULL DEFAULT 'multi';
ALTER TABLE workspace_members DROP CONSTRAINT IF EXISTS workspace_members_guest_kind_check;
ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_guest_kind_check CHECK (guest_kind IN ('multi','single'));
ALTER TABLE invites ADD COLUMN IF NOT EXISTS guest_kind text NOT NULL DEFAULT 'multi';
ALTER TABLE invites DROP CONSTRAINT IF EXISTS invites_guest_kind_check;
ALTER TABLE invites ADD CONSTRAINT invites_guest_kind_check CHECK (guest_kind IN ('multi','single'));

-- Previous versions of edited messages (compliance + "edited" history). A row is the text a
-- message had until `replaced_at`. Deleted with the message; retention prunes old versions.
CREATE TABLE IF NOT EXISTS message_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  body text NOT NULL,
  -- When this version was written (the message's created_at, or the previous edit).
  version_at timestamptz NOT NULL,
  replaced_at timestamptz NOT NULL DEFAULT now(),
  edited_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS message_edits_message ON message_edits (message_id, replaced_at);
CREATE INDEX IF NOT EXISTS message_edits_workspace ON message_edits (workspace_id, replaced_at);
