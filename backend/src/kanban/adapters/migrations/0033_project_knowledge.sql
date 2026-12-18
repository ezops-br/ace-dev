CREATE TABLE project_knowledge (
  project_id integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('doc', 'skill')),
  name text NOT NULL,
  markdown text NOT NULL,
  PRIMARY KEY (project_id, kind, name)
);
