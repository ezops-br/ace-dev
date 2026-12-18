-- The initiating human controls this managed run and supplies its workspace grant.
ALTER TABLE runs ADD COLUMN managed_by integer REFERENCES users ON DELETE CASCADE
  CHECK (managed_by IS NULL OR start = 'cloud');

CREATE VIEW managed_agent_grants AS
  SELECT a.id AS agent_id, g.workspace_id, g.human_id
  FROM minimax_grants g
  JOIN users h ON h.id = g.human_id AND h.kind = 'human' AND NOT h.suspended
  JOIN users a ON a.managed_workspace_id = g.workspace_id AND a.kind = 'agent' AND a.start = 'cloud' AND a.owner_id IS NULL
  JOIN workspace_members m ON m.user_id = a.id AND m.workspace_id = g.workspace_id;

-- Reserve the grant in the queue transaction. Only the launch may fill in its capability hash.
-- A revoked grant cascades to this row. Re-granting cannot revive the reservation or its tokens.
ALTER TABLE minimax_run_access ALTER COLUMN token_hash DROP NOT NULL;

CREATE VIEW managed_run_authority AS
  SELECT r.id AS run_id, g.workspace_id, g.human_id, g.agent_id, k.token_hash
  FROM runs r
  JOIN cards c ON c.id = r.card_id AND c.assignee_id = r.agent_id
  JOIN projects p ON p.id = c.project_id
  JOIN managed_agent_grants g ON g.workspace_id = p.workspace_id AND g.agent_id = r.agent_id AND g.human_id = r.managed_by
  JOIN minimax_run_access k ON k.run_id = r.id AND k.workspace_id = g.workspace_id AND k.human_id = g.human_id
  WHERE r.start = 'cloud' AND r.state IN ('queued','running');

CREATE FUNCTION stop_revoked_managed_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE runs SET state='stopped', wait=NULL WHERE id=OLD.run_id AND managed_by=OLD.human_id AND state IN ('queued','running');
  RETURN NULL;
END $$;
CREATE TRIGGER stop_revoked_managed_run AFTER DELETE ON minimax_run_access
  FOR EACH ROW EXECUTE FUNCTION stop_revoked_managed_run();

-- A managed sandbox signs in as a human. Delete its credential in the same transaction
-- as its run, before that run disappears from the authorization lookup.
CREATE FUNCTION revoke_managed_run_tokens() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM tokens WHERE run_id=OLD.id;
  RETURN NULL;
END $$;
CREATE TRIGGER revoke_managed_run_tokens AFTER DELETE ON runs
  FOR EACH ROW WHEN (OLD.managed_by IS NOT NULL) EXECUTE FUNCTION revoke_managed_run_tokens();

-- Personal credentials keep their usual owner. A managed agent can only receive a run token.
CREATE OR REPLACE FUNCTION staff_guard_credential() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE initiator integer;
BEGIN
  IF TG_TABLE_NAME = 'tokens' THEN
    IF NEW.run_id IS NOT NULL THEN
      SELECT managed_by INTO initiator FROM runs WHERE id = NEW.run_id;
      IF initiator IS NOT NULL THEN
        IF staff_active_human(initiator) AND EXISTS (
          SELECT FROM managed_run_authority a WHERE a.run_id=NEW.run_id AND a.workspace_id=NEW.workspace_id
            AND a.token_hash IS NOT NULL AND
            ((NEW.computer_name IS NULL AND NEW.user_id=a.agent_id) OR
             (NEW.computer_name='Cloud sandbox' AND NEW.user_id=a.human_id))
        ) THEN RETURN NEW; END IF;
        RAISE EXCEPTION 'Run unavailable' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  IF NOT staff_active_human(NEW.user_id) THEN
    RAISE EXCEPTION 'Account unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
