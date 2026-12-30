import type { Outcome } from '../shared/cricket.ts';
export { deliver, newMatch } from '../shared/scoring.ts';

import { outcomes } from '../shared/outcomes.ts';

export function randomOutcome(): Outcome {
  return outcomes[Math.floor(Math.random() * outcomes.length)]!;
}
