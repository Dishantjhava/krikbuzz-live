import { expect, test } from 'vitest';
import { current, type Outcome, type Ball } from '../shared/cricket';
import { newMatch, deliver } from '../shared/scoring';
import { breakdown, mergeDeliveries } from '../web/arena/stats';
import { bounce, contact, duration, shot } from '../web/arena/motion';

test('the breakdown reconciles against the innings across penalties and wickets', () => {
  let match = newMatch();
  for (const o of [4, 6, 1, 2, 3, 'Wd', 'Nb', 'W', 'B', 'W', 0] as Outcome[]) {
    match = deliver(match, o, '').match;
    const i = current(match);
    expect(breakdown(i).reduce((n, row) => n + row.runs, 0)).toBe(i.runs);
  }
  expect(breakdown(current(match)).map((r) => r.runs)).toEqual([4, 6, 6, 3]);
});

test('an overlapping backfill cannot duplicate, cross rounds or lead the socket', () => {
  let match = newMatch();
  const balls: Ball[] = [];
  for (let j = 0; j < 60; j++) {
    const next = deliver(match, 1, '');
    balls.push(next.ball);
    match = next.match;
  }
  expect(
    mergeDeliveries(
      [...balls].reverse(),
      [...balls.slice(-48), { ...balls[0]!, round: 2, score: 999 }],
      1,
      58,
    ),
  ).toEqual(balls.slice(0, 58));
});

test('repeatable flights bounce on the pitch, distinguish extras and clear the rope on six', () => {
  for (const outcome of [0, 1, 2, 3, 4, 6, 'W', 'Nb', 'Wd', 'B'] as Outcome[]) {
    const event = { seq: 391, outcome };
    const path = shot(event);
    expect(path.at(bounce)[1]).toBeCloseTo(0.06);
    expect(path.at(contact - 1e-6)[0]).toBeCloseTo(path.at(contact)[0]);
    expect(path.at(duration)).toEqual(shot(event).at(duration));
    for (let t = 0; t <= duration; t += 0.03) expect(path.at(t)[1]).toBeGreaterThan(0);
    if (outcome === 'Wd') expect(path.at(contact)[0]).toBeGreaterThan(1);
    if (outcome === 6) {
      expect(path.at(1.9)[1]).toBeGreaterThan(10);
      expect(path.at(duration)[1]).toBeGreaterThan(3);
    }
  }
});

test('every boundary reaches the rope across shot directions', () => {
  for (let seq = 1; seq <= 260; seq++) {
    for (const outcome of [4, 6] as const) {
      const [x, height, z] = shot({ seq, outcome }).at(duration);
      expect(Math.hypot(x, z)).toBeGreaterThan(62);
      if (outcome === 4) expect(height).toBeLessThan(0.1);
      else expect(height).toBeGreaterThan(3);
    }
  }
});
