-- wave5 integration: collab (polls, canvases, lists) × harden (P0-8 storage GC, P0-9 deleted users).
-- Runs after every 008_* migration (008_collab sorts before 008_harden, whose storage_gc this uses).

-- P0-9: a deleted account's poll votes keep counting (shown as "Deleted user"), like its messages.
-- poll_votes.user_id therefore no longer cascades from users; rows still go with their poll/workspace.
ALTER TABLE poll_votes DROP CONSTRAINT IF EXISTS poll_votes_user_id_fkey;

-- P0-8: canvas images are attachments with no message (uploaded with POST /files, then linked in
-- canvas_files). When the last canvas link goes — canvas, channel or workspace deleted, or the link
-- removed — the attachment row goes too, and harden's attachments trigger queues its bytes in storage_gc.
CREATE OR REPLACE FUNCTION collab_gc_canvas_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM attachments a
   WHERE a.id = OLD.attachment_id AND a.message_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM canvas_files f WHERE f.attachment_id = OLD.attachment_id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS collab_gc_canvas_file ON canvas_files;
CREATE TRIGGER collab_gc_canvas_file AFTER DELETE ON canvas_files FOR EACH ROW EXECUTE FUNCTION collab_gc_canvas_file();
CREATE INDEX IF NOT EXISTS canvas_files_attachment_idx ON canvas_files (attachment_id);
