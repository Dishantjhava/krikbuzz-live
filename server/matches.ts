import type { Pool } from 'pg';
import type { Ball, Match, Snapshot } from '../shared/cricket.ts';
import { transaction } from './database.ts';
import { deliver, randomOutcome } from './engine.ts';
import { ops } from './operations.ts';

export async function advance(pool: Pool) {
  return transaction(pool, async (db) => {
    // The due check and row lock arbitrate between timers on multiple instances.
    const {
      rows: [row],
    } = await db.query<{ snapshot: Match; at: Date }>(`
      SELECT snapshot, clock_timestamp() AS at FROM matches
      WHERE id='demo' AND next_due <= clock_timestamp()
      FOR UPDATE SKIP LOCKED`);
    if (!row) return null;
    const { match, ball } = deliver(row.snapshot, randomOutcome(), row.at.toISOString());
    await db.query('INSERT INTO balls(match_id,seq,event) VALUES ($1,$2,$3)', [
      match.id,
      ball.seq,
      ball,
    ]);
    await db.query(
      `UPDATE matches SET snapshot=$1,
       next_due=clock_timestamp()+interval '2500 milliseconds' WHERE id=$2`,
      [match, match.id],
    );
    return ball;
  });
}

// Batch requests arriving before the next check phase. Detach before SQL
// starts so later callers never join an older transaction snapshot.
export function snapshotBatch(pool: Pool) {
  let pending: Promise<Snapshot[]> | undefined;
  return () => (pending ??= new Promise<Snapshot[]>((resolve) => {
    setImmediate(() => {
      pending = undefined;
      resolve(snapshots(pool));
    });
  }));
}

export async function snapshots(pool: Pool): Promise<Snapshot[]> {
  // One statement sees the same committed state for both the score and recent history.
  const { rows } = await pool.query<{ snapshot: Match; recent: Ball[] }>(`
    SELECT snapshot, ARRAY(
      SELECT event FROM balls WHERE match_id=m.id ORDER BY seq DESC LIMIT 48
    ) AS recent FROM matches AS m ORDER BY m.id`);
  return rows.map((r) => ({
    ...r.snapshot,
    recent: r.recent.reverse().filter((b) => b.round === r.snapshot.round),
  }));
}

export async function after(pool: Pool, id: string, since: number) {
  const { rows } = await pool.query<{ event: Ball }>(
    `
    SELECT event FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq`,
    [id, since],
  );
  return rows.map((row) => row.event);
}

export function startSimulator(pool: Pool, onError: (error: unknown) => void) {
  let failures = 0;
  let stopped = false;
  let timer: NodeJS.Timeout;
  async function check() {
    try {
      await advance(pool);
      ops.lastPollMs = Date.now();
      failures = 0;
    } catch (error) {
      failures = Math.min(failures + 1, 5);
      ops.simulationFailures++;
      onError(error);
    } finally {
      if (!stopped)
        timer = setTimeout(() => {
          active = check();
        }, failures ? 150 * 2 ** failures + Math.floor(Math.random() * 150) : 150);
    }
  }
  let active = check();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}
