import type { Ball } from '../shared/cricket.ts';
import { sum } from '../shared/book.ts';
import { outcomeText } from './Feed.tsx';

export function Away({ balls }: { balls: Ball[] }) {
  const groups: Ball[][] = [];
  for (const b of balls) {
    const prev = groups.at(-1)?.at(-1);
    if (prev?.round !== b.round || prev.innings !== b.innings) groups.push([]);
    groups.at(-1)!.push(b);
  }
  return (
    <section className="away panel" aria-label="While you were away">
      <h2>While you were away</h2>
      {groups.map((group) => {
        const first = group[0]!,
          wkts = group.filter((b) => b.outcome === 'W').length;
        return (
          <details key={first.seq}>
            <summary>
              Round {first.round} · Innings {first.innings} · {sum(group)}{' '}
              {sum(group) === 1 ? 'run' : 'runs'} · {wkts} {wkts === 1 ? 'wicket' : 'wickets'}{' '}
              <strong>
                View #{first.seq}–{group.at(-1)!.seq}
              </strong>
            </summary>
            {group.map((b) => (
              <p key={b.seq}>
                #{b.seq} · {b.batter} · {outcomeText(b)} · {b.score}/{b.wickets}
              </p>
            ))}
          </details>
        );
      })}
    </section>
  );
}
