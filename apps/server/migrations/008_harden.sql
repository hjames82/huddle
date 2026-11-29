-- harden: security & correctness fixes (see docs/slack-parity.md, P0 backlog).

-- P0-6: "sign out everywhere" by a workspace admin only ends access to that workspace.
-- Sessions created at or before this time can't use the workspace (HTTP or realtime).
ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS sessions_valid_after timestamptz;

-- P0-9: deleting a message that has replies leaves a placeholder and keeps the thread.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- P0-9: deleting an account keeps its messages, shown as "Deleted user".
ALTER TABLE messages ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_user_id_fkey;
ALTER TABLE messages ADD CONSTRAINT messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

-- P0-8: file bytes are deleted from storage whenever the row that owns them goes away
-- (retention, message/channel/workspace/user deletion, attachment removal, unattached-upload sweep).
-- Triggers fill this outbox inside the deleting transaction; a job drains it (lib/harden/storage.ts).
CREATE TABLE IF NOT EXISTS storage_gc (
  id bigserial PRIMARY KEY,
  storage_key text NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION harden_gc_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO storage_gc (storage_key, reason) VALUES (OLD.storage_key, 'attachment');
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS harden_gc_attachment ON attachments;
CREATE TRIGGER harden_gc_attachment AFTER DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION harden_gc_attachment();

CREATE OR REPLACE FUNCTION harden_gc_custom_emoji() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO storage_gc (storage_key, reason) VALUES (OLD.storage_key, 'emoji');
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS harden_gc_custom_emoji ON custom_emoji;
CREATE TRIGGER harden_gc_custom_emoji AFTER DELETE ON custom_emoji FOR EACH ROW EXECUTE FUNCTION harden_gc_custom_emoji();

CREATE OR REPLACE FUNCTION harden_gc_avatar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.avatar_key IS NOT NULL THEN INSERT INTO storage_gc (storage_key, reason) VALUES (OLD.avatar_key, 'avatar'); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS harden_gc_avatar ON users;
CREATE TRIGGER harden_gc_avatar AFTER DELETE ON users FOR EACH ROW EXECUTE FUNCTION harden_gc_avatar();

CREATE OR REPLACE FUNCTION harden_gc_banner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.banner_key IS NOT NULL THEN INSERT INTO storage_gc (storage_key, reason) VALUES (OLD.banner_key, 'banner'); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS harden_gc_banner ON member_profiles;
CREATE TRIGGER harden_gc_banner AFTER DELETE ON member_profiles FOR EACH ROW EXECUTE FUNCTION harden_gc_banner();

-- Unattached uploads are swept after 24 hours.
CREATE INDEX IF NOT EXISTS attachments_unattached_idx ON attachments (created_at) WHERE message_id IS NULL;
CREATE INDEX IF NOT EXISTS attachments_storage_key_idx ON attachments (storage_key);

-- P0-7: bots are created here, never by claiming an existing account. Bots can't hold sessions or passwords.
UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE is_bot);
UPDATE users SET password_hash = NULL WHERE is_bot;
INSERT INTO users (email, password_hash, display_name, is_bot, email_verified_at)
VALUES ('huddlebot@bots.huddle.invalid', NULL, 'Huddlebot', true, now())
ON CONFLICT (email) DO NOTHING;
