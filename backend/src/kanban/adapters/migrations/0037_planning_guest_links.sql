CREATE TABLE planning_guest_links (
  plan_id integer PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  revision integer NOT NULL,
  snapshot jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
