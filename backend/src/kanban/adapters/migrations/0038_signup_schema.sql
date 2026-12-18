-- Fresh installations need the tables but no sample projects.
-- A pre-release installation may already have this schema and its own data.
DO $schema$
DECLARE
  previous text;
BEGIN
  SELECT checksum INTO previous FROM migrations WHERE name = '0038_signup_demo.sql';
  IF FOUND THEN
    IF previous IS DISTINCT FROM '20e1378e3ee67272b18401bb09ea4d3e32df0ab5a78a94dd44380ed3379f7f00' THEN
      RAISE EXCEPTION 'Unexpected checksum for 0038_signup_demo.sql';
    END IF;
    RETURN;
  END IF;

  CREATE TABLE signup_demo_templates (
    version      integer PRIMARY KEY CHECK (version > 0),
    publisher    text NOT NULL CHECK (btrim(publisher) <> ''),
    published_at timestamptz NOT NULL DEFAULT now(),
    content      jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object')
  );

  CREATE FUNCTION reject_signup_demo_template_change() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'Signup demo template revisions are immutable.';
  END;
  $$;

  CREATE TRIGGER signup_demo_template_immutable
    BEFORE UPDATE OR DELETE OR TRUNCATE ON signup_demo_templates
    FOR EACH STATEMENT EXECUTE FUNCTION reject_signup_demo_template_change();

  -- A row before first sign-in is pending. A completed row survives deletion of its project,
  -- so signing in again cannot recreate content the person removed.
  CREATE TABLE signup_demos (
    user_id          integer PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    project_id       integer UNIQUE REFERENCES projects (id) ON DELETE SET NULL,
    template_version integer REFERENCES signup_demo_templates (version),
    card_ids         jsonb NOT NULL DEFAULT '{}',
    CHECK (project_id IS NULL OR template_version IS NOT NULL)
  );
  -- Historical receipts reference version 1. Keep that key without example content.
  INSERT INTO signup_demo_templates (version, publisher, content) VALUES (1, 'system', '{}');
END
$schema$;
