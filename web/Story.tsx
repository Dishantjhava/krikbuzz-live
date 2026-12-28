import { useEffect, useState, useRef } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  MessageCircleQuestion,
  ArrowUp,
} from 'lucide-react';
import { batting, oversOf, type Answer, type Evidence } from '../shared/book.ts';
import { teams, type Snapshot, type Ball } from '../shared/cricket.ts';
import { Dot } from './Hero.tsx';
import { outcomeText } from './Feed.tsx';
import { useLines } from './lines.ts';
import './story.css';
import { Recaps } from './Recaps.tsx';

function Scope({ book }: { book: Evidence['book'] }) {
  return (
    <small>
      Round {book.round} · Innings {book.innings} · As of #{book.through}
    </small>
  );
}
function Replay({ data, close }: { data: Evidence; close: () => void }) {
  const { book, focus } = data,
    { balls } = book;
  const groups = oversOf(balls),
    latest = balls.at(-1)!;
  const [number, pick] = useState(focus.over);
  const group = groups[number - 1]!,
    first = group.events[0]!,
    last = group.events.at(-1)!;
  const [seq, select] = useState(focus.seq ?? last.seq);
  const ball = group.events.find((b) => b.seq === seq) ?? last;
  const lines = useLines(balls[0]!.seq, latest.seq, true);
  const line = lines.get(ball.seq);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    root.current?.scrollIntoView({ block: 'start' });
  }, []);
  const max = Math.max(1, ...groups.map((g) => g.runs));
  function jump(n: number, b?: Ball) {
    pick(n);
    select((b ?? groups[n - 1]!.events.at(-1)!).seq);
  }
  const batters = batting(balls);
  const player = batters.find((r) => r.name === focus.player);
  const range = groups.filter((g) => focus.range?.includes(g.over));
  return (
    <div className="proof" tabIndex={-1} ref={root} role="region" aria-label="Scorebook evidence">
      <div className="sky">
        <div className="story-row">
          <div>
            <b>
              {book.team ? teams[book.team].name : book.innings === 1 ? 'India' : 'Australia'}{' '}
              {latest.score}/{latest.wickets}
            </b>
            <Scope book={book} />
          </div>
          <button onClick={close}>
            Back to live <ArrowUp size={15} />
          </button>
        </div>
        <div className="story-row">
          <strong>Runs per over</strong>
          <span>Choose an over · W = wicket</span>
        </div>
        <div className="bars" role="group" aria-label="Runs per over">
          {groups.map((g) => (
            <button
              key={g.over}
              onClick={() => jump(g.over)}
              aria-pressed={g.over === number}
              aria-label={
                'Over ' +
                g.over +
                ', ' +
                g.runs +
                ' runs, ' +
                g.wickets +
                ' wickets' +
                (g.complete ? '' : ', partial')
              }
            >
              <span style={{ height: Math.max(3, (g.runs / max) * 65) }}>
                {g.wickets > 0 && <i>W</i>}
                {g.over === number && <strong>{g.runs}</strong>}
              </span>
              {g.over}
            </button>
          ))}
        </div>
      </div>
      <div className="over-card">
        <div className="story-row">
          <h2>
            Over {number} · {group.runs} runs
          </h2>
          <button
            aria-label="Previous over"
            disabled={number === 1}
            onClick={() => jump(number - 1)}
          >
            <ChevronLeft size={17} />
          </button>
          <button
            aria-label="Next over"
            disabled={number === groups.length}
            onClick={() => jump(number + 1)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
        <p className="delta">
          {first.score - first.runs}/{first.wickets - Number(first.outcome === 'W')} → {last.score}/
          {last.wickets} · {first.bowler} bowling
          {!group.complete && (book.ended ? ' · Partial' : ' · In progress')}
        </p>
        <div className="ball-picks" aria-label="Deliveries" role="group">
          {group.events.map((b) => (
            <button
              key={b.seq}
              aria-pressed={seq === b.seq}
              onClick={() => select(b.seq)}
              aria-label={'Delivery ' + b.seq + ' · ' + outcomeText(b)}
            >
              <Dot value={b.outcome} />
            </button>
          ))}
        </div>
        <div className="ball-note" aria-live="polite">
          <small>
            Delivery #{ball.seq} · {ball.score}/{ball.wickets} · {line?.source ?? 'Scorebook'}
          </small>
          {ball.batter} · {line?.line ?? outcomeText(ball)}
        </div>
        <small>Choose a delivery to read its commentary.</small>
        {focus.dismissals && (
          <div className="suggestions" aria-label="Dismissals">
            {!focus.dismissals.length && <span>No wickets in this innings.</span>}
            {balls
              .filter((b) => focus.dismissals?.includes(b.seq))
              .map((b) => (
                <button key={b.seq} onClick={() => jump(b.over, b)}>
                  Wicket #{b.seq} · {b.batter}
                </button>
              ))}
          </div>
        )}
        {range.length > 1 && (
          <div className="suggestions">
            {range.map((g) => (
              <button key={g.over} onClick={() => jump(g.over)}>
                Over {g.over} · {g.runs} runs
              </button>
            ))}
          </div>
        )}
        {player && (
          <>
            <p>
              {player.name} · {player.runs} runs from {player.balls} legal balls
            </p>
            <div className="suggestions">
              {player.events.map((b) => (
                <button key={b.seq} onClick={() => jump(b.over, b)}>
                  #{b.seq} · {b.outcome}
                </button>
              ))}
            </div>
            {batters.map((row) => (
              <small key={row.name}>
                {row.name} · {row.runs} ({row.balls})
              </small>
            ))}
          </>
        )}
        {book.target !== undefined && (
          <small>
            First innings {book.target - 1} · Target {book.target}
          </small>
        )}
      </div>
    </div>
  );
}
export function Story({ match }: { match: Snapshot }) {
  const [q, set] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [result, show] = useState<Answer>(),
    [open, view] = useState<Evidence>();
  const [retryAt, setRetryAt] = useState(0);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!retryAt) return;
    function update() {
      const left = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      setSeconds(left);
      if (!left) setRetryAt(0);
    }
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [retryAt]);
  const blocked = busy || retryAt > 0;
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    // An HTTP reply can arrive after the score socket announces the next round.
    request.current?.abort();
    request.current = null;
    wait(false);
    show(undefined);
    fail('');
  }, [match.round]);
  const composing = useRef(false);
  useEffect(() => () => request.current?.abort(), []);
  async function ask(question: string) {
    if (!question.trim() || blocked) return;
    const controller = new AbortController();
    request.current = controller;
    // Allow the 8 s provider ceiling, a 1 s queue and time for Scorebook and HTTP.
    const timer = setTimeout(() => controller.abort(), 12000);
    wait(true);
    set(question);
    fail('');
    show(undefined);
    view(undefined);
    try {
      const res = await fetch('/api/matches/demo/ask?evidence=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
        signal: controller.signal,
      });
      if (controller !== request.current) return;
      if (res.status === 429) {
        const delay = Number(res.headers.get('Retry-After'));
        const duration = Number.isSafeInteger(delay) && delay > 0 ? Math.min(delay, 3600) : 1;
        setSeconds(duration);
        setRetryAt(Date.now() + duration * 1000);
        fail('Too many questions at once.');
        return;
      }
      const answer = await res.json();
      if (controller !== request.current) return;
      if (
        answer.evidence &&
        (answer.evidence.book.round !== match.round || answer.evidence.book.matchId !== match.id)
      ) {
        fail('The round changed. Ask again.');
        return;
      }
      if (!res.ok) fail(answer.error || 'Please try again.');
      else show(answer);
    } catch {
      if (controller === request.current) fail('Connection interrupted. Try again.');
    } finally {
      clearTimeout(timer);
      if (controller === request.current) wait(false);
    }
  }
  function close() {
    view(undefined);
    const hero = document.querySelector<HTMLElement>('.hero');
    if (hero) {
      hero.tabIndex = -1;
      hero.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }
  const prompts = [
    'Top scorer?',
    'Biggest over?',
    match.innings.length === 2 ? 'Runs needed?' : 'Last four overs?',
    'How many sixes?',
    'Fastest ball?',
  ];
  return (
    <section className={'story' + (open ? ' exploring' : '')} aria-label="Match insights">
      <Recaps view={view} />
      {open && (
        <Replay data={open} key={JSON.stringify(open.focus) + open.book.through} close={close} />
      )}
      <div className="ask-card">
        <div className="story-row">
          <MessageCircleQuestion size={20} />
          <h2>Ask the match</h2>
          <small>INNINGS {match.innings.length}</small>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!composing.current) void ask(q);
          }}
        >
          <textarea
            rows={3}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(e) => {
              if (
                e.key !== 'Enter' ||
                e.shiftKey ||
                composing.current ||
                e.nativeEvent.isComposing ||
                e.nativeEvent.keyCode === 229
              )
                return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
            aria-label="Match question"
            placeholder="Ask about the score or a player"
            maxLength={180}
            value={q}
            onChange={(e) => set(e.target.value)}
            readOnly={busy}
          />
          <button disabled={blocked || !q.trim()}>{busy ? 'Checking…' : 'Ask'}</button>
        </form>
        <div className="suggestions">
          {prompts.map((s) => (
            <button key={s} aria-pressed={q === s} disabled={blocked} onClick={() => ask(s)}>
              {s}
            </button>
          ))}
        </div>
        <div role="status">
          {error && (
            <p>
              {error}{' '}
              <button className="story-link" disabled={blocked || !q.trim()} onClick={() => ask(q)}>
                {seconds ? <span aria-live="off">Retry in {seconds}s</span> : 'Retry'}
              </button>
            </p>
          )}
          {result && (
            <>
              <p>{result.answer}</p>
              {result.evidence && (
                <>
                  <Scope book={result.evidence.book} />
                  <small>
                    {result.source && result.source !== 'Scorebook'
                      ? result.source + ' interpretation · Scorebook statistics'
                      : 'Scorebook'}
                  </small>
                  <button className="story-link" onClick={() => view({ ...result.evidence! })}>
                    Show the balls <ArrowRight size={15} />
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
