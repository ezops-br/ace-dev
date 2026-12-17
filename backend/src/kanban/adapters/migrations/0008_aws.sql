-- An AWS role a workspace connected: its ARN and region, never a key. ACE assumes it with a token
-- it signs itself, so it keeps nothing secret here.
CREATE TABLE IF NOT EXISTS aws_roles (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  role_arn     text NOT NULL,
  region       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, role_arn)
);

-- The AWS role a project uses, at most one. Removing the role removes every project's choice of it.
-- projects is owned by kanban: its migrations have lower numbers.
CREATE TABLE IF NOT EXISTS project_aws_roles (
  project_id integer PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  role_id    integer NOT NULL REFERENCES aws_roles (id) ON DELETE CASCADE
);
