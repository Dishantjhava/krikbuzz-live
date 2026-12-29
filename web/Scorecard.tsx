import { ArrowRight, ChartNoAxesColumn, ClipboardList } from 'lucide-react';
import { current, overs, runRate, teams, type Innings, type Snapshot } from '../shared/cricket.ts';
import { Dot } from './Hero.tsx';

function Bat() {
  return (
    <svg
      className="bat"
      viewBox="0 0 24 24"
      width="15"
      height="15"
      aria-label="On strike"
      role="img"
    >
      <path fill="currentColor" d="M1 17 13 5l2 1 5-5 3 3-5 5 1 2L7 23Z" />
    </svg>
  );
}
function Stats({ i, lastBowler }: { i: Innings; lastBowler?: string }) {
  const short = lastBowler !== undefined;
  const active = [i.striker, i.partner].filter((idx) => !i.batting[idx]?.outBy);
  const batters = short ? active : i.batting.map((_, index) => index);

  return (
    <div className="stats">
      <table aria-label={teams[i.team].name + ' batting'}>
        <thead>
          <tr>
            <th>Batter</th>
            <th>R</th>
            <th>B</th>
            <th>4s</th>
            <th>6s</th>
            <th>SR</th>
          </tr>
        </thead>
        <tbody>
          {batters.map((idx) => {
            const b = i.batting[idx]!;
            const waiting = !active.includes(idx) && !b.outBy && b.balls === 0;
            return (
              <tr key={b.name}>
                <th>
                  {b.name}
                  {idx === i.striker && i.wickets < 10 && <Bat />}
                  {!short && (
                    <small>
                      {b.outBy
                        ? (b.dismissal ? b.dismissal + ' · ' : 'b ') + b.outBy
                        : waiting
                          ? 'Yet to bat'
                          : 'Not out'}
                    </small>
                  )}
                </th>
                <td>
                  <b>{waiting ? '–' : b.runs}</b>
                </td>
                <td>{b.balls}</td>
                <td>{b.fours}</td>
                <td>{b.sixes}</td>
                <td>{b.balls ? ((100 * b.runs) / b.balls).toFixed(1) : '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!short && (
        <p className="extras">
          Extras <b>{i.extras}</b>
        </p>
      )}
      <table aria-label={teams[i.team].name + ' innings bowling'}>
        <thead>
          <tr>
            <th>Bowler</th>
            <th colSpan={2}>O</th>
            <th>R</th>
            <th>W</th>
            <th>Econ</th>
          </tr>
        </thead>
        <tbody>
          {i.bowling.map((b) =>
            short && b.name !== lastBowler ? null : (
              <tr key={b.name}>
                <th>{b.name}</th>
                <td colSpan={2}>{overs(b.legal)}</td>
                <td>{b.runs}</td>
                <td>
                  <b>{b.wickets}</b>
                </td>
                <td>{runRate(b.runs, b.legal)}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
export function FullScore({ match }: { match: Snapshot }) {
  return (
    <div className="stack">
      {match.innings
        .slice()
        .reverse()
        .map((i) => (
          <section className="panel full" key={i.team}>
            <div className="panel-title">
              <h2>{teams[i.team].name}</h2>
              <b>
                {i.runs}/{i.wickets} ({overs(i.legal)} ov)
              </b>
            </div>
            <Stats i={i} />
          </section>
        ))}
    </div>
  );
}
export function ScorePanel({ match, openAll }: { match: Snapshot; openAll: () => void }) {
  const i = current(match);
  const recent = match.recent.filter((b) => b.innings === match.innings.length);
  const over = recent.at(-1)?.over ?? 1;
  const oversShown = Array.from({ length: Math.min(4, over - 1) }, (_, index) => over - 1 - index);
  return (
    <aside className="stack">
      <section className="panel summary">
        <div className="panel-title">
          <h2>
            <ClipboardList />
            Scorecard
          </h2>
          <span className="innings">
            {i.team} · {match.innings.length === 1 ? '1st' : '2nd'} innings
          </span>
        </div>
        <Stats i={i} lastBowler={recent.at(-1)?.bowler ?? i.bowling[0]!.name} />
        <button onClick={openAll} className="panel-link">
          Full scorecard <ArrowRight />
        </button>
      </section>
      {oversShown.length > 0 && (
        <section className="panel recent">
          <div className="panel-title">
            <h2>
              <ChartNoAxesColumn />
              Recent overs
            </h2>
          </div>
          {oversShown.map((n) => {
            const balls = recent.filter((b) => b.over === n);
            if (balls.filter((b) => b.legal).length < 6) return null;
            const runs = balls.reduce((v, b) => v + b.runs, 0);
            return (
              <div key={n} className="over">
                <b>Over {n}</b>
                <div className="dots">
                  {balls.map((b) => (
                    <Dot value={b.outcome} key={b.seq} />
                  ))}
                </div>
                <span>
                  {runs} run{runs === 1 ? '' : 's'}
                </span>
              </div>
            );
          })}
        </section>
      )}
    </aside>
  );
}
