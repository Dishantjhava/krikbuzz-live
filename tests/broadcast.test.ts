import { test, expect } from 'vitest';
import type { Pool } from 'pg';
import { matchClock } from '../server/match-clock';
import { clockSample, liveSeconds, bufferMs } from '../web/arena/timeline';
import { duration } from '../web/arena/motion';

test('10,000 simultaneous clock readers share one PostgreSQL query and progress between samples', async () => {
  let reads = 0,
    now = 1000;
  const epoch = 1800000000000;
  const pool = {
    async query() {
      reads++;
      return { rows: [{ at: new Date(epoch + now) }] };
    },
  } as unknown as Pool;
  const clock = matchClock(pool, () => now);
  const times = await Promise.all(Array.from({ length: 10000 }, () => clock()));
  expect(new Set(times)).toEqual(new Set([epoch + 1000]));
  expect(reads).toBe(1);
  now += 29000;
  expect(await clock()).toBe(epoch + now);
  expect(reads).toBe(1);
  now += 1001;
  expect(await clock()).toBe(epoch + now);
  expect(reads).toBe(2);
});
test('clock failures back off without blocking the score or hammering the database', async () => {
  let reads = 0,
    now = 0;
  const pool = {
    async query() {
      if (++reads === 1) throw Error('offline');
      return { rows: [{ at: new Date(1800000000000) }] };
    },
  } as unknown as Pool;
  const clock = matchClock(pool, () => now);
  expect(await clock()).toBeUndefined();
  now = 4900;
  expect(await clock()).toBeUndefined();
  expect(reads).toBe(1);
  now = 5000;
  expect(await clock()).toBe(1800000000000);
});
test('slow frames and late joins use the same ball time across different monotonic origins', () => {
  const at = 1800000000000;
  for (const [origin, latency] of [
    [169, 5],
    [21000, 120],
    [8593434, 400],
  ] as const) {
    const sample = clockSample(origin, origin + 2 * latency, at + latency)!;
    for (const elapsed of [0, 100, 501, 920, 1590, 2000, 2700, 50000]) {
      expect(liveSeconds(at, origin + elapsed + sample.offset)).toBe(
        Math.max(0, Math.min(duration, (elapsed - bufferMs) / 1000)),
      );
    }
  }
  expect(clockSample(100, 1700, at)).toBeUndefined();
  expect(clockSample(100, 110, NaN)).toBeUndefined();
});
import { Adaptive } from '../web/arena/quality';

test('intermittent slow frames accumulate pressure without changing the playhead', () => {
  const q = new Adaptive();
  for (let j = 0; j < 12; j++) {
    q.sample(50);
    q.sample(17);
  }
  expect(q.level).toBe(1);
});

test('sustained pressure reduces resolution and recovery requires stable frames', () => {
  const quality = new Adaptive();
  for (let i = 0; i < 12; i++) quality.sample(50);
  expect(quality.level).toBe(2);
  for (let i = 0; i < 119; i++) quality.sample(17);
  expect(quality.level).toBe(2);
  expect(quality.sample(17)).toBe(0.8);
});
