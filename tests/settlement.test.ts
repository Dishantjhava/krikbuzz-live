import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migrate } from '../server/database.ts';
import { newMatch } from '../server/engine.ts';
import { settleNext, startSettlement } from '../server/settlement.ts';
import { testDatabase } from './db.ts';
import { dots, picks, play } from './overs.ts';

let db: Awaited<ReturnType<typeof testDatabase>>;
beforeEach(async () => {
  db = await testDatabase();
});
afterEach(async () => {
  await db.close();
});
const awards = async () =>
  (
    await db.pool.query(`SELECT round_no,innings,over_no,runs,points
  FROM prediction_awards JOIN over_settlements USING(match_id,round_no,innings,over_no)
  JOIN users ON users.id=user_id ORDER BY round_no,innings,over_no,name`)
  ).rows;

it.each([
  [0, 0, 0, [10, 3, 0]],
  [5, 4, 1, [10, 3, 0]],
  [6, 6, 0, [3, 10, 3]],
  [10, 6, 4, [3, 10, 3]],
  [11, 6, 4, [0, 3, 10]],
  [12, 6, 6, [0, 3, 10]],
] as const)('awards all buckets on %i team runs', async (runs, a, b, expected) => {
  await picks(db.pool);
  await play(db.pool, a, b, runs === 11 ? 1 : 0, 0, 0);
  expect(await settleNext(db.pool)).toBe(false);
  await play(db.pool, 0);
  expect(await settleNext(db.pool)).toBe(true);
  expect((await awards()).map((r) => [r.runs, r.points])).toEqual(expected.map((p) => [runs, p]));
});

it('counts each extra once, including illegal sixth attempts, byes and wickets', async () => {
  await picks(db.pool);
  await play(db.pool, 'W', 'B', 0, 0, 0, 'Wd', 'Wd', 'Nb', 'Nb');
  expect(await settleNext(db.pool)).toBe(false);
  await play(db.pool, 1);
  await settleNext(db.pool);
  expect((await awards())[0]).toMatchObject({ runs: 6, points: 3 });
});

it('settles all-out and partial chases, skips void overs, and isolates the next round', async () => {
  const { pool } = db;
  await play(pool, ...Array<'W'>(6).fill('W'));
  await picks(pool);
  await play(pool, 'W');
  await picks(pool);
  await play(pool, 'W', 'W', 'W');
  await picks(pool);
  await play(pool, 'Wd');
  await picks(pool);
  await play(pool, ...dots(6));
  for (let n = 0; n < 4; n++) expect(await settleNext(pool)).toBe(true);
  expect(await settleNext(pool)).toBe(false);
  expect((await awards()).filter((_, i) => i % 3 === 0)).toEqual([
    { round_no: 1, innings: 1, over_no: 2, runs: 0, points: 10 },
    { round_no: 1, innings: 2, over_no: 1, runs: 1, points: 10 },
    { round_no: 2, innings: 1, over_no: 1, runs: 0, points: 10 },
  ]);
  expect(await awards()).toHaveLength(9);
  expect((await pool.query("SELECT 1 FROM prediction_windows WHERE status='void'")).rowCount).toBe(
    1,
  );
});

it('rolls back an entire failed page and resumes after restart without doubling points', async () => {
  const { pool } = db;
  await picks(pool, 260);
  await play(pool, ...dots(6));
  expect(await settleNext(pool)).toBe(true);
  expect(await awards()).toHaveLength(256);
  await pool.query(
    `ALTER TABLE over_settlements ADD CONSTRAINT forced_failure CHECK (completed_at IS NULL)`,
  );
  expect(await settleNext(pool)).toBe('deferred');
  expect(await awards()).toHaveLength(256);
  await pool.query(
    'ALTER TABLE over_settlements DROP CONSTRAINT forced_failure; UPDATE over_settlements SET available_at=now()',
  );
  const stop = startSettlement(pool, () => {});
  try {
    await vi.waitFor(async () => expect(await awards()).toHaveLength(260), { timeout: 4000 });
  } finally {
    await stop();
  }
  const first = await awards();
  await pool.query('UPDATE over_settlements SET completed_at=NULL,after_user=NULL');
  await Promise.all(Array.from({ length: 5 }, () => settleNext(pool)));
  await settleNext(pool);
  expect(await settleNext(pool)).toBe(false);
  expect(await awards()).toEqual(first);
});

it('skips a busy job and settles the final over without waiting for another worker', async () => {
  const { pool } = db;
  await play(pool, ...dots(114));
  await picks(pool);
  await play(pool, ...dots(6));
  const held = await pool.connect();
  try {
    await held.query('BEGIN');
    await held.query('SELECT * FROM over_settlements WHERE over_no<20 FOR UPDATE');
    expect(await settleNext(pool)).toBe(true);
    expect((await awards())[0].over_no).toBe(20);
  } finally {
    await held.query('ROLLBACK');
    held.release();
  }
});

it('upgrades M1 completed and still-playing overs without premature awards', async () => {
  await db.close();
  db = await testDatabase({ applyMigrations: false });
  const { pool } = db;
  await pool.query('CREATE TABLE migrations(name text PRIMARY KEY)');
  for (const name of ['001_core.sql', '002_delivery_outbox.sql', '003_predictions.sql']) {
    await pool.query(
      await readFile(new URL('../server/migrations/' + name, import.meta.url), 'utf8'),
    );
    await pool.query('INSERT INTO migrations VALUES ($1)', [name]);
  }
  await pool.query("INSERT INTO matches(id,snapshot) VALUES ('demo',$1)", [newMatch()]);
  await picks(pool);
  await play(pool, ...dots(6));
  await picks(pool);
  await play(pool, 6);
  await migrate(pool);
  await migrate(pool);
  expect(await settleNext(pool)).toBe(true);
  expect(await settleNext(pool)).toBe(false);
  expect(await awards()).toHaveLength(3);
  await play(pool, ...dots(5));
  expect(await settleNext(pool)).toBe(true);
  expect(await awards()).toHaveLength(6);
});
