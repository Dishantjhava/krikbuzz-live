import type { Pool } from 'pg';
import type { Match, Outcome } from '../shared/cricket.ts';
import { deliver } from '../server/engine.ts';
import { transaction } from '../server/database.ts';

export const dots = (n: number) => Array<0>(n).fill(0);

export async function play(pool: Pool, ...outcomes: Outcome[]) {
  return transaction(pool, async (db) => {
    let match: Match = (await db.query("SELECT snapshot FROM matches WHERE id='demo' FOR UPDATE"))
      .rows[0].snapshot;
    const events = [];
    for (const outcome of outcomes) {
      const next = deliver(match, outcome, new Date().toISOString());
      match = next.match;
      events.push(next.ball);
      await db.query("INSERT INTO balls VALUES ('demo',$1,$2)", [match.seq, next.ball]);
      await db.query("UPDATE matches SET snapshot=$1 WHERE id='demo'", [match]);
    }
    return events;
  });
}

export async function picks(pool: Pool, count = 3) {
  await pool.query(
    `INSERT INTO users(email,name,password_hash)
    SELECT n || '@example.test','Fan ' || n,'disabled' FROM generate_series(1,$1::int) n
    ON CONFLICT DO NOTHING`,
    [count],
  );
  await pool.query(`INSERT INTO predictions(match_id,round_no,innings,over_no,user_id,bucket)
    SELECT match_id,round_no,innings,over_no,id,
      (ARRAY['0-5','6-10','11+'])[1+(split_part(email,'@',1)::int-1)%3]
    FROM prediction_windows CROSS JOIN users WHERE status='open'`);
}
