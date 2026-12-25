CREATE TABLE over_settlements (
  match_id text NOT NULL,
  round_no integer NOT NULL,
  innings smallint NOT NULL,
  over_no smallint NOT NULL,
  end_seq bigint NOT NULL,
  runs integer CHECK (runs >= 0),
  after_user uuid,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  PRIMARY KEY (match_id, round_no, innings, over_no),
  FOREIGN KEY (match_id, round_no, innings, over_no)
    REFERENCES prediction_windows(match_id, round_no, innings, over_no),
  FOREIGN KEY (match_id, end_seq) REFERENCES balls(match_id, seq),
  CHECK (completed_at IS NULL OR runs IS NOT NULL)
);

CREATE INDEX pending_settlements ON over_settlements(available_at) WHERE completed_at IS NULL;

CREATE TABLE prediction_awards (
  match_id text NOT NULL,
  round_no integer NOT NULL,
  innings smallint NOT NULL,
  over_no smallint NOT NULL,
  user_id uuid NOT NULL,
  points smallint NOT NULL CHECK (points IN (0,3,10)),
  awarded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (match_id, round_no, innings, over_no, user_id),
  FOREIGN KEY (match_id, round_no, innings, over_no, user_id)
    REFERENCES predictions(match_id, round_no, innings, over_no, user_id),
  FOREIGN KEY (match_id, round_no, innings, over_no)
    REFERENCES over_settlements(match_id, round_no, innings, over_no)
);

CREATE FUNCTION ends_over(ball jsonb, score jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT ((ball->>'legal')::boolean AND (ball->>'position')::int = 6)
      OR (ball->>'wickets')::int = 10
      OR ((ball->>'innings')::int = 2 AND
          (ball->>'score')::int > (score->'innings'->0->>'runs')::int)
$$;

-- PostgreSQL runs this AFTER trigger after maintain_prediction_window by name.
-- A one-ball chase can lock and finish a window in the same snapshot update.
CREATE FUNCTION queue_finished_over() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  last_ball jsonb;
BEGIN
  SELECT event INTO last_ball FROM balls
    WHERE match_id = NEW.id AND seq = (NEW.snapshot->>'seq')::bigint;
  IF ends_over(last_ball, NEW.snapshot) THEN
    INSERT INTO over_settlements(match_id, round_no, innings, over_no, end_seq)
      SELECT match_id, round_no, innings, over_no, (NEW.snapshot->>'seq')::bigint
      FROM prediction_windows WHERE match_id = NEW.id AND status = 'locked'
        AND round_no = (last_ball->>'round')::int AND innings = (last_ball->>'innings')::int
        AND over_no = (last_ball->>'over')::int
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER settle_after_score AFTER UPDATE OF snapshot ON matches
  FOR EACH ROW EXECUTE FUNCTION queue_finished_over();

-- Upgrade locked M1 windows. A later over/innings/round proves completion.
-- Only the current head needs the current snapshot to check a chase.
WITH history AS (
  SELECT w.match_id, w.round_no, w.innings, w.over_no, max(b.seq) AS end_seq
  FROM prediction_windows w JOIN balls b ON b.match_id = w.match_id
    AND (b.event->>'round')::int = w.round_no AND (b.event->>'innings')::int = w.innings
    AND (b.event->>'over')::int = w.over_no AND b.seq >= w.closed_seq
  WHERE w.status = 'locked'
  GROUP BY w.match_id, w.round_no, w.innings, w.over_no
)
INSERT INTO over_settlements(match_id, round_no, innings, over_no, end_seq)
SELECT h.* FROM history h JOIN matches m ON m.id = h.match_id
JOIN balls b ON b.match_id = h.match_id AND b.seq = h.end_seq
WHERE h.end_seq < (m.snapshot->>'seq')::bigint OR ends_over(b.event, m.snapshot);
