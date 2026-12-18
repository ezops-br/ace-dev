-- Step 24: the Google or GitHub account a human signs in with. ACE keeps the provider's own id of
-- the account (Google's `sub`, GitHub's user id), never a token. An account of a provider signs in
-- one human only, and a human has at most one account of each provider.
CREATE TABLE logins (
  provider         text NOT NULL CHECK (provider IN ('google', 'github')),
  provider_user_id text NOT NULL,
  user_id          integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_user_id),
  UNIQUE (user_id, provider)
);
