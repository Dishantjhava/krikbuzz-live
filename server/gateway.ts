import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { WebSocketServer } from 'ws';
import { LiveMatch } from './live.ts';
import { ReplayBudget } from './replay.ts';
import { ChatHub } from './chat-live.ts';
import { ops, track } from './operations.ts';

type Options = { prefix?: string; origins?: string; heartbeatMs?: number; reconcileMs?: number };

function reject(socket: Duplex, status: number) {
  ops.rejected++;
  if (!socket.destroyed) {
    socket.end(
      'HTTP/1.1 ' + status + ' Upgrade rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      () => socket.destroy(),
    );
  }
}

export function installGateway(app: FastifyInstance, pool: Pool, options: Options = {}) {
  const prefix = options.prefix ?? process.env.REDIS_CHANNEL_PREFIX ?? 'match';
  const allowed =
    options.origins ??
    process.env.WS_ALLOWED_ORIGINS ??
    'http://localhost:3000,http://127.0.0.1:3000';
  const origins = new Set(
    allowed
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const server = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 1024,
    maxFragments: 16,
    maxBufferedChunks: 32,
  });
  const rooms = new Map<string, LiveMatch>();
  const chat = new ChatHub(pool, prefix);
  app.server.on('chatCommitted', chat.notify);
  let chatPending = 0;
  const budget = new ReplayBudget();
  const pending = new Set<Duplex>();
  let stopping = false;

  function release(id: string, room: LiveMatch) {
    if (room.pending || room.fans.size) return;
    room.dispose();
    if (rooms.get(id) === room) rooms.delete(id);
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    ops.attempts++;
    socket.on('error', () => socket.destroy());
    if (stopping || pending.size >= 1024) return reject(socket, 503);
    const url = req.url ?? '';
    const path = url.split('?', 1)[0];
    if (path !== '/ws' && path !== '/ws/chat') return reject(socket, 404);
    if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket')
      return reject(socket, 400);
    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin)) return reject(socket, 403);
    if (
      url.length > 256 ||
      url.includes('#') ||
      !url.startsWith(path + '?') ||
      url.indexOf('?', path.length + 1) !== -1
    )
      return reject(socket, 400);
    const query = new URLSearchParams(url.slice(path.length + 1));
    const id = query.get('matchId');
    const since = query.get('since');
    if (
      query.size !== 2 ||
      !id ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
      !since ||
      !/^\d+$/.test(since) ||
      !Number.isSafeInteger(Number(since))
    )
      return reject(socket, 400);

    if (path === '/ws/chat') {
      if (chatPending >= 64) return reject(socket, 503);
      chatPending++;
      socket.pause();
      pending.add(socket);
      const timeout = setTimeout(() => socket.destroy(), 5000);
      try {
        const latest = await chat.boundary(id);
        if (stopping || socket.destroyed) return;
        if (latest === undefined) return reject(socket, 404);
        if (Number(since) > latest) return reject(socket, 409);
        server.handleUpgrade(req, socket, head, (ws) => {
          track(ws, 'chat', Number(since));
          chat.join(id, ws, Number(since));
          socket.resume();
        });
      } catch {
        reject(socket, 503);
      } finally {
        clearTimeout(timeout);
        pending.delete(socket);
        chatPending--;
      }
      return;
    }
    socket.pause();
    pending.add(socket);
    let room = rooms.get(id);
    if (!room || room.disposed) {
      room = new LiveMatch(pool, id, app.log, prefix + ':' + id, budget, options.reconcileMs);
      rooms.set(id, room);
    }
    const match = room;
    const cursor = Number(since);
    const ticket = { through: 0 };
    match.pending++;
    const timer = setTimeout(() => socket.destroy(), 5000);
    const finish = () => {
      if (!pending.delete(socket)) return;
      clearTimeout(timer);
      match.connecting.delete(ticket);
      match.pending--;
      release(id, match);
    };
    socket.once('close', finish);
    try {
      if (!(await match.ready)) return reject(socket, 404);
      if (stopping || socket.destroyed) return;
      // Register before SQL so a concurrent broadcast can raise our target.
      match.connecting.add(ticket);
      const boundary = await match.boundary(cursor);
      if (stopping || socket.destroyed) return;
      // A failed read or overflow may have retired this room during the upgrade.
      if (!match.available) return reject(socket, 503);
      if (cursor > Math.max(boundary, ticket.through)) return reject(socket, 409);
      if (cursor < Math.max(boundary, ticket.through) && budget.full) return reject(socket, 503);
      server.handleUpgrade(req, socket, head, (ws) => {
        track(ws, 'score', cursor);
        match.join(ws, cursor, boundary, ticket.through, () => release(id, match));
        socket.resume();
      });
    } catch {
      reject(socket, 503);
    } finally {
      socket.off('close', finish);
      finish();
    }
  }

  app.server.on('upgrade', upgrade);
  app.get('/ws', async (_, reply) =>
    reply.code(426).header('Upgrade', 'websocket').send({ error: 'WebSocket upgrade required.' }),
  );
  const interval = options.heartbeatMs ?? 30_000;
  let timer: NodeJS.Timeout;
  let sweep = Promise.resolve();
  function heartbeat() {
    sweep = Promise.all([
      chat.heartbeat(),
      ...Array.from(rooms.values(), (room) => room.heartbeat()),
    ]).then(() => {
      if (!stopping) timer = setTimeout(heartbeat, interval);
    });
  }
  timer = setTimeout(heartbeat, interval);

  app.addHook('preClose', async () => {
    stopping = true;
    app.server.off('chatCommitted', chat.notify);
    clearTimeout(timer);
    for (const socket of pending) socket.destroy();
    const draining = Array.from(rooms.values(), (room) => room.shutdown());
    rooms.clear();
    for (const ws of server.clients) ws.close(1001, 'Server shutting down');
    const force = setTimeout(() => {
      for (const ws of server.clients) ws.terminate();
    }, 1000);
    await Promise.all([
      sweep,
      chat.close(),
      ...draining,
      budget.drain(),
      new Promise<void>((resolve) => server.close(() => resolve())),
    ]);
    clearTimeout(force);
    app.server.off('upgrade', upgrade);
  });
}
