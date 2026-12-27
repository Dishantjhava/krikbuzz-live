import { isDeepStrictEqual } from 'node:util';
import type { Ball } from '../../shared/cricket.ts';
import { compare, correct, type Client } from './harness.ts';
import { distribution, round, type calibrate } from './metrics.ts';
export type Clock = Awaited<ReturnType<typeof calibrate>>;
export const offset = (clocks: Clock[], at: number) =>
  clocks.reduce((a, b) => (Math.abs(a.at - at) < Math.abs(b.at - at) ? a : b)).offsetMs;

export function assess(
  fans: Client[],
  history: Ball[],
  clocks: Clock[],
  cutoffs: number[],
  ends: number[],
) {
  const checks = compare(fans, history);
  const skew = clocks.map((c) => c.offsetMs);
  const margin =
    1 + Math.max(...clocks.map((c) => c.rttMs)) / 2 + Math.max(...skew) - Math.min(...skew);
  const issues: { client: number | null; seq: number; reason: string }[] = [];
  const times: number[] = [],
    raw: number[] = [],
    gaps: number[] = [];
  const near = (list: number[], seq: number) => list.some((s) => Math.abs(s - seq) <= 1);
  const cutoff: number[] = [],
    settle: number[] = [];
  let worst = { client: -1, seq: 0, ms: -Infinity },
    maxGap = { seq: 0, ms: 0 };
  for (const [i, b] of history.entries()) {
    if (b.seq !== i + 1) issues.push({ client: null, seq: i + 1, reason: 'history gap' });
    if (!i) continue;
    const gap = Date.parse(b.at) - Date.parse(history[i - 1]!.at);
    gaps.push(gap);
    if (gap > maxGap.ms) maxGap = { seq: b.seq, ms: gap };
    if (!(gap > 0 && gap <= 3000))
      issues.push({ client: null, seq: b.seq, reason: 'generation gap' });
  }
  for (const [client, fan] of fans.entries()) {
    const seen = new Set<number>();
    let previous = 0;
    const fail = (seq: number, reason: string) => issues.push({ client, seq, reason });
    for (const { event, at } of fan.receipts) {
      const seq = event.seq;
      if (seq < previous) fail(seq, 'order');
      if (seen.has(seq)) fail(seq, 'duplicate');
      previous = seq;
      seen.add(seq);
      const ball = history[seq - 1];
      if (!ball || !isDeepStrictEqual({ ...ball, matchId: 'demo' }, event)) {
        fail(seq, 'payload');
        continue;
      }
      const elapsed = at - Date.parse(ball.at),
        ms = elapsed + offset(clocks, at);
      times.push(ms);
      raw.push(elapsed);
      if (ms > worst.ms) worst = { client, seq, ms };
      if (!(elapsed < 1000 && ms >= -margin && ms + margin < 1000))
        fail(seq, 'receipt deadline or clock');
      if (near(cutoffs, seq)) cutoff.push(ms);
      if (near(ends, seq)) settle.push(ms);
    }
    for (const b of history) if (!seen.has(b.seq)) fail(b.seq, 'missing');
    if (fan.invalid || fan.unexpected || fan.failures)
      fail(fan.cursor, 'invalid frame or connection');
  }
  const nearby = (list: number[]) => distribution(gaps.filter((_, i) => near(list, i + 2)));
  return {
    pass: correct(checks) && !issues.length,
    checks,
    issues,
    marginMs: round(margin),
    // Fan order is stable. Store timings only, never frames or account data.
    events: history.map((b, i) => ({
      seq: b.seq,
      generatedMs: Date.parse(b.at),
      callbacksMs: fans.map((f) => {
        const receipt = f.receipts[i];
        return receipt?.event.seq === b.seq ? round(receipt.at) : null;
      }),
    })),
    generationGapsMs: distribution(gaps),
    rawMs: distribution(raw),
    latencyMs: distribution(times),
    worst: { ...worst, ms: round(worst.ms) },
    maxGap,
    cutoffMs: distribution(cutoff),
    settlementMs: distribution(settle),
    cutoffGapMs: nearby(cutoffs),
    settlementGapMs: nearby(ends),
  };
}
