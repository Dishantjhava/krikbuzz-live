import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { compare, correct, rig, save, until } from './harness.ts';
import { calibrate, distribution, measure, round } from './metrics.ts';

const count = Number(process.argv[2] ?? 100);
if (![100, 200].includes(count)) throw Error('Choose 100 or 200 live deliveries');
const driver = measure();
const r = await rig('live');
try {
  const { pool } = r.db;
  const started = new Date().toISOString();
  const before = performance.now();
  await r.add(50);
  const connectMs = round(performance.now() - before);
  const { fans } = r;
  const connections = fans.flatMap((f) => f.opened);
  const failures = fans.reduce((sum, c) => sum + c.failures, 0);
  const subscribers = await r.subscriptions();
  if (
    failures ||
    connections.length !== 50 ||
    subscribers !== 2 ||
    fans.some((f) => f.cursor !== 0 || f.unexpected)
  ) {
    await save('live', { pass: false, connections: connections.length, failures, subscribers });
    throw Error('Connection barrier failed');
  }
  const clocks = [await calibrate(pool)];
  const start = performance.now();
  let head = 0,
    progress = 0,
    lowMemory = os.freemem(),
    minSubs = subscribers,
    maxSubs = subscribers;
  await pool.query('UPDATE matches SET next_due=now()');
  // Both application simulators run at their normal cadence. The monitor
  // reads committed progress independently of client receipts.
  while (head < count) {
    await delay(400);
    head = Number((await pool.query("SELECT snapshot->>'seq' AS seq FROM matches")).rows[0].seq);
    lowMemory = Math.min(lowMemory, os.freemem());
    if (lowMemory < 256 * 1024 ** 2 || performance.now() - start > count * 3500 + 20000) break;
    if (head >= progress + 10) {
      progress = head;
      const subs = await r.subscriptions();
      minSubs = Math.min(minSubs, subs);
      maxSubs = Math.max(maxSubs, subs);
      clocks.push(await calibrate(pool));
      console.log(
        'Committed',
        head,
        'receipts',
        fans.reduce((n, c) => n + c.receipts.length, 0),
        'free MiB',
        Math.round(lowMemory / 1024 ** 2),
      );
    }
  }
  await pool.query("UPDATE matches SET next_due='infinity'");
  const history = await r.history();
  // Keep the capture open after the final commit to count delayed messages.
  await delay(3000);
  clocks.push(await calibrate(pool));
  const durationSec = round((performance.now() - start) / 1000);
  await Promise.all(fans.map((f) => f.close()));
  await until(async () => (await r.subscriptions()) === 0, 'Subscription leak');
  const checks = compare(fans, history);
  const nearest = (t: number) =>
    clocks.reduce((a, b) => (Math.abs(a.at - t) < Math.abs(b.at - t) ? a : b));
  const receipts = fans.flatMap((f) => f.receipts);
  const raw = receipts.map(({ event, at }) => at - Date.parse(event.at));
  const times = receipts.map(({ at }, i) => raw[i]! + nearest(at).offsetMs);
  const uncertainty = round(
    1 +
      Math.max(...clocks.map((c) => c.rttMs)) / 2 +
      Math.max(...clocks.map((c) => c.offsetMs)) -
      Math.min(...clocks.map((c) => c.offsetMs)),
  );
  const resources = r.servers.map(({ state: { metrics, connections, busy } }) => ({
    metrics,
    peakPool: connections,
    peakBusy: busy,
  }));
  const outbox = Number(
    (await pool.query('SELECT count(*) FROM delivery_outbox WHERE published_at IS NOT NULL'))
      .rows[0].count,
  );
  const pass =
    history.length === count &&
    outbox === count &&
    correct(checks) &&
    minSubs === 2 &&
    maxSubs === 2 &&
    times.every((t) => Number.isFinite(t) && t >= -uncertainty && t + uncertainty < 1000) &&
    raw.every((t) => t < 1000);
  const environment = {
    os: os.type() + ' ' + os.release(),
    arch: os.arch(),
    cpu: os.cpus()[0]?.model,
    parallelism: os.availableParallelism(),
    ramMiB: Math.round(os.totalmem() / 1024 ** 2),
    node: process.version,
    postgres: (await pool.query('SHOW server_version')).rows[0].server_version,
    redis: (await r.redis.info('server')).match(/redis_version:([\d.]+)/)?.[1],
  };
  await save('live', {
    started,
    environment,
    pass,
    clients: 50,
    perGateway: 25,
    connected: connections.length,
    failed: failures,
    connectMs,
    handshakeMs: distribution(connections),
    durationSec,
    generated: history.length,
    outbox,
    checks,
    latencyMs: distribution(times),
    uncorrectedMs: distribution(raw),
    atOrAbove1000: times.filter((t) => t >= 1000).length,
    over1000: times.filter((t) => t > 1000).length,
    distinctBallsAtOrAbove1000: new Set(
      receipts.filter((_, i) => times[i]! >= 1000).map((x) => x.event.seq),
    ).size,
    clocks,
    uncertaintyMs: uncertainty,
    resources,
    driver: driver(),
    freeLowMiB: Math.round(lowMemory / 1024 ** 2),
    minSubs,
    maxSubs,
    afterClose: await r.subscriptions(),
  });
  if (!pass) process.exitCode = 1;
} finally {
  await r.close();
}
