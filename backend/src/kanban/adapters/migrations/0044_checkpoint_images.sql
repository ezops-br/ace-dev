CREATE DOMAIN checkpoint_png AS bytea CHECK (octet_length(VALUE) BETWEEN 1 AND 1048576);

ALTER TABLE planning_turns ADD COLUMN image checkpoint_png,
  ADD CHECK (image IS NULL OR (conversation_id IS NOT NULL AND role = 'user'));
ALTER TABLE card_reviews ADD COLUMN image checkpoint_png,
  ADD COLUMN pending_image_agent integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN image_run_id integer UNIQUE REFERENCES runs(id) ON DELETE SET NULL,
  ADD CHECK (image IS NULL OR decision = 'request_changes');

-- A later assignment or an unrelated visit to In progress cannot consume a pending review.
CREATE FUNCTION clear_pending_review_image() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE card_reviews SET pending_image_agent=NULL
    WHERE card_id=OLD.id AND occurrence=OLD.review_occurrence AND pending_image_agent IS NOT NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER clear_pending_review_image AFTER UPDATE OF status,assignee_id ON cards
  FOR EACH ROW WHEN (OLD.status='in_progress' AND
    (NEW.status IS DISTINCT FROM OLD.status OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id))
  EXECUTE FUNCTION clear_pending_review_image();
