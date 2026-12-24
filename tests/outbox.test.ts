import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { localConfig } from '../server/database.ts';
import { advance, after, snapshots } from '../server/matches.ts';
import {
  publishNext,
  prunePublished,
  retryDelay,
  startOutbox,
  type Delivery,
} from '../server/outbox.ts';
import { redisPublisher } from '../server/publication.ts';
import { createRedisClient } from '../server/redis.ts';
import { testDatabase } from './db.ts';

const log = { warn: vi.fn(), error: vi.fn() };
let db: Awaited<ReturnType<typeof testDatabase>>;
let pool: Pool;
let prefix: string;
let subscriber: ReturnType<typeof createRedisClient>;
let publisher: ReturnType<typeof redisPublisher>;
const received: { matchId: string; seq: number }[] = [];

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  vi.clearAllMocks();
  db = await testDatabase();
  pool = db.pool;
  prefix = 'test:' + db.schema;
  received.length = 0;
  publisher = redisPublisher(log.warn, prefix);
  subscriber = createRedisClient(log.error);
  await subscriber.connect();
  await subscriber.subscribe(prefix + ':demo', (message) => received.push(JSON.parse(message)));
});

afterEach(async () => {
  publisher.close();
  try {
    if (subscriber.isReady) {
      await subscriber.unsubscribe();
      await subscriber.del('krikbuzz:last:' + prefix + ':demo');
    }
  } finally {
    subscriber.destroy();
    await db.close();
  }
});

async function generate(n = 1) {
  for (let i = 0; i < n; i++) {
    await pool.query('UPDATE matches SET next_due=now()');
    expect(await advance(pool)).toBeTruthy();
  }
}

async function pending() {
  return (
    await pool.query(`SELECT seq::int, failures FROM delivery_outbox
    WHERE published_at IS NULL ORDER BY seq`)
  ).rows;
}

it('queues the committed ball and score once, including under competing timers', async () => {
  await Promise.all(Array.from({ length: 6 }, () => advance(pool)));
  expect(await pending()).toEqual([{ seq: 1, failures: 0 }]);
  const [snapshot] = await snapshots(pool);
  expect(snapshot?.seq).toBe(1);
  expect(await publishNext(pool, publisher.publish, log)).toBe(true);
  await vi.waitFor(() => expect(received).toEqual([{ ...snapshot!.recent[0], matchId: 'demo' }]));
  expect(await pending()).toEqual([]);
});

it('acknowledges actual Redis subscriber counts of one and zero', async () => {
  await generate(2);
  const counts: number[] = [];
  const send = async (delivery: Delivery) => {
    counts.push(await publisher.publish(delivery));
  };
  await publishNext(pool, send, log);
  await vi.waitFor(() => expect(received.map((b) => b.seq)).toEqual([1]));
  await subscriber.unsubscribe();
  await publishNext(pool, send, log);
  expect(counts).toEqual([1, 0]);
  expect(await pending()).toEqual([]);
});

it('repairs an ahead or lost Redis key only by publishing the live PostgreSQL head', async () => {
  await generate(3);
  const key = 'krikbuzz:last:' + prefix + ':demo';
  await subscriber.set(key, '900');
  await publishNext(pool, publisher.publish, log);
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({ seq: 1 }),
    expect.stringContaining('mismatch'),
  );
  await subscriber.del(key);
  await publishNext(pool, publisher.publish, log);
  await publishNext(pool, publisher.publish, log);
  await vi.waitFor(() => expect(received.map((b) => b.seq)).toEqual([1, 2, 3]));
  expect(await pending()).toEqual([]);
});

it('does not publish or acknowledge if Redis changes during the ownership check', async () => {
  await generate();
  const key = 'krikbuzz:last:' + prefix + ':demo';
  await subscriber.set(key, '41');
  await publishNext(
    pool,
    (delivery) =>
      publisher.publish({
        ...delivery,
        async verifyHead(missing) {
          const current = await delivery.verifyHead(missing);
          await subscriber.set(key, '42');
          return current;
        },
      }),
    log,
  );
  expect(await subscriber.get(key)).toBe('42');
  expect(received).toEqual([]);
  expect(await pending()).toEqual([{ seq: 1, failures: 1 }]);
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({ reason: 'StaleSequence' }),
    expect.any(String),
  );
});

