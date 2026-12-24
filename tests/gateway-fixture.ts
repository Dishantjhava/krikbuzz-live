import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { WebSocket, type ClientOptions } from 'ws';
import { createApi } from '../server/api.ts';
import { installGateway } from '../server/gateway.ts';
import { advance } from '../server/matches.ts';
import { publishNext } from '../server/outbox.ts';
import { redisPublisher } from '../server/publication.ts';
import * as redis from '../server/redis.ts';
import type { Ball } from '../shared/cricket.ts';
import { testDatabase } from './db.ts';

export type Frame = Ball & { matchId: string };
export const log = { warn: vi.fn(), error: vi.fn() };
export let db: Awaited<ReturnType<typeof testDatabase>>;
export let prefix: string;
export let channel: string;
export let probe: ReturnType<typeof redis.createRedisClient>;
export let publisher: ReturnType<typeof redisPublisher>;
export const cleanup: Array<() => Promise<void>> = [];
const clients: WebSocket[] = [];
export const path = '/ws?matchId=demo&since=0';

beforeEach(async () => {
  db = await testDatabase();
  prefix = 'test:' + db.schema;
  channel = prefix + ':demo';
  publisher = redisPublisher(log.warn, prefix);
  probe = redis.createRedisClient(log.error);
  await probe.connect();
});

afterEach(async () => {
  for (const socket of clients.splice(0)) socket.terminate();
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  publisher.close();
  try {
    await probe.del('krikbuzz:last:' + channel);
  } finally {
    probe.destroy();
    await db.close();
  }
});

export async function listen(heartbeatMs?: number, reconcileMs = 60_000) {
  const app = await createApi(db.pool, randomUUID());
  installGateway(app, db.pool, {
    prefix,
    heartbeatMs,
    reconcileMs,
    origins: 'https://fans.example',
  });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  cleanup.push(() => app.close());
  return { app, url: base.replace('http:', 'ws:') };
}

export async function connect(
  url: string,
  route = path,
  options: ClientOptions = {},
  record?: (frame: Frame) => void,
) {
  const socket = new WebSocket(url + route, { handshakeTimeout: 6000, ...options });
  clients.push(socket);
  const frames: Frame[] = [];
  socket.on('message', (raw) => {
    const frame: Frame = JSON.parse(raw.toString());
    frames.push(frame);
    record?.(frame);
  });
  await once(socket, 'open');
  return { socket, frames };
}

export async function generate() {
  await db.pool.query('UPDATE matches SET next_due=now()');
  const ball = await advance(db.pool);
  expect(ball).toBeTruthy();
  return { ...ball!, matchId: 'demo' };
}

export async function publish() {
  expect(await publishNext(db.pool, publisher.publish, log)).toBe(true);
}

export async function subscribers() {
  return ((await probe.sendCommand(['PUBSUB', 'NUMSUB', channel])) as [string, number])[1];
}

export function isReplayRead([sql]: readonly unknown[]) {
  return (
    typeof sql === 'object' && sql !== null && 'text' in sql && String(sql.text).includes('seq>$2')
  );
}

export function isBallRead([sql]: readonly unknown[]) {
  return (
    typeof sql === 'object' &&
    sql !== null &&
    'text' in sql &&
    String(sql.text).includes('SELECT event FROM balls') &&
    String(sql.text).includes('seq=$2')
  );
}

export async function lockBalls() {
  const lock = await db.pool.connect();
  await lock.query('BEGIN');
  await lock.query('LOCK TABLE balls IN ACCESS EXCLUSIVE MODE');
  return async () => {
    await lock.query('ROLLBACK');
    lock.release();
  };
}
