-- giphy: GIF messages and enhanced member profiles (banner, about, working hours, start date,
-- manager, links, expertise) plus admin-defined custom profile fields.

-- A GIF picked from GIPHY: { id, title, url, stillUrl, width, height } (validated on the server).
ALTER TABLE messages ADD COLUMN IF NOT EXISTS gif jsonb;
-- Per-person preference: play GIFs automatically.
ALTER TABLE users ADD COLUMN IF NOT EXISTS gif_autoplay boolean NOT NULL DEFAULT true;

CREATE TABLE member_profiles (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  banner_color text,
  banner_key text,
  banner_version bigint NOT NULL DEFAULT 0,
  about text NOT NULL DEFAULT '',
  working_hours jsonb,
  start_date date,
  manager_id uuid REFERENCES users(id) ON DELETE SET NULL,
  links jsonb NOT NULL DEFAULT '[]'::jsonb,
  expertise text[] NOT NULL DEFAULT '{}',
  completeness_dismissed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX ON member_profiles (workspace_id, manager_id);

CREATE TABLE profile_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('text','long_text','date','link','select')),
  options text[] NOT NULL DEFAULT '{}',
  visibility text NOT NULL DEFAULT 'everyone' CHECK (visibility IN ('everyone','admins')),
  required boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON profile_fields (workspace_id, position);

CREATE TABLE profile_field_values (
  field_id uuid NOT NULL REFERENCES profile_fields(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  value text NOT NULL,
  PRIMARY KEY (field_id, user_id)
);
CREATE INDEX ON profile_field_values (workspace_id, user_id);
