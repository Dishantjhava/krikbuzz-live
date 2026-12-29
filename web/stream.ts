import type { Ball, Snapshot } from '../shared/cricket.ts';
import { deliver } from '../shared/scoring.ts';

export function socketUrl(location: Pick<Location, 'protocol' | 'host'>, seq: number) {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return scheme + '://' + location.host + '/ws?matchId=demo&since=' + seq;
}

export function retryDelay(failures: number, random = Math.random()) {
  const cap = Math.min(15000, 500 * 2 ** Math.min(failures, 5));
  return Math.round(cap * (0.5 + random / 2));
}

export class Gap extends Error {}

// Only a validated successor may replace the last applied snapshot.
export function applyBall(previous: Snapshot, event: Ball & { matchId: string }): Snapshot {
  if (
    event.type !== 'ball' ||
    event.matchId !== previous.id ||
    !Number.isSafeInteger(event.seq) ||
    event.seq < 1
  )
    throw Error('Invalid identity');
  if (event.seq <= previous.seq) return previous;
  if (event.seq !== previous.seq + 1) throw new Gap();
  if (
    ![0, 1, 2, 3, 4, 6, 'W', 'B', 'Wd', 'Nb'].includes(event.outcome) ||
    typeof event.at !== 'string' ||
    !Number.isFinite(Date.parse(event.at))
  )
    throw Error('Invalid delivery');
  // Clone only the score state in the shared engine. Never deep-copy recent history.
  const { recent, ...score } = previous;
  const { match, ball } = deliver(
    score,
    event.outcome,
    event.at,
    event.tracking === undefined ? 'legacy' : 'v1',
  );
  // JSONB can reorder fields. Check the recorded values independently of key order.
  if (ball.tracking) {
    const expected = ball.tracking,
      actual = event.tracking;
    if (
      !actual ||
      Object.keys(actual).length !== Object.keys(expected).length ||
      (Object.keys(expected) as (keyof typeof expected)[]).some((k) => actual[k] !== expected[k])
    )
      throw Error('Recorded tracking mismatch');
    ball.tracking = actual;
  }
  for (const key of Object.keys(ball) as (keyof Ball)[]) {
    if (key !== 'tracking' && event[key] !== ball[key]) throw Error('Recorded score mismatch');
  }
  return {
    ...match,
    recent: match.round === previous.round ? [...recent.slice(-47), ball] : [ball],
  };
}
