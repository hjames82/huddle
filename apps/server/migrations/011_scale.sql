-- scale: storage quotas (usage tracked incrementally), file text extraction for search,
-- trigram search indexes, legal holds (immutable copies of held content).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------- storage usage + quota

-- Bytes of workspace files (attachments + custom emoji), kept up to date by the triggers below.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS storage_bytes bigint NOT NULL DEFAULT 0;
-- Per-workspace quota set in the platform console (NULL = the platform default; 0 = unlimited).
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS storage_quota_mb integer CHECK (storage_quota_mb IS NULL OR storage_quota_mb >= 0);

UPDATE workspaces w SET storage_bytes =
  COALESCE((SELECT sum(size) FROM attachments a WHERE a.workspace_id = w.id), 0)
  + COALESCE((SELECT sum(size) FROM custom_emoji e WHERE e.workspace_id = w.id), 0);

-- Statement-level so bulk deletes (retention, channel deletion) cost one UPDATE per workspace.
CREATE OR REPLACE FUNCTION scale_storage_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE workspaces w SET storage_bytes = w.storage_bytes + d.s
  FROM (SELECT workspace_id, sum(size)::bigint AS s FROM new_rows GROUP BY workspace_id) d WHERE w.id = d.workspace_id;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION scale_storage_removed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A workspace being deleted is already gone here, so this updates nothing for it.
  UPDATE workspaces w SET storage_bytes = GREATEST(0, w.storage_bytes - d.s)
  FROM (SELECT workspace_id, sum(size)::bigint AS s FROM old_rows GROUP BY workspace_id) d WHERE w.id = d.workspace_id;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS attachments_storage_added ON attachments;
CREATE TRIGGER attachments_storage_added AFTER INSERT ON attachments REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION scale_storage_added();
DROP TRIGGER IF EXISTS attachments_storage_removed ON attachments;
CREATE TRIGGER attachments_storage_removed AFTER DELETE ON attachments REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION scale_storage_removed();
DROP TRIGGER IF EXISTS custom_emoji_storage_added ON custom_emoji;
CREATE TRIGGER custom_emoji_storage_added AFTER INSERT ON custom_emoji REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION scale_storage_added();
DROP TRIGGER IF EXISTS custom_emoji_storage_removed ON custom_emoji;
CREATE TRIGGER custom_emoji_storage_removed AFTER DELETE ON custom_emoji REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION scale_storage_removed();

-- ---------------------------------------------------------------- search

