import { once } from 'node:events';

it('reuses complete verified pages across reconnects and bounds retention', async () => {
  const history = new MatchHistory({} as never, 'demo', new ReplayBudget());
  for (let seq = 1; seq <= 129; seq++) history.remember({ type: 'ball', seq } as never, seq);
  expect(history.buffered(1)).toBeUndefined();
  for (let i = 0; i < 64; i++) {
    const page = await history.page(1, 129, {} as never);
    expect(page).toHaveLength(128);
    expect(page[127]).toBe(history.buffered(129));
  }
});
import { expect, it, vi } from 'vitest';
import { deliver, newMatch } from '../server/engine.ts';
import { Fan, MatchHistory, ReplayBudget } from '../server/replay.ts';
import { LiveMatch } from '../server/live.ts';
import { advance } from '../server/matches.ts';
import {
  channel,
  cleanup,
  connect,
  db,
  generate,
  isReplayRead,
  isBallRead,
  listen,
  lockBalls,
  path,
  probe,
  publish,
  subscribers,
  type Frame,
} from './gateway-fixture.ts';

const since = (seq: number) => '/ws?matchId=demo&since=' + seq;
const hint = (ball: Frame) => probe.publish(channel, JSON.stringify(ball));

// Bulk-load authentic engine outputs only into this test's isolated schema.
// The normal SQL trigger still enqueues them. Model an already published past.
async function seed(count: number) {
  let match = newMatch();
  const balls = [];
  for (let i = 0; i < count; i++) {
    const next = deliver(match, i % 13 ? 1 : 4, new Date(1700000000000 + i * 2500).toISOString());
    balls.push(next.ball);
    match = next.match;
  }
  await db.pool.query(
    `INSERT INTO balls(match_id,seq,event)
    SELECT 'demo',(event->>'seq')::bigint,event FROM jsonb_array_elements($1::jsonb) AS event`,
    [JSON.stringify(balls)],
  );
  await db.pool.query('UPDATE matches SET snapshot=$1', [match]);
  await db.pool.query('UPDATE delivery_outbox SET published_at=now()');
  return balls.map((ball) => ({ ...ball, matchId: 'demo' }));
}

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}

// Hold a real replay write after page validation but before the socket send.
function holdWrite(seq: number) {
  const gate = barrier();
  const original = Fan.prototype.writeReplay;
  let held: Fan | undefined;
  const spy = vi.spyOn(Fan.prototype, 'writeReplay').mockImplementation(async function (
    this: Fan,
    frame,
  ) {
    if (!held && frame.seq === seq) {
      held = this;
      await gate.wait;
    }
    return original.call(this, frame);
  });
  return { ...gate, spy, held: () => held };
}

it('resumes on another gateway from the last applied ball, even if more were queued', async () => {
  const a = await listen(),
    b = await listen();
  const history = await seed(105);
  const first = await connect(a.url, since(99));
  await vi.waitFor(() => expect(first.frames).toEqual(history.slice(99)));
  first.socket.close();
  await once(first.socket, 'close');
  const resumed = await connect(b.url, since(100));
  await vi.waitFor(() => expect(resumed.frames).toEqual(history.slice(100)));
  const next = await generate();
  await publish();
  await vi.waitFor(() => expect(resumed.frames).toEqual([...history.slice(100), next]));
});

it('serves simultaneous different cursors including the current head and preserves HTTP replay', async () => {
  const { app, url } = await listen();
  const history = await seed(12);
  const cursors = [0, 1, 8, 11, 12];
  const fans = await Promise.all(cursors.map((n) => connect(url, since(n))));
  const next = await generate();
  await publish();
  await vi.waitFor(() =>
    fans.forEach((fan, i) => expect(fan.frames).toEqual([...history.slice(cursors[i]), next])),
  );
  expect(await subscribers()).toBe(1);
  const response = await app.inject('/api/matches/demo/balls?since=8');
  expect(response.statusCode).toBe(200);
  expect(response.json().balls).toEqual(
    [...history.slice(8), next].map(({ matchId, ...ball }) => ball),
  );
});

it('refreshes an overlapping SQL snapshot before rejecting a valid newer cursor', async () => {
  const { url } = await listen();
  const joined = vi.spyOn(LiveMatch.prototype, 'join');
  await connect(url);
  const room = joined.mock.contexts[0] as LiveMatch;
  const gate = barrier();
  const source = room as unknown as { readHead(): Promise<number> };
  const read = source.readHead.bind(room);
  let captured: number | undefined;
  const reads = vi.spyOn(source, 'readHead').mockImplementationOnce(async () => {
    captured = await read();
    await gate.wait;
    return captured;
  });
  const earlier = connect(url);
  let later: ReturnType<typeof connect>;
  let first: Frame;
  try {
    await vi.waitFor(() => expect(captured).toBe(0));
    first = await generate();
    later = connect(url, since(1));
    await vi.waitFor(() => expect(room.connecting.size).toBe(2));
  } finally {
    gate.release();
  }
  const [a, b] = await Promise.all([earlier, later]);
  expect(reads).toHaveBeenCalledTimes(2);
  await publish();
  const second = await generate();
  await publish();
  await vi.waitFor(() => {
    expect(a.frames).toEqual([first, second]);
    expect(b.frames).toEqual([second]);
  });
});

