import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer, type Socket } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket, type ClientOptions } from 'ws';
import { createApi } from '../server/api.ts';
import { localConfig } from '../server/database.ts';
import { installGateway } from '../server/gateway.ts';
import { LiveMatch } from '../server/live.ts';
import { advance } from '../server/matches.ts';
import { publishNext, startOutbox } from '../server/outbox.ts';
import { redisPublisher } from '../server/publication.ts';
import * as redis from '../server/redis.ts';
import type { Ball } from '../shared/cricket.ts';
import { testDatabase } from './db.ts';

type Frame =
  (Ball & { matchId: string }) | { type: 'gap'; matchId: string; since: number; through: number };
const log = { warn: vi.fn(), error: vi.fn() };
let db: Awaited<ReturnType<typeof testDatabase>>;
let prefix: string;
let channel: string;
let probe: ReturnType<typeof redis.createRedisClient>;
let publisher: ReturnType<typeof redisPublisher>;
const cleanup: Array<() => Promise<void>> = [];
const clients: WebSocket[] = [];
const path = '/ws?matchId=demo&since=0';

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

async function listen(heartbeatMs?: number) {
  const app = await createApi(db.pool, randomUUID());
  installGateway(app, db.pool, { prefix, heartbeatMs, origins: 'https://fans.example' });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  cleanup.push(() => app.close());
  return { app, url: base.replace('http:', 'ws:') };
}

async function connect(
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

async function generate() {
  await db.pool.query('UPDATE matches SET next_due=now()');
  const ball = await advance(db.pool);
  expect(ball).toBeTruthy();
  return { ...ball!, matchId: 'demo' };
}

async function publish() {
  expect(await publishNext(db.pool, publisher.publish, log)).toBe(true);
}

async function subscribers() {
  return ((await probe.sendCommand(['PUBSUB', 'NUMSUB', channel])) as [string, number])[1];
}

function isBallRead([sql]: readonly unknown[]) {
  return (
    typeof sql === 'object' &&
    sql !== null &&
    'text' in sql &&
    String(sql.text).includes('SELECT event FROM balls')
  );
}

// Pause the next handshake after its SQL boundary was captured, before registration.
function holdBoundary() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = LiveMatch.prototype.boundary;
  let captured: number | undefined;
  vi.spyOn(LiveMatch.prototype, 'boundary').mockImplementationOnce(async function (
    this: LiveMatch,
  ) {
    captured = await original.call(this);
    await wait;
    return captured;
  });
  return { release, captured: () => captured };
}

async function lockBalls() {
  const lock = await db.pool.connect();
  await lock.query('BEGIN');
  await lock.query('LOCK TABLE balls IN ACCESS EXCLUSIVE MODE');
  return async () => {
    await lock.query('ROLLBACK');
    lock.release();
  };
}

it('accepts a public spectator and sends only the original committed ball fields plus matchId', async () => {
  const { app, url } = await listen();
  expect((await app.inject('/api/health')).json()).toEqual({ status: 'ok' });
  expect((await app.inject('/ws')).statusCode).toBe(426);
  const fan = await connect(url, path, { origin: 'https://fans.example' });
  expect(fan.socket.extensions).toBe('');
  const ball = await generate();
  await publish();
  await vi.waitFor(() => expect(fan.frames).toEqual([ball]));
});

it('rejects unknown matches, malformed requests, unsafe or future cursors and disallowed origins', async () => {
  const { url } = await listen();
  for (const [route, status] of [
    ['/ws?matchId=unknown&since=0', 404],
    ['/other?matchId=demo&since=0', 404],
    ['/ws?matchId=demo', 400],
    ['/ws?since=0', 400],
    [path + '&since=0', 400],
    [path + '&token=invalid', 400],
    ['/ws?matchId=demo&since=1', 409],
    ...['', '-1', '1.5', '0x10', '9007199254740992', '%ZZ'].map(
      (value) => ['/ws?matchId=demo&since=' + value, 400] as const,
    ),
  ] as const) {
    await expect(connect(url, route)).rejects.toThrow(String(status));
  }
  await expect(connect(url, path, { origin: 'https://fans.example.evil' })).rejects.toThrow('403');
  await expect(connect(url, path, { origin: 'null' })).rejects.toThrow('403');
  await vi.waitFor(async () => expect(await subscribers()).toBe(0));
});

