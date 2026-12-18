-- Identity belongs to the workspace even when a personal agent is also called ACE.
ALTER TABLE users ADD COLUMN managed_workspace_id integer UNIQUE REFERENCES workspaces ON DELETE CASCADE;
ALTER TABLE users ADD CONSTRAINT managed_agent_profile CHECK (
  managed_workspace_id IS NULL OR
  (kind = 'agent' AND name = 'ACE' AND owner_id IS NULL AND start IS NOT DISTINCT FROM 'cloud'
   AND email IS NULL AND password_hash IS NULL AND model_token IS NULL)
);

-- Removing either membership drops the override, so a removed agent falls back to ACE.
CREATE TABLE default_agents (
  workspace_id integer NOT NULL,
  human_id integer NOT NULL,
  agent_id integer NOT NULL,
  PRIMARY KEY (workspace_id, human_id),
  FOREIGN KEY (workspace_id, human_id) REFERENCES workspace_members ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, agent_id) REFERENCES workspace_members ON DELETE CASCADE
);

-- Provision on first use, including workspaces created before this migration.
CREATE FUNCTION workspace_ace(w integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE ace integer;
BEGIN
  SELECT id INTO ace FROM users WHERE managed_workspace_id = w;
  IF FOUND THEN RETURN ace; END IF;
  PERFORM 1 FROM workspaces WHERE id = w FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workspace does not exist'; END IF;
  SELECT id INTO ace FROM users WHERE managed_workspace_id = w;
  IF NOT FOUND THEN
    INSERT INTO users (name, kind, start, managed_workspace_id)
    VALUES ('ACE', 'agent', 'cloud', w) RETURNING id INTO ace;
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (w, ace, 'member');
  END IF;
  RETURN ace;
END;
$$;

-- Hold the chosen membership until a card using this default has been inserted.
CREATE FUNCTION default_card_agent(w integer, human integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE chosen integer;
BEGIN
  SELECT d.agent_id INTO chosen FROM default_agents d
    JOIN workspace_members m ON (m.workspace_id, m.user_id) = (d.workspace_id, d.agent_id)
    WHERE d.workspace_id = w AND d.human_id = human FOR KEY SHARE OF m;
  RETURN coalesce(chosen, workspace_ace(w));
END;
$$;
