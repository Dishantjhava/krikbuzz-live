import type { Ball, Team } from './cricket.ts';
export type Book = {
  team?: Team;
  matchId: string;
  round: number;
  innings: number;
  through: number;
  balls: Ball[];
  target?: number;
  ended: boolean;
};
export type Focus = {
  over: number;
  range?: number[];
  player?: string;
  seq?: number;
  dismissals?: number[];
};
export type Evidence = { book: Book; focus: Focus };
export type Answer = { answer: string; source?: string; evidence?: Evidence };
export const sum = (balls: Ball[]) => balls.reduce((n, b) => n + b.runs, 0);
export function batting(balls: Ball[]) {
  const stats = new Map<string, { name: string; runs: number; balls: number; events: Ball[] }>();
  for (const b of balls) {
    const row = stats.get(b.batter) ?? { name: b.batter, runs: 0, balls: 0, events: [] };
    row.events.push(b);
    if (b.legal) row.balls++;
    if (typeof b.outcome === 'number') row.runs += b.runs;
    stats.set(row.name, row);
  }
  return [...stats.values()].sort((a, b) => b.runs - a.runs);
}

export type Moment = {
  id: string;
  value: number;
  label: string;
  detail: string;
  clause: string;
  focus: Focus;
};
export type Recap = {
  round: number;
  innings: number;
  through: number;
  result: string;
  source: string;
  story: { moments: Moment[]; text: string };
};
export function oversOf(balls: Ball[]) {
  const groups: Ball[][] = [];
  for (const b of balls) (groups[b.over - 1] ??= []).push(b);
  return groups.map((events, i) => ({
    over: i + 1,
    events,
    runs: sum(events),
    wickets: events.filter((b) => b.outcome === 'W').length,
    complete: events.filter((b) => b.legal).length === 6,
  }));
}
