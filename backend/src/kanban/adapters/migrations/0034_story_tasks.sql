ALTER TABLE cards ADD COLUMN is_story boolean NOT NULL DEFAULT false,
                  ADD COLUMN parent_id integer REFERENCES cards(id),
                  ADD CHECK (NOT is_story OR parent_id IS NULL);

CREATE INDEX cards_parent ON cards(parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE story_task_approvals (
  task_id integer PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  story_id integer NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  workspace_id integer NOT NULL,
  agent_id integer NOT NULL,
  approved_by integer NOT NULL,
  coordinator_id integer NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  -- A cancelled queue entry may be deleted. Keep its id so a retry cannot launch another run.
  run_id integer,
  FOREIGN KEY (workspace_id, agent_id) REFERENCES workspace_members ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, approved_by) REFERENCES workspace_members ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, coordinator_id) REFERENCES workspace_members ON DELETE CASCADE
);

-- Serialize a new or reopened Task with closing the Story, including moves from older clients.
CREATE FUNCTION guard_story_tasks() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
  unfinished_id integer;
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.parent_id IS DISTINCT FROM NEW.parent_id OR
     (OLD.is_story AND NOT NEW.is_story) OR
     ((OLD.is_story OR OLD.parent_id IS NOT NULL) AND OLD.project_id <> NEW.project_id)) THEN
    RAISE EXCEPTION 'A Story and its Tasks keep their original project and relationship.' USING ERRCODE = 'P0034';
  END IF;
  IF NEW.parent_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    SELECT status INTO parent_status FROM cards
      WHERE id = NEW.parent_id AND project_id = NEW.project_id AND is_story FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Choose a root Story in this project.' USING ERRCODE = 'P0034';
    END IF;
    IF parent_status = 'done' AND (TG_OP = 'INSERT' OR NEW.status <> 'done') THEN
      RAISE EXCEPTION 'Reopen Story #% before changing its Tasks.', NEW.parent_id USING ERRCODE = 'P0034';
    END IF;
  END IF;
  IF NEW.is_story AND NEW.status = 'done' AND OLD.status IS DISTINCT FROM NEW.status THEN
    SELECT id INTO unfinished_id FROM cards WHERE parent_id = NEW.id AND status <> 'done' ORDER BY id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Finish Task #% before closing this Story.', unfinished_id USING ERRCODE = 'P0034';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER check_story_tasks BEFORE INSERT OR UPDATE OF status, parent_id, project_id, is_story ON cards
  FOR EACH ROW EXECUTE FUNCTION guard_story_tasks();

-- An approval is for the work and the assignments the owner actually saw.
CREATE FUNCTION clear_story_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM story_task_approvals WHERE task_id = NEW.id
    OR (story_id = NEW.id AND OLD.assignee_id IS DISTINCT FROM NEW.assignee_id);
  RETURN NEW;
END $$;

CREATE TRIGGER clear_changed_approval AFTER UPDATE OF assignee_id, title, description ON cards
  FOR EACH ROW WHEN ((OLD.is_story OR OLD.parent_id IS NOT NULL) AND
                    (OLD.assignee_id IS DISTINCT FROM NEW.assignee_id OR
                     OLD.title IS DISTINCT FROM NEW.title OR OLD.description IS DISTINCT FROM NEW.description))
  EXECUTE FUNCTION clear_story_approval();

CREATE TABLE story_task_requests (
  story_id integer NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input jsonb NOT NULL,
  task_id integer REFERENCES cards(id) ON DELETE SET NULL,
  PRIMARY KEY (story_id, request_id)
);
