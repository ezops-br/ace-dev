-- The tables of identity as they were when migrations began. IF NOT EXISTS: a database made
-- before that already has them, and this file must change nothing there.
CREATE TABLE IF NOT EXISTS workspaces (
  id   integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL,
  email         text UNIQUE,
  password_hash text,
  kind          text NOT NULL,
  owner_id      integer REFERENCES users (id) ON DELETE CASCADE,
  -- How an agent starts: 'computer', 'cloud' or 'hand'. Null for a human.
  start         text,
  -- The token Claude Code uses when the agent starts in the cloud, encrypted. Null when none is saved.
  model_token   text
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id integer NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id      integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role         text NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE IF NOT EXISTS tokens (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  workspace_id integer NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  -- Set on a token made for one run. Runs belong to another package, so there is no foreign
  -- key: that package says when the run ended and the token is deleted.
  run_id       integer,
  -- Set on a token made for a daemon: the name the human gave the computer. With run_id also set,
  -- it is the token of the cloud sandbox of that run, and can serve that run only.
  computer_name text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- The last time a computer token signed in on a daemon route.
  last_seen_at timestamptz
);

CREATE TABLE IF NOT EXISTS sessions (
  secret_hash text PRIMARY KEY,
  user_id     integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL
);
