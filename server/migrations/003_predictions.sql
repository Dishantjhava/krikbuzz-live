CREATE TABLE prediction_windows (
  match_id text NOT NULL REFERENCES matches(id),
  round_no integer NOT NULL CHECK (round_no > 0),
  innings smallint NOT NULL CHECK (innings BETWEEN 1 AND 2),
  over_no smallint NOT NULL CHECK (over_no BETWEEN 1 AND 20),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked', 'void')),
  closed_seq bigint,
  PRIMARY KEY (match_id, round_no, innings, over_no),
  FOREIGN KEY (match_id, closed_seq) REFERENCES balls(match_id, seq),
  CHECK ((status = 'open') = (closed_seq IS NULL))
);

CREATE UNIQUE INDEX one_open_window ON prediction_windows (match_id) WHERE status = 'open';

CREATE TABLE predictions (
  match_id text NOT NULL,
  round_no integer NOT NULL,
  innings smallint NOT NULL,
  over_no smallint NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (match_id, round_no, innings, over_no, user_id),
  FOREIGN KEY (match_id, round_no, innings, over_no)
    REFERENCES prediction_windows(match_id, round_no, innings, over_no)
);

-- The simulator writes the ball before its snapshot in the same transaction.
-- Reuse this transition for existing matches without replaying their history.
CREATE FUNCTION sync_prediction_window(mid text, score jsonb) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  head bigint := (score->>'seq')::bigint;
  rnd integer := (score->>'round')::integer;
  inn integer := jsonb_array_length(score->'innings');
  batting jsonb := score->'innings'->-1;
  played integer := 0;
  target_round integer := rnd;
  target_innings integer := inn;
  target_over integer;
BEGIN
  IF head > 0 THEN
    -- The first wide already has an over number, even with zero legal balls.
    SELECT (event->>'over')::integer INTO played FROM balls
      WHERE match_id = mid AND seq = head
        AND (event->>'round')::integer = rnd AND (event->>'innings')::integer = inn
        AND (event->>'over')::integer BETWEEN 1 AND 20;
    IF NOT FOUND THEN
      -- An imported snapshot may precede its history. Never guess a window
      -- or leave a previous offer open on an inconsistent score update.
      IF EXISTS (SELECT 1 FROM prediction_windows WHERE match_id = mid AND status = 'open') THEN
        RAISE EXCEPTION 'Missing or inconsistent delivery for prediction window';
      END IF;
      RETURN;
    END IF;
  END IF;

  -- Mirror finished() in shared/cricket.ts. The snapshot changes innings or
  -- rounds only on the following delivery, so offer that opener in the gap.
  IF (batting->>'legal')::integer >= 120 OR (batting->>'wickets')::integer >= 10
     OR (inn = 2 AND (batting->>'runs')::integer > (score->'innings'->0->>'runs')::integer) THEN
    target_round := rnd + CASE WHEN inn = 2 THEN 1 ELSE 0 END;
    target_innings := CASE WHEN inn = 2 THEN 1 ELSE 2 END;
    target_over := 1;
  ELSE
    target_over := played + 1;
  END IF;

  -- Conflicts with admissions holding FOR SHARE. A premature innings end
  -- voids an outstanding offer for an over that will never start.
  UPDATE prediction_windows
  SET status = CASE WHEN (round_no, innings, over_no) = (rnd, inn, played)
                    THEN 'locked' ELSE 'void' END,
      closed_seq = head
  WHERE match_id = mid AND status = 'open'
    AND (round_no, innings, over_no) <> (target_round, target_innings, target_over);

  IF target_over <= 20 THEN
    INSERT INTO prediction_windows(match_id, round_no, innings, over_no)
    VALUES (mid, target_round, target_innings, target_over)
    ON CONFLICT (match_id, round_no, innings, over_no) DO NOTHING;
  END IF;
END;
$$;

CREATE FUNCTION follow_prediction_score() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_prediction_window(NEW.id, NEW.snapshot);
  RETURN NEW;
END;
$$;

CREATE TRIGGER maintain_prediction_window AFTER INSERT OR UPDATE OF snapshot ON matches
  FOR EACH ROW EXECUTE FUNCTION follow_prediction_score();

SELECT sync_prediction_window(id, snapshot) FROM matches;
