CREATE TABLE project_results (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('pull_request','deployment','aws_cost')),
  source_key text NOT NULL,
  title text NOT NULL,
  source text NOT NULL,
  source_url text,
  status text NOT NULL,
  facts jsonb NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  card_id integer,
  UNIQUE (project_id, kind, source_key)
);

ALTER TABLE conversations ADD COLUMN result_id integer REFERENCES project_results ON DELETE SET NULL;
CREATE UNIQUE INDEX private_result_discussion ON conversations(result_id, created_by);

CREATE TABLE cost_report_schedules (
  project_id integer PRIMARY KEY REFERENCES projects ON DELETE CASCADE,
  role_id integer NOT NULL REFERENCES aws_roles ON DELETE CASCADE,
  created_by integer NOT NULL REFERENCES users ON DELETE CASCADE,
  hour_utc integer NOT NULL CHECK (hour_utc BETWEEN 0 AND 23),
  next_at timestamptz NOT NULL
);