it.each(['success', 'failure'])(
  'ignores a late %s while a newer claim is active',
  async (outcome) => {
    await generate();
    const replacement = gate();
    const finish = gate();
    const read = async () =>
      (
        await pool.query(
          'SELECT claim_id, available_at, failures, published_at FROM delivery_outbox',
        )
      ).rows[0];
    let owner: Promise<boolean> | undefined;
    let before;
    try {
      await publishNext(
        pool,
        async () => {
          await pool.query('UPDATE delivery_outbox SET available_at=now()');
          owner = publishNext(
            pool,
            async (delivery) => {
              replacement.resolve();
              await finish.promise;
              await publisher.publish(delivery);
            },
            log,
          );
          await replacement.promise;
          before = await read();
          if (outcome === 'failure') throw Error('late network failure');
        },
        log,
      );
      expect(await read()).toEqual(before);
    } finally {
      finish.resolve();
      await owner;
    }
    expect(await pending()).toEqual([]);
  },
);

it('hides in-flight inserts and publishes nothing after rollback', async () => {
  const writer = await pool.connect();
  const send = vi.fn();
  try {
    await writer.query('BEGIN');
    await writer.query(`INSERT INTO balls VALUES ('demo',1,'{"seq":1}')`);
    expect((await writer.query('SELECT * FROM delivery_outbox')).rowCount).toBe(1);
    expect(await publishNext(pool, send, log)).toBe(false);
  } finally {
    await writer.query('ROLLBACK');
    writer.release();
  }
  await pool.query("ALTER TABLE matches ADD CHECK ((snapshot->>'seq')::int = 0)");
  await expect(advance(pool)).rejects.toThrow(/check constraint/i);
  expect(await pending()).toEqual([]);
  expect(await after(pool, 'demo', 0)).toEqual([]);
  expect(await publishNext(pool, send, log)).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it('keeps a leased head ahead of concurrent workers while another match progresses', async () => {
  await generate(3);
  const entered = gate();
  const release = gate();
  const first = publishNext(
    pool,
    async (delivery) => {
      entered.resolve();
      await release.promise;
      await publisher.publish(delivery);
    },
    log,
  );
  try {
    await entered.promise;
    await pool.query(
      "INSERT INTO matches(id,snapshot) SELECT 'other',snapshot FROM matches WHERE id='demo'",
    );
    await pool.query("INSERT INTO balls SELECT 'other',seq,event FROM balls WHERE seq=1");
    const send = vi.fn(async (_event: Delivery) => {});
    await Promise.all(Array.from({ length: 8 }, () => publishNext(pool, send, log)));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].matchId).toBe('other');
    // NOWAIT would fail if a transaction still held the head during Redis I/O.
    await pool.query(
      "SELECT * FROM delivery_outbox WHERE match_id='demo' AND seq=1 FOR UPDATE NOWAIT",
    );
  } finally {
    release.resolve();
    await first;
  }
  const other = redisPublisher(log.warn, prefix);
  try {
    await Promise.all(
      [publisher, other].map(async (p) => {
        while (await publishNext(pool, p.publish, log)) {
          /* drain */
        }
      }),
    );
    await vi.waitFor(() => expect(received.map((b) => b.seq)).toEqual([1, 2, 3]));
  } finally {
    other.close();
  }
});

it('blocks later balls during retry and bounds exponential jitter and recovery probes', async () => {
  await generate(2);
  const fail = vi.fn().mockRejectedValue(new Error('offline'));
  await publishNext(pool, fail, log);
  expect(await pending()).toEqual([
    { seq: 1, failures: 1 },
    { seq: 2, failures: 0 },
  ]);
  await pool.query("UPDATE delivery_outbox SET available_at=now()+interval '1 minute' WHERE seq=1");
  expect(await publishNext(pool, fail, log)).toBe(false);
  expect(fail).toHaveBeenCalledTimes(1);
  for (const [index, ceiling] of [200, 400, 800, 1600, 3200, 30000, 30000].entries()) {
    const ms = retryDelay(index);
    expect(ms).toBeGreaterThanOrEqual(ceiling / 2);
    expect(ms).toBeLessThanOrEqual(ceiling);
  }
  expect(retryDelay(10000)).toBeLessThanOrEqual(30000);
});

