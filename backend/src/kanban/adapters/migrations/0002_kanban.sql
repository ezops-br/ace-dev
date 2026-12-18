-- The tables of kanban as they were when migrations began. IF NOT EXISTS: a database made
-- before that already has them, and this file must change nothing there.
-- workspaces and users are owned by identity: its migration has a lower number.
CREATE TABLE IF NOT EXISTS projects (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  name         text NOT NULL
);

CREATE TABLE IF NOT EXISTS cards (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id  integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  title       text NOT NULL,
  description text NOT NULL DEFAULT '',
  status      text NOT NULL,
  pr_url      text,
  assignee_id integer REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- users is owned by identity. The author's name and kind are copied into the row when the
-- comment is written: the record keeps who said it, and reading needs no join to identity.
CREATE TABLE IF NOT EXISTS comments (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id     integer NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
  author_id   integer NOT NULL REFERENCES users (id),
  author_name text NOT NULL,
  author_kind text NOT NULL,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- One attempt by an agent on a card. The card does not point to its runs.
CREATE TABLE IF NOT EXISTS runs (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id    integer NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
  agent_id   integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  state      text NOT NULL,
  -- How the run's agent started when the run was queued: 'computer' or 'cloud'.
  start      text NOT NULL DEFAULT 'computer',
  -- What a running run asks its owner, and the owner's answer: { text, choices, answer }. Null when it does not wait.
  wait       jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A card has at most one active run, whatever the code does.
CREATE UNIQUE INDEX IF NOT EXISTS runs_one_active_per_card ON runs (card_id) WHERE state IN ('queued', 'running');

-- A cloud sandbox ACE asked a provider for, for one run. The row is written before the provider
-- is asked and deleted only after the provider says the sandbox is gone. It has no foreign key to
-- runs: it must outlive a removed run, so the server still knows what to delete.
CREATE TABLE IF NOT EXISTS sandboxes (
  name         text PRIMARY KEY,
  run_id       integer NOT NULL,
  workspace_id integer NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
