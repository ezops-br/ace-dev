-- A context or destination project must belong to the same workspace as the personal record.
ALTER TABLE projects ADD UNIQUE (workspace_id, id);

CREATE TABLE conversations (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  created_by integer NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id integer,
  request_id uuid NOT NULL,
  title text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE SET NULL (project_id),
  UNIQUE (workspace_id, created_by, request_id),
  UNIQUE (workspace_id, created_by, id)
);

CREATE TABLE plans (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  created_by integer NOT NULL REFERENCES users ON DELETE CASCADE,
  project_id integer NOT NULL,
  request_id uuid,
  source_conversation_id integer UNIQUE,
  source_through_turn_id integer,
  brief text NOT NULL,
  title text NOT NULL,
  overview text NOT NULL,
  assumptions text[] NOT NULL DEFAULT '{}',
  tasks jsonb NOT NULL DEFAULT '[]',
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  -- An immutable receipt, including the ids of board cards a member subsequently deletes.
  published_card_ids integer[] CHECK (cardinality(published_card_ids) > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, created_by, source_conversation_id)
    REFERENCES conversations (workspace_id, created_by, id),
  UNIQUE (workspace_id, created_by, request_id),
  CHECK ((request_id IS NULL) = (source_conversation_id IS NOT NULL)),
  CHECK ((source_conversation_id IS NULL) = (source_through_turn_id IS NULL))
);

CREATE TABLE planning_turns (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id integer REFERENCES conversations ON DELETE CASCADE,
  plan_id integer REFERENCES plans ON DELETE CASCADE,
  request_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (num_nonnulls(conversation_id, plan_id) = 1),
  UNIQUE (conversation_id, request_id),
  UNIQUE (plan_id, request_id),
  UNIQUE (conversation_id, id)
);

-- The frozen prefix ends at an actual turn of the source conversation.
ALTER TABLE plans ADD FOREIGN KEY (source_conversation_id, source_through_turn_id)
  REFERENCES planning_turns (conversation_id, id);
