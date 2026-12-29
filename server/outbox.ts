import type { Pool } from 'pg';
import { ops } from './operations.ts';
import type { FastifyBaseLogger } from 'fastify';
import type { Ball } from '../shared/cricket.ts';

type Claim = { matchId: string; ball: Ball; claimId: string; failures: number };
export type Delivery = Omit<Claim, 'failures'> & {
  verifyHead: (missing: boolean) => Promise<boolean>;
};
type Log = Pick<FastifyBaseLogger, 'warn' | 'error'>;
type Publish = (delivery: Delivery) => Promise<number | void>;

// Log error classes and driver codes without serializing URLs, payloads or credentials.
function reason(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name;
}

// Choose the head BEFORE checking its delay. A busy or failing head blocks
// its own match, even when other workers are looking for eligible rows.
async function claim(pool: Pool) {
  const { rows } = await pool.query<Claim>(`
    WITH candidate AS (
      SELECT o.match_id, o.seq
      FROM matches m
      CROSS JOIN LATERAL (
        SELECT seq FROM delivery_outbox
        WHERE match_id=m.id AND published_at IS NULL ORDER BY seq LIMIT 1
      ) head
      JOIN delivery_outbox o ON o.match_id=m.id AND o.seq=head.seq
      WHERE o.published_at IS NULL AND o.available_at <= statement_timestamp()
      ORDER BY o.available_at, o.match_id
      LIMIT 1 FOR UPDATE OF o SKIP LOCKED
    )
    UPDATE delivery_outbox o
    SET claim_id=gen_random_uuid(), available_at=clock_timestamp()+interval '5 seconds'
    FROM candidate c JOIN balls b USING (match_id,seq)
    WHERE o.match_id=c.match_id AND o.seq=c.seq
    RETURNING o.match_id AS "matchId", b.event AS ball,
              o.claim_id AS "claimId", o.failures`);
  return rows[0];
}

// Five fast retries, then a slow recovery probe every 15–30s. Never skip a ball.
export function retryDelay(failures: number) {
  const ceiling = failures < 5 ? 200 * 2 ** failures : 30_000;
  return Math.floor(((1 + Math.random()) * ceiling) / 2);
}

export async function publishNext(pool: Pool, publish: Publish, log: Log) {
  const row = await claim(pool);
  if (!row) return false;
  const { matchId, ball, claimId, failures } = row;
  const identity = [matchId, ball.seq, claimId];
  // Only the live owner of the oldest pending row may repair a Redis mismatch.
  async function verifyHead(missing: boolean) {
    const result = await pool.query(
      `SELECT 1 FROM delivery_outbox
       WHERE match_id=$1 AND seq=$2 AND claim_id=$3 AND available_at > clock_timestamp()
         AND published_at IS NULL
         AND seq=(SELECT min(seq) FROM delivery_outbox WHERE match_id=$1 AND published_at IS NULL)`,
      identity,
    );
    if (!result.rowCount) return false;
    if (!missing)
      log.warn(
        { matchId, seq: ball.seq },
        'Redis sequence mismatch, rechecking before publication',
      );
    return true;
  }
  // The claim statement has committed and returned its connection to the pool.
  try {
    await publish({ matchId, ball, claimId, verifyHead });
  } catch (error) {
    const delay = retryDelay(failures);
    const result = await pool.query(
      `UPDATE delivery_outbox SET claim_id=NULL, failures=failures+1,
         available_at=clock_timestamp()+$4 * interval '1 millisecond'
       WHERE match_id=$1 AND seq=$2 AND claim_id=$3`,
      [...identity, delay],
    );
    if (result.rowCount) {
      log.warn(
        {
          matchId,
          seq: ball.seq,
          failures: failures + 1,
          retryMs: delay,
          reason: reason(error),
        },
        'Redis publication deferred',
      );
    }
    return true;
  }
  // A database error here leaves a retryable lease, even if Redis already sent it.
  const ack = await pool.query(
    `UPDATE delivery_outbox SET published_at=clock_timestamp(), claim_id=NULL
     WHERE match_id=$1 AND seq=$2 AND claim_id=$3
     RETURNING extract(epoch FROM published_at-created_at)*1000 AS delay_ms`,
    identity,
  );
  if (ack.rows?.[0]) ops.publicationMs.observe(Number(ack.rows[0].delay_ms));
  if (!ack.rowCount) log.warn({ matchId, seq: ball.seq }, 'Outbox claim superseded');
  return true;
}

export async function prunePublished(pool: Pool) {
  return pool.query(`
    DELETE FROM delivery_outbox WHERE (match_id,seq) IN (
      SELECT match_id,seq FROM delivery_outbox
      WHERE published_at < statement_timestamp() - interval '7 days'
      ORDER BY published_at LIMIT 1000 FOR UPDATE SKIP LOCKED
    )`);
}

export function startOutbox(pool: Pool, publish: Publish, log: Log) {
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void>;
  let nextCleanup = 0;

  async function tick() {
    let delay = 50;
    try {
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 60_000;
        await prunePublished(pool);
      }
      if (!stopping && (await publishNext(pool, publish, log))) delay = 0;
    } catch (error) {
      log.error({ reason: reason(error) }, 'Outbox database operation failed');
      delay = 1000;
    } finally {
      if (!stopping)
        timer = setTimeout(() => {
          active = tick();
        }, delay);
    }
  }
  active = tick();
  return async () => {
    stopping = true;
    clearTimeout(timer);
    await active;
  };
}
