import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import type { Pool } from 'pg';
import { installAuth } from './auth.ts';
import { advance, after, snapshots } from './matches.ts';
import { installPredictions } from './predictions.ts';
import { installLeaderboard } from './leaderboard.ts';

export async function createApi(pool: Pool, secret: string) {
  const app = Fastify({
    bodyLimit: 16_384,
    logger: { level: 'warn', redact: ['req.headers.authorization', 'req.body'] },
  });
  await app.register(jwt, { secret });
  await app.register(rateLimit, { global: false });
  await installAuth(app, pool);
  installPredictions(app, pool);
  installLeaderboard(app, pool);
  app.get('/api/health', async () => ({ status: 'ok' }));
  app.get('/api/matches', async (_, reply) => {
    reply.header('cache-control', 'no-store');
    return { matches: await snapshots(pool) };
  });

  app.get<{ Params: { id: string }; Querystring: { since?: string } }>(
    '/api/matches/:id/balls',
    async (req, reply) => {
      if (req.params.id !== 'demo') return reply.code(404).send({ error: 'Match not found.' });
      const since = req.query.since ?? '0';
      if (!/^\d+$/.test(since) || !Number.isSafeInteger(Number(since))) {
        return reply.code(400).send({ error: 'since must be a non-negative integer.' });
      }
      return { balls: await after(pool, req.params.id, Number(since)) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/simulate',
    { preHandler: app.authenticate },
    async (req, reply) => {
      if (req.account?.role !== 'admin')
        return reply.code(403).send({ error: 'Admin access required.' });
      if (req.params.id !== 'demo') return reply.code(404).send({ error: 'Match not found.' });
      // The demo runs continuously. An admin can request a due tick, never a second timer.
      return { status: 'running', ball: await advance(pool) };
    },
  );

  app.setErrorHandler((error, req, reply) => {
    const status = error instanceof Error && 'statusCode' in error ? Number(error.statusCode) : 500;
    if (status >= 400 && status < 500)
      return reply.code(status).send({
        error: status === 429 ? 'Too many requests. Try again shortly.' : 'Invalid request.',
      });
    req.log.error({ err: error }, 'API error');
    return reply.code(500).send({ error: 'Could not complete your request.' });
  });
  return app;
}
