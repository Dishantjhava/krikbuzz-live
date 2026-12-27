import { lab, requireCheck } from './day3.ts';
import { compare, correct, until } from './harness.ts';
import { epoch, round } from './metrics.ts';
import { Generation } from '../../server/generation.ts';
import { claim, finish, processOne } from '../../server/commentary.ts';
import { fixture } from './ai.ts';

await lab(
  'ai-faults',
  async (r, out) => {
    const { pool } = r.db;
    await r.add(2);
    await r.tick();
    await r.caughtUp(1);
    const first = r.fans[0]!;
    await first.close();
    await r.tick();
    await r.tick();
    await r.caughtUp(3, [r.fans[1]!]);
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
    // Mark only this isolated fourth outbox row published at insertion to suppress its hint.
    await pool.query(`CREATE FUNCTION lose_four() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.seq=4 THEN NEW.published_at=now(); END IF; RETURN NEW; END $$;
 CREATE TRIGGER lose_hint BEFORE INSERT ON delivery_outbox FOR EACH ROW EXECUTE FUNCTION lose_four()`);
    const started = epoch();
    await r.tick();
    await r.caughtUp(4);
    out.hintSuppressed = {
      seq: 4,
      beforeTickToLastCallbackMs: round(
        Math.max(...r.fans.map((f) => f.receipts.at(-1)!.at)) - started,
      ),
    };
    const checks = compare(r.fans, await r.history());
    out.checks = checks;
    requireCheck(correct(checks), 'last missed ball');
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
