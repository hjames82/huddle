-- signin: Sign in with Apple, passwordless email sign-in (magic link + 6-digit code),
-- linking/unlinking sign-in methods, and the new session methods.

-- Apple account id ("sub") and the address Apple shared (may be a private relay address).
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_sub text UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_email text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_private_email boolean NOT NULL DEFAULT false;

-- Sessions and OAuth hand-off codes can now come from Apple and email links too.
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_method_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_method_check CHECK (method IN ('password','google','apple','email_link'));
ALTER TABLE login_codes DROP CONSTRAINT IF EXISTS login_codes_method_check;
ALTER TABLE login_codes ADD CONSTRAINT login_codes_method_check CHECK (method IN ('password','google','apple','email_link'));

-- In-flight OAuth sign-ins: the OpenID nonce, an invite token (invite-only servers), and the
-- signed-in account when the flow links a provider instead of signing in.
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS nonce text;
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS invite_token text;
ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS link_user_id uuid REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE oauth_states DROP CONSTRAINT IF EXISTS oauth_states_platform_check;
ALTER TABLE oauth_states ADD CONSTRAINT oauth_states_platform_check CHECK (platform IN ('web','mobile','native'));

-- Passwordless email sign-in. Keyed by address (the account may not exist yet), so the
-- request answers the same whether or not it does. Only hashes are stored: SHA-256 of the
-- link token, HMAC of the 6-digit code. A new request invalidates older ones for the address.
CREATE TABLE IF NOT EXISTS email_signin_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  code_hash text NOT NULL,
  -- Wrong code guesses; the code stops working after a few.
  attempts int NOT NULL DEFAULT 0,
  invite_token text,
  next text,
  ip text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_signin_tokens_email_idx ON email_signin_tokens (email, created_at DESC);

-- Backward compatibility for the workspace policy: settings are stored whole, so most
-- workspaces carry the old default ["password","google"] without an admin ever choosing it.
-- Those (the full old set) now allow every method. A workspace that was explicitly narrowed
-- (["password"] or ["google"]) keeps exactly what its admin chose.
UPDATE workspaces
SET settings = jsonb_set(settings, '{allowedSignInMethods}', '["password","email_link","google","apple"]'::jsonb)
WHERE settings ? 'allowedSignInMethods'
  AND settings->'allowedSignInMethods' @> '["password","google"]'::jsonb
  AND jsonb_array_length(settings->'allowedSignInMethods') = 2;
