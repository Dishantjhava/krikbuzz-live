import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { testDatabase } from './db.ts';
import { play, dots } from './overs.ts';
import { createApi } from '../server/api.ts';
import { claim, processOne } from '../server/commentary.ts';
import { Generation } from '../server/generation.ts';
import { frozen, summaryTask, recapReader } from '../server/recaps.ts';
const wickets = Array<'W'>(10).fill('W');
it('freezes at 120 legal balls and ten wickets before rollover, preserves ties and ignores duplicate writes', async () => {
  const db = await testDatabase(),
    { pool } = db;
  try {
    const read = recapReader(pool);
    await play(pool, ...dots(119));
    expect(await read()).toHaveLength(0);
    await play(pool, 0);
    expect((await read())[0]?.through).toBe(120);
    await play(pool, ...wickets);
    await pool.query('UPDATE matches SET snapshot=snapshot');
    expect((await read())[0]?.result).toBe('Tied');
    await play(pool, 1);
    expect((await frozen(pool, 'demo', 130))!.round).toBe(1);
    expect((await pool.query("SELECT 1 FROM ai_work WHERE task='summary'")).rowCount).toBe(2);
  } finally {
    await db.close();
  }
});
it.each(['Wd', 'Nb'] as const)(
  'keeps all three links verifiable after a one-delivery chase won on %s',
  async (extra) => {
    const db = await testDatabase(),
      { pool } = db;
    const api = await createApi(pool, randomUUID());
    try {
      await play(pool, ...wickets, extra, 6);
      const book = (await frozen(pool, 'demo', 11))!,
        task = summaryTask(book);
      expect(book.balls).toHaveLength(1);
      const moments = task.fallback.moments,
        ids = moments.map((m) => m.id);
      expect(new Set(ids).size).toBe(3);
      expect(task.fallback.text).toContain(extra === 'Wd' ? 'wide' : 'no-ball');
      for (const moment of moments) {
        const res = await api.inject('/api/matches/demo/recaps?through=11');
        expect(
          res.json().balls.find((b: { seq: number }) => b.seq === moment.focus.seq),
        ).toMatchObject({ over: moment.focus.over, outcome: extra });
      }
      for (const bad of [
        [ids[0], ids[0], ids[2]],
        ['unknown', ids[1], ids[2]],
        summaryTask((await frozen(pool, 'demo', 10))!).fallback.moments.map((m) => m.id),
      ])
        expect(task.validate(JSON.stringify({ ids: bad, style: 'full' }))).toBeUndefined();
      expect(
        task.validate(JSON.stringify({ ids, style: 'full', extra: 'caught' })),
      ).toBeUndefined();
    } finally {
      await api.close();
      await db.close();
    }
  },
);
it('recovers a lease into a new round, persists only one selection and falls back on provider failure', async () => {
  const db = await testDatabase(),
    { pool } = db;
  try {
    await play(pool, 4, ...wickets);
    await pool.query("UPDATE ai_work SET state='pending' WHERE task='summary'");
    const owner = await claim(pool);
    expect(owner!.task).toBe('summary');
    await pool.query("UPDATE ai_work SET available_at=now() WHERE task='summary'");
    const ids = summaryTask((await frozen(pool, 'demo', 11))!)
      .fallback.moments.map((m) => m.id)
      .reverse();
    const ai = new Generation(pool, {
      source: 'Fixture',
      run: async () => {
        await play(pool, 6, 1);
        return { status: 200, text: JSON.stringify({ ids, style: 'short' }) };
      },
    });
    await processOne(ai);
    expect(await processOne(ai)).toBe(false);
    const read = recapReader(pool);
    expect((await read())[1]?.story.moments.map((m) => m.id)).toEqual(ids);
    expect((await read())[1]?.source).toBe('Fixture');
    await pool.query("UPDATE ai_work SET state='pending' WHERE task='summary' AND seq=12");
    await processOne(
      new Generation(pool, { source: 'Fixture', run: async () => ({ status: 503 }) }),
    );
    expect((await read())[0]?.source).toBe('Scorebook');
    expect((await read())[0]?.story.moments).toHaveLength(3);
  } finally {
    await db.close();
  }
});
