import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { WebSocket } from 'ws';
import { localConfig } from '../../server/database.ts';
import { after, advance } from '../../server/matches.ts';
import { createRedisClient } from '../../server/redis.ts';
import type { Ball } from '../../shared/cricket.ts';
import { testDatabase } from '../db.ts';
import { epoch, measure } from './metrics.ts';

export async function until(
  check: () => boolean | Promise<boolean>,
  reason: string,
  timeout = 10000,
) {
  const end = performance.now() + timeout;
  while (!(await check())) {
    if (performance.now() >= end) throw Error(reason);
    await delay(20);
  }
}
export async function save(name: string, report: unknown) {
  const directory =
    process.env.KRIKBUZZ_TEST_REPORTS === 'local' ? 'test-results/scale' : 'benchmarks';
  await mkdir(directory, { recursive: true });
  await writeFile(directory + '/' + name + '.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}

export class Client {
  constructor(
    readonly protocol?: string,
    private control?: (event: any, at: number) => void,
  ) {}
  socket?: WebSocket;
  cursor = 0;
  unexpected = 0;
  failures = 0;
  attempts = 0;
  expectedClose = false;
  opened: number[] = [];
  receipts: { event: Ball & { matchId: string }; at: number }[] = [];
  suppressed = 0;
  invalid = 0;
  async connect(base: string) {
    this.attempts++;
    const start = performance.now();
    const socket = new WebSocket(base + '/ws?matchId=demo&since=' + this.cursor, this.protocol, {
      handshakeTimeout: 6000,
    });
    this.socket = socket;
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      if (socket === this.socket && !this.expectedClose) this.unexpected++;
      this.expectedClose = false;
    });
    socket.on('message', (raw) => {
      const at = epoch();
      try {
        const event = JSON.parse(raw.toString());
        if (this.control && event.type !== 'ball') return this.control(event, at);
        if (event.type !== 'ball' || event.matchId !== 'demo' || !Number.isSafeInteger(event.seq))
          throw Error();
        this.receipts.push({ event, at });
        if (event.seq <= this.cursor) this.suppressed++;
        else if (event.seq === this.cursor + 1) this.cursor = event.seq;
      } catch {
        this.invalid++;
      }
    });
    try {
      await once(socket, 'open');
      this.opened.push(performance.now() - start);
    } catch {
      this.failures++;
    }
  }
  async close() {
    const ws = this.socket;
    this.socket = undefined;
    if (!ws || ws.readyState === WebSocket.CLOSED) return;
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    ws.resume();
    ws.close();
    const force = setTimeout(() => ws.terminate(), 1500);
    await closed;
    clearTimeout(force);
  }
}

export function compare(fans: Client[], history: Ball[]) {
  let missing = 0,
    rawDuplicates = 0,
    outOfOrder = 0,
    mismatch = 0,
    received = 0,
    suppressed = 0,
    unexpected = 0,
    invalid = 0,
    applied = 0;
  for (const fan of fans) {
    const seen = new Set<number>();
    let previous = 0;
    for (const { event } of fan.receipts) {
      received++;
      if (seen.has(event.seq)) rawDuplicates++;
      if (event.seq < previous) outOfOrder++;
      seen.add(event.seq);
      previous = event.seq;
      const original = history[event.seq - 1];
      if (!original || !isDeepStrictEqual(event, { ...original, matchId: 'demo' })) mismatch++;
    }
    missing += history.filter((b) => !seen.has(b.seq)).length;
    unexpected += fan.unexpected;
    invalid += fan.invalid;
    suppressed += fan.suppressed;
    applied += fan.cursor;
  }
  return {
    expected: history.length * fans.length,
    received,
    applied,
    missing,
    rawDuplicates,
    suppressed,
    duplicateApplied: rawDuplicates - suppressed,
    outOfOrder,
    mismatch,
    invalid,
    unexpected,
  };
}
export function correct(c: ReturnType<typeof compare>) {
  return (
    c.expected === c.received &&
    c.applied === c.expected &&
    !c.missing &&
    !c.rawDuplicates &&
    !c.outOfOrder &&
    !c.mismatch &&
    !c.invalid &&
    !c.unexpected
  );
}

