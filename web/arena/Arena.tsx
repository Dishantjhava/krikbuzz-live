import { useState, useEffect, useRef, type ComponentProps } from 'react';
import { ChartNoAxesColumn, ChartPie, CirclePlay } from 'lucide-react';
import { oversOf } from '../../shared/book';
import type { Ball, Snapshot, Innings } from '../../shared/cricket';
import { Hero, Dot } from '../Hero';
import { Viewer, describe, type Selection } from './Viewer';
import { breakdown, mergeDeliveries } from './stats';
import { Component, lazy, Suspense, type ReactNode } from 'react';
const Analysis = lazy(() => import('./MatchLab'));
class AnalysisBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p role="alert">Analysis unavailable. Reload to retry. Live scoring remains active.</p>
    ) : (
      this.props.children
    );
  }
}

// Cache this round as it streams. Backfill only on a late join or a gap beyond the recent window.
function useRound(match: Snapshot) {
  const [cache, save] = useState<Ball[]>([]);
  const [error, fail] = useState(false),
    [retry, again] = useState(0);
  const cursor = cache.at(-1)?.seq ?? match.firstSeq - 1;
  const needsHistory = cursor + 1 < (match.recent[0]?.seq ?? match.seq + 1);
  useEffect(() => {
    if (needsHistory || cursor >= match.seq) return;
    save((old) => mergeDeliveries(old, match.recent, match.round, match.seq));
  }, [match, cursor, needsHistory]);
  useEffect(() => {
    if (!needsHistory) return;
    const abort = new AbortController();
    fail(false);
    fetch('/api/matches/demo/balls?since=' + cursor, { signal: abort.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const { balls } = (await r.json()) as { balls: Ball[] };
        const rows = balls.filter((b) => b.round === match.round);
        if (!rows.length || rows.some((b, i) => b.seq !== cursor + i + 1)) throw Error();
        if (!abort.signal.aborted)
          save((old) => mergeDeliveries(old, rows, match.round, rows.at(-1)!.seq));
      })
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      });
    return () => abort.abort();
  }, [cursor, match.round, needsHistory, retry]);
  return {
    balls: mergeDeliveries(cache, match.recent, match.round, match.seq),
    loading: needsHistory,
    error,
    retry: () => again((n) => n + 1),
  };
}

