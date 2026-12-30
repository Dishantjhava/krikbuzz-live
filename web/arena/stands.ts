import { finished, type Ball, type Innings } from '../../shared/cricket';
type Member = { name: string; runs: number; balls: number };
export type Stand = {
  pair: Member[];
  runs: number;
  extras: number;
  legal: number;
  events: Ball[];
  fall?: Ball;
  closed: boolean;
};
const member = (name: string) => ({ name, runs: 0, balls: 0 });
export function stands(i: Innings, rows: Ball[], first: number, target?: number) {
  const result: Stand[] = [];
  let a = i.batting[0]!.name,
    b = i.batting[1]!.name,
    runs = 0,
    wickets = 0,
    legal = 0;
  function open(): Stand {
    return {
      pair: [member(a), member(b)],
      runs: 0,
      extras: 0,
      legal: 0,
      events: [],
      closed: false,
    };
  }
  let current = open();
  for (const [j, e] of rows.entries()) {
    if (
      e.seq !== first + j ||
      e.batter !== a ||
      e.over !== Math.floor(legal / 6) + 1 ||
      e.position !== (legal % 6) + 1
    )
      return null;
    const player = current.pair.find((p) => p.name === a)!;
    current.events.push(e);
    current.runs += e.runs;
    runs += e.runs;
    if (typeof e.outcome === 'number') player.runs += e.outcome;
    else current.extras += e.runs;
    if (e.legal) {
      current.legal++;
      legal++;
      player.balls++;
    }
    if (e.outcome === 'W') {
      wickets++;
      current.fall = e;
      current.closed = true;
      result.push(current);
      if (wickets < 10) a = i.batting[wickets + 1]!.name;
    }
    if (e.legal && (e.runs % 2 === 1) !== (e.position === 6)) [a, b] = [b, a];
    if (e.outcome === 'W') current = open();
  }
  if (runs !== i.runs || wickets !== i.wickets || legal !== i.legal) return null;
  current.closed = finished(i, target);
  if (current.events.length || !current.closed) result.push(current);
  return result;
}
