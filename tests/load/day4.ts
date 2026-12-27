import { lab, normal, requireCheck } from './day3.ts';
import { Traffic, audit, verifyBoard, key } from './traffic.ts';
import { Client, until } from './harness.ts';
import { watchChat, sendChat } from './chat.ts';
import { distribution } from './metrics.ts';
import type { Board } from '../../shared/standings.ts';

import { monitorAI } from './ai.ts';
const mixed = process.argv.includes('--ai');
await lab(mixed ? 'ai' : 'chat', async (r, out) => {
  const t = new Traffic(r);
  await t.signup(8);
  const boards: Board[][] = [];
  let sync = 0;
  for (let i = 0; i < 50; i++) {
    const protocol = i < 5 ? undefined : i < 10 ? 'krikbuzz.v1' : 'krikbuzz.v2';
    const seen: Board[] = [];
    if (i >= 10) boards.push(seen);
    r.fans.push(
      new Client(protocol, (frame) => {
        if (protocol && frame.type === 'synced' && frame.seq === 0) {
          sync++;
          return;
        }
        if (i < 10 || frame.type !== 'leaderboard' || frame.matchId !== 'demo' || 'seq' in frame)
          throw Error();
        seen.push(frame);
      }),
    );
  }
  await Promise.all(r.fans.map((fan, i) => fan.connect(r.address(i))));
  await until(() => sync === 45 && boards.every((b) => b.length), 'Score sync');
  const readers = await Promise.all(Array.from({ length: 8 }, (_, i) => watchChat(r.address(i))));
  const a = r.servers[0]!;
  a.child.send('slowChat');
  await until(() => a.state.signal === 'slowReady', 'No slow reader');
  const slow = await watchChat(r.address(0));
  const offered = new Set<string>();
  async function predict() {
    const target = (await t.read(0, 'offer')).offer;
    if (!target || offered.has(key(target))) return;
    offered.add(key(target));
    await t.burst(8, target);
  }
  await predict();
  const ai = mixed ? await monitorAI(t) : undefined;
  const timings: number[] = [],
    delayed: number[] = [],
    deny: number[] = [],
    outage: number[] = [];
  const sent = new Map<number, { text: string; start: number; slow: boolean }>();
  let errors = 0;
  async function wave(seq: number) {
    await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const text =
          i === 7
            ? 'Fixture outage'
            : i === 6
              ? 'Fixture deny'
              : (i === 5 ? 'Fixture slow ' : 'Over watch ') + seq + ' ' + i;
        const post = await sendChat(t, i, i, text);
        if (post.status !== (i === 7 ? 503 : i === 6 ? 422 : 201)) throw Error();
        (i === 7 ? outage : i === 6 ? deny : i === 5 ? delayed : timings).push(post.ms);
        if (i < 6 && post.seq) sent.set(post.seq, { text, start: post.start, slow: i === 5 });
      }),
    );
  }
  const tasks: Promise<void>[] = [];
  let next = 1;
  const result = await normal(
    r,
    out,
    (seq) => {
      if (seq < next) return;
      next += 5;
      tasks.push(
        Promise.all([wave(seq), predict(), ai?.ask(seq)]).then(
          () => {},
          () => {
            errors++;
          },
        ),
      );
    },
    mixed ? 200 : 30,
  );
  await Promise.all(tasks);
  if (ai) await ai.verify(out, result.history);
  const oracle = await audit(t, result.history);
  for (const viewer of boards) for (const board of viewer) verifyBoard(board, oracle);
  const healthy: number[] = [],
    injected: number[] = [];
  for (const reader of readers) {
    requireCheck(reader.ok() && reader.received.length === sent.size, 'Chat count and sequence');
    for (const { message, at } of reader.received) {
      const original = sent.get(message.seq);
      requireCheck(original && message.text === original.text, 'Unexpected chat payload');
      (original.slow ? injected : healthy).push(at - original.start);
    }
  }
  const durable = (await r.db.pool.query('SELECT count(*)::int AS n FROM chat_messages')).rows[0].n;
  const slowClosed = slow.socket.readyState === 3;
  const boardFrames = boards.reduce((sum, b) => sum + b.length, 0);
  Object.assign(out, {
    provider: 'test double',
    senders: 8,
    readers: 8,
    chatRows: durable,
    expected: sent.size * 8,
    received: healthy.length + injected.length,
    slowBufferBytes: 65536,
    slowClosed,
    submitToCallbackMs: distribution(healthy),
    delayedToCallbackMs: distribution(injected),
    httpMs: {
      allowed: distribution(timings),
      injected700: distribution(delayed),
      blocked: distribution(deny),
      unavailable: distribution(outage),
    },
    errors,
    boardFrames,
    sync,
    oracle: oracle.summary,
    predictions: t.report(),
  });
  requireCheck(
    result.valid &&
      !errors &&
      sent.size === (mixed ? 240 : 36) &&
      durable === sent.size &&
      deny.length === (mixed ? 40 : 6) &&
      outage.length === deny.length &&
      slowClosed &&
      oracle.summary.awards > 0 &&
      boards.every((list) => {
        const round = result.history.at(-1)!.round;
        const version = [...oracle.boards.keys()].filter((k) => k.startsWith(round + '/')).length;
        return list.at(-1)?.round === round && list.at(-1)?.version === version;
      }),
    'Mixed chat acceptance',
  );
});
