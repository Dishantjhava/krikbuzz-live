import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { oversLimit } from '../shared/cricket.ts';
import { transaction } from './database.ts';

export const predictionInput = z.strictObject({
  innings: z.int().min(1).max(2),
  over: z.int().min(1).max(oversLimit),
  bucket: z.enum(['0-5', '6-10', '11+']),
});
const roundGuard = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .transform(Number)
  .pipe(z.int().max(2147483647))
  .optional();

type Pick = z.infer<typeof predictionInput>;
type Receipt = Pick & { matchId: string; round: number; submittedAt: Date };
const receipt = `match_id AS "matchId", round_no AS round, innings, over_no AS "over",
                 bucket, submitted_at AS "submittedAt"`;

function submit(pool: Pool, matchId: string, userId: string, pick: Pick, expectedRound?: number) {
  return transaction(pool, async (db) => {
    // READ COMMITTED rechecks status after waiting for a concurrent closure.
    // Other fans can hold this same lock until their own inserts commit.
    const {
      rows: [window],
    } = await db.query<{ round: number; innings: number; over: number }>(
      `SELECT round_no AS round, innings, over_no AS "over" FROM prediction_windows
       WHERE match_id=$1 AND status='open' FOR SHARE`,
      [matchId],
    );
    // Over 20 may have no successor. Resolve the match for errors and retries
    // without taking a match lock in the opposite order to the simulator.
    const round =
      window?.round ??
      (
        await db.query<{ round: number }>(
          "SELECT (snapshot->>'round')::int AS round FROM matches WHERE id=$1",
          [matchId],
        )
      ).rows[0]?.round;
    if (round === undefined) return { status: 404, body: { error: 'Match not found.' } };
    if (expectedRound !== undefined && expectedRound !== round)
      return { status: 409, body: { code: 'STALE_ROUND', error: 'Refresh the match round.' } };

    const key = [matchId, round, pick.innings, pick.over, userId];
    if (window && window.innings === pick.innings && window.over === pick.over) {
      const {
        rows: [prediction],
      } = await db.query<Receipt>(
        `INSERT INTO predictions(match_id, round_no, innings, over_no, user_id, bucket)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${receipt}`,
        [...key, pick.bucket],
      );
      if (prediction) return { status: 201, body: { prediction } };
    }
    // A fresh statement can see the winning insert after ON CONFLICT waited.
    // Also return the fan's original receipt on a retry after this over started.
    const {
      rows: [existing],
    } = await db.query<Receipt>(
      `SELECT ${receipt} FROM predictions
       WHERE match_id=$1 AND round_no=$2 AND innings=$3 AND over_no=$4 AND user_id=$5`,
      key,
    );
    if (existing)
      return {
        status: 409,
        body: {
          code: 'DUPLICATE_PREDICTION',
          error: 'Prediction already submitted.',
          prediction: existing,
        },
      };
    return {
      status: 409,
      body: { code: 'WINDOW_CLOSED', error: 'This prediction window is not open.' },
    };
  });
}

export function installPredictions(app: FastifyInstance, pool: Pool) {
  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/predictions',
    { preHandler: app.authenticate },
    async (req, reply) => {
      const input = predictionInput.safeParse(req.body);
      const guard = roundGuard.safeParse(req.headers['x-prediction-round']);
      if (!input.success || !guard.success)
        return reply.code(400).send({ error: 'Invalid prediction or round guard.' });
      const result = await submit(pool, req.params.id, req.account!.id, input.data, guard.data);
      return reply.code(result.status).send(result.body);
    },
  );
}
