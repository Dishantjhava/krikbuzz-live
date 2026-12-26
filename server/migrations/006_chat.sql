-- One cursor per match. It advances under a row lock in the message transaction.
CREATE TABLE chat_heads (
  match_id text PRIMARY KEY REFERENCES matches(id),
  seq bigint NOT NULL DEFAULT 0 CHECK (seq BETWEEN 0 AND 9007199254740991)
);
CREATE TABLE chat_messages (
  match_id text REFERENCES matches(id),
  seq bigint CHECK (seq > 0),
  user_id uuid NOT NULL REFERENCES users(id),
  sender text NOT NULL,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_key text,
  PRIMARY KEY (match_id,seq),
  UNIQUE (match_id,user_id,request_key)
);

-- A bounded multiset retains simultaneous attempts, even within the same microsecond.
CREATE TABLE chat_limits (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  attempts timestamptz[] NOT NULL DEFAULT '{}' CHECK(cardinality(attempts) <= 5)
);
CREATE FUNCTION chat_recent(stamps timestamptz[], instant timestamptz)
RETURNS timestamptz[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY(SELECT stamp FROM unnest(stamps) stamp
    WHERE stamp > instant - interval '10 seconds' ORDER BY stamp)
$$;
CREATE FUNCTION chat_admit(fan uuid) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE stamps timestamptz[]; instant timestamptz;
BEGIN
  INSERT INTO chat_limits(user_id) VALUES (fan) ON CONFLICT DO NOTHING;
  SELECT attempts INTO stamps FROM chat_limits WHERE user_id=fan FOR UPDATE;
  instant := clock_timestamp();
  stamps := chat_recent(stamps,instant);
  IF cardinality(stamps) >= 5 THEN
    RETURN greatest(1,ceil(extract(epoch FROM stamps[1]+interval '10 seconds'-instant))::integer);
  END IF;
  UPDATE chat_limits SET attempts=array_append(stamps,instant) WHERE user_id=fan;
  RETURN 0;
END $$;

CREATE TABLE chat_budget (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  day date NOT NULL,
  used integer NOT NULL DEFAULT 0,
  cooldown timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO chat_budget(day) VALUES ((clock_timestamp() AT TIME ZONE 'UTC')::date);
