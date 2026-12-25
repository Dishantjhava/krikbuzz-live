import { expect, it } from 'vitest';
import { deliver, newMatch } from '../shared/scoring.ts';
import { Client, compare, correct } from './load/harness.ts';
import { distribution } from './load/metrics.ts';

it('uses nearest-rank tails and includes an isolated slow receipt in the maximum', () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);
  samples[99] = 1001;
  expect(distribution(samples.reverse())).toMatchObject({
    n: 100,
    min: 1,
    median: 50.5,
    p95: 95,
    p99: 99,
    max: 1001,
  });
});

it('rejects missing, duplicate, reordered and altered receipts even when aggregate counts match', () => {
  const one = deliver(newMatch(), 1, new Date(0).toISOString());
  const two = deliver(one.match, 4, new Date(2500).toISOString());
  const history = [one.ball, two.ball];
  const [a, b] = history.map((ball) => ({ at: 0, event: { ...ball, matchId: 'demo' } })) as [
    Client['receipts'][number],
    Client['receipts'][number],
  ];
  const fan = new Client();
  fan.cursor = 2;
  fan.receipts = [a, b];
  expect(correct(compare([fan], history))).toBe(true);
  fan.receipts = [a, a];
  fan.suppressed = 1;
  const duplicated = compare([fan], history);
  expect(duplicated).toMatchObject({
    missing: 1,
    rawDuplicates: 1,
    suppressed: 1,
    duplicateApplied: 0,
  });
  expect(correct(duplicated)).toBe(false);
  fan.suppressed = 0;
  fan.receipts = [b, a];
  expect(compare([fan], history).outOfOrder).toBe(1);
  expect(correct(compare([fan], history))).toBe(false);
  fan.receipts = [a, { ...b, event: { ...b.event, score: 999 } }];
  expect(compare([fan], history).mismatch).toBe(1);
  expect(correct(compare([fan], history))).toBe(false);
});
