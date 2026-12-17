-- Step 33: the outside MCP servers of an agent, saved by its owner. Claude Code has them beside
-- `ace` in the runs of the agent. A name is used once in an agent.
CREATE TABLE agent_mcp_servers (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  agent_id      integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name          text NOT NULL,
  url           text NOT NULL,
  -- The value of the Authorization header, encrypted. Null when the server needs no token. The
  -- name is a reserved word of SQL, so it is always quoted.
  "authorization" text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, name)
);
