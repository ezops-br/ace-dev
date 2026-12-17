CREATE TABLE project_labels (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
  name text NOT NULL,
  UNIQUE (project_id, id)
);
CREATE UNIQUE INDEX project_label_name ON project_labels (project_id, lower(name));

ALTER TABLE cards ADD UNIQUE (project_id, id),
  ADD COLUMN manual_rank integer,
  ADD COLUMN review_occurrence integer NOT NULL DEFAULT 0;
CREATE TABLE card_labels (
  project_id integer NOT NULL,
  card_id integer NOT NULL,
  label_id integer NOT NULL,
  PRIMARY KEY (card_id, label_id),
  FOREIGN KEY (project_id, card_id) REFERENCES cards(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, label_id) REFERENCES project_labels(project_id, id) ON DELETE CASCADE
);

UPDATE cards SET review_occurrence = 1 WHERE status = 'review';
-- Every path that puts a card back into review opens a new decision.
CREATE FUNCTION track_board_column() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.manual_rank := NULL;
    IF NEW.status = 'review' THEN
      NEW.review_occurrence := NEW.review_occurrence + 1;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER board_column BEFORE INSERT OR UPDATE OF status ON cards
  FOR EACH ROW EXECUTE FUNCTION track_board_column();

CREATE TABLE card_reviews (
  card_id integer NOT NULL REFERENCES cards ON DELETE CASCADE,
  occurrence integer NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approve', 'request_changes')),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  actor_id integer NOT NULL REFERENCES users,
  actor_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, occurrence)
);
