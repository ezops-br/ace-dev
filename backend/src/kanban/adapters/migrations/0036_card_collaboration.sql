ALTER TABLE comments
  ADD COLUMN mention_user_id integer REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN mention_name text,
  ADD COLUMN is_run_failure boolean NOT NULL DEFAULT false;

CREATE INDEX comments_mentions ON comments (mention_user_id, id DESC) WHERE mention_user_id IS NOT NULL;

-- Old rows have no run id. Use only known generated formats with a matching failed
-- attempt by that agent on that card. Human comments and unclassified text stay intact.
UPDATE comments c
SET is_run_failure = true,
    body = CASE
      WHEN c.body LIKE 'Run failed: ACE could not start the sandbox in the cloud:%'
        THEN 'Run failed: ACE could not prepare the cloud run.'
      WHEN c.body LIKE 'Run failed: The run took more than 60 minutes, the most a run in the cloud can take.%'
        THEN 'Run failed: The cloud run reached its time limit. The work may be unfinished.'
      WHEN c.body = 'Run failed: The daemon restarted while this run was running. The work may be unfinished.'
        THEN c.body
      ELSE 'Run failed: The agent run ended without completing the work.'
    END
WHERE c.author_kind = 'agent'
  AND (
    c.body IN (
      'Run failed: The daemon restarted while this run was running. The work may be unfinished.',
      'Run failed: The daemon was stopped.',
      'Run failed: The agent stopped without moving the card.'
    )
    OR c.body ~ '^Run failed: The terminal of the agent ended( [(].+[)])?[.]$'
    OR c.body LIKE 'Run failed: The run took more than 60 minutes, the most a run in the cloud can take.%'
    OR c.body LIKE 'Run failed: ACE could not start the sandbox in the cloud:%'
    OR c.body LIKE E'Run failed: The terminal of the agent ended%\n\nThe end of the screen:\n%'
    OR c.body LIKE E'Run failed: The agent stopped without moving the card.\n\nThe end of the screen:\n%'
    OR c.body LIKE 'Run failed: The agent could not start:%'
  )
  AND EXISTS (
    SELECT 1 FROM runs r
    WHERE r.card_id = c.card_id AND r.agent_id = c.author_id AND r.state = 'failed'
      AND r.created_at <= c.created_at
      AND (c.body NOT LIKE 'Run failed: ACE could not start the sandbox in the cloud:%' OR r.start = 'cloud')
  );
