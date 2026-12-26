CREATE TABLE ai_work (
 match_id text NOT NULL, seq bigint NOT NULL, task text NOT NULL CHECK(task IN ('commentary','summary')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT CASE WHEN current_setting('krikbuzz.generate',true)='on' THEN 'pending' ELSE 'fallback' END
 CHECK(state IN ('pending','fallback','ready')),
 available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 claim uuid, attempts integer NOT NULL DEFAULT 0, result jsonb, source text, version text,
 PRIMARY KEY(match_id,task,seq), FOREIGN KEY(match_id,seq) REFERENCES balls(match_id,seq)
);
CREATE INDEX ai_due ON ai_work(available_at) WHERE state='pending';
CREATE INDEX ai_recent ON ai_work(match_id,task,seq DESC) WHERE state='ready';
CREATE FUNCTION enqueue_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO ai_work(match_id,seq,task) VALUES(NEW.match_id,NEW.seq,'commentary');
 RETURN NEW;
END $$;
CREATE TRIGGER ball_line AFTER INSERT ON balls FOR EACH ROW EXECUTE FUNCTION enqueue_line();

-- Distinct daily lanes isolate interactive work from automatic generation.
CREATE TABLE ai_usage (
 day date, task text, reserved integer NOT NULL, calls integer NOT NULL,
 PRIMARY KEY(day,task)
);
CREATE TABLE ai_control (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 cooldown timestamptz NOT NULL DEFAULT '-infinity');
INSERT INTO ai_control DEFAULT VALUES;
