import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { compare, correct, rig, save, until } from './harness.ts';
import { round } from './metrics.ts';
import { redisProxy } from './proxy.ts';

const sub = await redisProxy();
const pub = await redisProxy();
const scenarios: { name: string; ms: number; through: number; missingPerFan?: number }[] = [];
try {
  const r = await rig('faults', { subscriber: sub.url, publisher: pub.url });
  const { fans, db, redis, channel, tick, caughtUp } = r;
  const pending = async () =>
    Number(
      (await db.pool.query('SELECT count(*) FROM delivery_outbox WHERE published_at IS NULL'))
        .rows[0].count,
    );
  const drained = () => until(async () => (await pending()) === 0, 'Pending outbox', 20000);
  function record(name: string, start: number, through: number, missingPerFan?: number) {
    const result = { name, ms: round(performance.now() - start), through, missingPerFan };
    scenarios.push(result);
    console.log(result);
  }
  try {
    await r.add(50);
    assert.equal(await r.subscriptions(), 2);
    await caughtUp((await tick()).seq);
    for (const n of [1, 10, 25, 50]) {
      const group = fans.slice(0, n);
      await Promise.all(group.map((f) => f.close()));
      await tick();
      const last = await tick();
      await caughtUp(last.seq, fans.slice(n));
      await drained();
      const start = performance.now();
      await Promise.all(group.map((fan, i) => fan.connect(r.address(i))));
      await caughtUp(last.seq);
      record('reconnect ' + n, start, last.seq, 2);
      assert.equal(await r.subscriptions(), 2);
      await caughtUp((await tick()).seq);
    }
    // Confirm a delivery arriving during a paused replay cannot overtake history.
    const first = fans[0]!;
    await first.close();
    await tick();
    const prefix = await tick();
    await caughtUp(prefix.seq, fans.slice(1));
    const gateway = r.servers[0]!;
    gateway.child.send('arm');
    await until(() => gateway.state.signal === 'armed', 'No replay barrier');
    let start = performance.now();
    await first.connect(r.address(0));
    await until(() => gateway.state.signal === 'held', 'Replay never reached barrier');
    const during = await tick();
    await caughtUp(during.seq, fans.slice(1));
    assert.equal(first.cursor, prefix.seq - 2);
    gateway.child.send('release');
    await caughtUp(during.seq);
    record('arrival during replay', start, during.seq, 2);

    await drained();
    sub.cut();
    await until(async () => (await r.subscriptions()) === 1, 'Subscriber did not leave');
    const missed = await tick();
    await caughtUp(
      missed.seq,
      fans.filter((_, i) => i % 2 === 1),
    );
    await drained();
    start = performance.now();
    sub.restore();
    await until(async () => (await r.subscriptions()) === 2, 'Subscription not restored');
    await caughtUp(missed.seq);
    record('subscriber restored', start, missed.seq);

    pub.cut();
    const stalled = await tick();
    await until(
      async () =>
        Boolean(
          (
            await db.pool.query(
              'SELECT 1 FROM delivery_outbox WHERE published_at IS NULL AND failures>0',
            )
          ).rowCount,
        ),
      'Publication did not fail',
    );
    assert.equal(await pending(), 1);
    start = performance.now();
    pub.restore();
    await drained();
    await caughtUp(stalled.seq);
    record('publisher restored and acknowledged', start, stalled.seq);

    start = performance.now();
    await redis.publish(channel, JSON.stringify({ ...stalled, matchId: 'demo' }));
    const successor = await tick();
    await caughtUp(successor.seq);
    record('duplicate then successor', start, successor.seq);

    // Hold a reader at the TCP client. The remaining 49 must keep advancing.
    first.socket!.pause();
    const before = first.cursor;
    for (let i = 0; i < 5; i++) await tick();
    await caughtUp(before + 5, fans.slice(1));
    assert.equal(first.cursor, before);
    start = performance.now();
    first.socket!.resume();
    await caughtUp(before + 5);
    record('paused reader resumed', start, before + 5, 5);

    const affected = fans.filter((_, i) => i % 2 === 0);
    for (const fan of affected) fan.expectedClose = true;
    await gateway.stop();
    await until(
      () => affected.every((f) => f.socket?.readyState === WebSocket.CLOSED),
      'Server did not close clients',
    );
    const restart = await tick();
    await caughtUp(
      restart.seq,
      fans.filter((_, i) => i % 2 === 1),
    );
    start = performance.now();
    await r.start(0);
    await Promise.all(affected.map((f) => f.connect(r.address(0))));
    await caughtUp(restart.seq);
    record('restart A with 25 reconnects', start, restart.seq, 1);

    await first.close();
    const oldCursor = first.cursor;
    const last = (await r.history()).at(-1)!;
    let next = last;
    while (next.round === last.round) {
      next = await tick();
      if (next.seq % 16 === 0) await caughtUp(next.seq, fans.slice(1));
      assert.ok(next.seq - oldCursor < 500);
    }
    await caughtUp(next.seq, fans.slice(1));
    start = performance.now();
    await first.connect(r.address(1));
    await caughtUp(next.seq);
    record('round boundary and switch A to B', start, next.seq, next.seq - oldCursor);
    await caughtUp((await tick()).seq);
    await drained();
    await Promise.all(fans.map((f) => f.close()));
    await until(async () => (await r.subscriptions()) === 0, 'Subscription leak');
    const checks = compare(fans, await r.history());
    const failures = fans.reduce((sum, f) => sum + f.failures, 0);
    const pass = correct(checks) && failures === 0;
    await save('recovery', {
      pass,
      scenarios,
      checks,
      failures,
      subscriptionsAfter: await r.subscriptions(),
    });
    assert.ok(pass);
  } catch (error) {
    await save('recovery', { pass: false, scenarios, checks: compare(fans, await r.history()) });
    throw error;
  } finally {
    await r.close();
  }
} finally {
  await Promise.all([sub.close(), pub.close()]);
}
