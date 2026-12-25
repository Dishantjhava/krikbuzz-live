import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Board } from '../shared/standings.ts';

// One consistent statement. Each round has at most 40 immutable job completions.
const active = `SELECT id, (snapshot->>'round')::int AS round FROM matches WHERE id=$1`;
const completed = `SELECT s.* FROM over_settlements s JOIN active m
  ON m.id=s.match_id AND m.round=s.round_no WHERE s.completed_at IS NOT NULL`;
export async function revision(pool: Pool, id: string) {
  return (
    await pool.query<{ round: number; version: number }>(
      `
    WITH active AS (${active}), done AS (${completed})
    SELECT round,(SELECT count(*)::int FROM done) AS version FROM active`,
      [id],
    )
  ).rows[0];
}

export async function leaderboard(pool: Pool, id: string, limit = 10, offset = 0, user?: string) {
  const { rows } = await pool.query<Board>(
    `
    WITH active AS (${active}), done AS (${completed}),
    scores AS (
      SELECT user_id,sum(points)::int AS points,count(*)::int AS predictions,
        count(*) FILTER (WHERE points=10)::int AS correct
      FROM prediction_awards JOIN done USING(match_id,round_no,innings,over_no)
      GROUP BY user_id
    ), ranked AS (
      SELECT user_id, u.name,points,predictions,correct,
        rank() OVER (ORDER BY points DESC)::int AS rank,
        row_number() OVER (ORDER BY points DESC,user_id) AS pos
      FROM scores JOIN users u ON u.id=user_id
    )
    SELECT id AS "matchId",round,(SELECT count(*)::int FROM done) AS version,
      COALESCE((SELECT json_agg(to_jsonb(r)-'user_id'-'pos' ORDER BY pos)
        FROM ranked r WHERE pos > $3::int AND pos <= $3::int+$2::int),'[]') AS entries,
      EXISTS(SELECT FROM ranked WHERE pos > $3::int+$2::int) AS more,
      (SELECT to_jsonb(r)-'user_id'-'pos' FROM ranked r WHERE user_id=$4::uuid) AS me
    FROM active`,
    [id, limit, offset, user],
  );
  return rows[0];
}

const query = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9]\d?$/)
    .transform(Number)
    .pipe(z.int().max(50))
    .optional(),
  offset: z
    .string()
    .regex(/^(0|[1-9]\d{0,6})$/)
    .transform(Number)
    .optional(),
});

export function installLeaderboard(app: FastifyInstance, pool: Pool) {
  app.get<{ Params: { id: string } }>(
    '/api/matches/:id/leaderboard',
    {
      preHandler: async function (req, reply) {
        if (req.headers.authorization !== undefined) await app.authenticate(req, reply);
      },
    },
    async (req, reply) => {
      reply.header('cache-control', 'private, no-store');
      const input = query.safeParse(req.query);
      if (!input.success) return reply.code(400).send({ error: 'Invalid leaderboard page.' });
      const { limit, offset } = input.data;
      const result = await leaderboard(pool, req.params.id, limit, offset, req.account?.id);
      if (!result) return reply.code(404).send({ error: 'Match not found.' });
      return result;
    },
  );
}
