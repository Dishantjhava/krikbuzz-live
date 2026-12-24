-- Only deliveries inserted after this migration need live announcements.
-- The immutable payload already lives in balls.
CREATE TABLE delivery_outbox (
  match_id text NOT NULL,
  seq bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claim_id uuid,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  published_at timestamptz,
  PRIMARY KEY (match_id, seq),
  FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq)
);

CREATE INDEX delivery_pending ON delivery_outbox (match_id, seq)
  WHERE published_at IS NULL;
CREATE INDEX delivery_retention ON delivery_outbox (published_at)
  WHERE published_at IS NOT NULL;

CREATE FUNCTION enqueue_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO delivery_outbox (match_id, seq) VALUES (NEW.match_id, NEW.seq);
  RETURN NEW;
END;
$$;

CREATE TRIGGER enqueue_delivery_after_insert AFTER INSERT ON balls
  FOR EACH ROW EXECUTE FUNCTION enqueue_delivery();
