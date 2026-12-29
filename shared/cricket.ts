import type { Dismissal, Tracking } from './tracking';
export const teams = {
  IND: {
    name: 'India',
    players: [
      'Yashasvi Jaiswal',
      'Shubman Gill',
      'Suryakumar Yadav',
      'Rinku Singh',
      'Rishabh Pant',
      'Hardik Pandya',
      'Axar Patel',
      'Kuldeep Yadav',
      'Arshdeep Singh',
      'Mohammed Siraj',
      'Jasprit Bumrah',
    ],
  },
  AUS: {
    name: 'Australia',
    players: [
      'Travis Head',
      'Mitchell Marsh',
      'Josh Inglis',
      'Glenn Maxwell',
      'Tim David',
      'Marcus Stoinis',
      'Matthew Short',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
  },
} as const;

export const oversLimit = 20;
export type Team = keyof typeof teams;
export type Bat = {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  outBy: string | null;
  dismissal?: Dismissal;
};
export type Bowl = { name: string; runs: number; legal: number; wickets: number };
export type Innings = {
  team: Team;
  runs: number;
  wickets: number;
  legal: number;
  extras: number;
  striker: number;
  partner: number;
  freeHit: boolean;
  batting: Bat[];
  bowling: Bowl[];
};
export type Match = {
  id: 'demo';
  round: number;
  seq: number;
  firstSeq: number;
  innings: Innings[];
};
export type Outcome = 0 | 1 | 2 | 3 | 4 | 6 | 'W' | 'Wd' | 'Nb' | 'B';
export type Ball = {
  type: 'ball';
  tracking?: Tracking;
  seq: number;
  round: number;
  innings: number;
  over: number;
  position: number;
  batter: string;
  bowler: string;
  outcome: Outcome;
  legal: boolean;
  runs: number;
  score: number;
  wickets: number;
  at: string;
};
export type Snapshot = Match & { recent: Ball[] };
export const overs = (n: number) => Math.floor(n / 6) + '.' + (n % 6);
export const runRate = (runs: number, legal: number) =>
  legal ? ((runs * 6) / legal).toFixed(2) : '0.00';
export const finished = (i: Innings, target?: number) =>
  i.legal >= oversLimit * 6 || i.wickets >= 10 || (target !== undefined && i.runs >= target);
export function current(m: Match) {
  return m.innings.at(-1)!;
}
export function chaseTarget(m: Match) {
  return m.innings.length === 2 ? m.innings[0]!.runs + 1 : undefined;
}
