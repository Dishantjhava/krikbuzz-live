import { it, expect } from 'vitest';
import { newMatch, deliver } from '../shared/scoring';
import { current, type Outcome, type Ball } from '../shared/cricket';
import { stands } from '../web/arena/stands';
function play(...outcomes: Outcome[]) {
  let match = newMatch();
  const rows: Ball[] = [];
  for (const o of outcomes) {
    const d = deliver(match, o, '');
    match = d.match;
    rows.push(d.ball);
  }
  return { i: current(match), rows };
}
it('credits extras and reconciles the score after a last-ball wicket', () => {
  const { i, rows } = play('Wd', 'Nb', 'B', 1, 2, 0, 4, 'W', 1);
  const pairs = stands(i, rows, 1)!;
  expect(pairs[0]).toMatchObject({ runs: 10, extras: 3, legal: 6, closed: true });
  expect(pairs[1]).toMatchObject({ runs: 1, legal: 1, closed: false });
  for (const p of i.batting) {
    const members = pairs.flatMap((s) => s.pair.filter((x) => x.name === p.name));
    expect(members.reduce((a, b) => a + b.runs, 0)).toBe(p.runs);
    expect(members.reduce((a, b) => a + b.balls, 0)).toBe(p.balls);
  }
  expect(stands(i, rows.slice(1), 1)).toBeNull();
  expect(i.bowling[0]!.runs).toBe(9);
});
it('shows a zero-ball stand and starts fresh in a chase', () => {
  const { i, rows } = play('W');
  expect(stands(i, rows, 1)?.at(-1)).toMatchObject({ legal: 0, closed: false });
  const chase = play(...Array<Outcome>(10).fill('W'), 'Wd');
  expect(stands(chase.i, chase.rows.slice(10), 11, 1)).toMatchObject([
    { runs: 1, legal: 0, closed: true },
  ]);
});
