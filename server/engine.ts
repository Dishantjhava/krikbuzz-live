import type { Outcome } from '../shared/cricket.ts';
export { deliver, newMatch } from '../shared/scoring.ts';

// A small set of physically consistent outcomes. Each supported dismissal credits the bowler.
// A wide or no-ball here is a single penalty with no additional runs.
const outcomes: Outcome[] = [
  ...Array<0>(7).fill(0),
  ...Array<1>(7).fill(1),
  2,
  2,
  2,
  3,
  4,
  4,
  4,
  6,
  6,
  'W',
  'Wd',
  'Nb',
  'B',
];

export function randomOutcome(): Outcome {
  return outcomes[Math.floor(Math.random() * outcomes.length)]!;
}
