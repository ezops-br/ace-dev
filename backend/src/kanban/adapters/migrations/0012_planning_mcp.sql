-- Each accepted MCP submission produces one attributed, creator-only turn and one replay receipt.
-- The agent's identity and name at submission survive later removal of its account or token.
CREATE TABLE planning_mcp_receipts (
  workspace_id integer NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  agent_id integer NOT NULL,
  action text NOT NULL CHECK (action IN ('intake', 'proposal')),
  request_id uuid NOT NULL,
  input_hash bytea NOT NULL,
  turn_id integer NOT NULL UNIQUE REFERENCES planning_turns ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (workspace_id, agent_id, action, request_id)
);
