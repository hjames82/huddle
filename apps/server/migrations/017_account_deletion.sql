-- Self-service account deletion (You → Account & security → Delete account; see lib/accountDeletion.ts).

-- Accounts without a password or two-factor authentication (Google, Apple, SSO or email-code sign-in)
-- confirm the deletion with a short code sent to their email address. One live code per account.
CREATE TABLE IF NOT EXISTS account_deletion_codes (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Set when an account was deleted by its owner but its row had to stay because content it wrote is
-- under a legal hold: the identity is anonymised ("Deleted user"), sign-in is impossible, and the
-- held content keeps pointing at the same (now anonymous) id.
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_deleted_at timestamptz;
