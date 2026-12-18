-- An installation of ACE's GitHub App, linked to one workspace. The id is GitHub's. One
-- installation never serves two workspaces: a second one is refused, never moved.
CREATE TABLE IF NOT EXISTS github_installations (
  installation_id bigint PRIMARY KEY,
  workspace_id    integer NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  account_login   text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- The GitHub account a human linked: who they are on GitHub, never a token. The human's choice of
-- commit author for cloud runs goes with the link.
CREATE TABLE IF NOT EXISTS github_accounts (
  user_id        integer PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  github_user_id bigint NOT NULL,
  login          text NOT NULL,
  commit_author  text NOT NULL DEFAULT 'me' CHECK (commit_author IN ('me', 'me_with_ace', 'ace_with_me')),
  linked_at      timestamptz NOT NULL DEFAULT now()
);
