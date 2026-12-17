CREATE TABLE schedules (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  brief text NOT NULL,
  days smallint[] NOT NULL CHECK (cardinality(days) > 0 AND days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  at text NOT NULL,
  time_zone text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  next_at timestamptz,
  last_card_id integer REFERENCES cards(id) ON DELETE SET NULL,
  problem text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (enabled = (next_at IS NOT NULL))
);

CREATE INDEX schedules_due ON schedules(next_at) WHERE enabled;
