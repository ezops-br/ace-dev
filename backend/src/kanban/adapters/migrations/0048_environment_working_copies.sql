-- A published revision and a private run capture have different reuse keys.
ALTER TABLE human_environments
  ADD COLUMN run_id integer,
  ALTER COLUMN sha DROP NOT NULL,
  ALTER COLUMN pr_url DROP NOT NULL,
  ADD CHECK ((run_id IS NULL AND pr_url IS NOT NULL AND sha IS NOT NULL) OR
             (run_id IS NOT NULL AND pr_url IS NULL));
DROP INDEX human_environment_active;
CREATE UNIQUE INDEX human_environment_active ON human_environments(owner_id,card_id,repo,sha)
  WHERE state <> 'stopped' AND run_id IS NULL;
CREATE UNIQUE INDEX human_environment_run_active ON human_environments(owner_id,workspace_id,card_id,run_id,repo)
  WHERE state <> 'stopped' AND run_id IS NOT NULL;

-- Keep staged bytes off hot rows read by the gateway, poller and card status.
CREATE TABLE human_environment_captures (
  environment_id uuid PRIMARY KEY REFERENCES human_environments(id) ON DELETE CASCADE,
  files jsonb NOT NULL
);
CREATE FUNCTION discard_environment_capture() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM human_environment_captures WHERE environment_id=NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER discard_capture AFTER UPDATE OF state ON human_environments FOR EACH ROW
  WHEN (NEW.run_id IS NOT NULL AND NEW.state IN ('running','stopping','stopped') AND OLD.state <> NEW.state)
  EXECUTE FUNCTION discard_environment_capture();

CREATE TABLE human_environment_fixture_files (
  environment_id uuid NOT NULL REFERENCES human_environment_fixture(environment_id) ON DELETE CASCADE,
  path text NOT NULL,
  contents bytea NOT NULL,
  PRIMARY KEY(environment_id,path)
);

-- The issued per-run row disappears on managed grant revocation. Re-granting cannot revive it.
CREATE VIEW environment_run_sources AS
 SELECT r.id AS run_id, c.id AS card_id, p.workspace_id, repo.repo,
        h.id AS owner_id,
        (r.state='running' AND c.assignee_id=r.agent_id AND EXISTS
         (SELECT FROM sandboxes s WHERE s.run_id=r.id AND s.workspace_id=p.workspace_id)
         AND (r.managed_by IS NULL OR EXISTS
          (SELECT FROM managed_run_authority ma WHERE ma.run_id=r.id AND ma.token_hash IS NOT NULL))) AS active
 FROM runs r JOIN cards c ON c.id=r.card_id JOIN projects p ON p.id=c.project_id
 JOIN project_repos repo ON repo.project_id=p.id JOIN users a ON a.id=r.agent_id AND a.kind='agent'
 JOIN users h ON h.id=coalesce(r.managed_by,a.owner_id) AND h.kind='human' AND NOT h.suspended
 JOIN workspace_members m ON m.workspace_id=p.workspace_id AND m.user_id=h.id
 JOIN workspace_members agent_member ON agent_member.workspace_id=p.workspace_id AND agent_member.user_id=a.id
 WHERE r.start='cloud' AND ((r.managed_by IS NULL AND a.owner_id=h.id) OR
   (r.managed_by=h.id AND EXISTS (SELECT FROM managed_agent_grants g JOIN minimax_run_access k
     ON k.workspace_id=g.workspace_id AND k.human_id=g.human_id
     WHERE g.workspace_id=p.workspace_id AND g.agent_id=a.id AND g.human_id=h.id
       AND k.run_id=r.id AND k.token_hash IS NOT NULL)));