it('announces a stale cursor explicitly and continues live without replaying history', async () => {
  const { url } = await listen();
  await generate();
  const fan = await connect(url);
  const reads = vi.spyOn(db.pool, 'query');
  await publish();
  const ball = await generate();
  await publish();
  await vi.waitFor(() =>
    expect(fan.frames).toEqual([{ type: 'gap', matchId: 'demo', since: 0, through: 1 }, ball]),
  );
  expect(reads.mock.calls.filter(isBallRead)).toHaveLength(1);
});

it('keeps delayed notifications for an existing fan when a new fan sees a later boundary', async () => {
  const { url } = await listen();
  const first = await connect(url);
  const ball = await generate();
  const later = await connect(url);
  await publish();
  await vi.waitFor(() => expect(first.frames).toEqual([ball]));
  expect(later.frames).toEqual([{ type: 'gap', matchId: 'demo', since: 0, through: 1 }]);
});

it('reports the exact gap for balls processed between the boundary and registration', async () => {
  const { url } = await listen();
  const existing = await connect(url);
  const held = holdBoundary();
  const joining = connect(url);
  try {
    await vi.waitFor(() => expect(held.captured()).toBe(0));
    for (let i = 0; i < 2; i++) {
      await generate();
      await publish();
    }
    await vi.waitFor(() => expect(existing.frames).toHaveLength(2));
  } finally {
    held.release();
  }
  const fan = await joining;
  await vi.waitFor(() =>
    expect(fan.frames).toEqual([{ type: 'gap', matchId: 'demo', since: 0, through: 2 }]),
  );
  const third = await generate();
  await publish();
  await vi.waitFor(() => expect(fan.frames[1]).toEqual(third));
});

it('interrupts a stalled final lookup without advancing any fan or waiting for another ball', async () => {
  const { url } = await listen();
  const joined = vi.spyOn(LiveMatch.prototype, 'join');
  const fan = await connect(url);
  const room = joined.mock.contexts[0] as LiveMatch;
  const state = [...room.fans][0]!;
  const ball = await generate();
  const unlock = await lockBalls();
  try {
    const closed = once(fan.socket, 'close');
    await probe.publish(channel, JSON.stringify(ball));
    const [code, reason] = await closed;
    expect(code).toBe(1013);
    expect(reason.toString()).toContain('verification failed');
    expect(state.cursor).toBe(0);
    expect(fan.frames).toEqual([]);
  } finally {
    await unlock();
  }
  await vi.waitFor(async () => expect(await subscribers()).toBe(0));
  const retry = await connect(url);
  await vi.waitFor(() =>
    expect(retry.frames).toEqual([{ type: 'gap', matchId: 'demo', since: 0, through: 1 }]),
  );
}, 10000);

it('closes an overloaded room, rejects a racing upgrade and exposes the committed range on reconnect', async () => {
  const { url } = await listen();
  const fan = await connect(url);
  const held = holdBoundary();
  const joining = expect(connect(url)).rejects.toThrow('503');
  await vi.waitFor(() => expect(held.captured()).toBe(0));
  const first = await generate();
  await db.pool.query(`INSERT INTO balls(match_id,seq,event)
    SELECT 'demo',s,event || jsonb_build_object('seq',s)
    FROM balls CROSS JOIN generate_series(2,257) s WHERE seq=1`);
  await db.pool.query(`UPDATE matches SET snapshot=jsonb_set(snapshot,'{seq}','257')`);
  const unlock = await lockBalls();
  const reads = vi.spyOn(db.pool, 'query');
  try {
    const closed = once(fan.socket, 'close');
    await probe.publish(channel, JSON.stringify(first));
    await vi.waitFor(() => expect(reads.mock.calls.filter(isBallRead)).toHaveLength(1));
    await Promise.all(
      Array.from({ length: 256 }, (_, i) =>
        probe.publish(channel, JSON.stringify({ ...first, seq: i + 2 })),
      ),
    );
    const [code, reason] = await closed;
    expect(code).toBe(1013);
    expect(reason.toString()).toContain('queue full');
    expect(fan.frames).toEqual([]);
  } finally {
    held.release();
    await unlock();
  }
  await joining;
  const retry = await connect(url);
  await vi.waitFor(() =>
    expect(retry.frames).toEqual([{ type: 'gap', matchId: 'demo', since: 0, through: 257 }]),
  );
  expect(reads.mock.calls.filter(isBallRead)).toHaveLength(1);
  expect(await subscribers()).toBe(1);
});

