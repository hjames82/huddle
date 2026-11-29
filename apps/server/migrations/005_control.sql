-- control: requests & approvals, guest expiry, per-channel retention.

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('channel','invite')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','cancelled')),
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  details jsonb NOT NULL,
  reason text NOT NULL DEFAULT '',
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  decision_note text NOT NULL DEFAULT '',
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE INDEX approval_requests_ws_idx ON approval_requests (workspace_id, status, created_at DESC);
CREATE INDEX approval_requests_requester_idx ON approval_requests (workspace_id, requester_id);

-- Guest expiry. guest_expired_at is set when the expiry job deactivated the guest, so an admin
-- extending their access can reactivate them (but not people deactivated by hand).
ALTER TABLE invites ADD COLUMN guest_expires_at timestamptz;
ALTER TABLE workspace_members
  ADD COLUMN guest_expires_at timestamptz,
  ADD COLUMN guest_expiry_warned_at timestamptz,
  ADD COLUMN guest_expired_at timestamptz,
  ADD COLUMN invited_by uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX workspace_members_guest_expiry_idx ON workspace_members (guest_expires_at)
  WHERE guest_expires_at IS NOT NULL AND deactivated_at IS NULL;

-- Per-channel retention override: NULL = follow the workspace, 0 = keep forever, N = days.
ALTER TABLE channels ADD COLUMN retention_days integer CHECK (retention_days IS NULL OR retention_days >= 0);
