import { MapPin } from 'lucide-react';
import india from 'flag-icons/flags/1x1/in.svg';
import australia from 'flag-icons/flags/1x1/au.svg';
import {
  chaseTarget,
  current,
  finished,
  overs,
  oversLimit,
  runRate,
  teams,
  type Snapshot,
  type Team,
  type Outcome,
} from '../shared/cricket.ts';

export function Dot({ value }: { value?: Outcome }) {
  return (
    <span
      aria-hidden={value === undefined}
      aria-label={value === 0 ? 'Dot ball' : undefined}
      className={'dot v' + (value ?? 'empty')}
    >
      {value === 0 ? '•' : value}
    </span>
  );
}

function Side({ match, team }: { match: Snapshot; team: Team }) {
  const i = match.innings.find((i) => i.team === team);
  return (
    <div className="side">
      <div className="team">
        <img src={team === 'IND' ? india : australia} alt="" />
        {teams[team].name}
      </div>
      {i ? (
        <div className="total">
          <strong>
            {i.runs}/{i.wickets}
          </strong>
          <span>({overs(i.legal)} ov)</span>
        </div>
      ) : (
        <div className="yet">Yet to bat</div>
      )}
    </div>
  );
}

function situation(m: Snapshot) {
  const i = current(m),
    target = chaseTarget(m);
  if (!target)
    return finished(i)
      ? 'Innings break · Australia need ' + (i.runs + 1) + ' to win'
      : 'India won the toss and chose to bat';
  if (i.runs >= target)
    return 'Australia won by ' + (10 - i.wickets) + ' wicket' + (i.wickets === 9 ? '' : 's');
  if (finished(i, target)) {
    const margin = target - i.runs - 1;
    return margin ? 'India won by ' + margin + ' run' + (margin === 1 ? '' : 's') : 'Match tied';
  }
  const remaining = oversLimit * 6 - i.legal;
  return (
    'Australia need ' +
    (target - i.runs) +
    ' from ' +
    remaining +
    (remaining === 1 ? ' ball' : ' balls')
  );
}

export function Hero({ match, offline }: { match: Snapshot; offline: boolean }) {
  const i = current(match);
  const recent = match.recent;
  const last = recent.at(-1);
  const balls = recent.filter((b) => b.innings === last?.innings && b.over === last.over);
  const count = balls.filter((b) => b.legal).length;
  const runs = balls.reduce((total, b) => total + b.runs, 0);
  const target = chaseTarget(match);
  return (
    <section className="hero" aria-label="Live scoreboard">
      <div className="stadium">
        <div className="context">
          <span className={'badge ' + (offline ? 'offline' : '')}>
            <i />
            {offline ? 'Offline' : 'Live'}
          </span>
          <span>T20 · Demo match</span>
          <span className="venue">
            <MapPin size={14} /> Wankhede Stadium, Mumbai
          </span>
        </div>
        <h1 className="sr">India vs Australia</h1>
        <div className="sides" aria-live="polite" aria-atomic="true">
          <Side team="IND" match={match} />
          <div className="versus">VS</div>
          <Side team="AUS" match={match} />
        </div>
        <div className="situation">
          {offline ? 'Reconnecting · Showing last known score' : situation(match)}
        </div>
      </div>
      <div className="strip">
        <div className="over">
          <b>This over</b>
          <div className="dots">
            {balls.map((b) => (
              <Dot key={b.seq} value={b.outcome} />
            ))}
            {Array.from({ length: 6 - count }, (_, i) => (
              <Dot key={'blank' + i} />
            ))}
          </div>
          <span>
            {runs} run{runs === 1 ? '' : 's'}
          </span>
        </div>
        <div className="rates">
          <div>
            <abbr title="Current run rate">CRR</abbr> <b>{runRate(i.runs, i.legal)}</b>
          </div>
          <div>
            {target ? 'Target' : 'Projected'}{' '}
            <b>{target ?? (i.legal ? Math.round((i.runs * oversLimit * 6) / i.legal) : '–')}</b>
          </div>
        </div>
      </div>
    </section>
  );
}
