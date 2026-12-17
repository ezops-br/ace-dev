-- The GitHub repositories of a project, as "owner/name" in lower case. A repository can be in
-- several projects. Two repositories of one project never share a name: each gets that folder.
CREATE TABLE IF NOT EXISTS project_repos (
  project_id integer NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  repo       text NOT NULL,
  PRIMARY KEY (project_id, repo)
);
CREATE UNIQUE INDEX IF NOT EXISTS project_repos_one_folder
  ON project_repos (project_id, split_part(repo, '/', 2));

-- The pull requests of a card, one row per PR. They replace cards.pr_url.
CREATE TABLE IF NOT EXISTS card_prs (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id    integer NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
  url        text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (card_id, url)
);

-- The PR address each card had. cards.pr_url stays until step 22: the older server still
-- writes it while this deploy starts (a change must be one the older code can live with).
INSERT INTO card_prs (card_id, url, created_at)
  SELECT id, pr_url, updated_at FROM cards WHERE pr_url IS NOT NULL
  ON CONFLICT (card_id, url) DO NOTHING;