function Mix({ innings }: { innings: Innings }) {
  const rows = breakdown(innings);
  const [focus, choose] = useState<number>();
  const active = focus === undefined ? undefined : rows[focus];
  let offset = 0;
  return (
    <section className="panel mix">
      <div className="chart-head">
        <h2>
          <ChartPie />
          Run breakdown
        </h2>
        <small>{innings.team}</small>
      </div>
      <div className="mix-body">
        <div className="ring" aria-hidden="true">
          <svg viewBox="0 0 120 120">
            <circle cx="60" cy="60" r="49" stroke="#eef2f9" />
            {rows.map(({ runs, color, name }, i) => {
              const part = innings.runs ? (runs / innings.runs) * 100 : 0;
              const start = offset;
              offset += part;
              return (
                part > 0 && (
                  <circle
                    key={name}
                    cx="60"
                    cy="60"
                    r="49"
                    pathLength="100"
                    stroke={color}
                    strokeDasharray={
                      Math.max(part - (part === 100 ? 0 : Math.min(0.6, part * 0.2)), 0) + ' 100'
                    }
                    strokeDashoffset={-start}
                    opacity={active && i !== focus ? 0.3 : 1}
                    onMouseEnter={() => choose(i)}
                    onMouseLeave={() => choose(undefined)}
                  />
                )
              );
            })}
          </svg>
          <div>
            <strong>
              {active ? Math.round((100 * active.runs) / (innings.runs || 1)) + '%' : innings.runs}
            </strong>
            {active?.name ?? 'Total runs'}
          </div>
        </div>
        <div className="mix-keys">
          {rows.map((row, i) => (
            <button
              key={row.name}
              aria-label={
                row.name +
                ', ' +
                row.runs +
                ' runs, ' +
                Math.round((row.runs * 100) / (innings.runs || 1)) +
                '%'
              }
              aria-pressed={focus === i}
              onFocus={() => choose(i)}
              onBlur={() => choose(undefined)}
              onMouseEnter={() => choose(i)}
              onMouseLeave={() => choose(undefined)}
              onClick={() => choose(i)}
            >
              <i style={{ background: row.color }} />
              {row.name}
              <b>{row.runs}</b>
              <span>{Math.round((row.runs * 100) / (innings.runs || 1))}%</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Arena(props: ComponentProps<typeof Hero>) {
  const { match } = props;
  const [pin, setPin] = useState<Selection>();
  const [open, setOpen] = useState(false);
  const [index, select] = useState<number>();
  const n = index ?? match.innings.length - 1;
  const [over, inspect] = useState<number>();
  const { balls, loading, error, retry } = useRound(match);
  const data = oversOf(balls.filter((b) => b.innings === n + 1));
  const peak = Math.max(6, ...data.map((row) => row.runs));
  const selected = data[(over ?? data.length) - 1] ?? data.at(-1);
  const anchor = useRef<HTMLDivElement>(null);
  function watch(ball: Ball) {
    setPin({ ball });
    const el = anchor.current?.querySelector<HTMLElement>('.viewer');
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'center' });
  }
  return (
    <>
      <Hero {...props} />
      <div className="stadium-stage" ref={anchor}>
        <Viewer
          latest={match.recent.at(-1)}
          previous={match.recent.at(-2)}
          pin={pin}
          onPin={(next) => {
            setPin(next);
            if (!next) {
              select(undefined);
              inspect(undefined);
            }
          }}
        />
      </div>
      <section className="panel lab" aria-label="Match analysis">
        <button className="lab-title" aria-expanded={open} onClick={() => setOpen(!open)}>
          Match analysis <span>{open ? 'Close −' : 'Explore +'}</span>
        </button>
        {open && (
          <AnalysisBoundary>
            <Suspense fallback={<p role="status">Loading analysis…</p>}>
              <Analysis match={match} balls={balls} watch={watch} partial={loading || error} />
            </Suspense>
          </AnalysisBoundary>
        )}
      </section>
      <div className="analytics">
        <section className="panel progress-chart" aria-label="Over analysis">
          <div className="chart-head">
            <h2>
              <ChartNoAxesColumn />
              Runs per over
            </h2>
            {data.some((row) => row.wickets > 0) && <span className="wicket-key">Wicket</span>}
            <div className="innings-tabs">
              {match.innings.map((i, j) => (
                <button
                  key={i.team}
                  aria-label={i.team + ' innings analytics'}
                  aria-pressed={n === j}
                  onClick={() => {
                    select(j);
                    inspect(undefined);
                  }}
                >
                  {i.team}
                </button>
              ))}
            </div>
          </div>
          {loading ? (
            error ? (
              <button className="chart-note" onClick={retry}>
                Couldn’t load overs · Retry
              </button>
            ) : (
              <p className="chart-note">Loading overs…</p>
            )
          ) : !selected ? (
            <p className="chart-note">The chart starts with the first ball.</p>
          ) : (
            <>
              <div className="histogram">
                {data.map(({ over: num, runs, wickets }) => {
                  const desc =
                    'Over ' +
                    num +
                    ', ' +
                    runs +
                    (runs === 1 ? ' run, ' : ' runs, ') +
                    wickets +
                    (wickets === 1 ? ' wicket' : ' wickets');
                  return (
                    <button
                      key={num}
                      aria-pressed={selected.over === num}
                      aria-label={desc}
                      title={desc}
                      onClick={() => {
                        select(n);
                        inspect(num === over ? undefined : num);
                      }}
                    >
                      <span style={{ height: Math.max(4, (runs / peak) * 79) + '%' }}>
                        <b>{runs}</b>
                        {wickets > 0 && <i />}
                      </span>
                      <small>{num}</small>
                    </button>
                  );
                })}
              </div>
              <div className="select-ball">
                <b>Over {selected.over}</b>
                <div>
                  {selected.events.map((b, j) => {
                    const label = 'Replay delivery ' + (j + 1) + ' · ' + describe(b);
                    return (
                      <button
                        key={b.seq}
                        aria-label={label}
                        title={label}
                        aria-pressed={pin?.ball.seq === b.seq}
                        onClick={() => watch(b)}
                      >
                        <Dot value={b.outcome} />
                      </button>
                    );
                  })}
                </div>
                <span>
                  <CirclePlay size={15} />
                  Pick a ball to replay
                </span>
              </div>
            </>
          )}
        </section>
        <Mix innings={match.innings[n]!} />
      </div>
    </>
  );
}