export async function rig(
  mode: 'live' | 'faults' | 'capacity' | 'day3' | 'checkpoint' | 'ai',
  urls?: { subscriber: string; publisher: string },
) {
  const { url } = localConfig();
  for (const endpoint of [
    url,
    process.env.REDIS_URL || 'redis://127.0.0.1:56379',
    ...Object.values(urls ?? {}),
  ]) {
    const parsed = new URL(endpoint);
    if (parsed.search || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname))
      throw Error('Only loopback services allowed');
  }
  const db = await testDatabase();
  const redis = createRedisClient(() => {});
  const channel = 'load:' + db.schema + ':demo';
  const fans: Client[] = [];
  const servers: ReturnType<typeof spawnServer>[] = [];
  function spawnServer(index: number) {
    const child = fork(new URL('worker.ts', import.meta.url), [], {
      execArgv: ['--import', 'tsx'],
      silent: true,
      env: {
        ...process.env,
        LOAD_MODE: mode,
        LOAD_SCHEMA: db.schema,
        ...(urls
          ? {
              LOAD_PUBLISH_URL: urls.publisher,
              ...(index === 0 ? { REDIS_URL: urls.subscriber } : {}),
            }
          : {}),
      },
    });
    child.stdout?.resume();
    child.stderr?.resume();
    const state = {
      url: '',
      headCheck: 0,
      checks: 0,
      signal: '',
      connections: 0,
      busy: 0,
      metrics: undefined as ReturnType<ReturnType<typeof measure>> | undefined,
      samples: undefined as ReturnType<ReturnType<typeof import('./probe.ts').probe>> | undefined,
    };
    child.on('message', (msg: any) => {
      if (msg.headCheck) {
        state.headCheck = msg.headCheck;
        state.checks++;
        return;
      }
      if (msg.samples) {
        state.samples = msg.samples;
        return;
      }
      if (msg.signal) {
        state.signal = msg.signal;
        return;
      }
      state.url = msg.address.replace('http:', 'ws:');
      state.metrics = msg.metrics;
      state.connections = Math.max(state.connections, msg.connections);
      state.busy = Math.max(state.busy, msg.busy);
    });
    async function stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, 'exit');
      if (child.connected) child.send('stop');
      const limit = setTimeout(() => child.kill(), 6000);
      await closed;
      clearTimeout(limit);
    }
    return { state, child, stop };
  }
  async function start(index: number) {
    const s = spawnServer(index);
    servers[index] = s;
    await until(() => Boolean(s.state.url), 'Server startup failed', 20000);
    if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(s.state.url)) throw Error('Invalid gateway address');
  }
  async function subscriptions() {
    return ((await redis.sendCommand(['PUBSUB', 'NUMSUB', channel])) as [string, number])[1];
  }
  async function close() {
    await Promise.all(fans.map((f) => f.close()));
    await Promise.all(servers.map((s) => s.stop()));
    try {
      if (redis.isReady) await redis.del('krikbuzz:last:' + channel);
    } finally {
      redis.destroy();
      await db.close();
    }
  }
  try {
    await db.pool.query("UPDATE matches SET next_due='infinity'");
    await redis.connect();
    await Promise.all([start(0), start(1)]);
  } catch (error) {
    await close();
    throw error;
  }
  const address = (i: number) => servers[i % 2]!.state.url;
  async function add(n: number) {
    const offset = fans.length;
    const group = Array.from({ length: n }, () => new Client());
    fans.push(...group);
    await Promise.all(group.map((c, i) => c.connect(address(offset + i))));
  }
  async function tick() {
    if (mode === 'live' || mode === 'day3' || mode === 'ai') throw Error('Manual ticks disabled');
    await db.pool.query('UPDATE matches SET next_due=now()');
    const ball = await advance(db.pool);
    if (!ball) throw Error('No committed ball');
    return ball;
  }
  async function caughtUp(seq: number, group = fans) {
    await until(() => group.every((f) => f.cursor === seq), 'Recovery incomplete at ' + seq, 12000);
  }
  const history = () => after(db.pool, 'demo', 0);
  return {
    db,
    redis,
    channel,
    fans,
    servers,
    start,
    address,
    add,
    close,
    subscriptions,
    tick,
    caughtUp,
    history,
  };
}
