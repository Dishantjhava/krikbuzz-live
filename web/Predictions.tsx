import { memo, useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Clock3, LockKeyhole, Target, Trophy } from 'lucide-react';
import { chaseTarget, current, finished, teams, type Snapshot } from '../shared/cricket.ts';
import type { Board, Standing } from '../shared/standings.ts';
import type { Status } from './useMatch.ts';

type TargetOver = { round: number; innings: number; over: number };
type Receipt = TargetOver & {
  bucket: string;
  submittedAt: string;
  status: 'open' | 'locked' | 'void';
  points: number | null;
  runs: number | null;
};
type Offers = { offer: TargetOver | null; recent: Receipt[]; head: number };
type Props = {
  match: Snapshot;
  status: Status;
  token: string | null;
  board?: Board;
  openAccount: () => void;
};
const endpoint = '/api/matches/demo/';
const auth = (token: string | null): HeadersInit =>
  token ? { Authorization: 'Bearer ' + token } : {};
const identity = (t: TargetOver) => [t.round, t.innings, t.over].join('-');
const team = (t: TargetOver) => teams[t.innings === 1 ? 'IND' : 'AUS'].name;
const label = (bucket: string) => bucket.replace('-', '–');

function History({ rows }: { rows: Receipt[] }) {
  if (!rows.length) return null;
  return (
    <section className="panel picks-history" aria-live="polite">
      <div className="panel-title">
        <h2>
          <Clock3 />
          Your recent picks
        </h2>
      </div>
      <ol>
        {rows.map((r) => (
          <li key={identity(r)}>
            <div>
              <strong>
                {team(r)} · Over {r.over}
              </strong>
              <small>
                Round {r.round} · Picked {label(r.bucket)}
                {r.runs !== null ? ' · ' + r.runs + (r.runs === 1 ? ' run' : ' runs') : ''}
              </small>
            </div>
            <b className={r.points ? 'won' : ''}>
              {r.status === 'void'
                ? 'Void · unplayed'
                : r.points === 10
                  ? 'Correct +10'
                  : r.points === 3
                    ? 'Adjacent +3'
                    : r.points === 0
                      ? 'Miss · 0 pts'
                      : r.status === 'locked'
                        ? 'Locked · pending'
                        : 'Accepted'}
            </b>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Predictions({ match, token, status, board, openAccount }: Props) {
  const last = match.recent.at(-1);
  const ended = finished(current(match), chaseTarget(match));
  const boundary = [match.round, match.innings.length, last?.over ?? 0, ended].join('/');
  const live = status === 'Live';
  const [data, setData] = useState<Offers & { boundary: string }>();
  const [pick, setPick] = useState('');
  const [refresh, reload] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [notice, setNotice] = useState('');
  const tick = () => reload((n) => n + 1);
  const version = board?.version;
  useEffect(() => {
    setPick('');
    setNotice('');
  }, [boundary, live]);
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    setLoading(true);
    fetch(endpoint + 'predictions', {
      headers: auth(token),
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    })
      .then(async (res) => {
        if (!res.ok)
          throw Error(
            res.status === 401 ? 'Sign out and sign in again.' : 'Could not load predictions.',
          );
        const state: Offers = await res.json();
        if (!signal.aborted) {
          setData({ ...state, boundary });
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!signal.aborted) {
          setLoading(false);
          setError(e.message || 'Connection failed.');
        }
      });
    return () => controller.abort();
  }, [boundary, live, refresh, token]);

  // A previous round can settle after the new round becomes active. Only retry
  // private receipt reads when a completed over is still waiting for its award.
  const waiting = data?.recent.some(
    (r) =>
      r.status === 'locked' &&
      r.points === null &&
      (r.round < match.round ||
        r.innings < match.innings.length ||
        r.over < (last?.over ?? 0) ||
        (r.over === last?.over && (ended || (last.legal && last.position === 6)))),
  );
  // Refresh only spectators awaiting an award. A public standings change
  // must not turn into an HTTP request from every connected fan.
  useEffect(() => {
    if (waiting && live && !loading && !error) {
      const timer = setTimeout(tick, 1000 + Math.random() * 1500);
      return () => clearTimeout(timer);
    }
  }, [waiting, live, loading, error, version]);

  const target = data?.boundary === boundary && data.head <= match.seq ? data.offer : undefined;
  const accepted = data?.recent.find((r) => target && identity(r) === identity(target));
  const disabled = !live || busy || loading || !!error || !!accepted || !target || !token;
  async function submit() {
    if (!target || !pick || disabled || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(endpoint + 'predictions', {
        method: 'POST',
        headers: {
          ...auth(token),
          'Content-Type': 'application/json',
          'X-Prediction-Round': String(target.round),
        },
        body: JSON.stringify({ innings: target.innings, over: target.over, bucket: pick }),
        signal: AbortSignal.timeout(6000),
      });
      const body = await res.json();
      if (!res.ok && body.code !== 'DUPLICATE_PREDICTION')
        setNotice(body.error || 'Please check your pick.');
    } catch {
      setNotice('Response lost. Check your saved picks before trying again.');
    } finally {
      submitting.current = false;
      setBusy(false);
      setPick('');
      setLoading(true);
      tick();
    }
  }
  return (
    <div className="columns predictions">
      <div className="stack">
        <section className="panel pick-panel" aria-label="Over prediction">
          <div className="panel-title">
            <h2>
              <Target />
              Predict the next over
            </h2>
            <button
              className="jump-ranks"
              onClick={() => document.getElementById('standings')?.focus()}
            >
              Ranks ↓
            </button>
          </div>
          <div className="pick-body">
            {target ? (
              <div className="pick-target">
                <strong>
                  {team(target)} · Over {target.over}
                </strong>
                <span>Round {target.round}</span>
              </div>
            ) : null}
            <div role="status" className="pick-status">
              {!live
                ? status === 'Offline'
                  ? 'Offline · Picks paused'
                  : 'Reconnecting · Picks paused'
                : error
                  ? error
                  : accepted
                    ? 'Prediction accepted'
                    : target
                      ? 'Pick the total runs, including extras.'
                      : loading || target === undefined
                        ? 'Checking the next over…'
                        : 'No open over. Waiting for the next innings.'}
            </div>
            {target && (
              <>
                <div className="choices" role="group" aria-label="Predicted runs">
                  {['0-5', '6-10', '11+'].map((value) => (
                    <button
                      key={value}
                      type="button"
                      disabled={!!accepted || !live || loading || busy || !!error}
                      aria-pressed={(accepted?.bucket ?? pick) === value}
                      onClick={() => setPick(value)}
                    >
                      {label(value)}
                      <small>runs</small>
                    </button>
                  ))}
                </div>
                {accepted ? (
                  <div className="pick-confirm">
                    <Check size={18} />
                    Saved · {label(accepted.bucket)} runs
                  </div>
                ) : token ? (
                  <button className="primary" disabled={disabled || !pick} onClick={submit}>
                    {busy ? 'Submitting…' : 'Submit prediction'}
                  </button>
                ) : (
                  <button className="primary" onClick={openAccount}>
                    Join to predict
                    <ChevronRight size={17} />
                  </button>
                )}
                <p className="pick-lock">
                  <LockKeyhole size={14} />
                  Closes on the first delivery, even a wide.
                </p>
              </>
            )}
            {error && live && (
              <button className="retry-pick" onClick={tick}>
                Retry
              </button>
            )}
            {notice && !accepted && <p role="alert">{notice}</p>}
          </div>
          <div className="pick-rules">
            <span>
              Exact bucket <b>+10</b>
            </span>
            <span>
              Adjacent <b>+3</b>
            </span>
            <span>
              Miss <b>0</b>
            </span>
          </div>
        </section>
        {data && <History rows={data.recent} />}
      </div>
      <Rankings board={board} round={match.round} live={live} token={token} />
    </div>
  );
}

const Rankings = memo(function Rankings({
  board,
  round,
  token,
  live,
}: {
  board?: Board;
  round: number;
  token: string | null;
  live: boolean;
}) {
  const [extra, setExtra] = useState<Standing[]>([]);
  const [me, setMe] = useState<Standing | null>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [fallback, setFallback] = useState<Board>();
  const controller = useRef<AbortController>(undefined);
  const current = board ?? (fallback?.round === round ? fallback : undefined);
  const entries = current?.entries ?? [];
  async function page(offset: number, signal: AbortSignal) {
    setBusy(true);
    try {
      const res = await fetch(endpoint + 'leaderboard?offset=' + offset, {
        headers: auth(token),
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      });
      if (!res.ok) throw Error();
      const result: Board = await res.json();
      if (signal.aborted || round !== result.round) return;
      if (current && result.version !== current.version) {
        setError('Standings changed. Refresh rankings.');
        return;
      }
      if (!current) setFallback(result);
      setMe(result.me);
      if (offset) {
        setExtra((old) => [...old, ...result.entries]);
        setMore(result.more);
      }
      setError('');
    } catch {
      if (!signal.aborted) setError('Rankings unavailable.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setMe(undefined);
    setExtra([]);
    setBusy(false);
    setError('');
    if (!live) return;
    // Only a signed-in viewer on this tab needs the private rank. Spread
    // requests over time. Public top-ten changes arrive on the shared feed.
    const timer =
      !board || (token && board.entries.length)
        ? setTimeout(() => void page(0, request.signal), board ? 100 + Math.random() * 900 : 2500)
        : undefined;
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [board, round, token, live, retry]);
  return (
    <section className="panel rankings" aria-label="Leaderboard" id="standings" tabIndex={-1}>
      <div className="panel-title">
        <h2>
          <Trophy />
          Leaderboard
        </h2>
        <span>Round {round}</span>
      </div>
      {token && (
        <div className="my-rank">
          Your standing{' '}
          <strong>
            {me
              ? '#' + me.rank + ' · ' + me.points + ' pts'
              : me === undefined && entries.length
                ? 'Checking…'
                : 'Unranked'}
          </strong>
        </div>
      )}
      {current ? (
        entries.length ? (
          <ol>
            {[...entries, ...extra].map((row, i) => (
              <li key={i}>
                <strong className="place">{row.rank}</strong>
                <div>
                  <b>{row.name}</b>
                  <small>
                    {row.correct} exact · {row.predictions} settled
                  </small>
                </div>
                <strong>
                  {row.points} <small>pts</small>
                </strong>
              </li>
            ))}
          </ol>
        ) : (
          <p className="empty">The first settled picks will appear here.</p>
        )
      ) : (
        !error && <p className="empty">{live ? 'Loading standings…' : 'Waiting for connection'}</p>
      )}
      <div className="board-foot">
        <span role="status">
          {error ||
            (!live
              ? 'Updates paused'
              : current
                ? 'Updated · ' +
                  current.version +
                  (current.version === 1 ? ' over settled' : ' overs settled')
                : '')}
        </span>
        {error ? (
          <button onClick={() => setRetry((n) => n + 1)}>Retry</button>
        ) : (
          (extra.length ? more : current?.more) && (
            <button
              disabled={busy || !live}
              onClick={() => void page(entries.length + extra.length, controller.current!.signal)}
            >
              {busy ? 'Loading…' : 'Show more'}
            </button>
          )
        )}
      </div>
    </section>
  );
});
