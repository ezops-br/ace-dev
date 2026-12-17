-- The state of a card's PR, read from GitHub, for display only (step 27). It is not a copy of
-- GitHub: null when ACE does not know it. `merged` is final and is never read again.
-- `checked_at`: when a check last claimed the PR. Null: never checked.
ALTER TABLE card_prs
  ADD COLUMN IF NOT EXISTS state text CHECK (state IN ('open', 'draft', 'merged', 'closed')),
  ADD COLUMN IF NOT EXISTS checked_at timestamptz;
