-- sso: enterprise single sign-on (SAML 2.0 / OpenID Connect) per workspace, verified email
-- domains, the SSO enforcement policy, and SCIM 2.0 provisioning.

-- Sessions and OAuth hand-off codes can come from a workspace's identity provider.
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_method_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_method_check CHECK (method IN ('password','google','apple','email_link','sso'));
ALTER TABLE login_codes DROP CONSTRAINT IF EXISTS login_codes_method_check;
ALTER TABLE login_codes ADD CONSTRAINT login_codes_method_check CHECK (method IN ('password','google','apple','email_link','sso'));

-- Which workspace's identity provider created an SSO session, and whether that provider is
-- trusted to have done multi-factor authentication (so Huddle's own 2FA is skipped).
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sso_workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sso_mfa boolean NOT NULL DEFAULT false;
ALTER TABLE login_codes ADD COLUMN IF NOT EXISTS sso_workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE;
ALTER TABLE login_codes ADD COLUMN IF NOT EXISTS sso_mfa boolean NOT NULL DEFAULT false;

-- Servers whose platform admin narrowed the sign-in methods get SSO too (it is still per
-- workspace and does nothing until a workspace owner sets it up); they can turn it off.
UPDATE platform_settings
   SET value = jsonb_set(value, '{signInMethods}', (value->'signInMethods') || '"sso"'::jsonb)
 WHERE key = 'policies' AND jsonb_typeof(value->'signInMethods') = 'array' AND NOT (value->'signInMethods' ? 'sso');

-- One row per workspace that has touched SSO settings (no row = optional, nothing set up).
CREATE TABLE IF NOT EXISTS sso_settings (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enforcement text NOT NULL DEFAULT 'optional' CHECK (enforcement IN ('optional','members','everyone')),
  jit_enabled boolean NOT NULL DEFAULT false,
  jit_role text NOT NULL DEFAULT 'member' CHECK (jit_role IN ('member')),
  trust_idp_mfa boolean NOT NULL DEFAULT false,
  -- SCIM last-sync status (shown in Admin).
  scim_last_request_at timestamptz,
  scim_last_operation text,
  scim_last_error text,
  scim_last_error_at timestamptz,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sso_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  protocol text NOT NULL CHECK (protocol IN ('saml','oidc')),
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  attribute_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- SAML: the identity provider. Certificates are base64 DER (no PEM armour).
  idp_entity_id text NOT NULL DEFAULT '',
  idp_sso_url text NOT NULL DEFAULT '',
  idp_binding text NOT NULL DEFAULT 'redirect' CHECK (idp_binding IN ('redirect','post')),
  idp_certs text[] NOT NULL DEFAULT '{}',
  idp_initiated boolean NOT NULL DEFAULT false,
  -- OIDC: the client secret is in workspace_secrets ("sso.oidc.<id>.clientSecret").
  issuer text NOT NULL DEFAULT '',
  client_id text NOT NULL DEFAULT '',
  scopes text NOT NULL DEFAULT 'openid email profile',
  discovery jsonb,
  discovered_at timestamptz,
  last_login_at timestamptz,
  last_test_ok boolean,
  last_test_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sso_connections_ws_idx ON sso_connections (workspace_id);

-- Email domains a workspace claims. Proven with a DNS TXT record; a verified domain belongs to
-- one workspace on the whole server, and only verified domains can sign in through SSO.
CREATE TABLE IF NOT EXISTS sso_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain text NOT NULL,
  token text NOT NULL,
  verified_at timestamptz,
  last_checked_at timestamptz,
  last_check_error text,
  connection_id uuid REFERENCES sso_connections(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, domain)
);
CREATE UNIQUE INDEX IF NOT EXISTS sso_domains_verified_uniq ON sso_domains (domain) WHERE verified_at IS NOT NULL;

-- In-flight SSO sign-ins and test sign-ins (RelayState / OAuth state, hashed).
CREATE TABLE IF NOT EXISTS sso_flows (
  state_hash text PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('signin','test')),
  platform text NOT NULL DEFAULT 'web' CHECK (platform IN ('web','mobile')),
  redirect text NOT NULL,
  next text,
  request_id text,
  code_verifier text,
  nonce text,
  tested_by uuid REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sso_flows_expires_idx ON sso_flows (expires_at);

-- SAML request IDs (InResponseTo) and seen assertion IDs (replay protection), per connection.
CREATE TABLE IF NOT EXISTS sso_saml_cache (
  connection_id uuid NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  key text NOT NULL,
  value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (connection_id, key)
);
CREATE INDEX IF NOT EXISTS sso_saml_cache_expires_idx ON sso_saml_cache (expires_at);

-- Who an identity provider's subject (NameID / sub) is.
CREATE TABLE IF NOT EXISTS sso_identities (
  connection_id uuid NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id, subject)
);
CREATE INDEX IF NOT EXISTS sso_identities_user_idx ON sso_identities (user_id);

-- What a test sign-in received (only the owner who ran it sees it; kept a day).
CREATE TABLE IF NOT EXISTS sso_test_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE CASCADE,
  ok boolean NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- SCIM bearer tokens (SHA-256 only).
CREATE TABLE IF NOT EXISTS scim_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  prefix text NOT NULL,
  label text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS scim_tokens_ws_idx ON scim_tokens (workspace_id);

-- People and groups the identity provider manages through SCIM.
CREATE TABLE IF NOT EXISTS scim_users (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  external_id text,
  user_name text NOT NULL,
  given_name text NOT NULL DEFAULT '',
  family_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS scim_groups (
  group_id uuid PRIMARY KEY REFERENCES user_groups(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  external_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
