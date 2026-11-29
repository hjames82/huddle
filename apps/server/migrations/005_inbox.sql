-- Today inbox: per-person triage state for inbox items (Done / Snooze).
-- Items themselves are computed live by providers (unread DMs, mentions, threads, reminders…);
-- only what the person did with them is stored, keyed by the item's stable key `kind:refId`.

CREATE TABLE inbox_state (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  kind text NOT NULL,
  -- Done: hidden until the item has newer activity than `done_activity_at`.
  done_at timestamptz,
  done_activity_at timestamptz,
  -- What Done changed (e.g. where the read line was), so Undo can put it back.
  undo_data jsonb,
  -- Snoozed: hidden until this time, then it comes back (returned_at marks that moment).
  snoozed_until timestamptz,
  returned_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id, item_key)
);
CREATE INDEX ON inbox_state (snoozed_until) WHERE snoozed_until IS NOT NULL;
CREATE INDEX ON inbox_state (updated_at);
