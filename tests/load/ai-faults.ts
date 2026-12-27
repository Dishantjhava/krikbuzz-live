import { lab, requireCheck } from './day3.ts';
import { Client, compare, correct, until } from './harness.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { epoch, round, distribution, calibrate } from './metrics.ts';
import { Generation } from '../../server/generation.ts';
import { claim, finish, processOne } from '../../server/commentary.ts';
import { fixture } from './ai.ts';

await lab(
  'ai-faults',
  async (r, out) => {
    const { pool } = r.db;
    await r.add(4);
    await r.tick();
    await r.caughtUp(1);
    const first = r.fans[0]!;
    await first.close();
    await r.tick();
    await r.tick();
    await r.caughtUp(3, r.fans.slice(1));
    const start = epoch();
    await first.connect(r.address(1));
    await r.caughtUp(3);
    out.replay = {
      from: 'A',
      to: 'B',
      since: 1,
      through: 3,
      connectToFinalCallbackMs: round(first.receipts[2]!.at - start),
    };
    const aWorker = r.servers[0]!;
    aWorker.child.send('slowScore');
    await until(() => aWorker.state.signal === 'slowScoreReady', 'slow reader arm');
    const slow = new Client();
    slow.cursor = 3;
    slow.expectedClose = true;
    await slow.connect(r.address(0));
    // Suppress the final hint of each isolated phase. No successor until every viewer catches up.
    await pool.query(`CREATE FUNCTION lose_four() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.seq>=4 THEN NEW.published_at=now(); END IF; RETURN NEW; END $$;
 CREATE TRIGGER lose_hint BEFORE INSERT ON delivery_outbox FOR EACH ROW EXECUTE FUNCTION lose_four()`);
    const count = () => r.servers.reduce((n, s) => n + s.state.checks, 0);
    const from = count(),
      since = epoch();
    await delay(3000);
    out.idle = {
      elapsedMs: round(epoch() - since),
      scheduledHeads: count() - from,
      gateways: 2,
      healthyFans: 4,
    };
    const phases: {
      seq: number;
      phase: number;
      afterGatewayACheckMs: number;
      callbackMs: number[];
      beforeTickToLastCallbackMs: number;
    }[] = [];
    out.phases = phases;
    out.clock = await calibrate(pool);
    for (const phase of [0, 250, 450]) {
      const previous = aWorker.state.headCheck;
      await until(() => aWorker.state.headCheck > previous, 'head check');
      const reference = aWorker.state.headCheck;
      await delay(Math.max(0, reference + phase - epoch()));
      const started = epoch();
      const ball = await r.tick();
      await r.caughtUp(ball.seq);
      const times = r.fans.map((f) => f.receipts.at(-1)!.at - started);
      phases.push({
        seq: ball.seq,
        phase,
        afterGatewayACheckMs: round(started - reference),
        callbackMs: times.map(round),
        beforeTickToLastCallbackMs: round(Math.max(...times)),
      });
      requireCheck(Math.max(...times) < 1000, 'missed hint deadline');
      await r.redis.publish(r.channel, JSON.stringify({ ...ball, matchId: 'demo' }));
      await delay(100);
    }
    out.lastCallbackMs = distribution(phases.map((p) => p.beforeTickToLastCallbackMs));
    out.slowClosed = slow.socket?.readyState === 3;
    await slow.close();
    requireCheck(out.slowClosed && !slow.failures, 'slow score');
    const checks = compare(r.fans, await r.history());
    out.checks = checks;
    requireCheck(correct(checks) && r.fans.every((f) => !f.failures), 'last missed ball');
    await pool.query("UPDATE ai_work SET state='pending' WHERE seq=4");
    const old = await claim(pool);
    requireCheck(old, 'lease');
    await pool.query('UPDATE ai_work SET available_at=now() WHERE seq=4');
    const ai = new Generation(pool, fixture);
    const line = async (i: number) => {
      const response = await fetch(
        r.address(i).replace('ws:', 'http:') + '/api/matches/demo/insights',
        { signal: AbortSignal.timeout(3000) },
      );
      return (await response.json()).lines[0];
    };
    requireCheck(!(await line(0)), 'uncommitted line');
    await processOne(ai);
    requireCheck(!(await finish(pool, old, 'Stale', 'Fixture')), 'expired ownership');
    const a = await line(0),
      b = await line(1);
    requireCheck(
      a?.seq === 4 && a?.line === b?.line && ai.counts.commentary === 1,
      'cross gateway recovery',
    );
    const stream = await fetch(
      r.address(1).replace('ws:', 'http:') + '/api/matches/demo/insights/live',
      { signal: AbortSignal.timeout(5000) },
    );
    const reader = stream.body!.getReader();
    let data = '';
    try {
      await until(async () => {
        data += new TextDecoder().decode((await reader.read()).value);
        return data.includes(JSON.stringify(b.line));
      }, 'last insight');
    } finally {
      await reader.cancel();
    }
    out.lines = {
      reclaimed: true,
      oldClaimRejected: true,
      reconnectedAt: 4,
      sharedCalls: ai.counts.commentary,
    };
  },
  true,
);
