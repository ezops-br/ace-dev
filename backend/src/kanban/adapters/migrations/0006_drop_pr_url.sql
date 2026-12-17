-- Step 21 copied cards.pr_url into card_prs, and no code has read it since. An address that the
-- older server wrote while step 21 was deployed is copied again, then the column goes.
INSERT INTO card_prs (card_id, url, created_at)
  SELECT id, pr_url, updated_at FROM cards WHERE pr_url IS NOT NULL
  ON CONFLICT (card_id, url) DO NOTHING;
ALTER TABLE cards DROP COLUMN IF EXISTS pr_url;
