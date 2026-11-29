-- People: richer profiles, user groups, per-user sidebar sections & stars.

-- Profiles. `timezone` may also be added by another feature, hence IF NOT EXISTS.
ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pronouns text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '';
-- Storage key of an uploaded profile photo (served by /api/avatars/:uid).
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_key text;

-- User groups, mentioned as @handle and stored in messages as <@&groupId>.
CREATE TABLE user_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  handle text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  default_channel_ids uuid[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_groups_handle_uniq ON user_groups (workspace_id, handle);

CREATE TABLE user_group_members (
  group_id uuid NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX ON user_group_members (workspace_id, user_id);

-- Groups mentioned in a message. Their members are also expanded into `mentions`
-- at post time, so badges, Activity and notifications work unchanged.
ALTER TABLE messages ADD COLUMN group_mentions uuid[] NOT NULL DEFAULT '{}';

-- Sidebar: custom sections, per-channel placement/star, and display preferences.
CREATE TABLE sidebar_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  collapsed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON sidebar_sections (workspace_id, user_id);

CREATE TABLE sidebar_items (
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  section_id uuid REFERENCES sidebar_sections(id) ON DELETE SET NULL,
  starred boolean NOT NULL DEFAULT false,
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX ON sidebar_items (workspace_id, user_id);

CREATE TABLE sidebar_prefs (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sort text NOT NULL DEFAULT 'alpha' CHECK (sort IN ('alpha','recent')),
  unreads_only boolean NOT NULL DEFAULT false,
  collapsed text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (workspace_id, user_id)
);

-- Files browser lists attachments by workspace, newest first.
CREATE INDEX ON attachments (workspace_id, created_at DESC);
