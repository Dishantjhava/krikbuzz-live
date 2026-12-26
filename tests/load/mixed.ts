import { setTimeout as delay } from 'node:timers/promises';
import type { Board } from '../../shared/standings.ts';
import { Client, until } from './harness.ts';
import { lab, normal, requireCheck } from './day3.ts';
import { offset } from './acceptance.ts';
import { distribution, epoch } from './metrics.ts';
import { Traffic, audit, key, verifyBoard, type Target } from './traffic.ts';

type Seen = { i: number; board: Board; at: number };
await lab('mixed', async (r, out) => {
  const t = new Traffic(r);
  await t.signup(40);
  const viewers = t.accounts.map((_, i) => i);
  const publicBoards: Seen[] = [],
    personal: Seen[] = [];
  const errors: string[] = [];
  const tasks = new Set<Promise<void>>();
  function launch(p: Promise<void>) {
    const task = p
      .catch((e) => {
        errors.push(
          e instanceof Error && e.message.startsWith('check:') ? e.message : 'transport error',
        );
      })
      .finally(() => tasks.delete(task));
    tasks.add(task);
  }
  const sync = Array<number>(50).fill(0);
  const last = new Map<number, Board>();
  for (let index = 0; index < 50; index++) {
    const i = index - 10;
    const protocol = index < 5 ? undefined : index < 10 ? 'krikbuzz.v1' : 'krikbuzz.v2';
    const fan = new Client(protocol, (board, at) => {
      if (!protocol || board.matchId !== 'demo') throw Error();
      if (board.type === 'synced' || board.type === 'catchingUp') {
        if (board.seq !== fan.cursor) throw Error();
        sync[index] = sync[index]! + 1;
        return;
      }
      if (i < 0 || board.type !== 'leaderboard' || 'seq' in board) throw Error();
      const previous = last.get(i);
      if (
        previous &&
        (previous.round > board.round ||
          (previous.round === board.round && previous.version >= board.version))
      )
        throw Error();
      last.set(i, board);
      publicBoards.push({ i, board, at });
      if (board.entries.length)
        launch(
          (async () => {
            await delay(100 + Math.random() * 900);
            const result = await t.send(i, 'personal', 'leaderboard?offset=0');
            personal.push({ i, board: result.data, at: result.at });
          })(),
        );
    });
    r.fans.push(fan);
  }
  await Promise.all(r.fans.map((f, i) => f.connect(r.address(i))));
  requireCheck(
    r.fans.every((f) => f.socket?.protocol === (f.protocol ?? '')),
    'negotiation',
  );
  await until(() => last.size === 40 && sync.slice(5).every((n) => n > 0), 'Initial v2 barrier');
  const offered = new Set<string>();
  async function transition() {
    const states = await Promise.all(viewers.map((i) => t.read(i, 'offer')));
    const target: Target | null = states[0].offer;
    if (!target || offered.has(key(target))) return;
    requireCheck(
      states.every((x) => x.offer && key(x.offer) === key(target)),
      'offer disagreement',
    );
    offered.add(key(target));
    await t.burst(37, target);
    await Promise.all(
      viewers.slice(0, 37).map(async (i) => {
        const state = await t.read(i);
        requireCheck(
          state.recent.some((p: Target) => key(p) === key(target)),
          'lost accepted receipt',
        );
      }),
    );
    await Promise.all([0, 1, 2].map((i) => t.pick(i, target, 'duplicate')));
  }
  // Predict the first opener before releasing both simulator timers.
  await transition();
  let consumed = 0,
    previous = '',
    firstTotal = 0;
  const cutoffs: number[] = [];
  const { history, clocks, valid } = await normal(r, out, () => {
    // Follow the applied v2 stream, never gate the simulator on HTTP responses.
    const stream = r.fans[10]!.receipts;
    while (consumed < stream.length) {
      const b = stream[consumed++]!.event;
      const start = previous !== key(b);
      previous = key(b);
      if (b.innings === 1) firstTotal = b.score;
      const end =
        b.wickets === 10 ||
        (b.over === 20 && b.legal && b.position === 6) ||
        (b.innings === 2 && b.score > firstTotal);
      if (start || end) launch(transition());
      if (start && offered.has(key(b))) {
        cutoffs.push(b.seq);
        for (const i of [37, 38, 39]) launch(t.pick(i, b, 'late'));
      }
      if ((b.legal && b.position === 6) || end) {
        if (offered.has(key(b)))
          for (let i = 0; i < 37; i++)
            launch(
              (async () => {
                await delay(1000 + Math.random() * 1500);
                const state = await t.read(i, 'outcome');
                const receipt = state.recent.find((p: Target) => key(p) === key(b));
                if (receipt?.points === null) {
                  await delay(1200);
                  await t.read(i, 'retry');
                }
              })(),
            );
        // Conflicting retries close to the next cutoff, no synthetic ticks.
        const next = { ...b, over: b.over + 1 };
        if (!end && offered.has(key(next)))
          launch(
            (async () => {
              await delay(Math.max(0, Date.parse(b.at) + 2200 - epoch()));
              await Promise.all([3, 4, 5].map((i) => t.pick(i, next, 'duplicate')));
            })(),
          );
      }
    }
  });
  await until(() => !tasks.size, 'HTTP drain');
  Object.assign(out, {
    ...t.report(),
    errors,
    cutoffs: cutoffs.length,
    boardFrames: publicBoards.length,
    syncFrames: sync.reduce((a, b) => a + b, 0),
  });
  const oracle = await audit(t, history);
  out.oracle = oracle.summary;
  const gateways: number[][] = [[], []],
    own: number[] = [];
  for (const { i, board, at } of publicBoards) {
    const done = verifyBoard(board, oracle);
    if (done) gateways[i % 2]!.push(at + offset(clocks, at) - done);
  }
  for (const { i, board, at } of personal) {
    const done = verifyBoard(board, oracle, t.accounts[i]);
    if (done) own.push(at + offset(clocks, at) - done);
  }
  const missingRevisions = [...oracle.boards.keys()].filter(
    (k) => publicBoards.filter(({ board: b }) => b.round + '/' + b.version === k).length !== 40,
  );
  Object.assign(out, {
    boardAfterCompletionMs: gateways.map(distribution),
    ownAfterCompletionMs: distribution(own),
    missingRevisions,
  });
  requireCheck(
    !errors.length &&
      valid &&
      consumed === 200 &&
      !missingRevisions.length &&
      cutoffs.length > 1 &&
      personal.length === publicBoards.filter((b) => b.board.entries.length).length &&
      own.length > 0,
    'mixed live acceptance',
  );
});
