ALTER TABLE projects ADD COLUMN human_environments_enabled boolean NOT NULL DEFAULT false;

-- Keep cleanup records across card, membership and project deletion.
CREATE TABLE human_environments (
  id uuid PRIMARY KEY,
  owner_id integer NOT NULL,
  workspace_id integer NOT NULL,
  card_id integer NOT NULL,
  repo text NOT NULL,
  sha text NOT NULL,
  pr_url text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('fixture','daytona')),
  app_port integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('queued','creating','preparing','running','stopping','stopped')),
  requested boolean NOT NULL DEFAULT false,
  observed boolean NOT NULL DEFAULT false,
  editor_ready boolean NOT NULL DEFAULT false,
  app_ready boolean NOT NULL DEFAULT false,
  problem text
);
CREATE UNIQUE INDEX human_environment_active ON human_environments(owner_id,card_id,repo,sha)
  WHERE state <> 'stopped';
CREATE TABLE human_environment_grants (
  secret_hash text PRIMARY KEY,
  environment_id uuid NOT NULL REFERENCES human_environments(id),
  session_hash text NOT NULL REFERENCES sessions(secret_hash) ON DELETE CASCADE,
  surface text NOT NULL CHECK (surface IN ('editor','app')),
  ticket boolean NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX human_environment_grants_env ON human_environment_grants(environment_id);
-- Synthetic file and service state for the offline fixture. No shell runs on the API host.
CREATE TABLE human_environment_fixture (
  environment_id uuid PRIMARY KEY REFERENCES human_environments(id),
  contents text NOT NULL,
  listening boolean NOT NULL
);
