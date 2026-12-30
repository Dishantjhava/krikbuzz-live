import { it, expect } from 'vitest';
import { estimate } from '../web/arena/chase';
import { moment } from '../web/arena/momentum';
import { newMatch, deliver } from '../shared/scoring';
const s = { need: 1, hands: 1, left: 1, free: false };
it('settles target, tie and loss even on the final wicket or ball', () => {
  expect(estimate({ ...s, left: 0 })?.tie).toBe(100);
  expect(estimate({ ...s, hands: 0, need: 2 })?.loss).toBe(100);
  expect(estimate({ ...s, need: 0, left: 0 })?.win).toBe(100);
  expect(estimate(s)).toEqual({ win: 70, tie: 30, loss: 0 });
});
it('keeps free hits across wides and uses no future outcomes', () => {
  const a = deliver(newMatch(), 'Nb', '');
  const b = deliver(a.match, 'Wd', '');
  const c = deliver(b.match, 6, '');
  expect(moment([a.ball, b.ball], 2)).toMatchObject({ left: 120, free: true, projection: null });
  expect(moment([a.ball, b.ball, c.ball], 2)).toEqual(moment([a.ball, b.ball], 2));
  expect(moment([a.ball, b.ball, c.ball], 3)?.left).toBe(119);
  expect(estimate({ ...s, left: 2, need: 4, free: true })!.win).toBeGreaterThan(
    estimate({ ...s, left: 2, need: 4 })!.win,
  );
});
it('is deterministic and reconciles probabilities', () => {
  for (const need of [2, 10, 50]) {
    const state = { ...s, need, left: 12, hands: 4 };
    const result = estimate(state)!;
    expect(estimate(state)).toEqual(result);
    expect(result.win + result.tie + result.loss).toBe(100);
    expect(Math.min(...Object.values(result))).toBeGreaterThanOrEqual(0);
  }
});
