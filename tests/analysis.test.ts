import { it, expect } from 'vitest';
import { bounce, bowling, cells, zone } from '../web/arena/pitch';
it('uses the actual bounce, counts bins once and retains off-plot rows', () => {
  expect([3.99, 4, 5.99, 6].map(zone)).toEqual(['Full', 'Good', 'Good', 'Short']);
  const wide = deliver(newMatch(), 'Wd', '').ball;
  expect(bounce(wide)!.x).toBeLessThan(wide.tracking!.lineM);
  expect(bounce(wide)!.x).toBeGreaterThan(0);
  expect(bounce({ ...wide, tracking: undefined })).toBeUndefined();
  const out = { ...wide, tracking: { ...wide.tracking!, pitchLengthM: 11 } };
  expect(bounce(out)?.out).toBe(true);
  expect(cells([wide, wide, out]).flatMap((c) => c.balls)).toHaveLength(2);
  expect(cells([])).toEqual([]);
  expect(bowling([wide], wide.bowler, wide.tracking!.style)).toEqual([wide]);
  expect(bowling([wide], 'Other', '')).toEqual([]);
});
import { deliver, newMatch } from '../shared/scoring';
import { exact, filter, vector } from '../web/arena/analysis';
const ball = deliver(newMatch(), 4, '').ball;
it('matches the rope, direction and contact origin, including zeros', () => {
  const v = vector(ball)!;
  expect(Math.hypot(v.x, v.y)).toBeCloseTo(63, 0);
  for (const angleDeg of [-90, 90, 0]) {
    const p = vector({
      ...ball,
      tracking: { ...ball.tracking!, angleDeg, lineM: 0, distanceM: angleDeg ? 10 : 0 },
    })!;
    expect(p.x).toBe(Math.sign(angleDeg) * 10);
  }
  expect(vector({ ...ball, tracking: undefined })).toBeUndefined();
  expect(vector(deliver(newMatch(), 'Wd', '').ball)).toBeUndefined();
  expect(filter([deliver(newMatch(), 0, '').ball], 1, 1, '0', '')).toHaveLength(1);
});
it('resolves identical over labels by sequence', () => {
  for (const outcome of ['Wd', 'Nb'] as const) {
    const a = deliver(newMatch(), outcome, '');
    const b = deliver(a.match, outcome, '').ball;
    expect(b.position).toBe(a.ball.position);
    expect(exact([a.ball, b], b.seq)).toBe(b);
  }
});
