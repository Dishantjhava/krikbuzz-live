import type { Pool, PoolClient } from 'pg';
import { transaction } from './database.ts';

type Job = {
  match_id: string;
  round_no: number;
  innings: number;
  over_no: number;
  after_user: string | null;
  runs: number | null;
};
const key = 'match_id=$1 AND round_no=$2 AND innings=$3 AND over_no=$4';
const pageSize = 256;

async function scorePage(db: PoolClient, job: Job, id: (string | number)[]) {
  let runs = job.runs;
  if (runs === null) {
    const { rows } = await db.query<{ runs: number }>(
      `
      SELECT sum((b.event->>'runs')::int)::int AS runs
      FROM over_settlements s JOIN prediction_windows w USING(match_id,round_no,innings,over_no)
      JOIN balls b ON b.match_id=s.match_id AND b.seq BETWEEN w.closed_seq AND s.end_seq
        AND (b.event->>'round')::int=s.round_no AND (b.event->>'innings')::int=s.innings
        AND (b.event->>'over')::int=s.over_no
      WHERE s.match_id=$1 AND s.round_no=$2 AND s.innings=$3 AND s.over_no=$4
      GROUP BY s.end_seq,w.closed_seq
      HAVING count(b.event->>'runs')=s.end_seq-w.closed_seq+1`,
      id,
    );
    if (!rows[0]) throw Error('Incomplete over history');
    runs = rows[0].runs;
  }
  const bucket = runs <= 5 ? 1 : runs <= 10 ? 2 : 3;
  // Advance by the selected keys, including any awards already written on a retry.
  const { rows } = await db.query<{ user_id: string }>(
    `
    WITH page AS (
      SELECT user_id, bucket FROM predictions WHERE ${key}
        AND ($5::uuid IS NULL OR user_id > $5)
      ORDER BY user_id LIMIT $6
    ), awards AS (
      INSERT INTO prediction_awards(match_id,round_no,innings,over_no,user_id,points)
      SELECT $1,$2,$3,$4,user_id,
        CASE abs(array_position(ARRAY['0-5','6-10','11+'],bucket)-$7::int)
          WHEN 0 THEN 10 WHEN 1 THEN 3 ELSE 0 END
      FROM page ON CONFLICT DO NOTHING
    )
    SELECT user_id FROM page ORDER BY user_id`,
    [...id, job.after_user, pageSize, bucket],
  );
  await db.query(
    `UPDATE over_settlements SET runs=$5, after_user=$6,
      completed_at=CASE WHEN $7 THEN clock_timestamp() END
    WHERE ${key}`,
    [...id, runs, rows.at(-1)?.user_id ?? job.after_user, rows.length < pageSize],
  );
}

export async function settleNext(pool: Pool) {
  return transaction(pool, async (db) => {
    const {
      rows: [job],
    } = await db.query<Job>(`SELECT * FROM over_settlements
      WHERE completed_at IS NULL AND available_at <= statement_timestamp()
      ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!job) return false;
    const id = [job.match_id, job.round_no, job.innings, job.over_no];
    await db.query('SAVEPOINT batch');
    try {
      await scorePage(db, job, id);
    } catch {
      // Keep the claim until its delay is durable, but undo the entire failed page.
      await db.query('ROLLBACK TO SAVEPOINT batch');
      await db.query(
        `UPDATE over_settlements SET available_at=clock_timestamp()+interval '5 seconds' WHERE ${key}`,
        id,
      );
      return 'deferred';
    }
    return true;
  });
}

export function startSettlement(pool: Pool, warn: (message: string) => void) {
  let stopped = false;
  let timer: NodeJS.Timeout;
  async function tick() {
    let delay = 250;
    try {
      const outcome = await settleNext(pool);
      if (outcome === 'deferred') warn('Settlement batch deferred for five seconds');
      if (outcome) delay = 0;
    } catch {
      warn('Settlement database unavailable');
      delay = 1000;
    }
    if (!stopped)
      timer = setTimeout(() => {
        active = tick();
      }, delay);
  }
  let active = tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}
