import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Pool } from 'pg';

export const round = (n: number) => Number(n.toFixed(2));
export function distribution(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = (sorted.length - 1) / 2;
  const rank = (p: number) => round(sorted[Math.ceil(p * sorted.length) - 1]!);
  return {
    n: values.length,
    min: round(sorted[0]!),
    mean: round(sorted.reduce((a, b) => a + b, 0) / values.length),
    median: round((sorted[Math.floor(mid)]! + sorted[Math.ceil(mid)]!) / 2),
    p95: rank(0.95),
    p99: rank(0.99),
    max: rank(1),
  };
}

export function measure() {
  const started = performance.now();
  const cpu = process.cpuUsage();
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  return () => {
    const usage = process.cpuUsage(cpu);
    return {
      cpuPct: round((usage.user + usage.system) / (performance.now() - started) / 10),
      peakRssMiB: round(process.resourceUsage().maxRSS / 1024),
      heapMiB: round(process.memoryUsage().heapUsed / 1048576),
      loopP99Ms: round(loop.percentile(99) / 1e6),
      loopMaxMs: round(loop.max / 1e6),
    };
  };
}

// Compare UTC epoch values, using the smallest round trip to reduce skew.
// A positive offset means the database clock is ahead of the client.
export const epoch = () => performance.timeOrigin + performance.now();
export async function calibrate(pool: Pool) {
  const samples = [];
  for (let i = 0; i < 7; i++) {
    const a = epoch();
    const { rows } = await pool.query('SELECT extract(epoch FROM clock_timestamp())*1000 AS ms');
    const b = epoch();
    samples.push({
      at: Math.round((a + b) / 2),
      offsetMs: round(Number(rows[0].ms) - (a + b) / 2),
      rttMs: round(b - a),
    });
  }
  return samples.sort((a, b) => a.rttMs - b.rttMs)[0]!;
}