it('retries the same identity after Redis succeeds but the acknowledgement fails', async () => {
  await generate(2);
  await pool.query('ALTER TABLE delivery_outbox ADD CONSTRAINT crash CHECK (published_at IS NULL)');
  await expect(publishNext(pool, publisher.publish, log)).rejects.toThrow(/crash/);
  expect(await publishNext(pool, publisher.publish, log)).toBe(false);
  await pool.query('ALTER TABLE delivery_outbox DROP CONSTRAINT crash');
  await pool.query('UPDATE delivery_outbox SET available_at=now() WHERE seq=1');
  await publishNext(pool, publisher.publish, log);
  await publishNext(pool, publisher.publish, log);
  await vi.waitFor(() => expect(received.map((b) => b.seq)).toEqual([1, 1, 2]));
  expect(received[0]).toEqual(received[1]);
  expect(await pending()).toEqual([]);
});

it('fences a paused publisher after its lease expires and another worker advances', async () => {
  await generate(2);
  const late = redisPublisher(log.warn, prefix);
  let rejected = false;
  try {
    await publishNext(
      pool,
      async (delivery) => {
        await pool.query('UPDATE delivery_outbox SET available_at=now() WHERE seq=1');
        await publishNext(pool, publisher.publish, log);
        await publishNext(pool, publisher.publish, log);
        await late.publish(delivery).catch((error) => {
          rejected = true;
          throw error;
        });
      },
      log,
    );
    expect(rejected).toBe(true);
    await vi.waitFor(() => expect(received.map((b) => b.seq)).toEqual([1, 2]));
    expect(await pending()).toEqual([]);
    expect(
      (await pool.query('SELECT sum(failures)::int AS n FROM delivery_outbox')).rows[0].n,
    ).toBe(0);
  } finally {
    late.close();
  }
});

it('prunes only old acknowledgements, retaining recent and pending rows and all balls', async () => {
  await generate(3);
  await subscriber.unsubscribe();
  await publishNext(pool, publisher.publish, log);
  await publishNext(pool, publisher.publish, log);
  await pool.query("UPDATE delivery_outbox SET published_at=now()-interval '8 days' WHERE seq=1");
  await pool.query("UPDATE delivery_outbox SET created_at=now()-interval '8 days' WHERE seq=3");
  expect((await prunePublished(pool)).rowCount).toBe(1);
  expect((await pool.query('SELECT seq::int FROM delivery_outbox ORDER BY seq')).rows).toEqual([
    { seq: 2 },
    { seq: 3 },
  ]);
  expect(await after(pool, 'demo', 0)).toHaveLength(3);
});

it('stops scheduling and waits for an in-flight acknowledgement during shutdown', async () => {
  await generate(2);
  const started = gate();
  const finish = gate();
  const stop = startOutbox(
    pool,
    async () => {
      started.resolve();
      await finish.promise;
    },
    log,
  );
  await started.promise;
  const done = stop();
  finish.resolve();
  await done;
  expect(await pending()).toEqual([{ seq: 2, failures: 0 }]);
});

it('reconnects in the same worker when the configured Redis endpoint recovers', async () => {
  const offline = createServer((socket) => socket.destroy());
  offline.listen(0, '127.0.0.1');
  await once(offline, 'listening');
  const address = offline.address();
  if (!address || typeof address === 'string') throw Error('Missing test port');
  vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:' + address.port);
  const stop = startOutbox(pool, publisher.publish, log);
  try {
    await generate(3);
    await vi.waitFor(async () => expect((await pending())[0]?.failures).toBeGreaterThan(0));
    expect(received).toEqual([]);
    vi.unstubAllEnvs();
    await vi.waitFor(async () => expect(await pending()).toEqual([]), { timeout: 3000 });
    await vi.waitFor(() => expect(received.map((b) => b.seq)).toEqual([1, 2, 3]));
  } finally {
    vi.unstubAllEnvs();
    await stop();
    offline.close();
  }
});

