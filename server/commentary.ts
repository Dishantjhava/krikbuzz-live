import type { Ball } from '../shared/cricket.ts';
import type { Pool } from 'pg';
import { Generation, promptVersion } from './generation.ts';
import { checkLine, linePrompt } from './commentary-line.ts';
import { frozen, summaryTask } from './recaps.ts';

export function lineTask(b: Ball) {
  return {
    prompt: linePrompt(b),
    check: (raw: string) => checkLine(b, raw),
    validate: (raw: string) => {
      const result = checkLine(b, raw);
      return result.ok ? result.line : undefined;
    },
  };
}
export type Work = {
  match_id: string;
  seq: string;
  claim: string;
  task: 'commentary' | 'summary';
  event: Ball;
};
export async function claim(pool: Pool) {
  // The lease and attempt limit also cover a provider call interrupted by process death.
  const { rows } = await pool.query<Work>(`WITH next AS (
   SELECT match_id,task,seq FROM ai_work WHERE state='pending' AND available_at<=clock_timestamp()
    AND attempts<2 AND created_at>clock_timestamp()-interval '90 seconds'
    ORDER BY task DESC,seq DESC LIMIT 1 FOR UPDATE SKIP LOCKED
 ), taken AS (UPDATE ai_work w SET claim=gen_random_uuid(),attempts=attempts+1,available_at=clock_timestamp()+interval '12 seconds'
 FROM next n WHERE (w.match_id,w.task,w.seq)=(n.match_id,n.task,n.seq)
 RETURNING w.match_id,w.seq,w.task,w.claim)
 SELECT t.*,b.event FROM taken t JOIN balls b USING(match_id,seq)`);
  return rows[0];
}
export async function finish(pool: Pool, w: Work, result: unknown, source: string) {
  return (
    (
      await pool.query(
        `UPDATE ai_work SET state=CASE WHEN $5::jsonb IS NULL THEN 'fallback' ELSE 'ready' END,
  result=$5,source=$6,version=$7,claim=NULL WHERE match_id=$1 AND task=$2 AND seq=$3 AND claim=$4 AND state='pending' AND available_at>clock_timestamp()`,
        [
          w.match_id,
          w.task,
          w.seq,
          w.claim,
          result === undefined ? null : JSON.stringify(result),
          source,
          promptVersion(w.task),
        ],
      )
    ).rowCount === 1
  );
}
export async function processOne(ai: Generation) {
  const w = await claim(ai.pool);
  if (!w) return false;
  const spec =
    w.task === 'summary'
      ? summaryTask((await frozen(ai.pool, w.match_id, Number(w.seq)))!)
      : lineTask(w.event);
  const response = await ai.call(
    w.task,
    spec.prompt,
    undefined,
    'factIds' in spec ? spec.factIds : undefined,
  );
  await finish(
    ai.pool,
    w,
    response.text ? spec.validate(response.text) : undefined,
    ai.provider.source,
  );
  return true;
}
export function startWriter(ai: Generation) {
  let stopped = false,
    timer: NodeJS.Timeout | undefined,
    clean = 0;
  async function tick() {
    let delay = 250;
    try {
      if (Date.now() >= clean) {
        await ai.pool.query(`UPDATE ai_work SET state='fallback',claim=NULL WHERE ctid IN
       (SELECT ctid FROM ai_work WHERE state='pending' AND available_at<=clock_timestamp()
        AND (attempts>=2 OR created_at<=clock_timestamp()-interval '90 seconds') LIMIT 100 FOR UPDATE SKIP LOCKED)`);
        clean = Date.now() + 5000;
      }
      if (!stopped && (await processOne(ai))) delay = 0;
    } catch {
      delay = 1500;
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