CREATE INDEX IF NOT EXISTS messages_body_trgm ON messages USING gin (body gin_trgm_ops);
CREATE INDEX IF NOT EXISTS attachments_filename_trgm ON attachments USING gin (filename gin_trgm_ops);
CREATE INDEX IF NOT EXISTS attachments_workspace_created ON attachments (workspace_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_log_workspace_created_id ON audit_log (workspace_id, created_at DESC, id DESC);

-- Text pulled out of PDF / DOCX / TXT / MD attachments by a background job (lib/scale/extract.ts).
CREATE TABLE IF NOT EXISTS attachment_texts (
  attachment_id uuid PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed', 'skipped')),
  content text NOT NULL DEFAULT '',
  error text,
  attempts integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX IF NOT EXISTS attachment_texts_pending ON attachment_texts (updated_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS attachment_texts_search ON attachment_texts USING gin (search);
CREATE INDEX IF NOT EXISTS attachment_texts_trgm ON attachment_texts USING gin (content gin_trgm_ops);

-- Queue every new attachment whose type we can read (however it was created: upload, import, email).
CREATE OR REPLACE FUNCTION scale_queue_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.mime_type IN ('application/pdf', 'text/plain', 'text/markdown', 'text/x-markdown',
                       'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
     OR lower(NEW.filename) ~ '\.(pdf|docx|txt|md|markdown)$' THEN
    INSERT INTO attachment_texts (attachment_id, workspace_id) VALUES (NEW.id, NEW.workspace_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS attachments_queue_text ON attachments;
CREATE TRIGGER attachments_queue_text AFTER INSERT ON attachments FOR EACH ROW EXECUTE FUNCTION scale_queue_text();

-- Existing files are extracted too (the job works through them in the background).
INSERT INTO attachment_texts (attachment_id, workspace_id)
SELECT a.id, a.workspace_id FROM attachments a
WHERE a.mime_type IN ('application/pdf', 'text/plain', 'text/markdown', 'text/x-markdown',
                      'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
   OR lower(a.filename) ~ '\.(pdf|docx|txt|md|markdown)$'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- legal holds

CREATE TABLE IF NOT EXISTS legal_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  user_ids uuid[] NOT NULL DEFAULT '{}',
  channel_ids uuid[] NOT NULL DEFAULT '{}',
  -- Only content created in this window is held (NULL = open-ended).
  starts_at timestamptz,
  ends_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  released_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS legal_holds_active ON legal_holds (workspace_id) WHERE released_at IS NULL;

-- Immutable copies of held messages as they were before an edit or deletion.
CREATE TABLE IF NOT EXISTS legal_hold_items (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  channel_id uuid,
  user_id uuid,
  parent_id uuid,
  event text NOT NULL CHECK (event IN ('edited', 'deleted', 'file_deleted', 'user_removed')),
  body text NOT NULL,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  message_created_at timestamptz NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS legal_hold_items_ws ON legal_hold_items (workspace_id, message_id);

-- File bytes kept for held content: storage GC skips these keys.
CREATE TABLE IF NOT EXISTS legal_hold_files (
  storage_key text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  item_id bigint REFERENCES legal_hold_items(id) ON DELETE CASCADE,
  attachment_id uuid,
  filename text NOT NULL DEFAULT '',
  mime_type text NOT NULL DEFAULT 'application/octet-stream',
  size bigint NOT NULL DEFAULT 0,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION huddle_held(wid uuid, cid uuid, uid uuid, at timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM legal_holds h
    WHERE h.workspace_id = wid AND h.released_at IS NULL
      AND ((uid IS NOT NULL AND uid = ANY (h.user_ids)) OR (cid IS NOT NULL AND cid = ANY (h.channel_ids)))
      AND (h.starts_at IS NULL OR at >= h.starts_at)
      AND (h.ends_at IS NULL OR at <= h.ends_at))
$$;

-- Copies are never changed; they're only removed when no active hold covers them any more
-- (release sets huddle.hold_release) or with their workspace.
CREATE OR REPLACE FUNCTION scale_hold_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'legal hold copies are immutable' USING ERRCODE = 'P0001';
  END IF;
  IF current_setting('huddle.hold_release', true) = 'on' OR NOT EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'legal hold copies can only be removed by releasing the hold' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS legal_hold_items_guard ON legal_hold_items;
CREATE TRIGGER legal_hold_items_guard BEFORE UPDATE OR DELETE ON legal_hold_items FOR EACH ROW EXECUTE FUNCTION scale_hold_items_guard();
DROP TRIGGER IF EXISTS legal_hold_files_guard ON legal_hold_files;
CREATE TRIGGER legal_hold_files_guard BEFORE UPDATE OR DELETE ON legal_hold_files FOR EACH ROW EXECUTE FUNCTION scale_hold_items_guard();

-- Released file copies go back to storage GC (which removes them only if nothing references them).
CREATE OR REPLACE FUNCTION scale_hold_file_released() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO storage_gc (storage_key, reason) VALUES (OLD.storage_key, 'legal_hold');
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS legal_hold_files_released ON legal_hold_files;
CREATE TRIGGER legal_hold_files_released AFTER DELETE ON legal_hold_files FOR EACH ROW EXECUTE FUNCTION scale_hold_file_released();

-- Before a held message is edited, turned into a placeholder, loses its author, or is deleted
-- (by a person, retention, or a channel / user deletion): keep a copy of what it was.
CREATE OR REPLACE FUNCTION scale_hold_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ev text; item bigint; files jsonb := '[]'::jsonb;
BEGIN
  IF OLD.deleted_at IS NOT NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR NEW.deleted_at IS NOT NULL THEN
    ev := 'deleted';
  ELSIF NEW.body IS DISTINCT FROM OLD.body THEN
    ev := 'edited';
  ELSIF OLD.user_id IS NOT NULL AND NEW.user_id IS NULL THEN
    ev := 'user_removed';
  ELSE
    RETURN NEW;
  END IF;
  IF huddle_held(OLD.workspace_id, OLD.channel_id, OLD.user_id, OLD.created_at) THEN
    IF ev = 'deleted' THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'filename', a.filename, 'mimeType', a.mime_type, 'size', a.size)), '[]'::jsonb)
        INTO files FROM attachments a WHERE a.message_id = OLD.id;
    END IF;
    INSERT INTO legal_hold_items (workspace_id, message_id, channel_id, user_id, parent_id, event, body, attachments, message_created_at)
    VALUES (OLD.workspace_id, OLD.id, OLD.channel_id, OLD.user_id, OLD.parent_id, ev, OLD.body, files, OLD.created_at)
    RETURNING id INTO item;
    IF ev = 'deleted' THEN
      INSERT INTO legal_hold_files (storage_key, workspace_id, item_id, attachment_id, filename, mime_type, size)
      SELECT a.storage_key, a.workspace_id, item, a.id, a.filename, a.mime_type, a.size FROM attachments a WHERE a.message_id = OLD.id
      ON CONFLICT (storage_key) DO NOTHING;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS messages_hold_capture_update ON messages;
CREATE TRIGGER messages_hold_capture_update BEFORE UPDATE OF body, deleted_at, user_id ON messages FOR EACH ROW
  WHEN (OLD.body IS DISTINCT FROM NEW.body OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR OLD.user_id IS DISTINCT FROM NEW.user_id)
  EXECUTE FUNCTION scale_hold_capture();
DROP TRIGGER IF EXISTS messages_hold_capture_delete ON messages;
CREATE TRIGGER messages_hold_capture_delete BEFORE DELETE ON messages FOR EACH ROW EXECUTE FUNCTION scale_hold_capture();

-- A file removed from a held message that stays (the message's own deletion is captured above).
CREATE OR REPLACE FUNCTION scale_hold_capture_file() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m record; item bigint;
BEGIN
  IF OLD.message_id IS NULL OR EXISTS (SELECT 1 FROM legal_hold_files WHERE storage_key = OLD.storage_key) THEN RETURN OLD; END IF;
  SELECT * INTO m FROM messages WHERE id = OLD.message_id;
  IF NOT FOUND OR m.deleted_at IS NOT NULL THEN RETURN OLD; END IF;
  IF huddle_held(m.workspace_id, m.channel_id, m.user_id, m.created_at) THEN
    INSERT INTO legal_hold_items (workspace_id, message_id, channel_id, user_id, parent_id, event, body, attachments, message_created_at)
    VALUES (m.workspace_id, m.id, m.channel_id, m.user_id, m.parent_id, 'file_deleted', m.body,
            jsonb_build_array(jsonb_build_object('id', OLD.id, 'filename', OLD.filename, 'mimeType', OLD.mime_type, 'size', OLD.size)), m.created_at)
    RETURNING id INTO item;
    INSERT INTO legal_hold_files (storage_key, workspace_id, item_id, attachment_id, filename, mime_type, size)
    VALUES (OLD.storage_key, OLD.workspace_id, item, OLD.id, OLD.filename, OLD.mime_type, OLD.size) ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS attachments_hold_capture ON attachments;
CREATE TRIGGER attachments_hold_capture BEFORE DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION scale_hold_capture_file();
