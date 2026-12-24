import { it, expect } from 'vitest';
import { testDatabase } from './db.ts';
import { advance, snapshots, after } from '../server/matches.ts';
import { migrate } from '../server/database.ts';
import { newMatch, deliver } from '../server/engine.ts';

it('arbitrates concurrent simulators and replays the same score after startup', async () => {
  const db = await testDatabase();
  const { pool } = db;
  try {
    const attempts = await Promise.all(Array.from({ length: 12 }, () => advance(pool)));
    expect(attempts.filter(Boolean)).toHaveLength(1);
    for (let n = 0; n < 4; n++) {
      await pool.query('UPDATE matches SET next_due=now()');
      await advance(pool);
    }
    await migrate(pool);
    const recent = await after(pool, 'demo', 0);
    const state = recent.reduce((m, b) => deliver(m, b.outcome, b.at).match, newMatch());
    expect(await snapshots(pool)).toEqual([{ ...state, recent }]);
    expect((await after(pool, 'demo', 2)).map((b) => b.seq)).toEqual([3, 4, 5]);
    // Reject the second write to exercise the rollback of the first.
    await pool.query("ALTER TABLE matches ADD CHECK ((snapshot->>'seq')::int < 6)");
    await pool.query('UPDATE matches SET next_due=now()');
    await expect(advance(pool)).rejects.toThrow(/check constraint/i);
    expect(await after(pool, 'demo', 5)).toEqual([]);
    expect((await snapshots(pool))[0]?.seq).toBe(5);
  } finally {
    await db.close();
  }
});
