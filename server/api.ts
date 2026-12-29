import Fastify from 'fastify';
import type { Socket } from 'node:net';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import type { Pool } from 'pg';
import { installAuth } from './auth.ts';
import { matchClock } from './match-clock.ts';
import { advance, after, snapshotBatch } from './matches.ts';
import { installPredictions } from './predictions.ts';
import { installLeaderboard } from './leaderboard.ts';
import { installChat } from './chat.ts';
import { installInsights } from './insights.ts';
import { capacity } from './capacity.ts';
import { installAsk } from './ask.ts';

export async function createApi(
  pool: Pool,
  secret: string,
  chat?: Parameters<typeof installChat>[3],
  ai?: Parameters<typeof installAsk>[2],
  limits = capacity({}),
) {
  const app = Fastify({
    bodyLimit: 16_384,
    trustProxy: limits.proxies ?? false,
    logger: { level: 'warn', redact: ['req.headers.authorization', 'req.body'] },
  });
  // Browsers can preconnect without sending a request. Node's HTTP close
  // can wait for these sockets even after idle keep-alives have drained.
  const unused = new Set<Socket>();
  let closing = false;
  app.server.on('connection', (socket) => {
    if (closing) return socket.destroy();
    unused.add(socket);
    function release() {
      unused.delete(socket);
      socket.off('close', release);
      socket.off('data', release);
    }
    socket.once('close', release);
    socket.once('data', release);
  });
  app.addHook('preClose', async () => {
    closing = true;
    for (const socket of unused) {
      if (socket.bytesRead === 0) socket.destroy();
    }
  });
  await app.register(jwt, { secret });
  await app.register(rateLimit, { global: false });
  await installAuth(app, pool);
  installPredictions(app, pool);
  installLeaderboard(app, pool);
  installInsights(app, pool, limits.streams);
  installAsk(app, pool, ai);
  installChat(app, pool, secret, chat);
  app.get('/api/health', async () => ({ status: 'ok' }));
  const time = matchClock(pool);
  app.get('/api/clock', async (_, reply) => {
    reply.header('cache-control', 'no-store');
    const serverMs = await time();
    if (serverMs === undefined) return reply.code(503).send({ error: 'Clock unavailable' });
    return { serverMs };
  });
  const readMatches = snapshotBatch(pool);
  app.get('/api/matches', async (_, reply) => {
    reply.header('cache-control', 'no-store');
    return { matches: await readMatches() };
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
