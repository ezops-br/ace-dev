-- What a project is for, written by its creator. Empty for the projects that were made before.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
