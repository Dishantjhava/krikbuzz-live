import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { compare, correct, rig, save, until } from './harness.ts';
import { clockSample } from '../../web/arena/timeline.ts';
import { calibrate, distribution, epoch, measure } from './metrics.ts';

const free = () => Math.floor(os.freemem() / 1024 ** 2);
process.env.KRIKBUZZ_TEST_REPORTS = 'local';
const stages: { size: number; pass?: boolean; [key: string]: unknown }[] = [];
const reserve = 768;
const sizes = [100, 250, 500, 1000];
const extended = process.env.SCALE_EXTENDED === '1';
const report = extended ? 'capacity-extended' : 'capacity';
if (extended) sizes.push(2500, 5000, 10000);
const generator = measure();
for (const size of sizes) {
  const deadline = performance.now() + 180000;
  const initialHeap = generator().heapMiB;
  // Leave headroom for two workers, socket buffers and unrelated desktop use.
  const before = free();
  if (before < reserve + 320 + size / 4) {
    stages.push({ size, before, skipped: 'Insufficient free memory for next stage' });
    break;
  }
  const r = await rig('capacity');
  let peak = 0;
  let minimum = free();
  function safe() {
    minimum = Math.min(minimum, free());
    return (
      minimum > reserve &&
      performance.now() < deadline &&
      process.memoryUsage().rss < 1024 ** 3 &&
      !r.fans.some((f) => f.invalid || f.unexpected)
    );
  }
  try {
    const offsets: number[] = [];
    const timing = await calibrate(r.db.pool);
    // One browser-style clock calibration per socket, in bounded batches.
    async function sample(i: number) {
      let best: ReturnType<typeof clockSample>;
      for (let attempt = 0; attempt < 2; attempt++) {
        const start = epoch();
        const response = await fetch(r.address(i).replace('ws:', 'http:') + '/api/clock', {
          signal: AbortSignal.timeout(2500),
        });
        const end = epoch();
        if (!response.ok || response.headers.get('cache-control') !== 'no-store')
          throw Error('Clock request failed');
        const { serverMs } = (await response.json()) as { serverMs: number };
        const reading = clockSample(start, end, serverMs);
        if (reading && (!best || reading.rtt < best.rtt)) best = reading;
        if (best && best.rtt <= 80) break;
      }
      if (!best) throw Error('No usable clock reading');
      offsets.push(Math.abs(best.offset - timing.offsetMs));
    }
    while (r.fans.length < size && safe()) {
      const first = r.fans.length;
      await r.add(Math.min(50, size - first));
      peak = Math.max(peak, r.fans.filter((f) => f.socket?.readyState === 1).length);
      await delay(50);
      await Promise.all(Array.from({ length: r.fans.length - first }, (_, i) => sample(first + i)));
      minimum = Math.min(minimum, free());
      if (r.fans.some((f) => f.failures)) break;
    }
    const connected = r.fans.flatMap((f) => f.opened);
    if (connected.length !== size) {
      stages.push({
        size,
        before,
        minimum,
        connected: connected.length,
        peak,
        attempted: r.fans.length,
        failed: r.fans.length - connected.length,
        aborted: 'Admission or memory guard',
      });
      if (r.fans.some((f) => f.failures)) process.exitCode = 1;
      break;
    }
    const clock = await calibrate(r.db.pool);
    const subscriptions = await r.subscriptions();
    for (let i = 0; i < 10 && safe(); i++) {
      await r.tick();
      await delay(500);
      minimum = Math.min(minimum, free());
    }
    await delay(1500);
    const history = await r.history();
    await Promise.all(r.fans.map((f) => f.close()));
    await until(async () => (await r.subscriptions()) === 0, 'Subscription leak');
    const checks = compare(r.fans, history);
    const latencyMs = distribution(
      r.fans.flatMap((f) =>
        f.receipts.map(({ event, at }) => at - Date.parse(event.at) + clock.offsetMs),
      ),
    );
    const resources = r.servers.map(({ state }) => ({
      metrics: state.metrics,
      pool: state.connections,
      busy: state.busy,
    }));
    const clockErrorMs = distribution(offsets);
    const pass =
      clockErrorMs?.n === size &&
      clockErrorMs.p95 < 100 &&
      correct(checks) &&
      subscriptions === 2 &&
      history.length === 10 &&
      Boolean(latencyMs && latencyMs.max < 1000 && latencyMs.p95 < 500);
    stages.push({
      size,
      pass,
      before,
      minimum,
      clockErrorMs,
      handshakeMs: distribution(connected),
      attempted: r.fans.length,
      connected: connected.length,
      failed: 0,
      peak,
      deliveries: history.length,
      generator: generator(),
      heapGrowthMiB: generator().heapMiB - initialHeap,
      subscriptions,
      checks,
      latencyMs,
      resources,
    });
    console.log('Capacity', size, pass, 'minimum free MiB', minimum);
    if (!pass || minimum <= reserve || resources.some((s) => (s.metrics?.loopP99Ms ?? 0) > 100)) {
      if (!pass && minimum > reserve) process.exitCode = 1;
      break;
    }
  } catch (error) {
    stages.push({ size, pass: false, attempted: r.fans.length, aborted: 'Stage error' });
    throw error;
  } finally {
    await r.close();
    if (stages.at(-1)?.size === size) stages.at(-1)!.cleanup = true;
    await save(report, { reserve, stages });
  }
}
await save(report, { reserve, stages });

if (
  process.env.KRIKBUZZ_TEST_REPORTS === 'local' &&
  (stages.length !== sizes.length || stages.some((stage) => !stage.pass))
) {
  console.error(
    'Capacity review incomplete. Check the last stage in test-results/scale/' + report + '.json',
  );
  process.exitCode = 1;
}
