CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id text PRIMARY KEY,
  snapshot jsonb NOT NULL,
  next_due timestamptz NOT NULL DEFAULT now()
);

-- Rounds change when the simulated match restarts. Sequence numbers never reset.
CREATE TABLE balls (
  match_id text NOT NULL REFERENCES matches(id),
  seq bigint NOT NULL CHECK (seq > 0),
  event jsonb NOT NULL CHECK (seq = (event->>'seq')::bigint),
  PRIMARY KEY (match_id, seq)
);
