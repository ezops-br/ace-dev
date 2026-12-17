ALTER TABLE workspaces ADD COLUMN slug text;

CREATE FUNCTION workspace_link_slug(workspace_name text, workspace_id integer) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  base text := coalesce(nullif(rtrim(left(trim(BOTH '-' FROM regexp_replace(
    lower(regexp_replace(normalize(workspace_name, NFKD), U&'[\0300-\036F]', '', 'g') COLLATE "C"),
    '[^a-z0-9]+', '-', 'g'
  )), 48), '-'), ''), 'workspace');
BEGIN
  -- Concurrent inserts for this base choose in order. The fallback's double hyphen
  -- cannot occur in a base, and the id makes the fallback unique.
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-link:' || base, 0));
  IF EXISTS (SELECT 1 FROM workspaces WHERE slug = base) THEN
    RETURN base || '--' || workspace_id;
  END IF;
  RETURN base;
END;
$$;

DO $$
DECLARE
  workspace record;
BEGIN
  FOR workspace IN SELECT id, name FROM workspaces ORDER BY id LOOP
    UPDATE workspaces SET slug = workspace_link_slug(workspace.name, workspace.id)
    WHERE id = workspace.id;
  END LOOP;
END;
$$;

ALTER TABLE workspaces ADD CONSTRAINT workspace_link_slug_unique UNIQUE (slug);
ALTER TABLE workspaces ALTER COLUMN slug SET NOT NULL;

CREATE FUNCTION set_workspace_link_slug() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.slug := workspace_link_slug(NEW.name, NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER workspace_link_on_insert BEFORE INSERT ON workspaces
FOR EACH ROW EXECUTE FUNCTION set_workspace_link_slug();

ALTER TABLE projects ADD CONSTRAINT project_workspace_and_id UNIQUE (workspace_id, id);

-- The same namespace reserves both current keys and aliases.
CREATE TABLE project_link_keys (
  workspace_id integer NOT NULL,
  project_id integer NOT NULL,
  key text NOT NULL CHECK (key COLLATE "C" ~ '^[A-Z][A-Z0-9]{1,9}$'),
  current boolean NOT NULL,
  PRIMARY KEY (workspace_id, key),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX project_link_current ON project_link_keys (project_id) WHERE current;

CREATE FUNCTION reserve_initial_project_key(workspace integer, project integer, project_name text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  letters text := regexp_replace(upper(normalize(project_name, NFKD) COLLATE "C"), '[^A-Z0-9]', '', 'g');
  base text;
  candidate text;
  attempt integer := 1;
BEGIN
  IF letters = '' THEN letters := 'PRJ'; END IF;
  IF letters !~ '^[A-Z]' THEN letters := 'P' || letters; END IF;
  base := rpad(left(letters, 3), 3, 'X');
  candidate := base;
  LOOP
    INSERT INTO project_link_keys (workspace_id, project_id, key, current)
    VALUES (workspace, project, candidate, true)
    ON CONFLICT (workspace_id, key) DO NOTHING;
    IF FOUND THEN RETURN; END IF;
    attempt := attempt + 1;
    candidate := left(base, 10 - length(attempt::text)) || attempt;
  END LOOP;
END;
$$;

DO $$
DECLARE
  project record;
BEGIN
  FOR project IN SELECT id, workspace_id, name FROM projects ORDER BY id LOOP
    PERFORM reserve_initial_project_key(project.workspace_id, project.id, project.name);
  END LOOP;
END;
$$;

-- Existing writers and the signup demo insert projects through this same rule.
CREATE FUNCTION set_initial_project_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM reserve_initial_project_key(NEW.workspace_id, NEW.id, NEW.name);
  RETURN NEW;
END;
$$;

CREATE TRIGGER project_link_on_insert AFTER INSERT ON projects
FOR EACH ROW EXECUTE FUNCTION set_initial_project_key();
