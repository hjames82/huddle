-- wave7 integration: chan's edit history (message_edits) × scale's legal holds.
-- Runs after 011_chan / 011_polish / 011_scale.

-- A held message's earlier versions live in message_edits, which go with the message (ON DELETE
-- CASCADE). Before a held message is deleted (by a person, retention, or a channel/user deletion),
-- copy each earlier version into the immutable hold copies as an 'edited' item — unless an identical
-- copy is already there (edits made while the hold was active were captured at the time).
CREATE OR REPLACE FUNCTION wave7_hold_capture_edits() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF huddle_held(OLD.workspace_id, OLD.channel_id, OLD.user_id, OLD.created_at) THEN
    INSERT INTO legal_hold_items (workspace_id, message_id, channel_id, user_id, parent_id, event, body, message_created_at, captured_at)
    SELECT OLD.workspace_id, OLD.id, OLD.channel_id, OLD.user_id, OLD.parent_id, 'edited', e.body, OLD.created_at, e.replaced_at
    FROM message_edits e
    WHERE e.message_id = OLD.id
      AND NOT EXISTS (SELECT 1 FROM legal_hold_items i WHERE i.message_id = OLD.id AND i.event = 'edited' AND i.body = e.body);
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS messages_hold_capture_edits ON messages;
CREATE TRIGGER messages_hold_capture_edits BEFORE DELETE ON messages FOR EACH ROW EXECUTE FUNCTION wave7_hold_capture_edits();