it('buffers duplicate live arrivals during large replay and a successor during draining without stalling a live fan', async () => {
  const { url } = await listen();
  const history = await seed(1000);
  const live = await connect(url, since(1000));
  const held = holdWrite(1);
  const drain = barrier();
  const original = held.spy.getMockImplementation()!;
  let draining: Fan | undefined;
  held.spy.mockImplementation(async function (this: Fan, frame) {
    if (frame.seq === 1001) {
      draining = this;
      await drain.wait;
    }
    return original.call(this, frame);
  });
  const joining = await connect(url);
  try {
    await vi.waitFor(() => expect(held.held()?.phase).toBe('REPLAYING'));
    const a = await generate();
    await publish();
    await hint(a);
    await hint(history[999]!);
    await vi.waitFor(() => expect(live.frames).toEqual([a]));
    expect(joining.frames).toEqual([]);
    held.release();
    await vi.waitFor(() => expect(draining?.phase).toBe('DRAINING'), { timeout: 4000 });
    const b = await generate();
    await publish();
    await vi.waitFor(() => expect(live.frames).toEqual([a, b]));
    drain.release();
    await vi.waitFor(() => expect(joining.frames).toHaveLength(1002));
    const c = await generate();
    await publish();
    await vi.waitFor(() => expect(joining.frames).toHaveLength(1003));
    expect(joining.frames).toEqual([...history, a, b, c]);
    expect(draining?.phase).toBe('LIVE');
    expect(live.frames).toEqual([a, b, c]);
  } finally {
    held.release();
    drain.release();
  }
}, 15000);

it('fills a jump once for multiple fans and ignores late and duplicate publications', async () => {
  const { url } = await listen();
  const fans = await Promise.all([connect(url), connect(url), connect(url)]);
  const balls = await seed(5);
  const reads = vi.spyOn(db.pool, 'query');
  for (const n of [1, 4, 2, 3, 4, 5]) await hint(balls[n - 1]!);
  await vi.waitFor(() => fans.forEach((fan) => expect(fan.frames).toEqual(balls)));
  expect(reads.mock.calls.filter(isReplayRead)).toHaveLength(1);
});

function isHeadCheck([sql]: readonly unknown[]) {
  return (
    typeof sql === 'object' &&
    sql !== null &&
    'text' in sql &&
    String(sql.text).includes('/* reconcile */')
  );
}

it.each([1, 250, 450])(
  'repairs a final hint missed %i ms into a shared interval',
  async (phase) => {
    const { url } = await listen(undefined, 500);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const fans = await Promise.all([connect(url), connect(url), connect(url)]);
      const reads = vi.spyOn(db.pool, 'query');
      const checks = () => reads.mock.calls.filter(isHeadCheck).length;
      await vi.advanceTimersByTimeAsync(phase);
      const ball = await generate();
      await vi.advanceTimersByTimeAsync(499 - phase);
      expect(checks()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => fans.forEach((f) => expect(f.frames).toEqual([ball])));
      expect(checks()).toBe(1);
      await hint(ball);
      await vi.advanceTimersByTimeAsync(100);
      fans.forEach((f) => expect(f.frames).toEqual([ball]));
    } finally {
      vi.useRealTimers();
    }
  },
);

