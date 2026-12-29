import { Component, createRef, useState, useEffect, type ReactNode } from 'react';
import { ChevronDown, Radio, ArrowRight } from 'lucide-react';
import type { Ball, Snapshot } from '../shared/cricket.ts';
import { Dot } from './Hero.tsx';
import { useLines } from './lines.ts';

const filters = ['All deliveries', 'Boundaries', 'Wickets', 'Extras'];

// Measure the visible row just before React prepends new deliveries.
class ReadingList extends Component<{ children: ReactNode }> {
  private list = createRef<HTMLOListElement>();
  getSnapshotBeforeUpdate() {
    const list = this.list.current;
    if (!list || list.getBoundingClientRect().top >= 0) return null;
    const row = Array.from(list.children).find((el) => el.getBoundingClientRect().bottom > 0);
    return row && { row, top: row.getBoundingClientRect().top };
  }
  componentDidUpdate(
    _props: unknown,
    _state: unknown,
    anchor?: { row: Element; top: number } | null,
  ) {
    if (anchor?.row.isConnected)
      window.scrollBy(0, anchor.row.getBoundingClientRect().top - anchor.top);
  }
  render() {
    return <ol ref={this.list}>{this.props.children}</ol>;
  }
}
function matches(b: Ball, filter: string) {
  if (filter === 'Boundaries') return b.outcome === 4 || b.outcome === 6;
  if (filter === 'Wickets') return b.outcome === 'W';
  if (filter === 'Extras') return ['B', 'Wd', 'Nb'].includes(String(b.outcome));
  return true;
}
export function outcomeText(b: Ball) {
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
      return 'OUT! Wicket';
    case 'Wd':
      return 'Wide · 1 extra';
    case 'Nb':
      return 'No-ball · 1 extra';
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
  const lines = useLines(start, match.seq, !openAll);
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
      <ReadingList>
        {balls.map((b) => (
          <li key={b.seq} data-seq={b.seq}>
            <span className="ball-number">
              {b.over - 1}.{b.position}
            </span>
            <Dot value={b.outcome} />
            <div className="detail">
              <strong>
                {surname(b.bowler)} <span>to</span> {surname(b.batter)}
              </strong>
              <div className={'text-' + b.outcome}>
                {lines.get(b.seq)?.line ?? outcomeText(b)}{' '}
                {b.tracking && (
                  <small className="line-origin">
                    {b.tracking.speedKph} km/h ·{' '}
                    {b.tracking.dismissal ? b.tracking.dismissal + ' · ' : ''}
                  </small>
                )}
                <small className="line-origin">{lines.get(b.seq)?.source ?? 'Scorebook'}</small>
              </div>
            </div>
            <div className="mini">
              {b.innings === 1 ? 'IND' : 'AUS'}{' '}
              <b>
                {b.score}/{b.wickets}
              </b>
            </div>
          </li>
        ))}
      </ReadingList>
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
