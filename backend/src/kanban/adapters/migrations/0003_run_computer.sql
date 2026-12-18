-- The computer a daemon took a run with, so a daemon that starts again fails only its own runs.
-- Null for a run no computer took yet, and for the runs made before this column.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS computer_name text;
