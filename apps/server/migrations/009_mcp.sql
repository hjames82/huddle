-- MCP: Huddle as an MCP server (OAuth 2.1 + PKCE for MCP clients, dynamic client registration)
-- and MCP inside Huddle (admin-registered remote MCP servers for the "Ask Huddle AI" assistant).

-- OAuth clients registered with RFC 7591 dynamic client registration (public clients, PKCE only).
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL UNIQUE,
  name text NOT NULL,
  redirect_uris text[] NOT NULL,
  client_uri text,
  software_id text,
  software_version text,
  created_ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

-- One person's consent for one client in one workspace ("Connected apps"). Tokens issued for it
-- are api_tokens rows (kind 'user', audience 'mcp') pointing back here; revoking the grant
-- revokes them. The refresh token rotates on every use; a replayed old one revokes the grant.
CREATE TABLE IF NOT EXISTS mcp_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scopes text[] NOT NULL,
  refresh_hash text UNIQUE,
  prev_refresh_hash text,
  refresh_expires_at timestamptz,
  activated_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_grants_user_idx ON mcp_grants (user_id, workspace_id);
CREATE INDEX IF NOT EXISTS mcp_grants_prev_refresh_idx ON mcp_grants (prev_refresh_hash);

-- Authorization codes: hashed, single use, 10 minutes, bound to client + redirect URI + PKCE challenge.
CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash text PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  grant_id uuid NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  resource text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Which tokens came from an MCP grant, and where they may be used ('api' = /api/v1 and /mcp,
-- 'mcp' = only /mcp: OAuth tokens issued to MCP clients are audience-bound to the MCP endpoint).
ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS mcp_grant_id uuid REFERENCES mcp_grants(id) ON DELETE CASCADE;
ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'api';
CREATE INDEX IF NOT EXISTS api_tokens_mcp_grant_idx ON api_tokens (mcp_grant_id);

-- Remote MCP servers an admin connected for the assistant (Admin → AI → Connected tools).
-- The optional bearer token lives in workspace_secrets ('mcp.server:<id>.token'), never here.
CREATE TABLE IF NOT EXISTS ai_mcp_servers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  url text NOT NULL,
  description text NOT NULL DEFAULT '',
  -- NULL = every tool the server offers; otherwise only these tool names.
  allowed_tools text[],
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

-- "Ask Huddle AI" questions and answers. Private to the person who asked.
CREATE TABLE IF NOT EXISTS ai_ask_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id uuid REFERENCES channels(id) ON DELETE SET NULL,
  parent_id uuid,
  question text NOT NULL,
  answer text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'error', 'refused')),
  error text,
  tools_used text[] NOT NULL DEFAULT '{}',
  incomplete boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_ask_runs_user_idx ON ai_ask_runs (workspace_id, user_id, created_at DESC);
