import { expect, it } from 'vitest';
import { deliver, newMatch } from '../shared/scoring.ts';
import type { Outcome, Snapshot } from '../shared/cricket.ts';
import { applyBall, Gap, retryDelay, socketUrl } from '../web/stream.ts';

it('rebuilds scorecards, strike, extras, free hits and new rounds from immutable events', () => {
  let state: Snapshot = { ...newMatch(), recent: [] };
  let server = newMatch();
  const cycle: Outcome[] = [1, 'Wd', 'Nb', 4, 0, 'W', 'B', 6, 2, 3];
  for (let i = 0; i < 550; i++) {
    const { match, ball } = deliver(
      server,
      cycle[i % cycle.length]!,
      new Date(i * 2500).toISOString(),
    );
    const event = { ...ball, matchId: 'demo' };
    const next = applyBall(state, event);
    expect(applyBall(next, event)).toBe(next);
    expect(next).toEqual({
      ...match,
      recent: [...state.recent, ball].filter((b) => b.round === match.round).slice(-48),
    });
    expect(state.seq).toBe(i);
    server = match;
    state = next;
  }
  expect(state.round).toBeGreaterThan(1);
});
it('rejects gaps, other matches and inconsistent event fields without mutating the cursor', () => {
  const initial = { ...newMatch(), recent: [] };
  const event = { ...deliver(initial, 4, new Date().toISOString()).ball, matchId: 'demo' };
  expect(() => applyBall(initial, { ...event, seq: 2 })).toThrow(Gap);
  for (const update of [
    { score: 9 },
    { matchId: 'other' },
    { legal: false },
    { batter: 'unknown' },
    { at: 'bad' },
    { wickets: 3 },
  ]) {
    expect(() => applyBall(initial, { ...event, ...update })).toThrow();
  }
  expect(initial).toEqual({ ...newMatch(), recent: [] });
});
it('derives the current origin and applies capped, randomized retry delays', () => {
  expect(socketUrl({ protocol: 'https:', host: 'fans.example' }, 102)).toBe(
    'wss://fans.example/ws?matchId=demo&since=102',
  );
  expect(socketUrl({ protocol: 'http:', host: 'localhost:3000' }, 0)).toBe(
    'ws://localhost:3000/ws?matchId=demo&since=0',
  );
  expect([0, 1, 2, 20].map((i) => retryDelay(i, 0))).toEqual([250, 500, 1000, 7500]);
  expect(retryDelay(20, 1)).toBe(15000);
});
