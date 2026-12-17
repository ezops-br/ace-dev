-- Step 23: one account per email, whatever its case and spaces, and the link that lets a human
-- choose their password.

-- Two emails that differ only in case or in spaces around them are one. Emails already saved keep
-- their spelling, so an older server that compares them exactly still finds its users. Two users
-- that already have such emails must be sorted out by hand: this stops, and joins no account to
-- another.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE email IS NOT NULL GROUP BY lower(btrim(email)) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Two users have the same email once spaces and case are left out. Sort them out by hand, then migrate again.';
  END IF;
END
$$;

-- The kept form of an email: trimmed and in lower case. Replaces the unique constraint on the email
-- as written, which no code relies on, so an older server that writes "Bob@Example.com" can not add
-- a second "bob@example.com".
CREATE UNIQUE INDEX users_email_kept ON users (lower(btrim(email)));
ALTER TABLE users DROP CONSTRAINT users_email_key;

-- The link of a human, one at most: a new one takes the place of the old. Only the hash of its
-- secret is kept. A used link stays, so a second use is told apart from a link that never was.
CREATE TABLE email_links (
  user_id     integer PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  secret_hash text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
