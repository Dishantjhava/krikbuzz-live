import { it, expect, vi } from 'vitest';
import { startSimulator } from '../server/matches.ts';

it('backs off during database loss, resumes normal polling and drains', async () => {
  vi.useFakeTimers();
  const connect = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue({
    query: async () => ({ rows: [] }),
    release() {},
  });
  const errors = vi.fn();
  const stop = startSimulator({ connect } as never, errors);
  try {
    await vi.advanceTimersByTimeAsync(299);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(150);
    expect(connect).toHaveBeenCalledTimes(3);
    await stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(connect).toHaveBeenCalledTimes(3);
  } finally {
    await stop();
    vi.useRealTimers();
  }
});
import { testDatabase } from './db.ts';
import { advance, snapshots, after, snapshotBatch } from '../server/matches.ts';

it('batches concurrent reads without retaining failures or results', async () => {
  const query = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue({ rows: [] });
  const read = snapshotBatch({ query } as never);
  await expect(read()).rejects.toThrow('offline');
  await Promise.all(Array.from({ length: 100 }, read));
  expect(query).toHaveBeenCalledTimes(2);
  await read();
  expect(query).toHaveBeenCalledTimes(3);
});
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
