-- Redesign foundations: channel icons and per-user appearance preferences.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS icon_emoji text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS icon_color text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_prefs jsonb NOT NULL DEFAULT '{}'::jsonb;
