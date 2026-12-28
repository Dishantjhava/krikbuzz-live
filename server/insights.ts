import type { FastifyInstance } from 'fastify';
import type { ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { cursor } from './chat.ts';
import { z } from 'zod';
import { frozen, recapReader } from './recaps.ts';

export async function lines(pool: Pool, id: string, before = Number.MAX_SAFE_INTEGER) {
  const q = {
    text: `SELECT seq::float8 AS seq,result AS line,source FROM ai_work WHERE match_id=$1 AND seq<$2
 AND task='commentary' AND state='ready' ORDER BY seq DESC LIMIT 128`,
    values: [id, before],
    query_timeout: 2500,
  };
  return (await pool.query(q)).rows;
}
export function installInsights(app: FastifyInstance, pool: Pool, maximum = 512) {
  const recaps = recapReader(pool);
  app.get('/api/matches/demo/recaps', async (req, reply) => {
    const q = z.strictObject({ through: cursor }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'Invalid sequence.' });
    const book = await frozen(pool, 'demo', q.data.through);
    if (!book) return reply.code(404).send({ error: 'Unknown innings.' });
    return book;
  });
  // One compact rolling snapshot per gateway. No Redis hint is needed for correctness.
  const listeners = new Set<ServerResponse>();
  let last = '',
    timer: NodeJS.Timeout | undefined,
    active: Promise<void> | undefined,
    stopping = false;
  function send(res: ServerResponse, frame: string) {
    if (res.destroyed || res.writableLength + Buffer.byteLength(frame) > 65536) {
      res.destroy();
      listeners.delete(res);
    } else res.write(frame);
  }
  let pulse = 0;
  async function check() {
    try {
      const frame =
        'data: ' +
        JSON.stringify({
          matchId: 'demo',
          lines: await lines(pool, 'demo'),
          recaps: await recaps(),
        }) +
        '\n\n';
      const changed = frame !== last;
      last = frame;
      if (changed || ++pulse >= 20) {
        let n = 0;
        pulse = 0;
        for (const res of listeners) {
          send(res, changed ? frame : ': heartbeat\n\n');
          if (++n % 128 === 0) await yieldTurn();
        }
      }
    } catch {
      for (const res of listeners) res.end();
      listeners.clear();
    } finally {
      active = undefined;
      if (!stopping && listeners.size)
        timer = setTimeout(() => {
          timer = undefined;
          active = check();
        }, 600);
      else last = '';
    }
  }
  app.get<{ Params: { id: string } }>('/api/matches/:id/insights', async (req, reply) => {
    if (req.params.id !== 'demo') return reply.code(404).send({ error: 'Unknown match.' });
    const query = z.strictObject({ before: cursor.optional() }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid cursor.' });
    reply.header('Cache-Control', 'no-store');
    return { matchId: req.params.id, lines: await lines(pool, req.params.id, query.data.before) };
  });
  app.get('/api/matches/demo/insights/live', async (req, reply) => {
    if (stopping || listeners.size >= maximum)
      return reply.header('Retry-After', '5').code(503).send();
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    listeners.add(res);
    res.once('close', () => {
      listeners.delete(res);
      if (!listeners.size) {
        clearTimeout(timer);
        timer = undefined;
        last = '';
      }
    });
    if (last) send(res, last);
    if (!active && !timer) active = check();
  });
  app.addHook('preClose', async () => {
    stopping = true;
    clearTimeout(timer);
    for (const res of listeners) res.end();
    listeners.clear();
    await active;
  });
}
