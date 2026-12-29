import { tracking } from './tracking.ts';
import {
  current,
  chaseTarget,
  finished,
  teams,
  type Match,
  type Innings,
  type Team,
  type Outcome,
  type Ball,
} from './cricket.ts';

function open(team: Team): Innings {
  const opponent = teams[team === 'IND' ? 'AUS' : 'IND'];
  return {
    team,
    runs: 0,
    wickets: 0,
    legal: 0,
    extras: 0,
    striker: 0,
    partner: 1,
    freeHit: false,
    batting: teams[team].players.map((name) => ({
      name,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      outBy: null,
    })),
    bowling: opponent.players
      .slice(-5)
      .reverse()
      .map((name) => ({ name, runs: 0, legal: 0, wickets: 0 })),
  };
}

export function newMatch(): Match {
  return { id: 'demo', round: 1, firstSeq: 1, seq: 0, innings: [open('IND')] };
}

export function deliver(
  previous: Match,
  proposed: Outcome,
  at: string,
  format: 'v1' | 'legacy' = 'v1',
) {
  const match = structuredClone(previous);
  if (finished(current(match), chaseTarget(match))) {
    if (match.innings.length === 1) match.innings.push(open('AUS'));
    else {
      // Reset the score, but never reuse a delivery sequence on /ws or HTTP.
      match.round++;
      match.firstSeq = match.seq + 1;
      match.innings = [open('IND')];
    }
  }

  const i = current(match);
  const over = Math.floor(i.legal / 6) + 1;
  const position = (i.legal % 6) + 1;
  const batter = i.batting[i.striker]!;
  const bowler = i.bowling[(over - 1) % i.bowling.length]!;
  const outcome = i.freeHit && proposed === 'W' ? 0 : proposed;
  const data = format === 'v1' ? tracking(match.seq + 1, bowler.name, outcome) : undefined;
  const legal = outcome !== 'Wd' && outcome !== 'Nb';
  const batRuns = typeof outcome === 'number' ? outcome : 0;
  const extras = legal && outcome !== 'B' ? 0 : 1;
  const runs = batRuns + extras;

  i.runs += runs;
  i.extras += extras;
  batter.runs += batRuns;
  if (outcome === 4) batter.fours++;
  if (outcome === 6) batter.sixes++;
  if (outcome !== 'B') bowler.runs += runs;
  if (legal) {
    i.legal++;
    bowler.legal++;
    batter.balls++;
    i.freeHit = false;
  }
  if (outcome === 'Nb') i.freeHit = true;
  if (outcome === 'W') {
    batter.outBy = bowler.name;
    if (data?.dismissal) batter.dismissal = data.dismissal;
    i.wickets++;
    bowler.wickets++;
    if (i.wickets < 10) i.striker = i.wickets + 1;
  }
  // A bye changes ends. A penalty run alone leaves both batters in place.
  if ((legal && runs % 2 === 1) !== (legal && position === 6)) {
    [i.striker, i.partner] = [i.partner, i.striker];
  }
  match.seq++;
  const ball: Ball = {
    type: 'ball',
    ...(data ? { tracking: data } : {}),
    seq: match.seq,
    round: match.round,
    innings: match.innings.length,
    over,
    position,
    batter: batter.name,
    bowler: bowler.name,
    outcome,
    legal,
    runs,
    score: i.runs,
    wickets: i.wickets,
    at,
  };
  return { match, ball };
}
