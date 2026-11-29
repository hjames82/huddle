-- Accounts & security: revocable sessions, email verification, password reset,
-- Google sign-in and two-factor authentication.

-- Accounts created with Google have no password until they set one.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users
  ADD COLUMN email_verified_at timestamptz,
  ADD COLUMN google_sub text UNIQUE,
  -- TOTP secrets are encrypted at rest (AES-256-GCM, key derived from JWT_SECRET).
  ADD COLUMN totp_secret text,
  ADD COLUMN totp_pending_secret text,
  ADD COLUMN totp_enabled_at timestamptz,
  -- Last accepted TOTP time step, so a code can't be replayed.
  ADD COLUMN totp_last_step bigint NOT NULL DEFAULT 0;

-- One row per signed-in device. Tokens carry the session id; every request checks it.
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('password','google')),
  label text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '',
  ip text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX ON sessions (user_id) WHERE revoked_at IS NULL;

-- Single-use emailed links (password reset, email verification). Only a SHA-256 of the token is stored.
CREATE TABLE email_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('password_reset','verify_email')),
  token_hash text NOT NULL UNIQUE,
  -- The address the link was sent to (for verification: the address being confirmed).
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON email_tokens (user_id, kind);

-- 2FA recovery codes (hashed, single use).
CREATE TABLE recovery_codes (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  PRIMARY KEY (user_id, code_hash)
);

-- In-flight OAuth sign-ins (state + PKCE verifier), kept for 10 minutes.
CREATE TABLE oauth_states (
  state_hash text PRIMARY KEY,
  provider text NOT NULL,
  code_verifier text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('web','mobile')),
  redirect text NOT NULL,
  next text,
  expires_at timestamptz NOT NULL
);

-- One-time codes handed back to the app after an OAuth callback, traded for a session.
CREATE TABLE login_codes (
  code_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('password','google')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
