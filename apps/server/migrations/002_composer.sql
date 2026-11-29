-- Composer features: custom workspace emoji and link previews (unfurls).

CREATE TABLE custom_emoji (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name ~ '^[a-z0-9_-]{1,30}$'),
  mime_type text NOT NULL,
  size integer NOT NULL,
  storage_key text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

-- One row per (message, url). Dismissed rows are kept so an edit doesn't bring the preview back.
CREATE TABLE link_previews (
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  image_url text,
  site_name text NOT NULL DEFAULT '',
  dismissed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, url)
);
CREATE INDEX ON link_previews (workspace_id, url, created_at DESC);