it('shares one channel across fans, isolates matches and drops the last subscription', async () => {
  await db.pool.query(
    "INSERT INTO matches(id,snapshot) SELECT 'other',snapshot FROM matches WHERE id='demo'",
  );
  const { url } = await listen();
  const fans = await Promise.all(Array.from({ length: 6 }, () => connect(url)));
  const other = await connect(url, '/ws?matchId=other&since=0');
  expect(await subscribers()).toBe(1);
  const reads = vi.spyOn(db.pool, 'query');
  const ball = await generate();
  await publish();
  await vi.waitFor(() => expect(fans.map((f) => f.frames)).toEqual(fans.map(() => [ball])));
  expect(reads.mock.calls.filter(isBallRead)).toHaveLength(1);
  expect(other.frames).toEqual([]);
  fans[0]!.socket.close();
  await once(fans[0]!.socket, 'close');
  expect(await subscribers()).toBe(1);
  for (const fan of fans.slice(1)) fan.socket.close();
  await vi.waitFor(async () => expect(await subscribers()).toBe(0));
  await connect(url, '/ws?matchId=demo&since=1');
  expect(await subscribers()).toBe(1);
});

it('ignores invalid and uncommitted notifications and suppresses duplicate deliveries', async () => {
  const { url } = await listen();
  const fan = await connect(url);
  const reads = vi.spyOn(db.pool, 'query');
  const writer = await db.pool.connect();
  await writer.query('BEGIN');
  try {
    await writer.query(`INSERT INTO balls VALUES ('demo',1,'{"seq":1,"type":"ball"}')`);
    await probe.publish(channel, 'not json');
    const hint = { matchId: 'demo', type: 'ball', seq: 1, score: 999 };
    await probe.publish(channel, JSON.stringify(hint));
    // A second marker with no backing row cannot advance the live cursor either.
    await probe.publish(channel, JSON.stringify({ ...hint, seq: 999 }));
    // The serialized queue cannot start the second read until the first has finished.
    await vi.waitFor(() => expect(reads.mock.calls.filter(isBallRead)).toHaveLength(2));
    expect(fan.frames).toEqual([]);
  } finally {
    await writer.query('ROLLBACK');
    writer.release();
  }
  const first = await generate();
  await probe.publish(channel, JSON.stringify({ ...first, score: 999 }));
  await publish();
  await probe.publish(channel, JSON.stringify(first));
  const second = await generate();
  await publish();
  await vi.waitFor(() => expect(fan.frames).toEqual([first, second]));
});

it('reports a live sequence gap instead of silently skipping a notification', async () => {
  const { url } = await listen();
  const fan = await connect(url);
  await generate();
  const ball = await generate();
  await probe.publish(channel, JSON.stringify(ball));
  await vi.waitFor(() =>
    expect(fan.frames).toEqual([{ type: 'gap', matchId: 'demo', since: 0, through: 1 }, ball]),
  );
});

it('rejects spectator commands and oversized data without simulating a delivery', async () => {
  const { url } = await listen();
  for (const [payload, code] of [
    ['{"type":"simulate"}', 1008],
    ['x'.repeat(1025), 1009],
  ] as const) {
    const { socket } = await connect(url);
    const closed = once(socket, 'close');
    socket.send(payload);
    expect((await closed)[0]).toBe(code);
  }
  expect((await db.pool.query('SELECT * FROM balls')).rowCount).toBe(0);
});

it('times out missing pongs while an answering spectator remains connected', async () => {
  const { url } = await listen(100);
  const good = await connect(url);
  const silent = await connect(url, path, { autoPong: false });
  expect((await once(silent.socket, 'close'))[0]).toBe(1006);
  expect(good.socket.readyState).toBe(WebSocket.OPEN);
});