it('keeps one reconciliation behind a busy broadcast and retires the idle timer', async () => {
  const { url } = await listen(undefined, 500);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const fan = await connect(url);
    const first = await generate();
    const second = await generate();
    const reads = vi.spyOn(db.pool, 'query');
    const checks = () => reads.mock.calls.filter(isHeadCheck).length;
    const unlock = await lockBalls();
    try {
      await hint(first);
      await vi.waitFor(() => expect(reads.mock.calls.some(isBallRead)).toBe(true));
      await vi.advanceTimersByTimeAsync(1500);
      expect(checks()).toBe(0);
    } finally {
      await unlock();
    }
    await vi.waitFor(() => expect(fan.frames).toEqual([first, second]));
    expect(checks()).toBe(1);
    fan.socket.close();
    await vi.waitFor(async () => expect(await subscribers()).toBe(0));
    await vi.advanceTimersByTimeAsync(1500);
    expect(checks()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('reconciles a missing final publication for the room without another Redis message', async () => {
  const { url } = await listen(undefined, 100);
  const fans = await Promise.all([connect(url), connect(url), connect(url)]);
  const missed = await generate();
  await vi.waitFor(() => fans.forEach((fan) => expect(fan.frames).toEqual([missed])), {
    timeout: 3000,
  });
  await publish();
  const next = await generate();
  await publish();
  await vi.waitFor(() => fans.forEach((fan) => expect(fan.frames).toEqual([missed, next])));
});

it('recovers evicted live frames from PostgreSQL after the 128-frame buffer fills', async () => {
  const { url } = await listen();
  const first = await generate();
  const held = holdWrite(1);
  const joining = await connect(url);
  const live = await connect(url, since(1));
  try {
    await vi.waitFor(() => expect(held.held()).toBeDefined());
    await db.pool.query(`INSERT INTO balls(match_id,seq,event)
      SELECT 'demo',s,event || jsonb_build_object('seq',s)
      FROM balls CROSS JOIN generate_series(2,131) s WHERE seq=1`);
    await db.pool.query(`UPDATE matches SET snapshot=jsonb_set(snapshot,'{seq}','131')`);
    const later = Array.from({ length: 130 }, (_, i) => ({ ...first, seq: i + 2 }));
    await Promise.all(later.map(hint));
    await vi.waitFor(() => expect(live.frames).toHaveLength(130), { timeout: 5000 });
    expect(live.frames).toEqual(later);
    held.release();
    await vi.waitFor(() => expect(joining.frames).toEqual([first, ...later]));
  } finally {
    held.release();
  }
}, 10000);

it('waits for the outgoing queue to drain and resumes the same frame', async () => {
  const { url } = await listen();
  const balls = await seed(3);
  const held = holdWrite(1);
  const fan = await connect(url);
  try {
    await vi.waitFor(() => expect(held.held()).toBeDefined());
    const buffered = vi.spyOn(held.held()!.socket, 'bufferedAmount', 'get').mockReturnValue(50_000);
    held.release();
    await vi.waitFor(() => expect(buffered.mock.calls.length).toBeGreaterThan(1));
    expect(held.held()?.cursor).toBe(0);
    expect(fan.frames).toHaveLength(0);
    buffered.mockRestore();
    await vi.waitFor(() => expect(fan.frames).toEqual(balls));
  } finally {
    held.release();
  }
});

it('interrupts only the replaying spectator on a PostgreSQL page timeout', async () => {
  const { url } = await listen();
  const history = await seed(3);
  const live = await connect(url, since(3));
  const unlock = await lockBalls();
  try {
    const fan = await connect(url);
    const [code, reason] = await once(fan.socket, 'close');
    expect(code).toBe(1013);
    expect(reason.toString()).toContain('Replay failed');
    expect(fan.frames).toEqual([]);
  } finally {
    await unlock();
  }
  const retry = await connect(url);
  const next = await generate();
  await publish();
  await vi.waitFor(() => expect(retry.frames).toEqual([...history, next]));
  expect(live.frames).toEqual([next]);
}, 10000);

it('refuses a missing database sequence without sending its successor', async () => {
  const { url } = await listen();
  const first = await generate();
  await db.pool.query(
    `INSERT INTO balls SELECT 'demo',3,event || '{"seq":3}'::jsonb FROM balls WHERE seq=1`,
  );
  await db.pool.query(`UPDATE matches SET snapshot=jsonb_set(snapshot,'{seq}','3')`);
  const fan = await connect(url, since(first.seq));
  expect((await once(fan.socket, 'close'))[0]).toBe(1013);
  expect(fan.frames).toEqual([]);
});

it('cancels further page reads on disconnect and releases the last subscription', async () => {
  const { url } = await listen();
  await seed(300);
  const pages = vi.spyOn(MatchHistory.prototype, 'page');
  const held = holdWrite(1);
  const fan = await connect(url);
  try {
    await vi.waitFor(() => expect(held.held()).toBeDefined());
    fan.socket.terminate();
    await vi.waitFor(async () => expect(await subscribers()).toBe(0));
    expect(held.held()?.phase).toBe('CLOSED');
  } finally {
    held.release();
  }
  await vi.waitFor(() => expect(held.spy.mock.settledResults[0]?.type).toBe('fulfilled'));
  expect(pages).toHaveBeenCalledTimes(1);
  expect(held.held()?.cursor).toBe(0);
});

it('aborts active replay and waits for its writer before completing shutdown', async () => {
  const { app, url } = await listen();
  await seed(260);
  const held = holdWrite(1);
  const fan = await connect(url);
  let closing: Promise<void> | undefined;
  let done = false;
  try {
    await vi.waitFor(() => expect(held.held()).toBeDefined());
    const closed = once(fan.socket, 'close');
    cleanup.pop();
    closing = app.close().then(() => {
      done = true;
    });
    expect((await closed)[0]).toBe(1001);
    expect(done).toBe(false);
  } finally {
    held.release();
  }
  await closing;
  expect(held.held()?.cursor).toBe(0);
  expect(fan.frames).toEqual([]);
  expect(await subscribers()).toBe(0);
});

it('bounds replay admission while still accepting up-to-date spectators', async () => {
  const { url } = await listen();
  await seed(1);
  const full = vi.spyOn(ReplayBudget.prototype, 'full', 'get').mockReturnValue(true);
  await expect(connect(url)).rejects.toThrow('503');
  const live = await connect(url, since(1));
  full.mockRestore();
  const next = await generate();
  await publish();
  await vi.waitFor(() => expect(live.frames).toEqual([next]));
});

it('limits concurrent page queries to four and cancels queued work for a closed spectator', async () => {
  const { url } = await listen();
  const history = await seed(10);
  const reads = vi.spyOn(db.pool, 'query');
  const count = () => reads.mock.calls.filter(isReplayRead).length;
  const unlock = await lockBalls();
  const joined = vi.spyOn(LiveMatch.prototype, 'join');
  const fans: Awaited<ReturnType<typeof connect>>[] = [];
  try {
    for (let i = 0; i < 5; i++) fans.push(await connect(url, since(i)));
    const room = joined.mock.contexts[0] as LiveMatch;
    expect(count()).toBe(4);
    fans[4]!.socket.terminate();
    await vi.waitFor(() => expect(room.fans.size).toBe(4));
  } finally {
    await unlock();
  }
  await vi.waitFor(() =>
    fans.slice(0, 4).forEach((fan, i) => expect(fan.frames).toEqual(history.slice(i))),
  );
  expect(count()).toBe(4);
});

// Time client-side decoding, never the later waitFor assertion. Trigger one real
// outbox publication on receipt of the first replay frame, then a control after
// both clients have caught up. The small cases can finish before SQL commits.
it.each([10, 100, 1000, 5000])(
  'measures replay of %i original deliveries and the next live ball',
  async (n) => {
    const history = await seed(n - 1);
    // Warm the Redis publisher and ordering key before both timed probes.
    history.push(await generate());
    await publish();
    if (n >= 1000) {
      expect(Buffer.byteLength(JSON.stringify(history))).toBeGreaterThan(65536);
      expect(history.some((b) => b.innings === 2)).toBe(true);
      expect(history.at(-1)!.round).toBeGreaterThan(1);
    }
    const { url } = await listen();
    const liveTimes: number[] = [];
    const live = await connect(url, since(n), {}, () => liveTimes.push(performance.now()));
    const timings: number[] = [];
    const starts: number[] = [];
    async function deliverLive() {
      starts.push(performance.now());
      const ball = await advance(db.pool);
      expect(ball).toBeTruthy();
      await publish();
      return { ...ball!, matchId: 'demo' };
    }
    await db.pool.query('UPDATE matches SET next_due=now()');
    const trigger = barrier();
    const publication = trigger.wait.then(deliverLive);
    const start = performance.now();
    const fan = await connect(url, path, {}, () => {
      timings.push(performance.now());
      if (timings.length === 1) trigger.release();
    });
    const next = await publication;
    await vi.waitFor(
      () => {
        expect(fan.frames.length).toBeGreaterThanOrEqual(n + 1);
        expect(live.frames).toEqual([next]);
      },
      { timeout: 15000, interval: 10 },
    );
    await db.pool.query('UPDATE matches SET next_due=now()');
    const control = await deliverLive();
    await vi.waitFor(() => {
      expect(live.frames).toEqual([next, control]);
      expect(fan.frames.at(-1)).toEqual(control);
    });
    const seqs = fan.frames.filter((f) => f.seq <= n).map((f) => f.seq);
    const seen = new Set(seqs);
    const ms = (value: number) => Number(value.toFixed(1));
    const report = {
      expected: n,
      received: seqs.length,
      missing: history.filter((ball) => !seen.has(ball.seq)).length,
      duplicates: seqs.length - seen.size,
      outOfOrder: seqs.filter((s, i) => i > 0 && s < seqs[i - 1]!).length,
      firstMs: ms(timings[0]! - start),
      catchUpMs: ms(timings[n - 1]! - start),
      nextLiveMs: ms(timings[n]! - start),
      existingFanMs: ms(liveTimes[0]! - starts[0]!),
      existingBeforeCatchUp: liveTimes[0]! < timings[n - 1]!,
      controlMs: ms(liveTimes[1]! - starts[1]!),
    };
    console.log('Local replay', report);
    expect(report).toMatchObject({ received: n, missing: 0, duplicates: 0, outOfOrder: 0 });
    expect(fan.frames).toEqual([...history, next, control]);
  },
  30000,
);
