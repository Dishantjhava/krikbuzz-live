import { test, expect } from 'vitest';
import { current, type Outcome } from '../shared/cricket';
import { deliver, newMatch } from '../shared/scoring';
import { tracking } from '../shared/tracking';
import { applyBall } from '../web/stream';
import { duration, release, shot } from '../web/arena/motion';

test('the recorded speed, length, direction and distance control the path', () => {
  for (let seq = 1; seq <= 72; seq++) {
    const bowler = seq % 2 ? 'Pat Cummins' : 'Adam Zampa';
    for (const outcome of [0, 1, 2, 3, 4, 6, 'W', 'Wd', 'Nb', 'B'] as Outcome[]) {
      const data = tracking(seq, bowler, outcome);
      expect(data.style).toBe(seq % 2 ? 'Pace' : 'Spin');
      expect(data.speedKph).toBeGreaterThanOrEqual(seq % 2 ? 124 : 76);
      expect(data.speedKph).toBeLessThanOrEqual(seq % 2 ? 149 : 99);
      const path = shot({ seq, outcome, tracking: data });
      const pitch = path.at(path.pitchTime);
      expect(pitch[1]).toBeCloseTo(0.06);
      expect(pitch[2] + 10.06).toBeCloseTo(data.pitchLengthM);
      expect(((8.55 - pitch[2]) * 3.6) / (path.pitchTime - release)).toBeCloseTo(data.speedKph);
      const [x, , z] = path.at(duration);
      if (data.angleDeg !== null) {
        expect((Math.atan2(x - data.lineM, z + 8.5) * 180) / Math.PI).toBeCloseTo(data.angleDeg);
        expect(Math.hypot(x - data.lineM, z + 8.5)).toBeCloseTo(data.distanceM!);
      }
      if (outcome === 6 || outcome === 4) expect(Math.hypot(x, z)).toBeGreaterThan(62);
      if (outcome !== 'W') expect(data.dismissal).toBeNull();
      if (outcome === 'B' || outcome === 'Wd' || outcome === 'Nb') expect(data.angleDeg).toBeNull();
    }
  }
});

test('wickets are consistent with scorecards, free hits and the equipment that moves', () => {
  let match = newMatch();
  const kinds = new Set();
  for (let i = 0; i < 350; i++) {
    const { match: next, ball } = deliver(match, i % 5 === 4 ? 'W' : 1, '');
    match = next;
    const data = ball.tracking!;
    if (ball.outcome !== 'W') continue;
    expect(current(next).batting.find((b) => b.name === ball.batter)?.dismissal).toBe(
      data.dismissal,
    );
    const path = shot(ball);
    kinds.add(data.dismissal);
    expect(Number.isFinite(path.brokenAt)).toBe(['Bowled', 'Stumped'].includes(data.dismissal!));
    if (data.dismissal === 'Caught') expect(path.at(duration)[1]).toBeCloseTo(1.42);
    if (data.dismissal === 'LBW') expect(path.at(duration)[2]).toBeGreaterThan(-8.5);
    if (data.dismissal === 'Stumped') expect(data.style).toBe('Spin');
  }
  expect(kinds).toEqual(new Set(['Bowled', 'LBW', 'Caught', 'Stumped']));
  const free = deliver(deliver(newMatch(), 'Nb', '').match, 'W', '');
  expect(free.ball.outcome).toBe(0);
  expect(free.ball.tracking?.dismissal).toBeNull();
});

test('WebSocket tracking survives JSONB key reordering, detects mismatches and preserves legacy balls', () => {
  const prev = { ...newMatch(), recent: [] },
    at = new Date(0).toISOString();
  const { ball } = deliver(prev, 6, at);
  const event = {
    ...ball,
    matchId: 'demo',
    tracking: Object.fromEntries(Object.entries(ball.tracking!).reverse()) as NonNullable<
      typeof ball.tracking
    >,
  };
  expect(applyBall(prev, event).recent[0]).toEqual(ball);
  expect(() => applyBall(prev, { ...event, tracking: { ...event.tracking, speedKph: 4 } })).toThrow(
    /tracking/,
  );
  const legacy = deliver(prev, 'W', at, 'legacy');
  expect(applyBall(prev, { ...legacy.ball, matchId: 'demo' })).toEqual({
    ...legacy.match,
    recent: [legacy.ball],
  });
});
