import { expect, it } from 'vitest';
import { deliver, newMatch } from '../shared/scoring.ts';
import { assess } from './load/acceptance.ts';
import { Client } from './load/harness.ts';

const a = deliver(newMatch(), 1, new Date(0).toISOString());
const b = deliver(a.match, 'Wd', new Date(2500).toISOString());
const first = { event: { ...a.ball, matchId: 'demo' }, at: 50 };
const next = { event: { ...b.ball, matchId: 'demo' }, at: 2550 };
function inspect(...receipts: Client['receipts']) {
  const c = new Client();
  c.cursor = 2;
  c.receipts = receipts;
  return assess([c], [a.ball, b.ball], [{ at: 0, offsetMs: 0, rttMs: 2 }], [1], [2]);
}

it('checks each callback and the conservative clock margin even for one late sample', () => {
  expect(inspect(first, next).pass).toBe(true);
  for (const at of [3498, 3500, 3501]) {
    const result = inspect(first, { ...next, at });
    expect(result.pass).toBe(false);
    expect(result.issues[0]).toMatchObject({
      client: 0,
      seq: 2,
      reason: 'receipt deadline or clock',
    });
  }
});
it('identifies a hole hidden by a duplicate, changed payload and reordered stream', () => {
  const hidden = inspect(first, first);
  expect(hidden.pass).toBe(false);
  expect(hidden.issues).toEqual([
    { client: 0, seq: 1, reason: 'duplicate' },
    { client: 0, seq: 2, reason: 'missing' },
  ]);
  expect(inspect(first, { ...next, event: { ...next.event, runs: 42 } }).issues).toContainEqual({
    client: 0,
    seq: 2,
    reason: 'payload',
  });
  expect(inspect(next, first).issues).toContainEqual({ client: 0, seq: 1, reason: 'order' });
});
it('rejects a slow simulator separately from timely network delivery', () => {
  const c = new Client();
  c.cursor = 2;
  const last = { ...b.ball, at: new Date(3001).toISOString() };
  c.receipts = [first, { event: { ...last, matchId: 'demo' }, at: 3051 }];
  const measured = assess([c], [a.ball, last], [{ at: 0, offsetMs: 0, rttMs: 2 }], [], []);
  expect(measured.pass).toBe(false);
  expect(measured.issues).toEqual([{ client: null, seq: 2, reason: 'generation gap' }]);
});
