-- The last engine check the daemon of each computer reported, to show its human. Only a computer
-- token has one. A take never reads it: the report of the take itself decides.
CREATE TABLE computer_engines (
  computer_id integer PRIMARY KEY REFERENCES tokens (id) ON DELETE CASCADE,
  claude text NOT NULL CHECK (claude IN ('ready', 'missing', 'signed_out', 'unknown')),
  codex text NOT NULL CHECK (codex IN ('ready', 'missing', 'signed_out', 'unknown')),
  -- When the daemon checked, on the server's clock.
  checked_at timestamptz NOT NULL
);
