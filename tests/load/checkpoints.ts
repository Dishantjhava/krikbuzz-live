import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { newer, type Board } from '../../shared/standings.ts';
import { play, dots } from '../overs.ts';
import { lab, requireCheck } from './day3.ts';
import { Client, until } from './harness.ts';
import { round } from './metrics.ts';
import { Traffic, audit, verifyBoard } from './traffic.ts';

await lab(
  'checkpoints',
  async (r, out) => {
    const { pool } = r.db;
    const t = new Traffic(r);
    const page = async (worker = 1) => {
      const s = r.servers[worker]!;
      s.state.signal = '';
      s.child.send('page');
      await until(() => !!s.state.signal, 'page timeout');
      requireCheck(s.state.signal === 'true', 'expected committed page');
    };
    const boards: Board[][] = [[], []];
    for (let i = 0; i < 2; i++) {
      const fan = new Client('krikbuzz.v2', (event) => {
        if (event.type === 'leaderboard') boards[i]!.push(event);
      });
      r.fans.push(fan);
      await fan.connect(r.address(i));
    }
    const synced = async (round: number, version: number) =>
      until(
        () =>
          boards.every((frames) => {
            const b = frames.at(-1);
            return b?.round === round && b.version === version;
          }),
        'missing final board',
      );
    await synced(1, 0);
    await t.signup(257);
    const counts = [];
    const board = async (i = 0) => (await t.send(i, 'rank', 'leaderboard')).data as Board;
    const target = async () => (await t.read(0, 'offer')).offer;
    for (const n of [255, 256, 257]) {
      const offer = await target();
      for (let i = 0; i < n; i += 32) await t.burst(Math.min(n - i, 32), offer, i);
      const before = await board();
      if (n === 255) await play(pool, 'Wd', 'Nb', 'B', 0, 0, 0, 0, 2);
      if (n === 256) await play(pool, 6, 'W', 'W', 'W', 'W', 'W');
      if (n === 257) await play(pool, 6, 4, 1, 'W', 'W', 'W');
      await page(0);
      const count = async () =>
        Number(
          (
            await pool.query('SELECT count(*) FROM prediction_awards WHERE over_no=$1', [
              offer.over,
            ])
          ).rows[0].count,
        );
      const first = await count();
      requireCheck(first === Math.min(n, 256), 'first batch size');
      if (n >= 256) {
        requireCheck(isDeepStrictEqual(before, await board()), 'partial board');
        const winner = (
          await pool.query('SELECT user_id FROM prediction_awards WHERE over_no=$1 LIMIT 1', [
            offer.over,
          ])
        ).rows[0].user_id;
        const receipt = (await t.read(t.accounts.findIndex((a) => a.id === winner))).recent[0];
        requireCheck(receipt.points === null && receipt.runs === null, 'partial private award');
        if (n === 257) {
          await r.caughtUp(20);
          const began = performance.now();
          const child = r.servers[0]!.child;
          const closed = once(child, 'exit');
          child.kill();
          await closed;
          await until(() => r.fans[0]!.unexpected === 1, 'worker exit');
          await page(1);
          await r.fans[0]!.connect(r.address(1));
          await synced(1, 3);
          out.recoveryThroughOtherGatewayMs = round(performance.now() - began);
          await r.start(0);
        } else await page(1);
      }
      const final = await count();
      requireCheck(final === n && (await board()).version === n - 254, 'batch completion');
      counts.push({ n, first, final, pages: n < 256 ? 1 : 2 });
    }
    out.batches = counts;
    const before = await board();
    const history = await r.history();
    const reference = await audit(t, history);
    const ranked = reference.boards.get('1/3')!.rows;
    const offPage = t.accounts.findIndex((a) => a.id === ranked[200]!.id);
    requireCheck(offPage !== -1, 'off-page account');
    for (let skip = 0; skip < ranked.length; skip += 10) {
      const response = await t.send(offPage, 'pages', 'leaderboard?offset=' + skip);
      verifyBoard(response.data, reference, t.accounts[offPage], skip);
    }
    for (const size of [5, 20, 40]) {
      const began = performance.now();
      const reads = await Promise.all(
        Array.from({ length: size }, (_, i) => t.send(i, 'parallel' + size, 'leaderboard')),
      );
      for (const [i, res] of reads.entries()) verifyBoard(res.data, reference, t.accounts[i]);
      out['parallel' + size + 'Ms'] = round(performance.now() - began);
    }
    const original = (await pool.query('SELECT * FROM prediction_awards ORDER BY over_no,user_id'))
      .rows;
    await pool.query(
      'UPDATE over_settlements SET completed_at=NULL,after_user=NULL WHERE over_no=3',
    );
    await page();
    await page();
    requireCheck(
      isDeepStrictEqual(before, await board()) &&
        isDeepStrictEqual(
          original,
          (await pool.query('SELECT * FROM prediction_awards ORDER BY over_no,user_id')).rows,
        ),
      'retry changed awards',
    );
    // Both spectators are on B after recovery. Return one to the restarted A.
    await r.fans[0]!.close();
    await r.fans[0]!.connect(r.address(0));
    await t.burst(3, await target());
    await play(pool, 'W');
    await t.burst(3, await target());
    await play(pool, 'W');
    await page();
    await t.burst(3, await target());
    await play(pool, 6, 6, 6, 6);
    await page();
    await synced(1, 5);
    const previous = await board();
    verifyBoard(previous, await audit(t, await r.history()), t.accounts[0]);
    await t.burst(3, await target());
    await play(pool, ...Array<'W'>(6).fill('W'));
    await page();
    await t.burst(3, await target());
    await play(pool, ...Array<'W'>(4).fill('W'));
    await page();
    await synced(2, 2);
    await t.burst(3, await target());
    await r.caughtUp(36);
    // Allow neither a Redis publication nor a later delivery to signal completion.
    await pool.query(
      "ALTER TABLE delivery_outbox ALTER COLUMN available_at SET DEFAULT 'infinity'",
    );
    await play(pool, 'Wd');
    const began = performance.now();
    await page();
    await synced(2, 3);
    const elapsed = round(performance.now() - began);
    const final = await audit(t, await r.history());
    requireCheck(
      final.summary.bucketPairs === 9 && final.summary.voids === 3 && final.summary.partial >= 3,
      'cricket coverage',
    );
    for (const list of boards) {
      const latest = list.at(-1)!;
      verifyBoard(latest, final);
      requireCheck(
        previous.version > latest.version && !newer(previous, latest),
        'old round rollback',
      );
    }
    requireCheck(
      (await pool.query('SELECT 1 FROM delivery_outbox WHERE seq=37 AND published_at IS NULL'))
        .rowCount === 1,
      'unexpected publication',
    );
    // Deliberately hold admission open until the scorer is observed waiting.
    const gate = await pool.connect();
    try {
      await gate.query('BEGIN');
      const {
        rows: [{ pid }],
      } = await gate.query(
        "SELECT pg_backend_pid() AS pid FROM prediction_windows WHERE status='open' FOR SHARE",
      );
      const tick = play(pool, ...dots(1));
      await until(
        async () =>
          !!(
            await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [
              pid,
            ])
          ).rowCount,
        'no cutoff wait',
      );
      const waitStart = performance.now();
      await delay(80);
      await gate.query('COMMIT');
      await tick;
      out.observedBlockedThroughCommitMs = round(performance.now() - waitStart);
    } finally {
      await gate.query('ROLLBACK');
      gate.release();
    }
    Object.assign(out, {
      ...t.report(),
      oracle: final.summary,
      pagesChecked: 26,
      offPagePosition: 201,
      retryIdentical: true,
      hiddenPartialBoardAndReceipts: true,
      missedPublicationMs: elapsed,
      olderRoundRejected: true,
    });
  },
  true,
);
