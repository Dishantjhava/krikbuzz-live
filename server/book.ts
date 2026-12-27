import type { Pool } from 'pg';
import { finished, type Match, type Ball } from '../shared/cricket.ts';
import type { Book } from '../shared/book.ts';
// The match row is the pin. Ball history is immutable and its sequence never resets.
export async function bookAt(pool: Pool, m: Match, innings: number): Promise<Book> {
  if (m.seq - m.firstSeq >= 1024) throw Error('Evidence window too large');
  const rows = await pool.query<{ event: Ball }>(
    'SELECT event FROM balls WHERE match_id=$1 AND seq BETWEEN $2 AND $3 ORDER BY seq LIMIT 1024',
    [m.id, m.firstSeq, m.seq],
  );
  if (
    rows.rows.length !== m.seq - m.firstSeq + 1 ||
    rows.rows.some(({ event }, i) => event.seq !== m.firstSeq + i || event.round !== m.round)
  )
    throw Error('Incomplete evidence');
  const balls = rows.rows.map((r) => r.event).filter((b) => b.innings === innings);
  const target = innings === 2 ? m.innings[0]!.runs + 1 : undefined;
  const snapshot = m.innings[innings - 1]!;
  if (
    (balls.at(-1)?.score ?? 0) !== snapshot.runs ||
    (balls.at(-1)?.wickets ?? 0) !== snapshot.wickets ||
    balls.filter((b) => b.legal).length !== snapshot.legal
  )
    throw Error('Score mismatch');
  return {
    matchId: m.id,
    team: snapshot.team,
    round: m.round,
    innings,
    through: m.seq,
    balls,
    target,
    ended: finished(snapshot, target),
  };
}
