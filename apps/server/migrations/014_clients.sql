-- clients: client guests and client channels.
--
-- A client is a guest (role 'guest') with is_client = true and an optional company label.
-- Clients may only be in client channels (channels.client_channel) and DMs with staff.
-- Inside any conversation a client only sees content by staff (non-guests), by themselves,
-- and - when the workspace setting clientsSeeSameCompany is on (default) - by clients of the
-- same company. The rule lives in ONE place: huddle_client_sees() below. Every server surface
-- (message lists, search, unreads, Today, notifications, exports, realtime fan-out, people,
-- presence, reactions, polls, receipts) calls it directly or through huddle_client_hidden().

ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS is_client boolean NOT NULL DEFAULT false;
ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS client_company text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS workspace_members_guests ON workspace_members (workspace_id) WHERE role = 'guest';

ALTER TABLE invites ADD COLUMN IF NOT EXISTS is_client boolean NOT NULL DEFAULT false;
ALTER TABLE invites ADD COLUMN IF NOT EXISTS client_company text NOT NULL DEFAULT '';

ALTER TABLE channels ADD COLUMN IF NOT EXISTS client_channel boolean NOT NULL DEFAULT false;

-- Can `viewer` see content (messages, reactions, files, votes, presence, profile...) of `author`
-- in workspace `ws`? Staff see everyone and everyone sees staff. Between two guests where either
-- one is a client, only clients of the same company see each other (and only while the workspace
-- setting clientsSeeSameCompany is on). Symmetric: viewer/author can be swapped.
CREATE OR REPLACE FUNCTION huddle_client_sees(ws uuid, viewer uuid, author uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN author IS NULL OR viewer IS NULL OR author = viewer THEN true ELSE NOT EXISTS (
    SELECT 1 FROM workspace_members v
    JOIN workspace_members a ON a.workspace_id = v.workspace_id AND a.user_id = author
    JOIN workspaces w ON w.id = v.workspace_id
    WHERE v.workspace_id = ws AND v.user_id = viewer
      AND v.role = 'guest' AND a.role = 'guest' AND (v.is_client OR a.is_client)
      AND NOT (v.is_client AND a.is_client AND v.client_company <> ''
               AND lower(v.client_company) = lower(a.client_company)
               AND COALESCE((w.settings->>'clientsSeeSameCompany')::boolean, true))
  ) END
$$;

-- Everyone `viewer` may not see (empty for staff: the guard makes that one index lookup).
-- Use as `(m.user_id IS NULL OR m.user_id <> ALL((SELECT huddle_client_hidden(ws, viewer))::uuid[]))`
-- so it is evaluated once per query.
CREATE OR REPLACE FUNCTION huddle_client_hidden(ws uuid, viewer uuid) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(a.user_id), '{}'::uuid[]) FROM workspace_members a
  WHERE a.workspace_id = ws AND a.role = 'guest' AND a.user_id <> viewer
    AND EXISTS (SELECT 1 FROM workspace_members v WHERE v.workspace_id = ws AND v.user_id = viewer AND v.role = 'guest')
    AND NOT huddle_client_sees(ws, viewer, a.user_id)
$$;

-- Content a bot posts for someone (a workflow form response, a run a guest started) is only as
-- visible as that person: clients who may not see them don't see it either.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS on_behalf_of uuid REFERENCES users(id) ON DELETE SET NULL;
