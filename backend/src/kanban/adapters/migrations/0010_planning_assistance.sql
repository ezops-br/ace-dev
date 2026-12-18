-- Everything made before a creator could review the sharing audience stays private.
ALTER TABLE plans ADD COLUMN shared boolean NOT NULL DEFAULT false;
ALTER TABLE plans ADD COLUMN source_snapshot jsonb;
ALTER TABLE plans ADD COLUMN scope_updated_at timestamptz NOT NULL DEFAULT statement_timestamp();
UPDATE plans SET scope_updated_at=updated_at;

-- The first submission stays identifiable even when its owner later retries with another agent.
ALTER TABLE planning_turns ADD COLUMN submission jsonb NOT NULL DEFAULT '{}';
ALTER TABLE planning_turns ADD COLUMN agent_name text;
ALTER TABLE planning_turns ADD COLUMN proposal jsonb;
ALTER TABLE planning_turns ADD COLUMN reply_to integer REFERENCES planning_turns ON DELETE CASCADE;

-- A card-only daemon's regular heartbeat does not advertise pre-card inference.
CREATE TABLE planning_computers (
  -- Keep a previously advertised identity for an offline submission racing revocation.
  computer_id integer PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
  computer_name text NOT NULL,
  seen_at timestamptz NOT NULL,
  available boolean NOT NULL
);

CREATE TABLE planning_requests (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  turn_id integer NOT NULL REFERENCES planning_turns ON DELETE CASCADE,
  request_id uuid NOT NULL,
  agent_id integer NOT NULL,
  agent_name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('chat','plan','refine')),
  expected_revision integer,
  task_key uuid,
  state text NOT NULL CHECK (state IN ('queued','running','completed','failed')),
  reason text,
  -- Keep the claimed computer's id even after its token is removed. A removed token cannot authenticate.
  computer_id integer NOT NULL,
  computer_name text NOT NULL,
  claim_token uuid,
  expires_at timestamptz,
  result_hash text,
  UNIQUE (turn_id, request_id),
  CHECK ((kind = 'refine') = (task_key IS NOT NULL)),
  CHECK ((kind = 'chat') = (expected_revision IS NULL))
);

CREATE INDEX planning_requests_waiting ON planning_requests (id) WHERE state = 'queued';
CREATE UNIQUE INDEX planning_turn_active_request ON planning_requests (turn_id) WHERE state IN ('queued','running');