// Real server processes use a separate search path and Redis namespace.
function boot(redisUrl?: string) {
  const url = new URL(localConfig().url);
  url.searchParams.set('options', '-c search_path=' + db.schema);
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      DATABASE_URL: url.href,
      REDIS_CHANNEL_PREFIX: prefix,
      ...(redisUrl ? { REDIS_URL: redisUrl } : {}),
    },
  });
  let ready = false;
  child.stdout.on('data', (chunk) => {
    if (chunk.toString().includes('Krikbuzz Live listening')) ready = true;
  });
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  return { stop, ready: () => ready && child.exitCode === null };
}

// With live simulators, either server can win the row lock. Observe the
// committed sequence instead of racing them with a third advance() call.
async function scheduleBall(seq: number) {
  await pool.query("UPDATE matches SET next_due=now() WHERE id='demo'");
  await vi.waitFor(async () => expect((await snapshots(pool))[0]?.seq).toBe(seq), {
    interval: 25,
    timeout: 2000,
  });
}

it('delivers a single ordered stream from two independent server processes', async () => {
  await pool.query("UPDATE matches SET next_due='infinity'");
  const servers = [boot(), boot()];
  try {
    await vi.waitFor(() => expect(servers.every((server) => server.ready())).toBe(true), {
      timeout: 10000,
    });
    for (let seq = 1; seq <= 12; seq++) await scheduleBall(seq);
    await pool.query("UPDATE matches SET next_due='infinity'");
    await vi.waitFor(async () => expect(await pending()).toEqual([]), { timeout: 5000 });
    await vi.waitFor(() =>
      expect(received.map((b) => b.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1)),
    );
  } finally {
    await Promise.all(servers.map((server) => server.stop()));
  }
}, 20000);

it('keeps scoring during a Redis outage and a restarted server drains committed work', async () => {
  const offline = createServer((socket) => socket.destroy());
  offline.listen(0, '127.0.0.1');
  await once(offline, 'listening');
  const addr = offline.address();
  if (!addr || typeof addr === 'string') throw Error('Missing test port');
  const offlineServer = boot('redis://127.0.0.1:' + addr.port);
  try {
    await vi.waitFor(async () => expect((await pending())[0]?.failures).toBeGreaterThan(0), {
      timeout: 10000,
    });
    await scheduleBall(2);
    await pool.query("UPDATE matches SET next_due='infinity'");
    expect((await snapshots(pool))[0]?.seq).toBe(2);
    expect(received).toEqual([]);
  } finally {
    await offlineServer.stop();
    offline.close();
  }
  const restarted = boot();
  try {
    await vi.waitFor(async () => expect(await pending()).toEqual([]), { timeout: 10000 });
    await vi.waitFor(() => expect(received.map((b) => b.seq)).toEqual([1, 2]));
  } finally {
    await restarted.stop();
  }
}, 25000);

it('measures local generation through receipt by one Redis subscriber', async () => {
  const samples: number[] = [];
  const times = new Map<number, number>();
  await subscriber.unsubscribe();
  await subscriber.subscribe(prefix + ':demo', (message) => {
    const seq = JSON.parse(message).seq;
    samples.push(performance.now() - times.get(seq)!);
  });
  const stop = startOutbox(pool, publisher.publish, log);
  try {
    for (let seq = 1; seq <= 20; seq++) {
      await pool.query('UPDATE matches SET next_due=now()');
      times.set(seq, performance.now());
      await advance(pool);
      await vi.waitFor(() => expect(samples).toHaveLength(seq), { interval: 10, timeout: 3000 });
    }
    samples.sort((a, b) => a - b);
    console.log('Local advance start to Redis receipt (ms)', {
      n: samples.length,
      median: (samples[9]! + samples[10]!) / 2,
      p95: samples[18],
      max: samples[19],
    });
    expect(samples.every(Number.isFinite)).toBe(true);
  } finally {
    await stop();
  }
}, 15000);
