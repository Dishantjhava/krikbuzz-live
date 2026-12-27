CREATE TABLE innings_recaps (
 match_id text NOT NULL, round_no integer NOT NULL, innings integer NOT NULL,
 seq bigint NOT NULL, snapshot jsonb NOT NULL,
 PRIMARY KEY(match_id,round_no,innings), UNIQUE(match_id,seq),
 FOREIGN KEY(match_id,seq) REFERENCES balls(match_id,seq)
);

-- Mirror shared/cricket.finished at the final score update, before a later ball rolls over.
CREATE FUNCTION freeze_innings() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 m jsonb := NEW.snapshot;
 i jsonb := m->'innings'->-1;
 n integer := jsonb_array_length(m->'innings');
 s bigint := (m->>'seq')::bigint;
BEGIN
 IF (i->>'legal')::int >= 120 OR (i->>'wickets')::int >= 10 OR
   (n = 2 AND (i->>'runs')::int > (m->'innings'->0->>'runs')::int) THEN
   INSERT INTO innings_recaps(match_id,round_no,innings,seq,snapshot)
   SELECT NEW.id,(m->>'round')::int,n,s,m WHERE EXISTS (
     SELECT 1 FROM balls WHERE match_id=NEW.id AND seq=s
   ) ON CONFLICT DO NOTHING;
   IF FOUND THEN
     INSERT INTO ai_work(match_id,task,seq) VALUES(NEW.id,'summary',s);
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER final_score AFTER UPDATE OF snapshot ON matches FOR EACH ROW
 WHEN (NEW.snapshot->>'seq' IS DISTINCT FROM OLD.snapshot->>'seq')
 EXECUTE FUNCTION freeze_innings();
