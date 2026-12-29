import type { Ball, Innings } from '../../shared/cricket';

export function breakdown(i: Innings) {
  const fours = i.batting.reduce((n, b) => n + 4 * b.fours, 0);
  const sixes = i.batting.reduce((n, b) => n + 6 * b.sixes, 0);
  return [
    { name: 'Fours', runs: fours, color: '#2168f8' },
    { name: 'Sixes', runs: sixes, color: '#804df2' },
    { name: 'Running', runs: i.runs - fours - sixes - i.extras, color: '#02ac96' },
    { name: 'Extras', runs: i.extras, color: '#ffaf38' },
  ];
}

export function mergeDeliveries(earlier: Ball[], recent: Ball[], round: number, through: number) {
  const unique = new Map<number, Ball>();
  for (const b of [...earlier, ...recent]) {
    if (b.round === round && b.seq <= through) unique.set(b.seq, b);
  }
  return [...unique.values()].sort((a, b) => a.seq - b.seq);
}