it('evicts a socket at the send limit without delaying another fan', async () => {
  const joined = vi.spyOn(LiveMatch.prototype, 'join');
  const { url } = await listen();
  const slow = await connect(url);
  const good = await connect(url);
  // Simulate an already-full server send queue on a real TCP connection.
  vi.spyOn(joined.mock.calls[0]![0], 'bufferedAmount', 'get').mockReturnValue(65536);
  const closed = once(slow.socket, 'close');
  const ball = await generate();
  await publish();
  expect((await closed)[0]).toBe(1006);
  await vi.waitFor(() => expect(good.frames).toEqual([ball]));
});

it('rejects new upgrades when Redis is unavailable and releases the failed room', async () => {
  const offline = createServer((socket) => socket.destroy());
  offline.listen(0, '127.0.0.1');
  await once(offline, 'listening');
  const addr = offline.address();
  if (!addr || typeof addr === 'string') throw Error('Missing test port');
  const { url } = await listen();
  vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:' + addr.port);
  try {
    await expect(connect(url)).rejects.toThrow('503');
  } finally {
    vi.unstubAllEnvs();
    offline.close();
  }
  await connect(url);
  expect(await subscribers()).toBe(1);
});

it('restores the shared subscription and reports missed commits after a Redis disconnect', async () => {
  // Hold only this subscriber offline while the real outbox publishes through Redis.
  const target = new URL(probe.options.url!);
  const sockets = new Set<Socket>();
  let online = true;
  const proxy = createServer((socket) => {
    if (!online) return socket.destroy();
    const upstream = createConnection(Number(target.port || 6379), target.hostname);
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    upstream.on('error', () => socket.destroy());
    socket.once('close', () => {
      sockets.delete(socket);
      upstream.destroy();
    });
    upstream.once('close', () => socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  cleanup.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  });
  const address = proxy.address();
  if (!address || typeof address === 'string') throw Error('Missing proxy port');
  const proxied = new URL(target);
  proxied.hostname = '127.0.0.1';
  proxied.port = String(address.port);
  const factory = vi.spyOn(redis, 'createSubscriber');
  const { url } = await listen();
  vi.stubEnv('REDIS_URL', proxied.href);
  const fan = await connect(url).finally(() => vi.unstubAllEnvs());
  online = false;
  for (const socket of sockets) socket.destroy();
  await vi.waitFor(async () => expect(await subscribers()).toBe(0), { interval: 10 });
  await generate();
  await publish();
  online = true;
  await vi.waitFor(
    () => expect(fan.frames).toEqual([{ type: 'gap', matchId: 'demo', since: 0, through: 1 }]),
    { timeout: 4000 },
  );
  expect(await subscribers()).toBe(1);
  const next = await generate();
  await publish();
  await vi.waitFor(() => expect(fan.frames[1]).toEqual(next));
  expect(factory).toHaveBeenCalledTimes(1);
});

it('aborts pending handshakes and drains active work without leaking a subscription or heartbeat', async () => {
  const beats = vi.spyOn(LiveMatch.prototype, 'heartbeat');
  const joins = vi.spyOn(LiveMatch.prototype, 'join');
  const { app, url } = await listen(100);
  const fan = await connect(url);
  const room = joins.mock.contexts[0] as LiveMatch;
  const held = holdBoundary();
  const aborted = expect(connect(url)).rejects.toThrow();
  await vi.waitFor(() => expect(held.captured()).toBe(0));
  await vi.waitFor(() => expect(beats).toHaveBeenCalled());
  const ball = await generate();
  const unlock = await lockBalls();
  const reads = vi.spyOn(db.pool, 'query');
  const closed = once(fan.socket, 'close');
  let done = false;
  let closing: Promise<void> | undefined;
  try {
    await probe.publish(channel, JSON.stringify(ball));
    await vi.waitFor(() => expect(reads.mock.calls.filter(isBallRead)).toHaveLength(1));
    cleanup.pop();
    closing = app.close().then(() => {
      done = true;
    });
    await aborted;
    expect((await closed)[0]).toBe(1001);
    expect(done).toBe(false);
  } finally {
    held.release();
    await unlock();
  }
  await closing;
  expect(joins).toHaveBeenCalledTimes(1);
  expect(room.pending).toBe(0);
  expect(room.fans.size).toBe(0);
  expect(room.disposed).toBe(true);
  expect(fan.frames).toEqual([]);
  expect(app.server.listenerCount('upgrade')).toBe(0);
  const count = beats.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 220));
  expect(beats).toHaveBeenCalledTimes(count);
  expect(await subscribers()).toBe(0);
});

