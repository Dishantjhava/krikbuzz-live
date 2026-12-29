import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { compare, correct, rig, save, until } from './harness.ts';
import { clockSample } from '../../web/arena/timeline.ts';
import { calibrate, distribution, epoch } from './metrics.ts';

const free = () => Math.floor(os.freemem() / 1024 ** 2);
const stages: { size: number; pass?: boolean; [key: string]: unknown }[] = [];
const reserve = 768;
for (const size of [100, 250, 500, 1000]) {
  // Leave headroom for two workers, socket buffers and unrelated desktop use.
  const before = free();
  if (before < reserve + 320 + size / 4) {
    stages.push({ size, before, skipped: 'Insufficient free memory for next stage' });
    break;
  }
  const r = await rig('capacity');
  let minimum = free();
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
    while (r.fans.length < size && minimum > reserve) {
      const first = r.fans.length;
      await r.add(Math.min(50, size - first));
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
        aborted: 'Admission or memory guard',
      });
      if (r.fans.some((f) => f.failures)) process.exitCode = 1;
      break;
    }
    const clock = await calibrate(r.db.pool);
    const subscriptions = await r.subscriptions();
    for (let i = 0; i < 10 && minimum > reserve; i++) {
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
    }));
    const clockErrorMs = distribution(offsets);
    const pass =
      clockErrorMs?.n === size &&
      clockErrorMs.p95 < 100 &&
      correct(checks) &&
      subscriptions === 2 &&
      history.length === 10 &&
      Boolean(latencyMs && latencyMs.max < 1000);
    stages.push({
      size,
      pass,
      before,
      minimum,
      clockErrorMs,
      handshakeMs: distribution(connected),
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
  } finally {
    await r.close();
    await save('capacity', { reserve, stages });
  }
}
await save('capacity', { reserve, stages });

if (
  process.env.KRIKBUZZ_TEST_REPORTS === 'local' &&
  (stages.length !== 4 || stages.some((stage) => !stage.pass))
) {
  console.error(
    'Capacity review incomplete. Check the last stage in test-results/scale/capacity.json.',
  );
  process.exitCode = 1;
}
