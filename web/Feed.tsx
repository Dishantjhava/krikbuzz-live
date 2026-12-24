import { useState, useEffect } from 'react';
import { ChevronDown, Radio, ArrowRight } from 'lucide-react';
import type { Ball, Snapshot } from '../shared/cricket.ts';
import { Dot } from './Hero.tsx';

const filters = ['All deliveries', 'Boundaries', 'Wickets', 'Extras'];
function matches(b: Ball, filter: string) {
  if (filter === 'Boundaries') return b.outcome === 4 || b.outcome === 6;
  if (filter === 'Wickets') return b.outcome === 'W';
  if (filter === 'Extras') return ['B', 'Wd', 'Nb'].includes(String(b.outcome));
  return true;
}
function outcomeText(b: Ball) {
  switch (b.outcome) {
    case 0:
      return 'Dot ball';
    case 1:
      return 'Single';
    case 2:
      return 'Two runs';
    case 3:
      return 'Three runs';
    case 4:
      return 'FOUR!';
    case 6:
      return 'SIX!';
    case 'W':
      return 'OUT! Bowled';
    case 'Wd':
      return 'Wide · 1 extra';
    case 'Nb':
      return 'No-ball · Free hit next';
    case 'B':
      return 'Bye · 1 extra';
  }
}
function surname(name: string) {
  return name.split(' ').at(-1);
}
export function Feed({ match, openAll }: { match: Snapshot; openAll?: () => void }) {
  const [filter, setFilter] = useState(filters[0]!);
  const [history, setHistory] = useState<Ball[]>([]);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const recent = match.recent;
  const oldest = recent[0]?.seq ?? 1;
  // Load the current round only on the dedicated history tab. Reuse sequences
  // already displayed and fetch again only if the rolling window skips a gap.
  const start = match.firstSeq ?? 1;
  const cursor = history.at(-1)?.seq ?? start - 1;
  const needsHistory = !openAll && cursor < oldest - 1;
  useEffect(() => {
    if (openAll || cursor >= match.seq || needsHistory) return;
    setHistory((old) => old.concat(recent.filter((b) => b.seq > cursor)));
  }, [openAll, cursor, match.seq, needsHistory, recent]);
  useEffect(() => {
    if (!needsHistory) return;
    const controller = new AbortController();
    setError(false);
    fetch('/api/matches/demo/balls?since=' + cursor, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw Error();
        const { balls } = (await res.json()) as { balls: Ball[] };
        if (!controller.signal.aborted)
          setHistory((old) => old.concat(balls.filter((b) => b.round === match.round)));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [needsHistory, cursor, match.round, retry]);

  const all = history
    .filter((b) => b.seq < oldest)
    .concat(recent)
    .reverse();
  const filtered = all.filter((b) => matches(b, filter));
  const balls = openAll ? filtered.slice(0, 8) : filtered;
  const first = all.at(-1);
  return (
    <section className="panel feed">
      <div className="panel-title">
        <h2>
          <Radio />
          Ball by ball
        </h2>
        <label className="select">
          <select
            aria-label="Filter deliveries"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {filters.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <ChevronDown size={15} />
        </label>
      </div>
      {balls.length === 0 && (
        <p className="empty">
          {!first ? 'Waiting for the first delivery…' : 'No matching deliveries in this view.'}
        </p>
      )}
      <ol>
        {balls.map((b) => (
          <li key={b.seq}>
            <span className="ball-number">
              {b.over - 1}.{b.position}
            </span>
            <Dot value={b.outcome} />
            <div className="detail">
              <strong>
                {surname(b.bowler)} <span>to</span> {surname(b.batter)}
              </strong>
              <div className={'text-' + b.outcome}>{outcomeText(b)}</div>
            </div>
            <div className="mini">
              {b.innings === 1 ? 'IND' : 'AUS'}{' '}
              <b>
                {b.score}/{b.wickets}
              </b>
            </div>
          </li>
        ))}
      </ol>
      {openAll ? (
        <button className="panel-link" onClick={openAll}>
          All deliveries <ArrowRight />
        </button>
      ) : (
        needsHistory && (
          <button className="panel-link" disabled={!error} onClick={() => setRetry((n) => n + 1)}>
            {error ? 'Retry earlier deliveries' : 'Loading earlier deliveries…'}
          </button>
        )
      )}
    </section>
  );
}
