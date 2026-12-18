-- Operations grants one human access in one internal workspace. No customer route writes grants.
CREATE TABLE minimax_grants (
  workspace_id integer NOT NULL,
  human_id integer NOT NULL,
  PRIMARY KEY (workspace_id, human_id),
  FOREIGN KEY (workspace_id, human_id) REFERENCES workspace_members (workspace_id, user_id) ON DELETE CASCADE
);

-- Each workspace has its own model account choice for an agent it shares.
ALTER TABLE workspace_members ADD COLUMN minimax_selected boolean NOT NULL DEFAULT false;

CREATE VIEW minimax_eligible_agents AS
  SELECT a.id AS agent_id, g.workspace_id, g.human_id, m.minimax_selected
  FROM minimax_grants g
  JOIN users h ON h.id = g.human_id AND h.kind = 'human'
  JOIN users a ON a.owner_id = h.id AND a.kind = 'agent' AND a.start = 'cloud'
  JOIN workspace_members m ON m.user_id = a.id AND m.workspace_id = g.workspace_id;

-- Removing a grant or deleting its run also destroys the model capability.
CREATE TABLE minimax_run_access (
  run_id integer PRIMARY KEY REFERENCES runs ON DELETE CASCADE,
  workspace_id integer NOT NULL,
  human_id integer NOT NULL,
  token_hash text NOT NULL UNIQUE,
  FOREIGN KEY (workspace_id, human_id) REFERENCES minimax_grants ON DELETE CASCADE
);
