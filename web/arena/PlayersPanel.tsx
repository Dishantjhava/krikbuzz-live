import { overs, runRate, type Ball, type Innings } from '../../shared/cricket';
import { stands } from './stands';
import { turning } from './momentum';

export function PlayersPanel({
  innings: i,
  rows,
  first,
  target,
  partial,
  watch,
  open,
}: {
  innings: Innings;
  rows: Ball[];
  first: number;
  target?: number;
  partial: boolean;
  watch: (b: Ball) => void;
  open: (name: string, bowling: boolean) => void;
}) {
  const pairs = partial ? null : stands(i, rows, first, target);
  return (
    <>
      <h3>Batting · {i.team}</h3>
      <div className="roster">
        {i.batting
          .filter((p, k) => p.balls || p.outBy || k === i.striker || k === i.partner)
          .map((p) => {
            const dots = rows.filter((b) => b.batter === p.name && b.legal && b.runs === 0).length;
            return (
              <button key={p.name} onClick={() => open(p.name, false)}>
                <b>{p.name} ↗</b>
                <br />
                {p.runs} runs · {p.balls} balls · SR{' '}
                {p.balls ? ((100 * p.runs) / p.balls).toFixed(1) : '—'}
                <br />
                {p.fours} fours · {p.sixes} sixes · {partial ? '—' : dots} dots
              </button>
            );
          })}
      </div>
      <h3>Bowling</h3>
      <div className="roster">
        {i.bowling
          .filter((p) => p.legal || p.runs || rows.some((b) => b.bowler === p.name))
          .map((p) => {
            const spells = rows.filter((b) => b.bowler === p.name);
            const speeds = spells.flatMap((b) => (b.tracking ? [b.tracking.speedKph] : []));
            return (
              <button key={p.name} onClick={() => open(p.name, true)}>
                <b>{p.name} ↗</b>
                <br />
                {overs(p.legal)} ov · {p.runs} runs · {p.wickets} wkts · Econ{' '}
                {p.legal ? runRate(p.runs, p.legal) : '—'}
                <br />
                {partial ? '—' : spells.filter((b) => b.legal && !b.runs).length} dots ·{' '}
                {speeds.length
                  ? Math.min(...speeds) + '–' + Math.max(...speeds) + ' km/h'
                  : 'No speed data'}
              </button>
            );
          })}
      </div>
      <h3>Partnerships</h3>
      {!pairs ? (
        <p>Complete history required for partnerships.</p>
      ) : (
        pairs.map((s, k) => (
          <article key={k} className="detail">
            <b>
              {s.closed ? 'Completed' : 'Current'} · {s.runs} runs from {s.legal} balls
            </b>
            <p>
              {s.pair.map((p) => p.name + ' ' + p.runs + ' (' + p.balls + ')').join(' + ')} ·{' '}
              {s.extras} extras
            </p>
            {s.fall && (
              <p>
                Fall of wicket · {s.fall.score}/{s.fall.wickets} · {s.fall.batter}
              </p>
            )}
            <div className="tools">
              {s.events
                .filter((b) => turning(b) || b === s.events.at(-1))
                .map((b) => (
                  <button key={b.seq} onClick={() => watch(b)}>
                    Replay #{b.seq} · {b.outcome}
                  </button>
                ))}
            </div>
          </article>
        ))
      )}
    </>
  );
}
