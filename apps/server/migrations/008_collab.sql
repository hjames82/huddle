-- collab: polls, canvases (Yjs documents), lists and channel bookmarks.
-- Every row carries workspace_id; every query filters on it.

-- ---------------------------------------------------------------- polls
CREATE TABLE polls (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  question text NOT NULL,
  multiple boolean NOT NULL DEFAULT false,
  anonymous boolean NOT NULL DEFAULT false,
  closes_at timestamptz,
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON polls (workspace_id);

CREATE TABLE poll_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
  position integer NOT NULL,
  text text NOT NULL
);
CREATE INDEX ON poll_options (message_id, position);

CREATE TABLE poll_votes (
  option_id uuid NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (option_id, user_id)
);
CREATE INDEX ON poll_votes (message_id, user_id);

-- ---------------------------------------------------------------- canvases
CREATE TABLE canvases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- set for a channel's own canvas (one per channel / DM)
  channel_id uuid REFERENCES channels(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Untitled',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  -- compacted Yjs state; recent updates live in canvas_updates until the next compaction
  ydoc bytea,
  doc_json jsonb NOT NULL DEFAULT '{"type":"doc","content":[]}'::jsonb,
  text_content text NOT NULL DEFAULT '',
  last_version_at timestamptz,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', title || ' ' || text_content)) STORED
);
CREATE UNIQUE INDEX canvases_channel_uniq ON canvases (channel_id) WHERE channel_id IS NOT NULL;
CREATE INDEX ON canvases (workspace_id, updated_at DESC);
CREATE INDEX ON canvases USING gin (search);

CREATE TABLE canvas_updates (
  id bigserial PRIMARY KEY,
  canvas_id uuid NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  update bytea NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON canvas_updates (canvas_id, id);

CREATE TABLE canvas_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canvas_id uuid NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  state bytea NOT NULL,
  title text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('auto','manual','restore')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON canvas_versions (canvas_id, created_at DESC);

-- Images in a canvas (uploaded with POST /files, then attached here so canvas viewers can load them).
CREATE TABLE canvas_files (
  canvas_id uuid NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  attachment_id uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY (canvas_id, attachment_id)
);

-- ---------------------------------------------------------------- lists
CREATE TABLE lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', title || ' ' || description)) STORED
);
CREATE INDEX ON lists (workspace_id, updated_at DESC);
CREATE INDEX ON lists USING gin (search);

CREATE TABLE list_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  "values" jsonb NOT NULL DEFAULT '{}'::jsonb,
  position double precision NOT NULL,
  search_text text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', search_text)) STORED
);
CREATE INDEX ON list_items (list_id, position);
CREATE INDEX ON list_items USING gin (search);

CREATE TABLE list_item_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES list_items(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON list_item_comments (item_id, created_at);

-- ---------------------------------------------------------------- sharing (standalone canvases and lists)
CREATE TABLE collab_access (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  object_type text NOT NULL CHECK (object_type IN ('canvas','list')),
  object_id uuid NOT NULL,
  principal_type text NOT NULL CHECK (principal_type IN ('user','channel','workspace')),
  principal_id uuid NOT NULL,
  level text NOT NULL CHECK (level IN ('view','edit')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (object_type, object_id, principal_type, principal_id)
);
CREATE INDEX ON collab_access (workspace_id, principal_type, principal_id);

-- ---------------------------------------------------------------- channel bookmarks
CREATE TABLE channel_bookmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('link','canvas','list','folder')),
  title text NOT NULL,
  url text,
  emoji text,
  ref_id uuid,
  parent_id uuid REFERENCES channel_bookmarks(id) ON DELETE CASCADE,
  position double precision NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON channel_bookmarks (channel_id, position);

ALTER TABLE channels ADD COLUMN bookmarks_policy text NOT NULL DEFAULT 'members' CHECK (bookmarks_policy IN ('members','managers'));
