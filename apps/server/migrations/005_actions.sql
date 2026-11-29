-- Actions: message intent tags + action items, read receipts, quiet hours by default.

-- One intent tag per message (FYI / Needs reply / Action needed).
CREATE TABLE message_intents (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('fyi','reply','action')),
  due_at timestamptz,
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON message_intents (workspace_id, channel_id);

-- Assignees (action) or people expected to reply (reply). done_at = ticked "Done" / replied.
CREATE TABLE message_intent_targets (
  message_id uuid NOT NULL REFERENCES message_intents(message_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  done_at timestamptz,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX ON message_intent_targets (workspace_id, user_id) WHERE done_at IS NULL;

-- Read receipts exist only for messages that request them (privacy: never for ordinary messages).
CREATE TABLE message_receipt_requests (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automatic boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE message_reads (
  message_id uuid NOT NULL REFERENCES message_receipt_requests(message_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);

-- Scheduled messages ("Deliver then") keep their tag, assignees and receipt request.
ALTER TABLE scheduled_messages ADD COLUMN meta jsonb;

-- ---------------------------------------------------------------- quiet hours by default
-- New members get weekdays 09:00–18:00 in their own time zone, unless the workspace turns
-- `defaultQuietHours` off. Without a known zone the schedule waits ('pending') until the
-- person's zone is set (the apps set it on first visit), so nobody gets a UTC guess.
-- 'applied' schedules follow later zone changes; editing the schedule makes it 'custom'.
-- Existing members are unaffected (NULL).
ALTER TABLE workspace_members
  ADD COLUMN default_quiet_hours text CHECK (default_quiet_hours IN ('pending','applied','custom')),
  ADD COLUMN quiet_hours_notice_seen boolean NOT NULL DEFAULT false;

CREATE FUNCTION huddle_valid_tz(tz text) RETURNS boolean AS $$
  SELECT tz IS NOT NULL AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = tz)
$$ LANGUAGE sql STABLE;

CREATE FUNCTION huddle_default_quiet_hours(tz text) RETURNS jsonb AS $$
  SELECT jsonb_build_object('days', '[1,2,3,4,5]'::jsonb, 'start', '09:00', 'end', '18:00', 'tz', tz)
$$ LANGUAGE sql IMMUTABLE;

CREATE FUNCTION workspace_members_default_quiet_hours() RETURNS trigger AS $$
DECLARE
  u record;
BEGIN
  IF NEW.dnd_schedule IS NOT NULL OR NEW.default_quiet_hours IS NOT NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.id = NEW.workspace_id AND COALESCE(w.settings->>'defaultQuietHours', 'true') <> 'false') THEN
    RETURN NEW;
  END IF;
  SELECT timezone, is_bot INTO u FROM users WHERE id = NEW.user_id;
  IF u.is_bot THEN RETURN NEW; END IF;
  IF huddle_valid_tz(u.timezone) THEN
    NEW.dnd_schedule := huddle_default_quiet_hours(u.timezone);
    NEW.default_quiet_hours := 'applied';
  ELSE
    NEW.default_quiet_hours := 'pending';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
-- BEFORE INSERT: on a re-join (INSERT … ON CONFLICT DO UPDATE) the existing row is kept as is.
CREATE TRIGGER workspace_members_default_quiet_hours BEFORE INSERT ON workspace_members
  FOR EACH ROW EXECUTE FUNCTION workspace_members_default_quiet_hours();

-- Changing the schedule yourself (other than its zone) makes it yours.
CREATE FUNCTION workspace_members_quiet_hours_custom() RETURNS trigger AS $$
BEGIN
  IF OLD.default_quiet_hours IN ('pending','applied')
     AND NEW.default_quiet_hours IS NOT DISTINCT FROM OLD.default_quiet_hours
     AND (NEW.dnd_schedule - 'tz') IS DISTINCT FROM (OLD.dnd_schedule - 'tz') THEN
    NEW.default_quiet_hours := 'custom';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER workspace_members_quiet_hours_custom BEFORE UPDATE OF dnd_schedule ON workspace_members
  FOR EACH ROW EXECUTE FUNCTION workspace_members_quiet_hours_custom();

-- When a person's zone becomes known (or changes), apply / move their default schedule.
CREATE FUNCTION users_quiet_hours_zone() RETURNS trigger AS $$
BEGIN
  IF NOT huddle_valid_tz(NEW.timezone) THEN RETURN NEW; END IF;
  UPDATE workspace_members wm SET dnd_schedule = huddle_default_quiet_hours(NEW.timezone), default_quiet_hours = 'applied'
  FROM workspaces w
  WHERE wm.user_id = NEW.id AND w.id = wm.workspace_id AND wm.deactivated_at IS NULL
    AND wm.default_quiet_hours = 'pending' AND wm.dnd_schedule IS NULL
    AND COALESCE(w.settings->>'defaultQuietHours', 'true') <> 'false';
  UPDATE workspace_members SET dnd_schedule = jsonb_set(dnd_schedule, '{tz}', to_jsonb(NEW.timezone))
  WHERE user_id = NEW.id AND default_quiet_hours = 'applied' AND dnd_schedule IS NOT NULL;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER users_quiet_hours_zone AFTER UPDATE OF timezone ON users
  FOR EACH ROW WHEN (NEW.timezone IS DISTINCT FROM OLD.timezone) EXECUTE FUNCTION users_quiet_hours_zone();
