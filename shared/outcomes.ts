import type { Outcome } from './cricket';
// Each slot is equally likely. Keep the order stable for the simulator.
export const outcomes: readonly Outcome[] = [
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
