import { describe, expect, it } from 'vitest';
import { newMatch, deliver } from '../server/engine.ts';
import { current, overs, runRate, type Outcome } from '../shared/cricket.ts';

function play(...outcomes: Outcome[]) {
  let state = newMatch();
  for (const outcome of outcomes) state = deliver(state, outcome, 'test').match;
  return state;
}
const dots = (n: number): Outcome[] => Array(n).fill(0);

describe('delivery accounting', () => {
  it('keeps an immutable input so stored outcomes can be replayed', () => {
    const before = newMatch();
    expect(deliver(before, 6, 'test').ball).toMatchObject({
      seq: 1,
      score: 6,
      position: 1,
      over: 1,
    });
    expect(current(before).runs).toBe(0);
  });
  it('counts every event while only legal balls advance overs', () => {
    const m = play(...dots(17), 'Wd', 'Nb');
    expect(m.seq).toBe(19);
    expect(overs(current(m).legal)).toBe('2.5');
    expect(current(m)).toMatchObject({ runs: 2, extras: 2, freeHit: true });
    expect(runRate(34, 17)).toBe('12.00');
    expect(runRate(1, 0)).toBe('0.00');
  });
  it('carries a free hit over a wide, then permits a dismissal on the next delivery', () => {
    const i = current(play('Nb', 'Wd', 'W', 'W'));
    expect(i).toMatchObject({ wickets: 1, legal: 2, striker: 2, freeHit: false });
    expect(i.batting[0]?.outBy).toBe(i.bowling[0]?.name);
  });
  it('attributes byes, odd runs and changes of end correctly', () => {
    const i = current(play('B', 4, 6, 0, 0, 1));
    expect(i).toMatchObject({ runs: 12, extras: 1, striker: 1 });
    expect(i.bowling[0]?.runs).toBe(11);
    expect(i.batting[1]).toMatchObject({ runs: 11, fours: 1, sixes: 1, balls: 5 });
  });
  it('changes bowlers and opens the chase after 20 overs', () => {
    const m = play(...dots(120));
    expect(m.innings[0]?.bowling.map((b) => b.legal)).toEqual([24, 24, 24, 24, 24]);
    const chase = deliver(m, 1, 'test');
    expect(chase.ball).toMatchObject({ innings: 2, over: 1, position: 1, score: 1 });
    expect(deliver(chase.match, 4, 'test').ball).toMatchObject({
      seq: 122,
      round: 2,
      innings: 1,
      score: 4,
    });
  });
  it('starts a new innings after ten wickets and resets only after both innings', () => {
    const m = play(...Array(20).fill('W'));
    expect(m.innings.map((i) => i.wickets)).toEqual([10, 10]);
    expect(deliver(m, 1, 'test').match).toMatchObject({ round: 2, seq: 21 });
  });
});
