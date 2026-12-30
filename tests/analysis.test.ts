import { it, expect } from 'vitest';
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
