import { useEffect, useState } from 'react';
import type { Linked } from './MatchLab';
import { moment, turning } from './momentum';
import type { Odds, State } from './chase';

function Forecast({ state }: { state: State }) {
  const [result, set] = useState<Odds | null>();
  const { need, hands, left, free } = state;
  useEffect(() => {
    let worker: Worker | undefined;
    function refresh() {
      worker?.terminate();
      if (document.hidden) return;
      try {
        worker = new Worker(new URL('./estimate.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (e) => {
          set(e.data);
          worker?.terminate();
        };
        worker.onerror = () => {
          set(null);
          worker?.terminate();
        };
        worker.postMessage({ need, hands, left, free });
      } catch {
        set(null);
      }
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      worker?.terminate();
    };
  }, [need, hands, left, free]);
  return (
    <p role="status">
      Uncalibrated simulation estimate ·{' '}
      {result === undefined
        ? 'Calculating…'
        : !result
          ? 'Unavailable'
          : 'Win ' + result.win + '% · Tie ' + result.tie + '% · Loss ' + result.loss + '%'}
    </p>
  );
}
export function Momentum({
  rows,
  active: b,
  pick,
  target,
  watch,
}: Linked & { target?: number; watch: Linked['pick'] }) {
  if (!b) return <p>Waiting for a delivery</p>;
  const m = moment(rows, b.seq)!;
  const need = target === undefined ? undefined : Math.max(0, target - b.score);
  const points = rows.map((row, i) => ({
    row,
    x: 12 + (396 * i) / Math.max(1, rows.length - 1),
    y: 120 - (105 * row.score) / Math.max(10, rows.at(-1)!.score),
  }));
  return (
    <>
      <p>Innings runs · one marker per delivery</p>
      <svg viewBox="0 0 420 135" aria-label="Cumulative score by delivery" role="img">
        <polyline
          fill="none"
          stroke="#1853ae"
          strokeWidth="2"
          points={points.map((p) => p.x + ',' + p.y).join(' ')}
        />
        {points.map(({ row, x, y }) => (
          <circle
            key={row.seq}
            cx={x}
            cy={y}
            r={row === b ? 6 : turning(row) ? 4 : 2}
            fill={row === b ? '#bb253b' : turning(row) ? '#087560' : '#1758bf'}
            onClick={() => pick(row)}
          >
            <title>
              #{row.seq} · {row.score}/{row.wickets}
            </title>
          </circle>
        ))}
      </svg>
      <label>
        Delivery #{b.seq}
        <input
          type="range"
          aria-label="Momentum delivery"
          min={0}
          max={rows.length - 1}
          value={rows.indexOf(b)}
          onChange={(e) => pick(rows[e.target.valueAsNumber]!)}
        />
      </label>
      <div className="detail">
        <b>
          #{b.seq} · {b.batter} · {b.score - b.runs}/{b.wickets - Number(b.outcome === 'W')} →{' '}
          {b.score}/{b.wickets}
        </b>
        <p>
          {need !== undefined && need + ' needed · '}
          {m.left} balls left · {m.hands} wickets in hand {m.free && '· Free hit'}
        </p>
        <p>
          Recent pace · {m.recent} runs from {m.used} legal balls
        </p>
        {need === undefined ? (
          <p>Projected total · {m.projection ?? 'Waiting for a legal ball'}</p>
        ) : (
          <Forecast key={b.seq} state={{ ...m, need }} />
        )}
        <button onClick={() => watch(b)}>Replay #{b.seq}</button>
      </div>
      <details>
        <summary>How it works</summary>Projection extends the current runs per legal ball to 120
        balls. Chase odds weight all simulator outcomes equally per slot. Wides retain the free hit,
        no-balls set it, and a protected wicket becomes a dot. Each extra adds one. Estimates ignore
        player skill and conditions. Totals above a 1,024-run deficit are unsupported. Recent pace
        covers up to 12 legal balls.
      </details>
      <h3>Turning points · boundaries and wickets</h3>
      <div className="events">
        {rows.filter(turning).map((e) => (
          <button key={e.seq} aria-pressed={e === b} onClick={() => pick(e)}>
            #{e.seq} · {e.outcome} · {e.score - e.runs}/{e.wickets - Number(e.outcome === 'W')} →{' '}
            {e.score}/{e.wickets}
          </button>
        ))}
      </div>
    </>
  );
}