it('closes spectators and releases Redis on Fastify shutdown', async () => {
  const { app, url } = await listen();
  const fan = await connect(url);
  const closed = once(fan.socket, 'close');
  cleanup.pop();
  await app.close();
  expect((await closed)[0]).toBe(1001);
  await vi.waitFor(async () => expect(await subscribers()).toBe(0));
});

it('shares the committed stream across two independent server processes', async () => {
  const url = new URL(localConfig().url);
  url.searchParams.set('options', '-c search_path=' + db.schema);
  await db.pool.query("UPDATE matches SET next_due='infinity'");
  async function boot() {
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        PORT: '0',
        HOST: '127.0.0.1',
        DATABASE_URL: url.href,
        REDIS_CHANNEL_PREFIX: prefix,
      },
    });
    cleanup.push(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
    });
    let address = '';
    child.stdout.on('data', (chunk) => {
      address += chunk.toString();
    });
    await vi.waitFor(() => expect(address).toContain('Krikbuzz Live listening'), {
      timeout: 12000,
    });
    return connect(address.match(/http:\/\/127\.0\.0\.1:\d+/)![0].replace('http:', 'ws:'));
  }
  const fans = await Promise.all([boot(), boot()]);
  expect(await subscribers()).toBe(2);
  await db.pool.query('UPDATE matches SET next_due=now()');
  await vi.waitFor(
    () => expect(fans[0]!.frames[0]).toMatchObject({ type: 'ball', matchId: 'demo', seq: 1 }),
    { timeout: 4000 },
  );
  await vi.waitFor(() => expect(fans[1]!.frames).toEqual(fans[0]!.frames));
}, 20000);

it('measures generation to WebSocket receipt across two gateways', async () => {
  const gateways = await Promise.all([listen(), listen()]);
  const started = new Map<number, number>();
  const samples: number[] = [];
  const n = 10,
    deliveries = 10;
  const fans = await Promise.all(
    Array.from({ length: n }, (_, i) =>
      connect(gateways[i % 2]!.url, path, {}, (frame) => {
        if (frame.type === 'ball') samples.push(performance.now() - started.get(frame.seq)!);
      }),
    ),
  );
  expect(await subscribers()).toBe(2);
  const stop = startOutbox(db.pool, publisher.publish, log);
  try {
    for (let seq = 1; seq <= deliveries; seq++) {
      await db.pool.query('UPDATE matches SET next_due=now()');
      started.set(seq, performance.now());
      expect((await advance(db.pool))?.seq).toBe(seq);
      await vi.waitFor(() => expect(fans.every((f) => f.frames.length >= seq)).toBe(true), {
        timeout: 3000,
        interval: 10,
      });
    }
  } finally {
    await stop();
  }
  let missing = 0,
    duplicates = 0,
    outOfOrder = 0;
  for (const fan of fans) {
    const seqs = fan.frames.flatMap((f) => (f.type === 'ball' ? [f.seq] : []));
    const unique = new Set(seqs);
    missing += Array.from(started.keys()).filter((seq) => !unique.has(seq)).length;
    duplicates += seqs.length - unique.size;
    outOfOrder += seqs.filter((s, i) => i > 0 && s < seqs[i - 1]!).length;
  }
  samples.sort((a, b) => a - b);
  const middle = (samples.length - 1) / 2;
  const report = {
    clients: n,
    deliveries,
    expected: n * deliveries,
    received: samples.length,
    missing,
    duplicates,
    outOfOrder,
    medianMs: (samples[Math.floor(middle)]! + samples[Math.ceil(middle)]!) / 2,
    p95Ms: samples[Math.ceil(0.95 * samples.length) - 1],
    maxMs: samples.at(-1),
  };
  console.log('Local advance start to ws message', report);
  expect(report).toMatchObject({
    received: n * deliveries,
    missing: 0,
    duplicates: 0,
    outOfOrder: 0,
  });
  expect(samples.every(Number.isFinite)).toBe(true);
}, 20000);
