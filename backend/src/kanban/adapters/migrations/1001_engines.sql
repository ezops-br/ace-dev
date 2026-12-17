-- The engine an agent of a computer is started with, and the engine a run was queued with.
-- Claude Code was the only engine before: every agent and run that exists, and every row an older
-- server inserts without the column, gets it.
ALTER TABLE users ADD COLUMN engine text NOT NULL DEFAULT 'claude'
  CONSTRAINT users_engine_known CHECK (engine IN ('claude', 'codex'));
ALTER TABLE runs ADD COLUMN engine text NOT NULL DEFAULT 'claude'
  CONSTRAINT runs_engine_known CHECK (engine IN ('claude', 'codex'));
