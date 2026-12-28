import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { Recap, Evidence, Focus } from '../shared/book.ts';
import { listen } from './lines.ts';
export function Recaps({ view }: { view: (e: Evidence) => void }) {
  const [cards, set] = useState<Recap[]>([]),
    [pin, pick] = useState<Recap>(),
    [error, fail] = useState(false);
  const ref = useRef<AbortController | null>(null);
  useEffect(
    () =>
      listen((page) => {
        set(page.recaps);
        // Refresh a pending selection while it is still in the rolling four.
        pick((old) => old && (page.recaps.find((c) => c.through === old.through) ?? old));
      }),
    [],
  );
  useEffect(() => () => ref.current?.abort(), []);
  const card = pin ?? cards[0];
  if (!card) return null;
  const options = pin && !cards.some((c) => c.through === pin.through) ? [...cards, pin] : cards;
  async function reveal(row: Recap, focus: Focus) {
    pick(row);
    ref.current?.abort();
    const request = new AbortController();
    ref.current = request;
    const timer = setTimeout(() => request.abort(), 7000);
    fail(false);
    try {
      const response = await fetch('/api/matches/demo/recaps?through=' + row.through, {
        signal: request.signal,
      });
      if (!response.ok) throw Error();
      const book = await response.json();
      if (
        book.matchId !== 'demo' ||
        book.through !== row.through ||
        book.round !== row.round ||
        book.innings !== row.innings
      )
        throw Error();
      if (!request.signal.aborted) view({ book, focus });
    } catch {
      if (request === ref.current) fail(true);
    } finally {
      clearTimeout(timer);
    }
  }
  return (
    <div className="moments">
      <div className="story-row">
        <h2>Innings replay</h2>
        <select
          aria-label="Replay innings"
          value={card.through}
          onChange={(e) => {
            ref.current?.abort();
            ref.current = null;
            fail(false);
            pick(options.find((c) => c.through === Number(e.target.value)));
          }}
        >
          {options.map((c) => (
            <option key={c.through} value={c.through}>
              Round {c.round} · Innings {c.innings}
            </option>
          ))}
        </select>
      </div>
      <div className="highlight-row">
        {card.story.moments.map((m) => (
          <button key={m.id} onClick={() => reveal(card, m.focus)}>
            <b>{m.value}</b>
            <span>
              <strong>{m.label}</strong>
              <small>{m.detail}</small>
            </span>
            <ArrowUpRight size={19} />
          </button>
        ))}
      </div>
      <p>{card.story.text}</p>
      <small>
        {card.result} · {card.source} · As of #{card.through}
      </small>
      {error && <p role="alert">Could not load that innings. Select the highlight to retry.</p>}
    </div>
  );
}
